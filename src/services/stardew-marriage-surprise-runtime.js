const {
  StardewMarriageSurpriseCoordinator,
  createStardewMarriageSurpriseService,
} = require("./stardew-marriage-surprise-service");
const { buildStardewMarriageSurpriseContext } = require("./stardew-marriage-context");
const {
  createNagiBridgeDialogueAdapter,
  createNagiBridgeMailAdapter,
} = require("./stardew-marriage-delivery-adapter");
const {
  isLoopbackHttpUrl,
  resolveSnapshotInstance,
} = require("./stardew-marriage-mail-runtime");

class StardewMarriageSurpriseRuntime {
  constructor(config = {}, options = {}) {
    this.enabled = config.stardewMarriageSurpriseRuntimeEnabled === true;
    this.targetRole = normalizeText(config.stardewMarriageSurpriseTargetRole).toLowerCase();
    this.privateDir = normalizeText(config.stardewMarriagePrivateDir);
    this.intervalMs = positiveInt(config.stardewMarriageSurpriseIntervalMs, 60_000);
    this.requestTimeoutMs = positiveInt(config.stardewRequestTimeoutMs, 3_000);
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.anniversaryDayProvider = typeof options.anniversaryDayProvider === "function"
      ? options.anniversaryDayProvider
      : null;
    this.buildContext = typeof options.buildContext === "function"
      ? options.buildContext
      : buildStardewMarriageSurpriseContext;
    this.createService = typeof options.createService === "function"
      ? options.createService
      : (input) => createStardewMarriageSurpriseService(input);
    this.createDialogueAdapter = typeof options.createDialogueAdapter === "function"
      ? options.createDialogueAdapter
      : (input) => createNagiBridgeDialogueAdapter(input);
    this.createMailAdapter = typeof options.createMailAdapter === "function"
      ? options.createMailAdapter
      : (input) => createNagiBridgeMailAdapter(input);
    this.coordinator = options.coordinator || null;
    this.service = options.service || null;
    this.coordinatorBaseUrl = "";
    this.completedOccurrenceKeys = new Map();
    this.lastAttemptOccurrenceKey = "";
    this.nextAttemptAtMs = 0;
    this.nextAmbientAttemptAtMs = 0;
  }

  async reconcile({ snapshot, events = [] } = {}) {
    if (!this.enabled) return skipped("disabled");
    if (!this.privateDir && !this.coordinator) return skipped("private_dir_missing");
    if (!isTargetRole(this.targetRole)) return skipped("target_role_missing");

    const resolved = resolveSnapshotInstance(snapshot, this.targetRole);
    if (!resolved.instance) return skipped(resolved.reason);
    const instance = resolved.instance;
    if (instance.worldReady !== true) return skipped("world_not_ready");
    if (!isLoopbackHttpUrl(instance.baseUrl)) return skipped("non_loopback_instance");

    const normalizedEvents = Array.isArray(events) ? events.filter(isEvent) : [];
    const baseContext = this.buildContext({
      snapshot,
      events: normalizedEvents,
      reason: normalizedEvents.length ? "event" : "ambient",
    });
    const occurrenceKey = normalizeText(baseContext?.occurrenceKey);
    if (!occurrenceKey) return skipped("occurrence_key_missing");

    const nowMs = this.now();
    const eventDriven = normalizedEvents.length > 0;
    if (eventDriven && this.completedOccurrenceKeys.has(occurrenceKey)) {
      return skipped("occurrence_processed", { occurrenceKey });
    }
    if (eventDriven && occurrenceKey === this.lastAttemptOccurrenceKey && nowMs < this.nextAttemptAtMs) {
      return throttled(occurrenceKey, this.nextAttemptAtMs);
    }
    if (!eventDriven && nowMs < this.nextAmbientAttemptAtMs) {
      return throttled(occurrenceKey, this.nextAmbientAttemptAtMs);
    }

    this.lastAttemptOccurrenceKey = occurrenceKey;
    this.nextAttemptAtMs = nowMs + this.intervalMs;
    if (!eventDriven) this.nextAmbientAttemptAtMs = nowMs + this.intervalMs;

    const anniversary = await resolveAnniversaryDay(this.anniversaryDayProvider);
    if (!anniversary.ok) {
      return {
        ok: false,
        skipped: false,
        delivered: false,
        reason: "anniversary_source_failed",
        targetRole: this.targetRole,
        port: positiveInt(instance.port, 0) || null,
        occurrenceKey,
        error: anniversary.error,
      };
    }
    const context = {
      ...baseContext,
      anniversaryDay: anniversary.value,
    };

    try {
      const coordinator = this.resolveCoordinator(instance.baseUrl);
      const result = await coordinator.deliverNext(context);
      if (result?.delivered === true || isCompletedResult(result?.reason)) {
        this.rememberCompleted(occurrenceKey, nowMs);
      }
      return summarizeResult(result, {
        targetRole: this.targetRole,
        port: positiveInt(instance.port, 0) || null,
        occurrenceKey,
        anniversaryDay: anniversary.value,
      });
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        delivered: false,
        reason: "runtime_failed",
        targetRole: this.targetRole,
        port: positiveInt(instance.port, 0) || null,
        occurrenceKey,
        error: normalizeText(error?.message) || String(error),
      };
    }
  }

  resolveCoordinator(baseUrl) {
    if (this.coordinator && !this.coordinatorBaseUrl) return this.coordinator;
    if (this.coordinator && this.coordinatorBaseUrl === baseUrl) return this.coordinator;

    if (!this.service) {
      this.service = this.createService({ stardewMarriagePrivateDir: this.privateDir });
    }
    this.coordinator = new StardewMarriageSurpriseCoordinator({
      service: this.service,
      deliveryAdapters: {
        dialogue: this.createDialogueAdapter({
          baseUrl,
          timeoutMs: this.requestTimeoutMs,
        }),
        mail: this.createMailAdapter({
          baseUrl,
          timeoutMs: this.requestTimeoutMs,
        }),
      },
    });
    this.coordinatorBaseUrl = baseUrl;
    return this.coordinator;
  }

  rememberCompleted(occurrenceKey, nowMs) {
    this.completedOccurrenceKeys.delete(occurrenceKey);
    this.completedOccurrenceKeys.set(occurrenceKey, nowMs);
    while (this.completedOccurrenceKeys.size > 256) {
      const oldest = this.completedOccurrenceKeys.keys().next().value;
      this.completedOccurrenceKeys.delete(oldest);
    }
  }
}

