const path = require("path");

const { StardewMarriageSurpriseStore } = require("./stardew-marriage-surprise-service");
const {
  buildDeliveredMailCatalog,
  createNagiBridgeMailRehydrator,
} = require("./stardew-marriage-mail-rehydrator");

class StardewMarriageMailRuntime {
  constructor(config = {}, options = {}) {
    this.enabled = config.stardewMarriageMailRuntimeEnabled === true;
    this.targetRole = normalizeText(config.stardewMarriageMailTargetRole).toLowerCase();
    this.privateDir = normalizeText(config.stardewMarriagePrivateDir);
    this.intervalMs = positiveInt(config.stardewMarriageMailIntervalMs, 60_000);
    this.requestTimeoutMs = positiveInt(config.stardewRequestTimeoutMs, 3_000);
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.createRehydrator = typeof options.createRehydrator === "function"
      ? options.createRehydrator
      : (input) => createNagiBridgeMailRehydrator(input);
    this.loadPrivateState = typeof options.loadPrivateState === "function"
      ? options.loadPrivateState
      : () => this.loadFromPrivateStore();
    this.nextAttemptAtMs = 0;
  }

  async reconcile({ snapshot } = {}) {
    if (!this.enabled) return skipped("disabled");
    if (!this.privateDir) return skipped("private_dir_missing");
    if (!isTargetRole(this.targetRole)) return skipped("target_role_missing");

    const nowMs = this.now();
    if (nowMs < this.nextAttemptAtMs) {
      return {
        ...skipped("throttled"),
        nextAttemptAt: new Date(this.nextAttemptAtMs).toISOString(),
      };
    }
    this.nextAttemptAtMs = nowMs + this.intervalMs;

    const resolved = resolveSnapshotInstance(snapshot, this.targetRole);
    if (!resolved.instance) return skipped(resolved.reason);
    const instance = resolved.instance;
    if (instance.worldReady !== true) return skipped("world_not_ready");
    if (!isLoopbackHttpUrl(instance.baseUrl)) return skipped("non_loopback_instance");

    try {
      const input = this.loadPrivateState();
      const catalog = buildDeliveredMailCatalog(input);
      if (catalog.length === 0) {
        return {
          ok: true,
          skipped: true,
          reason: "no_delivered_mail",
          targetRole: this.targetRole,
          port: positiveInt(instance.port, 0) || null,
        };
      }
      const rehydrate = this.createRehydrator({
        baseUrl: instance.baseUrl,
        timeoutMs: this.requestTimeoutMs,
      });
      if (typeof rehydrate !== "function") {
        throw new Error("Stardew marriage mail rehydrator factory returned no function");
      }
      const result = await rehydrate(input);
      return {
        ok: true,
        skipped: false,
        reason: "reconciled",
        targetRole: this.targetRole,
        port: positiveInt(instance.port, 0) || null,
        result,
      };
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        reason: "reconciliation_failed",
        targetRole: this.targetRole,
        port: positiveInt(instance.port, 0) || null,
        error: normalizeText(error?.message) || String(error),
      };
    }
  }

  loadFromPrivateStore() {
    const store = new StardewMarriageSurpriseStore({
      definitionsFile: path.join(this.privateDir, "surprises.json"),
      stateFile: path.join(this.privateDir, "surprise-state.json"),
    });
    return {
      definitions: store.loadDefinitions(),
      state: store.loadState(),
    };
  }
}

function resolveSnapshotInstance(snapshot, targetRole) {
  if (!snapshot || typeof snapshot !== "object") {
    return { instance: null, reason: "snapshot_missing" };
  }
  if (targetRole === "target") {
    return snapshot.target
      ? { instance: snapshot.target, reason: "" }
      : { instance: null, reason: "target_offline" };
  }
  const companions = Array.isArray(snapshot.companions) ? snapshot.companions.filter(Boolean) : [];
  if (companions.length === 0) return { instance: null, reason: "companion_offline" };
  if (companions.length > 1) return { instance: null, reason: "companion_ambiguous" };
  return { instance: companions[0], reason: "" };
}

function isLoopbackHttpUrl(value) {
  try {
    const parsed = new URL(normalizeText(value));
    return parsed.protocol === "http:"
      && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isTargetRole(value) {
  return value === "target" || value === "companion";
}

function skipped(reason) {
  return { ok: true, skipped: true, reason };
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function createStardewMarriageMailRuntime(config, options = {}) {
  return new StardewMarriageMailRuntime(config, options);
}

module.exports = {
  StardewMarriageMailRuntime,
  createStardewMarriageMailRuntime,
  isLoopbackHttpUrl,
  resolveSnapshotInstance,
};
