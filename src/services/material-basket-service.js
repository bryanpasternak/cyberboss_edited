const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MATERIAL_TYPES = ["document", "video", "webpage", "music", "image", "other"];
const MATERIAL_STATUSES = ["unread", "picked", "done", "archived"];

class MaterialBasketStore {
  constructor({ filePath }) {
    if (!normalizeText(filePath)) {
      throw new Error("MaterialBasketStore requires a filePath");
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
      throw new Error(`Material basket could not be read: ${error.message}`);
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

  update(mutator) {
    const current = this.load();
    const next = typeof mutator === "function" ? mutator(current) : current;
    return this.save(next);
  }
}

class MaterialBasketService {
  constructor({ store } = {}) {
    if (!store) throw new Error("MaterialBasketService requires a store");
    this.store = store;
  }

  put(input = {}, { context = {}, nowMs = Date.now() } = {}) {
    const source = requireText(input.source, "Basket source", 16_000);
    const now = toIsoTime(nowMs);
    const item = {
      id: crypto.randomUUID(),
      type: normalizeType(input.type || inferMaterialType(source)),
      source,
      sourceKind: inferSourceKind(source),
      title: optionalText(input.title, "Basket title", 500) || inferTitle(source),
      note: optionalText(input.note, "Basket note", 8_000),
      status: "unread",
      origin: normalizeOrigin(context),
      createdAt: now,
      updatedAt: now,
      pickedAt: "",
      doneAt: "",
      archivedAt: "",
    };
    this.store.update((state) => ({
      ...state,
      items: [...state.items, item],
    }));
    return item;
  }

  list({ status = "active", type = "", limit = 100 } = {}) {
    const normalizedStatus = normalizeListStatus(status);
    const normalizedType = normalizeOptionalType(type);
    const normalizedLimit = normalizeLimit(limit);
    const allItems = this.store.load().items;
    const filtered = allItems
      .filter((item) => normalizedStatus === "all"
        || (normalizedStatus === "active" && (item.status === "unread" || item.status === "picked"))
        || item.status === normalizedStatus)
      .filter((item) => !normalizedType || item.type === normalizedType);
    const items = filtered.slice(-normalizedLimit).reverse();
    return {
      items,
      totalCount: allItems.length,
      matchedCount: filtered.length,
      counts: countStatuses(allItems),
    };
  }

  take({ id = "" } = {}, nowMs = Date.now()) {
    const normalizedId = normalizeText(id);
    let selected = null;
    this.store.update((state) => {
      selected = normalizedId
        ? state.items.find((item) => item.id === normalizedId) || null
        : state.items.find((item) => item.status === "unread") || null;
      if (!selected) return state;
      if (selected.status !== "unread") return state;
      const pickedAt = toIsoTime(nowMs);
      selected = {
        ...selected,
        status: "picked",
        pickedAt,
        updatedAt: pickedAt,
      };
      return {
        ...state,
        items: state.items.map((item) => item.id === selected.id ? selected : item),
      };
    });
    if (normalizedId && !selected) throw new Error(`Basket item not found: ${normalizedId}`);
    return selected;
  }

  update(id, changes = {}, nowMs = Date.now()) {
    const normalizedId = requireText(id, "Basket item id", 500);
    const editable = ["type", "source", "title", "note", "status"];
    if (!editable.some((key) => Object.prototype.hasOwnProperty.call(changes, key))) {
      throw new Error("Basket update requires type, source, title, note, or status");
    }
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(changes, "type")) patch.type = normalizeType(changes.type);
    if (Object.prototype.hasOwnProperty.call(changes, "source")) {
      patch.source = requireText(changes.source, "Basket source", 16_000);
      patch.sourceKind = inferSourceKind(patch.source);
    }
    if (Object.prototype.hasOwnProperty.call(changes, "title")) patch.title = requireText(changes.title, "Basket title", 500);
    if (Object.prototype.hasOwnProperty.call(changes, "note")) patch.note = optionalText(changes.note, "Basket note", 8_000);
    if (Object.prototype.hasOwnProperty.call(changes, "status")) patch.status = normalizeStatus(changes.status);
    patch.updatedAt = toIsoTime(nowMs);
    if (patch.status === "picked") patch.pickedAt = patch.updatedAt;
    if (patch.status === "done") patch.doneAt = patch.updatedAt;
    if (patch.status === "archived") patch.archivedAt = patch.updatedAt;

    let updated = null;
    this.store.update((state) => ({
      ...state,
      items: state.items.map((item) => {
        if (item.id !== normalizedId) return item;
        updated = { ...item, ...patch };
        return updated;
      }),
    }));
    if (!updated) throw new Error(`Basket item not found: ${normalizedId}`);
    return updated;
  }
}

function createMaterialBasketService(config, options = {}) {
  return new MaterialBasketService({
    store: options.store || new MaterialBasketStore({ filePath: config.materialBasketFile }),
  });
}

function createEmptyState() {
  return { version: 1, items: [] };
}

function normalizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("material basket state must be an object");
  }
  if (value.version !== undefined && value.version !== 1) {
    throw new Error(`unsupported material basket version: ${value.version}`);
  }
  if (value.items !== undefined && !Array.isArray(value.items)) {
    throw new Error("material basket items must be an array");
  }
  return {
    version: 1,
    items: (value.items || []).map(normalizeItem),
  };
}

function normalizeItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("material basket item must be an object");
  }
  const source = requireText(value.source, "Basket source", 16_000);
  const createdAt = toIsoTime(value.createdAt);
  return {
    id: requireText(value.id, "Basket item id", 500),
    type: normalizeType(value.type),
    source,
    sourceKind: inferSourceKind(source),
    title: optionalText(value.title, "Basket title", 500) || inferTitle(source),
    note: optionalText(value.note, "Basket note", 8_000),
    status: normalizeStatus(value.status),
    origin: normalizeOrigin(value.origin),
    createdAt,
    updatedAt: normalizeOptionalTime(value.updatedAt) || createdAt,
    pickedAt: normalizeOptionalTime(value.pickedAt),
    doneAt: normalizeOptionalTime(value.doneAt),
    archivedAt: normalizeOptionalTime(value.archivedAt),
  };
}

function normalizeOrigin(value = {}) {
  return {
    senderId: normalizeText(value.senderId),
    channelId: normalizeText(value.channelId),
    threadId: normalizeText(value.threadId),
    provider: normalizeText(value.provider),
  };
}

function normalizeType(value) {
  const normalized = normalizeText(value).toLowerCase() || "other";
  if (!MATERIAL_TYPES.includes(normalized)) {
    throw new Error(`Basket type must be one of: ${MATERIAL_TYPES.join(", ")}`);
  }
  return normalized;
}

function normalizeOptionalType(value) {
  const normalized = normalizeText(value);
  return normalized ? normalizeType(normalized) : "";
}

function normalizeStatus(value) {
  const normalized = normalizeText(value).toLowerCase() || "unread";
  if (!MATERIAL_STATUSES.includes(normalized)) {
    throw new Error(`Basket status must be one of: ${MATERIAL_STATUSES.join(", ")}`);
  }
  return normalized;
}

function normalizeListStatus(value) {
  const normalized = normalizeText(value).toLowerCase() || "active";
  if (normalized === "active" || normalized === "all") return normalized;
  return normalizeStatus(normalized);
}

function inferSourceKind(source) {
  if (/^https?:\/\//i.test(source)) return "url";
  if (/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(source)) return "local_file";
  return "reference";
}

function inferMaterialType(source) {
  const clean = source.split(/[?#]/, 1)[0].toLowerCase();
  if (/\.(mp4|mkv|mov|avi|webm|m4v)$/.test(clean)) return "video";
  if (/\.(mp3|flac|wav|m4a|aac|ogg|opus)$/.test(clean)) return "music";
  if (/\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/.test(clean)) return "image";
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|md|rtf|epub)$/.test(clean)) return "document";
  if (/^https?:\/\//i.test(source)) return "webpage";
  return "other";
}

function inferTitle(source) {
  try {
    if (/^https?:\/\//i.test(source)) {
      const url = new URL(source);
      const tail = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
      return (tail || url.hostname).slice(0, 500);
    }
  } catch {
    // Fall through to path-like title inference.
  }
  return (path.basename(source.replace(/[\\/]+$/, "")) || source).slice(0, 500);
}

function countStatuses(items) {
  const counts = { unread: 0, picked: 0, done: 0, archived: 0 };
  for (const item of items) counts[item.status] += 1;
  return counts;
}

function normalizeLimit(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return 100;
  return Math.min(Math.max(parsed, 1), 500);
}

function requireText(value, label, maxLength) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > maxLength) throw new Error(`${label} is too long`);
  return normalized;
}

function optionalText(value, label, maxLength) {
  const normalized = normalizeText(value);
  if (normalized.length > maxLength) throw new Error(`${label} is too long`);
  return normalized;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toIsoTime(value) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) throw new Error("Basket timestamp must be a valid date-time");
  return new Date(parsed).toISOString();
}

function normalizeOptionalTime(value) {
  const normalized = normalizeText(value);
  return normalized ? toIsoTime(normalized) : "";
}

module.exports = {
  MATERIAL_STATUSES,
  MATERIAL_TYPES,
  MaterialBasketService,
  MaterialBasketStore,
  createMaterialBasketService,
  inferMaterialType,
  inferSourceKind,
};