async function resolveAnniversaryDay(provider) {
  if (!provider) return { ok: true, value: null, error: "" };
  try {
    const value = positiveInt(await provider(), 0);
    if (!value) throw new Error("Anniversary source did not return a positive day count.");
    return { ok: true, value, error: "" };
  } catch (error) {
    return {
      ok: false,
      value: null,
      error: normalizeText(error?.message) || String(error),
    };
  }
}

function createLifeCalendarAnniversaryDayProvider({ anniversaries, anniversaryId } = {}) {
  const id = normalizeText(anniversaryId);
  if (!id) return null;
  return () => {
    if (!anniversaries || typeof anniversaries.getCount !== "function") {
      throw new Error("Life calendar anniversary service is unavailable.");
    }
    return anniversaries.getCount(id).daysSince;
  };
}

function summarizeResult(result, base) {
  const normalized = result && typeof result === "object" ? result : {};
  const completed = isCompletedResult(normalized.reason);
  return {
    ok: normalized.delivered === true || completed,
    skipped: completed,
    delivered: normalized.delivered === true,
    reason: normalized.delivered === true ? "delivered" : normalizeText(normalized.reason) || "delivery_not_confirmed",
    ...base,
    id: normalizeText(normalized.id) || null,
    kind: normalizeText(normalized.kind) || null,
    deliveryKey: normalizeText(normalized.deliveryKey) || null,
    externalDeliveryConfirmed: normalized.externalDeliveryConfirmed === true,
    error: normalizeText(normalized.error) || "",
  };
}

function isCompletedResult(reason) {
  return reason === "no_eligible_surprise" || reason === "occurrence_already_completed";
}

function throttled(occurrenceKey, nextAttemptAtMs) {
  return {
    ...skipped("throttled", { occurrenceKey }),
    nextAttemptAt: new Date(nextAttemptAtMs).toISOString(),
  };
}

function skipped(reason, extra = {}) {
  return { ok: true, skipped: true, delivered: false, reason, ...extra };
}

function isEvent(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isTargetRole(value) {
  return value === "target" || value === "companion";
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function createStardewMarriageSurpriseRuntime(config, options = {}) {
  return new StardewMarriageSurpriseRuntime(config, options);
}

module.exports = {
  StardewMarriageSurpriseRuntime,
  createLifeCalendarAnniversaryDayProvider,
  createStardewMarriageSurpriseRuntime,
};
