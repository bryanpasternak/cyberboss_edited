const DEFAULT_MAX_TEXT_CHARS = 5000;
const TELEGRAM_MAX_TEXT_BYTES = 4096;

class InnerMonologueService {
  constructor({ resolveTarget, resolveChannel, maxTextChars = DEFAULT_MAX_TEXT_CHARS } = {}) {
    this.resolveTarget = resolveTarget;
    this.resolveChannel = resolveChannel;
    this.maxTextChars = Math.max(1, Number(maxTextChars) || DEFAULT_MAX_TEXT_CHARS);
  }

  async sendToCurrentTelegram({ text = "" } = {}, context = {}) {
    const normalizedText = normalizeText(text);
    if (!normalizedText) {
      throw new Error("Inner monologue text is required.");
    }
    const currentChannelId = normalizeChannelId(context.channelId || context.provider);
    if (!["telegram", "system"].includes(currentChannelId)) {
      throw new Error("Inner monologue messages can only be sent from the current Telegram conversation or its internal system wake.");
    }
    if (Array.from(normalizedText).length > this.maxTextChars) {
      throw new Error(`Inner monologue text exceeds the ${this.maxTextChars}-character limit.`);
    }
    if (typeof this.resolveTarget !== "function" || typeof this.resolveChannel !== "function") {
      throw new Error("Inner monologue delivery service is not initialized.");
    }

    const target = this.resolveTarget({ context });
    if (normalizeChannelId(target?.channelId) !== "telegram") {
      throw new Error("Inner monologue messages can only be sent to Telegram.");
    }
    const channel = this.resolveChannel("telegram");
    if (!channel || typeof channel.sendText !== "function") {
      throw new Error("Telegram does not support inner monologue delivery.");
    }

    const deliveryTexts = splitInnerMonologueForTelegram(normalizedText);
    for (const deliveryText of deliveryTexts) {
      await channel.sendText({
        userId: target.userId,
        text: formatInnerMonologueForTelegram(deliveryText),
        contextToken: target.contextToken,
        preserveBlock: true,
      });
    }

    return {
      channelId: "telegram",
      userId: normalizeText(target.userId),
      text: normalizedText,
      deliveryKind: "inner-monologue",
      deliveryCount: deliveryTexts.length,
    };
  }
}

function splitInnerMonologueForTelegram(text, maxBytes = TELEGRAM_MAX_TEXT_BYTES) {
  const normalized = normalizeText(text);
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const chunks = [];
  let current = "";

  for (const paragraph of paragraphs) {
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph;
    if (fitsTelegramThoughtBlock(candidate, maxBytes)) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }

    let remaining = paragraph;
    while (remaining && !fitsTelegramThoughtBlock(remaining, maxBytes)) {
      const slice = sliceTelegramThoughtText(remaining, maxBytes);
      if (!slice) {
        throw new Error("Telegram inner monologue chunk limit is too small for its wrapper.");
      }
      chunks.push(slice);
      remaining = remaining.slice(slice.length);
    }
    current = remaining;
  }

  if (current) chunks.push(current);
  return chunks;
}

function fitsTelegramThoughtBlock(text, maxBytes) {
  return Buffer.byteLength(formatInnerMonologueForTelegram(text), "utf8") <= maxBytes;
}

function sliceTelegramThoughtText(text, maxBytes) {
  let slice = "";
  for (const character of String(text || "")) {
    const candidate = `${slice}${character}`;
    if (!fitsTelegramThoughtBlock(candidate, maxBytes)) break;
    slice = candidate;
  }
  return slice;
}

function formatInnerMonologueForTelegram(text) {
  const normalized = normalizeText(text);
  if (!normalized) return "";
  return `<blockquote expandable>💭 ${escapeHtml(normalized)}</blockquote>`;
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeChannelId(value) {
  const normalized = normalizeText(value).toLowerCase();
  return normalized === "wechat" ? "weixin" : normalized;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = {
  InnerMonologueService,
  DEFAULT_MAX_TEXT_CHARS,
  TELEGRAM_MAX_TEXT_BYTES,
  formatInnerMonologueForTelegram,
  splitInnerMonologueForTelegram,
};
