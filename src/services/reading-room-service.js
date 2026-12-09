const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const READING_AMOUNTS = Object.freeze({
  short: 600,
  normal: 1200,
  long: 2400,
});
const MAX_PARAGRAPHS_PER_READ = 200;

class ReadingRoomStore {
  constructor({ filePath }) {
    if (!normalizeText(filePath)) {
      throw new Error("ReadingRoomStore requires a filePath");
    }
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return createEmptyState();
      throw error;
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      throw new Error(`Reading room progress could not be read: ${error.message}`);
    }
  }

  save(state) {
    const normalized = normalizeState(state);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(normalized, null, 2));
      fs.renameSync(temporaryPath, this.filePath);
    } finally {
      try {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      } catch {
        // Best-effort cleanup after a failed atomic replacement.
      }
    }
    return normalized;
  }
}

class ReadAlongLibrary {
  constructor({ booksDir }) {
    if (!normalizeText(booksDir)) {
      throw new Error("ReadAlongLibrary requires a booksDir");
    }
    this.booksDir = path.resolve(booksDir);
  }

  listManifests() {
    let entries;
    try {
      entries = fs.readdirSync(this.booksDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
    return entries
      .filter((entry) => entry.isDirectory() && isBookId(entry.name))
      .map((entry) => this.readManifest(entry.name))
      .filter(Boolean)
      .sort((left, right) => left.title.localeCompare(right.title, "zh-CN"));
  }

  readManifest(bookId) {
    const normalizedBookId = requireBookId(bookId);
    const filePath = path.join(this.booksDir, normalizedBookId, "manifest.json");
    let value;
    try {
      value = readJson(filePath, `Read-along manifest for ${normalizedBookId}`);
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    return normalizeManifest(value, normalizedBookId);
  }

  requireManifest(bookId) {
    const manifest = this.readManifest(bookId);
    if (!manifest) throw new Error(`Reading-room book not found: ${bookId}`);
    return manifest;
  }

  readChapter(bookId, chapterIndex) {
    const normalizedBookId = requireBookId(bookId);
    const normalizedChapterIndex = requireNonNegativeInteger(chapterIndex, "Chapter index");
    const filePath = path.join(this.booksDir, normalizedBookId, "chapters", `${normalizedChapterIndex}.json`);
    let value;
    try {
      value = readJson(filePath, `Read-along chapter ${normalizedBookId}/${normalizedChapterIndex}`);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new Error(`Reading-room chapter not found: ${normalizedBookId}/${normalizedChapterIndex}`);
      }
      throw error;
    }
    if (!value || typeof value !== "object" || !Array.isArray(value.paragraphs)) {
      throw new Error(`Read-along chapter ${normalizedBookId}/${normalizedChapterIndex} is invalid`);
    }
    return value;
  }
}

class ReadingRoomService {
  constructor({ library, store } = {}) {
    if (!library) throw new Error("ReadingRoomService requires a library");
    if (!store) throw new Error("ReadingRoomService requires a store");
    this.library = library;
    this.store = store;
  }

  listBooks() {
    const state = this.store.load();
    const books = this.library.listManifests().map((manifest) => {
      const progress = state.books[manifest.bookId] || createBookProgress();
      const nextSeq = clamp(progress.nextSeq, 0, manifest.paraCount);
      return {
        bookId: manifest.bookId,
        title: manifest.title,
        author: manifest.author,
        chapterCount: manifest.chapterCount,
        paraCount: manifest.paraCount,
        totalChars: manifest.totalChars,
        active: state.activeBookId === manifest.bookId,
        nextSeq,
        progressPct: percentage(nextSeq, manifest.paraCount),
        readCount: progress.readCount,
        totalCharsRead: progress.totalCharsRead,
        lastReadAt: progress.lastReadAt,
        completed: nextSeq >= manifest.paraCount,
      };
    });
    return {
      books,
      count: books.length,
      activeBookId: books.some((book) => book.bookId === state.activeBookId)
        ? state.activeBookId
        : "",
    };
  }

  readNext(input = {}, nowMs = Date.now()) {
    const state = this.store.load();
    const requestedBookId = normalizeText(input.bookId);
    const bookId = requestedBookId || state.activeBookId;
    if (!bookId) {
      throw new Error("Choose a bookId from the reading-room shelf before reading");
    }
    const amount = normalizeAmount(input.amount);
    const targetChars = READING_AMOUNTS[amount];
    const manifest = this.library.requireManifest(bookId);
    const current = state.books[manifest.bookId] || createBookProgress();
    const fromSeq = clamp(current.nextSeq, 0, manifest.paraCount);

    if (fromSeq >= manifest.paraCount) {
      return {
        book: summarizeManifest(manifest),
        amount,
        targetChars,
        paragraphs: [],
        chars: 0,
        fromSeq,
        toSeq: fromSeq - 1,
        nextSeq: fromSeq,
        progressPct: 100,
        completed: true,
        message: "This book is already finished in 哥哥's reading room.",
      };
    }

    const paragraphs = [];
    const chapterCache = new Map();
    let chars = 0;
    let cursor = fromSeq;
    let scanned = 0;

    while (
      cursor < manifest.paraCount
      && chars < targetChars
      && scanned < MAX_PARAGRAPHS_PER_READ
    ) {
      const chapterMeta = chapterForSeq(manifest, cursor);
      if (!chapterMeta) {
        throw new Error(`No chapter contains paragraph ${cursor} in ${manifest.bookId}`);
      }
      let chapter = chapterCache.get(chapterMeta.idx);
      if (!chapter) {
        chapter = this.library.readChapter(manifest.bookId, chapterMeta.idx);
        chapterCache.set(chapterMeta.idx, chapter);
      }
      const value = chapter.paragraphs[cursor - chapterMeta.baseSeq];
      const text = paragraphText(value);
      const kind = paragraphKind(value);
      if (text && isReadableParagraph({ kind, text })) {
        paragraphs.push({
          seq: cursor,
          chapter: chapterMeta.idx,
          chapterTitle: chapterMeta.title,
          kind,
          text,
        });
        chars += text.length;
      }
      cursor += 1;
      scanned += 1;
    }

    const completed = cursor >= manifest.paraCount;
    const readAt = toIsoTime(nowMs);
    const nextProgress = {
      nextSeq: cursor,
      readCount: current.readCount + 1,
      totalCharsRead: current.totalCharsRead + chars,
      lastReadAt: readAt,
      completedAt: completed ? (current.completedAt || readAt) : "",
    };
    this.store.save({
      ...state,
      activeBookId: manifest.bookId,
      books: {
        ...state.books,
        [manifest.bookId]: nextProgress,
      },
    });

    return {
      book: summarizeManifest(manifest),
      amount,
      targetChars,
      paragraphs,
      chars,
      fromSeq,
      toSeq: cursor - 1,
      nextSeq: cursor,
      progressPct: percentage(cursor, manifest.paraCount),
      completed,
      stoppedByParagraphLimit: scanned >= MAX_PARAGRAPHS_PER_READ && !completed && chars < targetChars,
    };
  }
}

function createReadingRoomService(config, options = {}) {
  return new ReadingRoomService({
    library: options.library || new ReadAlongLibrary({ booksDir: config.readAlongBooksDir }),
    store: options.store || new ReadingRoomStore({ filePath: config.readingRoomStateFile }),
  });
}

function createEmptyState() {
  return { version: 1, activeBookId: "", books: {} };
}

function createBookProgress() {
  return {
    nextSeq: 0,
    readCount: 0,
    totalCharsRead: 0,
    lastReadAt: "",
    completedAt: "",
  };
}

function normalizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("reading room state must be an object");
  }
  if (value.version !== undefined && value.version !== 1) {
    throw new Error(`unsupported reading room version: ${value.version}`);
  }
  if (value.books !== undefined && (!value.books || typeof value.books !== "object" || Array.isArray(value.books))) {
    throw new Error("reading room books must be an object");
  }
  const books = {};
  for (const [bookId, progress] of Object.entries(value.books || {})) {
    if (!isBookId(bookId)) throw new Error(`invalid reading room book id: ${bookId}`);
    books[bookId] = normalizeBookProgress(progress);
  }
  const activeBookId = normalizeText(value.activeBookId);
  if (activeBookId && !isBookId(activeBookId)) {
    throw new Error(`invalid active reading room book id: ${activeBookId}`);
  }
  return { version: 1, activeBookId, books };
}

