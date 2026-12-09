const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PRIORITIES = ["low", "normal", "high"];
const PRIORITY_WEIGHTS = {
  low: 1,
  normal: 2,
  high: 4,
};

class InterestJarStore {
  constructor({ filePath }) {
    if (!normalizeText(filePath)) {
      throw new Error("InterestJarStore requires a filePath");
    }
    this.filePath = filePath;
    this.ensureParentDirectory();
  }

  ensureParentDirectory() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      return normalizeState(JSON.parse(raw));
    } catch {
      return createEmptyState();
    }
  }

  save(state) {
    const normalized = normalizeState(state);
    this.ensureParentDirectory();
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

class InterestJarService {
  constructor({ store, random = Math.random } = {}) {
    if (!store) {
      throw new Error("InterestJarService requires a store");
    }
    this.store = store;
    this.random = typeof random === "function" ? random : Math.random;
  }

  list({ nowMs = Date.now() } = {}) {
    const state = this.store.load();
    const items = state.items.map((item) => ({
      ...item,
      availableNow: isAvailable(item, nowMs),
    }));
    return {
      items,
      totalCount: items.length,
      availableCount: items.filter((item) => item.availableNow).length,
      lastDrawnId: state.lastDrawnId,
    };
  }

  add({ text, priority = "normal", availableAt = "" } = {}, nowMs = Date.now()) {
    const normalizedText = requireText(text, "Interest text");
    const normalizedPriority = requirePriority(priority);
    const normalizedAvailableAt = normalizeAvailableAt(availableAt);
    const now = toIsoTime(nowMs, Date.now());
    const item = {
      id: crypto.randomUUID(),
      text: normalizedText,
      priority: normalizedPriority,
      availableAt: normalizedAvailableAt,
      createdAt: now,
      updatedAt: now,
      lastDrawnAt: "",
      drawCount: 0,
    };
    this.store.update((state) => ({
      ...state,
      items: [...state.items, item],
    }));
    return item;
  }

  update(id, changes = {}, nowMs = Date.now()) {
    const normalizedId = requireText(id, "Interest id");
    const hasText = Object.prototype.hasOwnProperty.call(changes, "text");
    const hasPriority = Object.prototype.hasOwnProperty.call(changes, "priority");
    const hasAvailableAt = Object.prototype.hasOwnProperty.call(changes, "availableAt");
    if (!hasText && !hasPriority && !hasAvailableAt) {
      throw new Error("Interest update requires text, priority, or availableAt");
    }
    const patch = {};
    if (hasText) patch.text = requireText(changes.text, "Interest text");
    if (hasPriority) patch.priority = requirePriority(changes.priority);
    if (hasAvailableAt) patch.availableAt = normalizeAvailableAt(changes.availableAt);
    patch.updatedAt = toIsoTime(nowMs, Date.now());

    let updated = null;
    this.store.update((state) => ({
      ...state,
      items: state.items.map((item) => {
        if (item.id !== normalizedId) return item;
        updated = { ...item, ...patch };
        return updated;
      }),
    }));
    if (!updated) {
      throw new Error(`Interest not found: ${normalizedId}`);
    }
    return updated;
  }

  remove(id) {
    const normalizedId = requireText(id, "Interest id");
    let removed = null;
    this.store.update((state) => {
      const items = state.items.filter((item) => {
        if (item.id !== normalizedId) return true;
        removed = item;
        return false;
      });
      return {
        ...state,
        items,
        lastDrawnId: state.lastDrawnId === normalizedId ? "" : state.lastDrawnId,
      };
    });
    if (!removed) {
      throw new Error(`Interest not found: ${normalizedId}`);
    }
    return removed;
  }

  draw({ nowMs = Date.now() } = {}) {
    let drawn = null;
    this.store.update((state) => {
      const eligible = state.items.filter((item) => isAvailable(item, nowMs));
      if (!eligible.length) return state;
      const candidates = eligible.length > 1
        ? eligible.filter((item) => item.id !== state.lastDrawnId)
        : eligible;
      drawn = pickWeighted(candidates.length ? candidates : eligible, this.random);
      const drawnAt = toIsoTime(nowMs, Date.now());
      return {
        ...state,
        lastDrawnId: drawn.id,
        items: state.items.map((item) => item.id === drawn.id
          ? {
            ...item,
            lastDrawnAt: drawnAt,
            drawCount: item.drawCount + 1,
          }
          : item),
      };
    });
    if (!drawn) return null;
    return this.store.load().items.find((item) => item.id === drawn.id) || drawn;
  }
}

function createInterestJarService(config, options = {}) {
  const store = options.store || new InterestJarStore({
    filePath: config.interestJarFile,
  });
  return new InterestJarService({
    store,
    random: options.random,
  });
}

function createEmptyState() {
  return {
    version: 1,
    lastDrawnId: "",
    items: [],
  };
}

function normalizeState(value) {
  if (!value || typeof value !== "object") return createEmptyState();
  const items = Array.isArray(value.items)
    ? value.items.map(normalizeItem).filter(Boolean)
    : [];
  const ids = new Set(items.map((item) => item.id));
  const lastDrawnId = normalizeText(value.lastDrawnId);
  return {
    version: 1,
    lastDrawnId: ids.has(lastDrawnId) ? lastDrawnId : "",
    items,
  };
}

function normalizeItem(value) {
  if (!value || typeof value !== "object") return null;
  const id = normalizeText(value.id);
  const text = normalizeText(value.text);
  if (!id || !text) return null;
  const createdAt = toIsoTime(value.createdAt, Date.now());
  return {
    id,
    text,
    priority: PRIORITIES.includes(value.priority) ? value.priority : "normal",
    availableAt: normalizeStoredAvailableAt(value.availableAt),
    createdAt,
    updatedAt: toIsoTime(value.updatedAt, Date.parse(createdAt)),
    lastDrawnAt: normalizeStoredAvailableAt(value.lastDrawnAt),
    drawCount: normalizeNonNegativeInteger(value.drawCount),
  };
}

function pickWeighted(items, random = Math.random) {
  if (!Array.isArray(items) || !items.length) return null;
  const totalWeight = items.reduce((sum, item) => sum + PRIORITY_WEIGHTS[item.priority], 0);
  const rawRoll = Number(random());
  const boundedRoll = Number.isFinite(rawRoll)
    ? Math.min(Math.max(rawRoll, 0), 0.999999999999)
    : 0;
  let cursor = boundedRoll * totalWeight;
  for (const item of items) {
    cursor -= PRIORITY_WEIGHTS[item.priority];
    if (cursor < 0) return item;
  }
  return items[items.length - 1];
}

function isAvailable(item, nowMs = Date.now()) {
  if (!item.availableAt) return true;
  const timestamp = Date.parse(item.availableAt);
  return Number.isFinite(timestamp) && timestamp <= Number(nowMs);
}

function requirePriority(value) {
  const normalized = normalizeText(value).toLowerCase() || "normal";
  if (!PRIORITIES.includes(normalized)) {
    throw new Error("Interest priority must be low, normal, or high");
  }
  return normalized;
}

function normalizeAvailableAt(value) {
  const normalized = normalizeText(value);
  if (!normalized) return "";
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) {
    throw new Error("Interest availableAt must be an ISO-8601 date-time or an empty string");
  }
  return new Date(parsed).toISOString();
}

function normalizeStoredAvailableAt(value) {
  try {
    return normalizeAvailableAt(value);
  } catch {
    return "";
  }
}

function requireText(value, label) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > 4000) throw new Error(`${label} is too long`);
  return normalized;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeNonNegativeInteger(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function toIsoTime(value, fallbackMs) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  const timestamp = Number.isFinite(parsed) ? parsed : fallbackMs;
  return new Date(timestamp).toISOString();
}

module.exports = {
  InterestJarService,
  InterestJarStore,
  PRIORITIES,
  PRIORITY_WEIGHTS,
  createInterestJarService,
  isAvailable,
  pickWeighted,
};
