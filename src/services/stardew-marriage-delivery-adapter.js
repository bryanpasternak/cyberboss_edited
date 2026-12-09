const crypto = require("node:crypto");
const { requestStardewJson } = require("./stardew-bridge-client");

function createNagiBridgeDialogueAdapter({
  baseUrl,
  endpoint = "/chat/push",
  timeoutMs = 3_000,
  requestJson = postJson,
} = {}) {
  const normalizedBaseUrl = requireHttpUrl(baseUrl, "NagiBridge dialogue base URL");
  const normalizedEndpoint = normalizeEndpoint(endpoint);
  const normalizedTimeout = positiveInteger(timeoutMs, 3_000);
  if (typeof requestJson !== "function") {
    throw new Error("NagiBridge dialogue adapter requires requestJson");
  }

  return async function deliverDialogue({ deliveryKey, delivery } = {}) {
    const normalizedDeliveryKey = requireText(deliveryKey, "Dialogue delivery key", 500);
    if (!delivery || delivery.kind !== "dialogue") {
      throw new Error("NagiBridge dialogue adapter only accepts dialogue deliveries");
    }
    const payload = delivery.payload && typeof delivery.payload === "object" ? delivery.payload : {};
    const message = requireText(payload.text, "Dialogue text", 4_000);
    const sender = normalizeText(payload.sender) || "哥哥";
    const url = `${normalizedBaseUrl}${normalizedEndpoint}`;
    const result = await requestJson(url, {
      timeoutMs: normalizedTimeout,
      body: {
        sender,
        message,
        deliveryKey: normalizedDeliveryKey,
        kind: "stardew_marriage_dialogue",
      },
    });
    if (!result || result.ok !== true) {
      return {
        ok: false,
        deliveryKey: normalizedDeliveryKey,
        endpoint: url,
        response: result || {},
      };
    }
    if (result.deliveryKey && result.deliveryKey !== normalizedDeliveryKey) {
      throw new Error("NagiBridge dialogue response delivery key mismatch");
    }
    return {
      ok: true,
      deliveryKey: normalizedDeliveryKey,
      duplicate: result.duplicate === true,
      endpoint: url,
    };
  };
}

function createNagiBridgeMailAdapter({
  baseUrl,
  endpoint = "/companion/mail",
  timeoutMs = 3_000,
  requestJson = postJson,
} = {}) {
  const normalizedBaseUrl = requireHttpUrl(baseUrl, "NagiBridge mail base URL");
  const normalizedEndpoint = normalizeEndpoint(endpoint);
  const normalizedTimeout = positiveInteger(timeoutMs, 3_000);
  if (typeof requestJson !== "function") {
    throw new Error("NagiBridge mail adapter requires requestJson");
  }

  return async function deliverMail({ deliveryKey, delivery } = {}) {
    const envelope = createMailEnvelope({ deliveryKey, delivery });
    const { deliveryKey: normalizedDeliveryKey, mailId } = envelope;
    const url = `${normalizedBaseUrl}${normalizedEndpoint}`;
    const result = await requestJson(url, {
      timeoutMs: normalizedTimeout,
      body: {
        ...envelope,
        kind: "stardew_marriage_mail",
      },
    });
    if (!result || result.ok !== true) {
      return {
        ok: false,
        deliveryKey: normalizedDeliveryKey,
        mailId,
        endpoint: url,
        response: result || {},
      };
    }
    if (result.deliveryKey && result.deliveryKey !== normalizedDeliveryKey) {
      throw new Error("NagiBridge mail response delivery key mismatch");
    }
    if (result.mailId && result.mailId !== mailId) {
      throw new Error("NagiBridge mail response mail ID mismatch");
    }
    return {
      ok: true,
      deliveryKey: normalizedDeliveryKey,
      mailId,
      duplicate: result.duplicate === true,
      endpoint: url,
    };
  };
}

function createMailEnvelope({ deliveryKey, delivery } = {}) {
  const normalizedDeliveryKey = requireText(deliveryKey, "Mail delivery key", 500);
  if (!delivery || delivery.kind !== "mail") {
    throw new Error("NagiBridge mail adapter only accepts mail deliveries");
  }
  const payload = delivery.payload && typeof delivery.payload === "object" ? delivery.payload : {};
  return {
    mailId: normalizeMailId(payload.mailId || createStableMailId(normalizedDeliveryKey)),
    sender: normalizeText(payload.sender) || "阿星",
    title: normalizeText(payload.title),
    text: requireText(payload.text, "Mail text", 20_000),
    deliveryKey: normalizedDeliveryKey,
  };
}

function createStableMailId(deliveryKey) {
  const normalizedDeliveryKey = requireText(deliveryKey, "Mail delivery key", 500);
  const digest = crypto.createHash("sha256").update(normalizedDeliveryKey, "utf8").digest("hex").slice(0, 32);
  return `cyberboss_marriage_${digest}`;
}

async function postJson(url, { body, timeoutMs = 3_000 } = {}) {
  return requestStardewJson(url, {
    method: "POST",
    body: body || {},
    timeoutMs,
    errorPrefix: "NagiBridge dialogue HTTP",
  });
}

function normalizeEndpoint(value) {
  const normalized = normalizeText(value) || "/chat/push";
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

function requireHttpUrl(value, label) {
  const normalized = normalizeText(value).replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`${label} must be an HTTP URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must be an HTTP URL`);
  }
  return parsed.toString().replace(/\/$/, "");
}

function requireText(value, label, maxLength) {
  const normalized = normalizeText(value);
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > maxLength) throw new Error(`${label} is too long`);
  return normalized;
}

function normalizeMailId(value) {
  const normalized = requireText(value, "Mail ID", 100);
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) {
    throw new Error("Mail ID may contain only letters, numbers, underscores, and hyphens");
  }
  return normalized;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

module.exports = {
  createNagiBridgeDialogueAdapter,
  createNagiBridgeMailAdapter,
  createMailEnvelope,
  createStableMailId,
  postJson,
};
