const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  ReadAlongLibrary,
  ReadingRoomService,
  ReadingRoomStore,
} = require("../src/services/reading-room-service");
const { ProjectToolHost } = require("../src/tools/tool-host");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-reading-room-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const readAlongDir = path.join(root, "read-along", "data");
  const booksDir = path.join(readAlongDir, "books");
  const stateFile = path.join(root, "cyberboss-state", "reading-room.json");
  fs.mkdirSync(booksDir, { recursive: true });
  fs.writeFileSync(path.join(readAlongDir, "state.json"), "shared-progress-must-not-change", "utf8");
  writeBook(booksDir, {
    bookId: "winter-traveler",
    title: "如果在冬夜，一个旅人",
    author: "伊塔洛·卡尔维诺",
    chapters: [
      {
        title: "第一章",
        paragraphs: [
          "甲".repeat(400),
          { kind: "heading", text: "乙".repeat(250), html: "<h1>不会进入工具结果</h1>" },
          "丙".repeat(700),
        ],
      },
    ],
  });
  const service = new ReadingRoomService({
    library: new ReadAlongLibrary({ booksDir }),
    store: new ReadingRoomStore({ filePath: stateFile }),
  });
  return { root, readAlongDir, booksDir, stateFile, service };
}

function writeBook(booksDir, { bookId, title, author, chapters }) {
  const bookDir = path.join(booksDir, bookId);
  const chaptersDir = path.join(bookDir, "chapters");
  fs.mkdirSync(chaptersDir, { recursive: true });
  let baseSeq = 0;
  let totalChars = 0;
  const chapterMetadata = chapters.map((chapter, idx) => {
    const chars = chapter.paragraphs.reduce((sum, value) => (
      sum + (typeof value === "string" ? value.length : String(value.text || "").length)
    ), 0);
    const metadata = {
      idx,
      title: chapter.title,
      baseSeq,
      paraCount: chapter.paragraphs.length,
      chars,
    };
    fs.writeFileSync(path.join(chaptersDir, `${idx}.json`), JSON.stringify({
      ...metadata,
      paragraphs: chapter.paragraphs,
    }, null, 2));
    baseSeq += chapter.paragraphs.length;
    totalChars += chars;
    return metadata;
  });
  fs.writeFileSync(path.join(bookDir, "manifest.json"), JSON.stringify({
    bookId,
    title,
    author,
    chapterCount: chapterMetadata.length,
    paraCount: baseSeq,
    totalChars,
    chapters: chapterMetadata,
  }, null, 2));
}

test("reading room lists imported books without opening them or creating progress", (t) => {
  const { stateFile, service } = fixture(t);

  const result = service.listBooks();

  assert.equal(result.count, 1);
  assert.equal(result.activeBookId, "");
  assert.deepEqual(result.books[0], {
    bookId: "winter-traveler",
    title: "如果在冬夜，一个旅人",
    author: "伊塔洛·卡尔维诺",
    chapterCount: 1,
    paraCount: 3,
    totalChars: 1350,
    active: false,
    nextSeq: 0,
    progressPct: 0,
    readCount: 0,
    totalCharsRead: 0,
    lastReadAt: "",
    completed: false,
  });
  assert.equal(fs.existsSync(stateFile), false);
});

test("short reading rounds up to a whole paragraph and continues from the private cursor", (t) => {
  const { readAlongDir, stateFile, service } = fixture(t);

  const first = service.readNext({ bookId: "winter-traveler", amount: "short" }, Date.parse("2026-10-04T21:00:00+08:00"));
  const second = service.readNext({}, Date.parse("2026-10-04T21:05:00+08:00"));

  assert.equal(first.targetChars, 600);
  assert.equal(first.paragraphs.length, 2);
  assert.equal(first.paragraphs[1].kind, "heading");
  assert.equal(first.chars, 650);
  assert.equal(first.fromSeq, 0);
  assert.equal(first.toSeq, 1);
  assert.equal(first.nextSeq, 2);
  assert.equal(first.completed, false);
  assert.equal(second.book.bookId, "winter-traveler");
  assert.equal(second.amount, "normal");
  assert.equal(second.paragraphs.length, 1);
  assert.equal(second.fromSeq, 2);
  assert.equal(second.nextSeq, 3);
  assert.equal(second.completed, true);
  assert.equal(second.progressPct, 100);

  const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(saved.activeBookId, "winter-traveler");
  assert.equal(saved.books["winter-traveler"].nextSeq, 3);
  assert.equal(saved.books["winter-traveler"].readCount, 2);
  assert.equal(saved.books["winter-traveler"].totalCharsRead, 1350);
  assert.equal(fs.readFileSync(path.join(readAlongDir, "state.json"), "utf8"), "shared-progress-must-not-change");
});

test("reading room refuses unknown amounts and path-like book ids without advancing progress", (t) => {
  const { stateFile, service } = fixture(t);

  assert.throws(
    () => service.readNext({ bookId: "winter-traveler", amount: "endless" }),
    /Reading amount must be one of/,
  );
  assert.throws(
    () => service.readNext({ bookId: "../winter-traveler", amount: "short" }),
    /bookId may contain only/,
  );
  assert.equal(fs.existsSync(stateFile), false);
});

test("reading room skips PDF page controls and no-text placeholders", (t) => {
  const { booksDir, service } = fixture(t);
  writeBook(booksDir, {
    bookId: "scanned-book",
    title: "扫描书",
    author: "",
    chapters: [{
      title: "PDF 第 1 页",
      paragraphs: [
        { kind: "pdf-page", text: "[PDF 第 1 页原页]", asset: "source.pdf", page: 1 },
        "[PDF 第 1 页没有提取到文字，请查看原页]",
        "这是 OCR 后真正可以阅读的正文。".repeat(50),
      ],
    }],
  });

  const result = service.readNext({ bookId: "scanned-book", amount: "short" });

  assert.equal(result.paragraphs.length, 1);
  assert.match(result.paragraphs[0].text, /^这是 OCR 后/);
  assert.equal(result.nextSeq, 3);
  assert.equal(result.completed, true);
});

test("reading-room tools expose free book choice without touching basket or check-in", async () => {
  const calls = [];
  const host = new ProjectToolHost({
    services: {
      readingRoom: {
        listBooks() {
          calls.push(["list"]);
          return { count: 1, activeBookId: "", books: [{ bookId: "winter-traveler" }] };
        },
        readNext(args) {
          calls.push(["read", args]);
          return {
            book: { title: "如果在冬夜，一个旅人" },
            paragraphs: [{ seq: 0, text: "开头" }],
            chars: 2,
            nextSeq: 1,
            progressPct: 1,
          };
        },
      },
    },
    runtimeContextStore: { resolveActiveContext: () => null },
  });

  const listSpec = host.listTools().find((tool) => tool.name === "cyberboss_reading_room_list");
  const readSpec = host.listTools().find((tool) => tool.name === "cyberboss_reading_room_read");
  const listed = await host.invokeTool("cyberboss_reading_room_list", {});
  const read = await host.invokeTool("cyberboss_reading_room_read", {
    bookId: "winter-traveler",
    amount: "short",
  });

  assert.match(listSpec.description, /does not.*material basket/i);
  assert.match(listSpec.description, /does not.*check-in task/i);
  assert.match(readSpec.description, /short.*600/);
  assert.match(readSpec.description, /never changes.*shared read-along progress/i);
  assert.equal(listed.data.count, 1);
  assert.equal(read.data.nextSeq, 1);
  assert.deepEqual(calls, [
    ["list"],
    ["read", { bookId: "winter-traveler", amount: "short" }],
  ]);
});
