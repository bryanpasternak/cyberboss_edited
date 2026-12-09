const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MAX_COMPLETED_OCCURRENCES = 256;

class StardewMarriageSurpriseStore {
  constructor({ definitionsFile, stateFile } = {}) {
    this.definitionsFile = requirePath(definitionsFile, "Surprise definitions file");
    this.stateFile = requirePath(stateFile, "Surprise state file");
  }

  loadDefinitions() {
    let raw;
    try {
      raw = fs.readFileSync(this.definitionsFile, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return createEmptyDefinitions();
      throw error;
    }
    try {
      return normalizeDefinitions(JSON.parse(raw));
    } catch (error) {
      throw new Error(`Stardew marriage surprise definitions could not be read: ${error.message}`);
    }
  }

  loadState() {
    let raw;
    try {
      raw = fs.readFileSync(this.stateFile, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return createEmptyState();
      throw error;
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      throw new Error(`Stardew marriage surprise state could not be read: ${error.message}`);
    }
  }

  saveState(state) {
    const normalized = normalizeState(state);
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const temporaryPath = `${this.stateFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(normalized, null, 2), "utf8");
      if (fs.existsSync(this.stateFile)) {
        fs.copyFileSync(this.stateFile, `${this.stateFile}.bak`);
      }
      fs.renameSync(temporaryPath, this.stateFile);
    } finally {
      try {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      } catch {
        // Best-effort cleanup; the prior state remains authoritative.
      }
    }
    return normalized;
  }

  updateState(mutator) {
    const current = this.loadState();
    const next = typeof mutator === "function" ? mutator(current) : current;
    return this.saveState(next);
  }
}

class StardewMarriageSurpriseService {
  constructor({ store, now = () => Date.now() } = {}) {
    if (!store) throw new Error("StardewMarriageSurpriseService requires a store");
    this.store = store;
    this.now = typeof now === "function" ? now : () => Date.now();
  }

  collectEligible(context = {}) {
    const normalizedContext = normalizeContext(context);
    const definitions = this.store.loadDefinitions();
    const state = this.store.loadState();
    const completedOccurrence = state.occurrences[normalizedContext.occurrenceKey] || null;
    if (completedOccurrence) {
      return {
        surprises: [],
        eligibleCount: 0,
        occurrenceKey: normalizedContext.occurrenceKey,
        completedOccurrence: cloneJson(completedOccurrence),
        context: normalizedContext,
      };
    }
    const surprises = definitions.surprises
      .filter((surprise) => surprise.enabled)
      .filter((surprise) => isTriggerMatch(surprise.when, normalizedContext))
      .filter((surprise) => isPolicyEligible(surprise.policy, state.deliveries[surprise.id], normalizedContext))
      .sort(compareSurprises)
      .map((surprise) => cloneJson(surprise));
    return {
      surprises,
      eligibleCount: surprises.length,
      occurrenceKey: normalizedContext.occurrenceKey,
      completedOccurrence: null,
      context: normalizedContext,
    };
  }

  commitDelivery(id, context = {}, nowMs = this.now()) {
    const surpriseId = requireText(id, "Surprise id", 200);
    const normalizedContext = normalizeContext(context);
    const definitions = this.store.loadDefinitions();
    const definition = definitions.surprises.find((item) => item.id === surpriseId);
    if (!definition) throw new Error(`Stardew marriage surprise not found: ${surpriseId}`);
    if (!definition.enabled) throw new Error(`Stardew marriage surprise is disabled: ${surpriseId}`);
    if (!isTriggerMatch(definition.when, normalizedContext)) {
      throw new Error(`Stardew marriage surprise no longer matches its trigger: ${surpriseId}`);
    }

    let committed = null;
    this.store.updateState((state) => {
      const completedOccurrence = state.occurrences[normalizedContext.occurrenceKey];
      if (completedOccurrence) {
        throw new Error(
          `Stardew marriage occurrence already completed by ${completedOccurrence.surpriseId}: ${normalizedContext.occurrenceKey}`,
        );
      }
      const previous = state.deliveries[surpriseId] || createEmptyDeliveryState();
      if (!isPolicyEligible(definition.policy, previous, normalizedContext)) {
        throw new Error(`Stardew marriage surprise is no longer eligible: ${surpriseId}`);
      }
      const completedAt = toIsoTime(nowMs);
      committed = {
        count: previous.count + 1,
        lastDeliveredAt: completedAt,
        lastDeliveredTotalDays: normalizedContext.totalDays,
        lastOccurrenceKey: normalizedContext.occurrenceKey,
      };
      const completed = {
        surpriseId,
        completedAt,
        totalDays: normalizedContext.totalDays,
      };
      return {
        version: 1,
        deliveries: {
          ...state.deliveries,
          [surpriseId]: committed,
        },
        occurrences: appendCompletedOccurrence(
          state.occurrences,
          normalizedContext.occurrenceKey,
          completed,
        ),
      };
    });
    return { id: surpriseId, ...committed };
  }

  getLedger() {
    return this.store.loadState();
  }
}

class StardewMarriageSurpriseCoordinator {
  constructor({ service, deliveryAdapters = {} } = {}) {
    if (!service) throw new Error("StardewMarriageSurpriseCoordinator requires a service");
    this.service = service;
    this.deliveryAdapters = deliveryAdapters && typeof deliveryAdapters === "object"
      ? deliveryAdapters
      : {};
  }

  async deliverNext(context = {}) {
    const eligible = this.service.collectEligible(context);
    if (eligible.completedOccurrence) {
      return {
        delivered: false,
        reason: "occurrence_already_completed",
        occurrenceKey: eligible.occurrenceKey,
        occurrence: cloneJson(eligible.completedOccurrence),
      };
    }
    const surprise = eligible.surprises[0] || null;
    if (!surprise) {
      return { delivered: false, reason: "no_eligible_surprise" };
    }
    const adapter = this.deliveryAdapters[surprise.delivery.kind];
    if (typeof adapter !== "function") {
      return {
        delivered: false,
        reason: "unsupported_delivery_kind",
        id: surprise.id,
        kind: surprise.delivery.kind,
      };
    }

    const deliveryKey = `${surprise.id}:${eligible.occurrenceKey}`;
    let result;
    try {
      result = await adapter({
        id: surprise.id,
        deliveryKey,
        delivery: cloneJson(surprise.delivery),
        context: cloneJson(eligible.context),
      });
    } catch (error) {
      return {
        delivered: false,
        reason: "delivery_failed",
        id: surprise.id,
        deliveryKey,
        error: error?.message || String(error),
      };
    }
    if (!result || result.ok !== true) {
      return {
        delivered: false,
        reason: "delivery_not_confirmed",
        id: surprise.id,
        deliveryKey,
        result: cloneJson(result || {}),
      };
    }

    let ledger;
    try {
      ledger = this.service.commitDelivery(surprise.id, eligible.context);
    } catch (error) {
      return {
        delivered: false,
        externalDeliveryConfirmed: true,
        reason: "commit_failed_after_delivery",
        id: surprise.id,
        kind: surprise.delivery.kind,
        deliveryKey,
        result: cloneJson(result),
        error: error?.message || String(error),
      };
    }
    return {
      delivered: true,
      id: surprise.id,
      kind: surprise.delivery.kind,
      deliveryKey,
      result: cloneJson(result),
      ledger,
    };
  }
}

function createStardewMarriageSurpriseService(config = {}, options = {}) {
  const root = normalizeText(config.stardewMarriagePrivateDir);
  if (!root && !options.store) {
    throw new Error("stardewMarriagePrivateDir is required");
  }
  return new StardewMarriageSurpriseService({
    store: options.store || new StardewMarriageSurpriseStore({
      definitionsFile: path.join(root, "surprises.json"),
      stateFile: path.join(root, "surprise-state.json"),
    }),
    now: options.now,
  });
}

function createEmptyDefinitions() {
  return { version: 1, surprises: [] };
}

function createEmptyState() {
  return { version: 1, deliveries: {}, occurrences: {} };
}

function createEmptyDeliveryState() {
  return {
    count: 0,
    lastDeliveredAt: "",
    lastDeliveredTotalDays: null,
    lastOccurrenceKey: "",
  };
}

function normalizeDefinitions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("definitions must be an object");
  }
  if (value.version !== undefined && value.version !== 1) {
    throw new Error("definitions version must be 1");
  }
  if (value.surprises !== undefined && !Array.isArray(value.surprises)) {
    throw new Error("definitions surprises must be an array");
  }
  const surprises = (value.surprises || []).map(normalizeSurprise);
  const ids = new Set();
  for (const surprise of surprises) {
    if (ids.has(surprise.id)) throw new Error(`duplicate surprise id: ${surprise.id}`);
    ids.add(surprise.id);
  }
  return { version: 1, surprises };
}

function normalizeSurprise(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("each surprise must be an object");
  }
  const id = requireText(value.id, "Surprise id", 200);
  const enabled = value.enabled !== false;
  const priority = normalizeNonNegativeInteger(value.priority, 0);
  const when = normalizeTrigger(value.when);
  const policy = normalizePolicy(value.policy);
  const delivery = normalizeDelivery(value.delivery);
  return { id, enabled, priority, when, policy, delivery };
}

function normalizeTrigger(value) {
  const trigger = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    year: optionalPositiveInteger(trigger.year),
    season: normalizeLowerText(trigger.season),
    dayOfMonth: optionalPositiveInteger(trigger.dayOfMonth),
    weather: normalizeLowerText(trigger.weather),
    location: normalizeLowerText(trigger.location),
    eventType: normalizeLowerText(trigger.eventType),
    anniversaryDay: optionalPositiveInteger(trigger.anniversaryDay),
    married: optionalBoolean(trigger.married),
    companionOnline: optionalBoolean(trigger.companionOnline),
  };
}

function normalizePolicy(value) {
  const policy = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const once = policy.once === true;
  return {
    once,
    cooldownDays: normalizeNonNegativeInteger(policy.cooldownDays, 0),
    maxDeliveries: once ? 1 : optionalPositiveInteger(policy.maxDeliveries),
  };
}

function normalizeDelivery(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Surprise delivery must be an object");
  }
  return {
    kind: requireText(value.kind, "Surprise delivery kind", 100),
    payload: cloneJson(value.payload && typeof value.payload === "object" ? value.payload : {}),
  };
}

function normalizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("surprise state must be an object");
  }
  if (value.version !== undefined && value.version !== 1) {
    throw new Error("surprise state version must be 1");
  }
  const deliveries = {};
  const rawDeliveries = value.deliveries && typeof value.deliveries === "object" && !Array.isArray(value.deliveries)
    ? value.deliveries
    : {};
  for (const [id, entry] of Object.entries(rawDeliveries)) {
    const normalizedId = normalizeText(id);
    if (!normalizedId) continue;
    deliveries[normalizedId] = normalizeDeliveryState(entry);
  }
  const occurrences = {};
  const rawOccurrences = value.occurrences && typeof value.occurrences === "object" && !Array.isArray(value.occurrences)
    ? value.occurrences
    : {};
  for (const [occurrenceKey, entry] of Object.entries(rawOccurrences)) {
    const normalizedKey = normalizeText(occurrenceKey);
    const normalizedEntry = normalizeOccurrenceState(entry);
    if (!normalizedKey || !normalizedEntry) continue;
    occurrences[normalizedKey] = normalizedEntry;
  }
  return { version: 1, deliveries, occurrences };
}

function normalizeOccurrenceState(value) {
  const entry = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const surpriseId = normalizeText(entry.surpriseId);
  const completedAt = normalizeIsoTime(entry.completedAt);
  if (!surpriseId || !completedAt) return null;
  return {
    surpriseId,
    completedAt,
    totalDays: optionalNonNegativeInteger(entry.totalDays),
  };
}

function appendCompletedOccurrence(occurrences, occurrenceKey, completed) {
  const next = {
    ...(occurrences && typeof occurrences === "object" ? occurrences : {}),
    [occurrenceKey]: completed,
  };
  const keys = Object.keys(next);
  while (keys.length > MAX_COMPLETED_OCCURRENCES) {
    delete next[keys.shift()];
  }
  return next;
}

function normalizeDeliveryState(value) {
  const entry = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    count: normalizeNonNegativeInteger(entry.count, 0),
    lastDeliveredAt: normalizeIsoTime(entry.lastDeliveredAt),
    lastDeliveredTotalDays: optionalNonNegativeInteger(entry.lastDeliveredTotalDays),
    lastOccurrenceKey: normalizeText(entry.lastOccurrenceKey),
  };
}

function normalizeContext(value) {
  const context = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const year = optionalPositiveInteger(context.year);
  const season = normalizeLowerText(context.season);
  const dayOfMonth = optionalPositiveInteger(context.dayOfMonth);
  const eventType = normalizeLowerText(context.eventType);
  const totalDays = optionalNonNegativeInteger(context.totalDays);
  const occurrenceKey = normalizeText(context.occurrenceKey)
    || [year ?? "?", season || "?", dayOfMonth ?? "?", eventType || "ambient"].join(":");
  return {
    year,
    season,
    dayOfMonth,
    totalDays,
    weather: normalizeLowerText(context.weather),
    location: normalizeLowerText(context.location),
    eventType,
    anniversaryDay: optionalPositiveInteger(context.anniversaryDay),
    married: optionalBoolean(context.married),
    companionOnline: optionalBoolean(context.companionOnline),
    occurrenceKey,
  };
}

function isTriggerMatch(trigger, context) {
  if (trigger.year !== null && trigger.year !== context.year) return false;
  if (trigger.season && trigger.season !== context.season) return false;
  if (trigger.dayOfMonth !== null && trigger.dayOfMonth !== context.dayOfMonth) return false;
  if (trigger.weather && trigger.weather !== context.weather) return false;
  if (trigger.location && trigger.location !== context.location) return false;
  if (trigger.eventType && trigger.eventType !== context.eventType) return false;
  if (trigger.anniversaryDay !== null && trigger.anniversaryDay !== context.anniversaryDay) return false;
  if (trigger.married !== null && trigger.married !== context.married) return false;
  if (trigger.companionOnline !== null && trigger.companionOnline !== context.companionOnline) return false;
  return true;
}

function isPolicyEligible(policy, deliveryState, context) {
  const state = deliveryState || createEmptyDeliveryState();
  if (state.lastOccurrenceKey && state.lastOccurrenceKey === context.occurrenceKey) return false;
  if (policy.once && state.count > 0) return false;
  if (policy.maxDeliveries !== null && state.count >= policy.maxDeliveries) return false;
  if (policy.cooldownDays > 0 && state.lastDeliveredTotalDays !== null) {
    if (context.totalDays === null) return false;
    if (context.totalDays - state.lastDeliveredTotalDays < policy.cooldownDays) return false;
  }
  return true;
}

function compareSurprises(left, right) {
  if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
  if (left.priority !== right.priority) return right.priority - left.priority;
  return left.id.localeCompare(right.id);
}

function requirePath(value, label) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error(`${label} is required`);
  return path.resolve(normalized);
}

function requireText(value, label, maxLength) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > maxLength) throw new Error(`${label} is too long`);
  return normalized;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLowerText(value) {
  return normalizeText(value).toLowerCase();
}

function optionalBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function optionalPositiveInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function optionalNonNegativeInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeNonNegativeInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizeIsoTime(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function toIsoTime(value) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) throw new Error("Delivery time must be a valid timestamp");
  return new Date(parsed).toISOString();
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

module.exports = {
  StardewMarriageSurpriseCoordinator,
  StardewMarriageSurpriseService,
  StardewMarriageSurpriseStore,
  createStardewMarriageSurpriseService,
  isPolicyEligible,
  isTriggerMatch,
  normalizeContext,
};
