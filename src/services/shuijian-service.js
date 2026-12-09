const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_TIME_ZONE = "Asia/Shanghai";

class ShuijianStore {
  constructor({ filePath }) {
    if (!normalizeText(filePath)) throw new Error("ShuijianStore requires a filePath");
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return createDefaultState();
      throw error;
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      throw new Error(`Shuijian state could not be read: ${error.message}`);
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

class ShuijianService {
  constructor({ store, timeZone = DEFAULT_TIME_ZONE } = {}) {
    if (!store) throw new Error("ShuijianService requires a store");
    this.store = store;
    this.timeZone = normalizeText(timeZone) || DEFAULT_TIME_ZONE;
  }

  getState(nowMs = Date.now()) {
    const state = this.store.load();
    return {
      ...state,
      timeZone: this.timeZone,
      window: "02:00-08:59",
      activeNow: state.enabled && isShuijianWindow(nowMs, this.timeZone),
    };
  }

  setEnabled(enabled, { updatedBy = "", nowMs = Date.now() } = {}) {
    if (typeof enabled !== "boolean") throw new Error("Shuijian enabled must be a boolean");
    const next = {
      version: 1,
      enabled,
      updatedAt: new Date(normalizeTimestamp(nowMs)).toISOString(),
      updatedBy: normalizeText(updatedBy) || "unknown",
    };
    this.store.save(next);
    return this.getState(nowMs);
  }

  isActiveAt(nowMs = Date.now()) {
    return this.getState(nowMs).activeNow;
  }
}

function createShuijianService(config, options = {}) {
  return new ShuijianService({
    store: options.store || new ShuijianStore({ filePath: config.shuijianStateFile }),
    timeZone: options.timeZone || config.shuijianTimeZone || DEFAULT_TIME_ZONE,
  });
}

function createDefaultState() {
  return {
    version: 1,
    enabled: true,
    updatedAt: "",
    updatedBy: "default",
  };
}

function normalizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("shuijian state must be an object");
  }
  if (value.version !== undefined && value.version !== 1) {
    throw new Error(`unsupported shuijian state version: ${value.version}`);
  }
  return {
    version: 1,
    enabled: value.enabled !== false,
    updatedAt: normalizeIsoTime(value.updatedAt),
    updatedBy: normalizeText(value.updatedBy) || "default",
  };
}

function isShuijianWindow(value, timeZone = DEFAULT_TIME_ZONE) {
  const timestamp = normalizeTimestamp(value, { allowInvalid: true });
  if (!Number.isFinite(timestamp)) return false;
  const hourPart = new Intl.DateTimeFormat("en-US", {
    timeZone: normalizeText(timeZone) || DEFAULT_TIME_ZONE,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp)).find((part) => part.type === "hour");
  const hour = Number(hourPart?.value);
  return Number.isInteger(hour) && hour >= 2 && hour < 9;
}

function normalizeTimestamp(value, { allowInvalid = false } = {}) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (Number.isFinite(parsed)) return parsed;
  if (allowInvalid) return Number.NaN;
  throw new Error("Shuijian timestamp must be a valid date-time");
}

function normalizeIsoTime(value) {
  const normalized = normalizeText(value);
  if (!normalized) return "";
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toISOString();
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = {
  DEFAULT_TIME_ZONE,
  ShuijianService,
  ShuijianStore,
  createShuijianService,
  isShuijianWindow,
};