function normalizeBookProgress(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("reading room book progress must be an object");
  }
  return {
    nextSeq: requireNonNegativeInteger(value.nextSeq ?? 0, "Reading-room nextSeq"),
    readCount: requireNonNegativeInteger(value.readCount ?? 0, "Reading-room readCount"),
    totalCharsRead: requireNonNegativeInteger(value.totalCharsRead ?? 0, "Reading-room totalCharsRead"),
    lastReadAt: normalizeOptionalTime(value.lastReadAt),
    completedAt: normalizeOptionalTime(value.completedAt),
  };
}

function normalizeManifest(value, fallbackBookId) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Read-along manifest for ${fallbackBookId} must be an object`);
  }
  const bookId = requireBookId(value.bookId || fallbackBookId);
  if (bookId !== fallbackBookId) {
    throw new Error(`Read-along manifest bookId mismatch: expected ${fallbackBookId}, got ${bookId}`);
  }
  const chapters = Array.isArray(value.chapters)
    ? value.chapters.map((chapter) => ({
      idx: requireNonNegativeInteger(chapter.idx, "Chapter idx"),
      title: normalizeText(chapter.title),
      baseSeq: requireNonNegativeInteger(chapter.baseSeq, "Chapter baseSeq"),
      paraCount: requireNonNegativeInteger(chapter.paraCount, "Chapter paraCount"),
    })).sort((left, right) => left.baseSeq - right.baseSeq)
    : [];
  const paraCount = requireNonNegativeInteger(value.paraCount ?? sum(chapters, "paraCount"), "Manifest paraCount");
  return {
    bookId,
    title: normalizeText(value.title) || bookId,
    author: normalizeText(value.author),
    chapterCount: requireNonNegativeInteger(value.chapterCount ?? chapters.length, "Manifest chapterCount"),
    paraCount,
    totalChars: requireNonNegativeInteger(value.totalChars ?? 0, "Manifest totalChars"),
    chapters,
  };
}

function summarizeManifest(manifest) {
  return {
    bookId: manifest.bookId,
    title: manifest.title,
    author: manifest.author,
    chapterCount: manifest.chapterCount,
    paraCount: manifest.paraCount,
    totalChars: manifest.totalChars,
  };
}

function chapterForSeq(manifest, seq) {
  return manifest.chapters.find((chapter) => (
    chapter.baseSeq <= seq && seq < chapter.baseSeq + chapter.paraCount
  )) || null;
}

function paragraphText(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return String(value.text || "").trim();
  return "";
}

function paragraphKind(value) {
  if (typeof value === "string") return "text";
  if (value && typeof value === "object") return normalizeText(value.kind) || "rich";
  return "text";
}

function isReadableParagraph({ kind, text }) {
  if (kind === "pdf-page") return false;
  return !/^\[PDF 第 \d+ 页没有提取到文字，请查看原页\]$/.test(String(text || "").trim());
}

function normalizeAmount(value) {
  const normalized = normalizeText(value).toLowerCase() || "normal";
  if (!Object.prototype.hasOwnProperty.call(READING_AMOUNTS, normalized)) {
    throw new Error(`Reading amount must be one of: ${Object.keys(READING_AMOUNTS).join(", ")}`);
  }
  return normalized;
}

function requireBookId(value) {
  const normalized = normalizeText(value);
  if (!isBookId(normalized)) {
    throw new Error("Reading-room bookId may contain only letters, numbers, underscores, and hyphens");
  }
  return normalized;
}

function isBookId(value) {
  return /^[A-Za-z0-9_-]+$/.test(String(value || ""));
}

function readJson(filePath, label) {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} could not be read: ${error.message}`);
  }
}

function requireNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
  return value;
}

function percentage(nextSeq, paraCount) {
  if (!paraCount) return 100;
  return Math.round((clamp(nextSeq, 0, paraCount) / paraCount) * 1000) / 10;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function sum(values, key) {
  return values.reduce((total, value) => total + Number(value[key] || 0), 0);
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toIsoTime(value) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) throw new Error("Reading-room timestamp must be a valid date-time");
  return new Date(parsed).toISOString();
}

function normalizeOptionalTime(value) {
  const normalized = normalizeText(value);
  return normalized ? toIsoTime(normalized) : "";
}

module.exports = {
  MAX_PARAGRAPHS_PER_READ,
  READING_AMOUNTS,
  ReadAlongLibrary,
  ReadingRoomService,
  ReadingRoomStore,
  createReadingRoomService,
};
