const { createMailEnvelope } = require("./stardew-marriage-delivery-adapter");
const { requestStardewJson } = require("./stardew-bridge-client");

function buildDeliveredMailCatalog({ definitions, state } = {}) {
  const surprises = Array.isArray(definitions?.surprises) ? definitions.surprises : [];
  const deliveries = state?.deliveries && typeof state.deliveries === "object"
    ? state.deliveries
    : {};
  const catalog = [];

  for (const surprise of surprises) {
    const id = normalizeText(surprise?.id);
    const deliveryState = deliveries[id];
    if (!id || surprise?.delivery?.kind !== "mail") continue;
    if (!deliveryState || Number(deliveryState.count) <= 0) continue;
    const occurrenceKey = normalizeText(deliveryState.lastOccurrenceKey);
    if (!occurrenceKey) continue;
    const envelope = createMailEnvelope({
      deliveryKey: `${id}:${occurrenceKey}`,
      delivery: surprise.delivery,
    });
    catalog.push({ surpriseId: id, ...envelope });
  }

  return catalog.sort((left, right) => left.mailId.localeCompare(right.mailId));
}

function createNagiBridgeMailRehydrator({
  baseUrl,
  statusEndpoint = "/companion/mail/status",
  registerEndpoint = "/companion/mail/register",
  timeoutMs = 3_000,
  requestJson = fetchJson,
} = {}) {
  const normalizedBaseUrl = requireHttpUrl(baseUrl);
  const normalizedStatusEndpoint = normalizeEndpoint(statusEndpoint);
  const normalizedRegisterEndpoint = normalizeEndpoint(registerEndpoint);
  const normalizedTimeout = positiveInteger(timeoutMs, 3_000);
  if (typeof requestJson !== "function") {
    throw new Error("NagiBridge mail rehydrator requires requestJson");
  }

  return async function rehydrate({ definitions, state } = {}) {
    const catalog = buildDeliveredMailCatalog({ definitions, state });
    const byMailId = new Map(catalog.map((entry) => [entry.mailId, entry]));
    const status = await requestJson(`${normalizedBaseUrl}${normalizedStatusEndpoint}`, {
      method: "GET",
      timeoutMs: normalizedTimeout,
    });
    if (!status || status.ok !== true) {
      throw new Error("NagiBridge mail status was not confirmed");
    }
    if (status.worldReady !== true) {
      throw new Error("NagiBridge world is not ready for mail rehydration");
    }
    const pendingIds = normalizeMailIdList(status.pendingMailIds, "pendingMailIds");
    const registeredIds = new Set(normalizeMailIdList(status.registeredMailIds, "registeredMailIds"));
    const pendingOwned = pendingIds.filter((mailId) => byMailId.has(mailId));
    const missing = pendingOwned.filter((mailId) => !registeredIds.has(mailId));
    const restored = [];

    for (const mailId of missing) {
      const entry = byMailId.get(mailId);
      const result = await requestJson(`${normalizedBaseUrl}${normalizedRegisterEndpoint}`, {
        method: "POST",
        timeoutMs: normalizedTimeout,
        body: {
          mailId: entry.mailId,
          sender: entry.sender,
          title: entry.title,
          text: entry.text,
          deliveryKey: entry.deliveryKey,
          queue: false,
          kind: "stardew_marriage_mail_registration",
        },
      });
      if (!result || result.ok !== true) {
        throw new Error(`NagiBridge mail registration was not confirmed: ${mailId}`);
      }
      if (result.mailId && result.mailId !== mailId) {
        throw new Error("NagiBridge mail registration ID mismatch");
      }
      restored.push(mailId);
    }

    return {
      ok: true,
      catalogCount: catalog.length,
      pendingOwnedCount: pendingOwned.length,
      restoredMailIds: restored,
      alreadyRegisteredMailIds: pendingOwned.filter((mailId) => registeredIds.has(mailId)),
      foreignPendingCount: pendingIds.length - pendingOwned.length,
    };
  };
}

async function fetchJson(url, { method = "GET", body, timeoutMs = 3_000 } = {}) {
  return requestStardewJson(url, {
    method,
    body,
    timeoutMs,
    errorPrefix: "NagiBridge mail rehydration HTTP",
  });
}

function normalizeMailIdList(value, label) {
  if (!Array.isArray(value)) throw new Error(`NagiBridge ${label} must be an array`);
  const result = [];
  const seen = new Set();
  for (const item of value) {
    const normalized = normalizeText(item);
    if (!normalized || !/^[A-Za-z0-9_-]+$/.test(normalized)) {
      throw new Error(`NagiBridge ${label} contains an invalid mail ID`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function normalizeEndpoint(value) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error("NagiBridge mail endpoint is required");
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

function requireHttpUrl(value) {
  const normalized = normalizeText(value).replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("NagiBridge mail rehydrator base URL must be an HTTP URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("NagiBridge mail rehydrator base URL must be an HTTP URL");
  }
  return parsed.toString().replace(/\/$/, "");
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = {
  buildDeliveredMailCatalog,
  createNagiBridgeMailRehydrator,
  fetchJson,
};
