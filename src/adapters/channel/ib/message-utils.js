function createIbInboundMessage(event, config, account) {
  const request = event?.body && typeof event.body === "object" ? event.body : {};
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const latestUser = [...messages].reverse().find((message) => normalizeRole(message?.role) === "user") || null;
  const extractedUserContent = extractContent(latestUser?.content);
  const userContent = {
    ...extractedUserContent,
    text: extractIbCurrentUserText(extractedUserContent.text),
  };
  const systemText = messages
    .filter((message) => ["system", "developer"].includes(normalizeRole(message?.role)))
    .map((message) => extractContent(message?.content).text)
    .filter(Boolean)
    .join("\n\n");

  const commandText = userContent.text;
  const maxSystemChars = Math.min(positiveInt(config?.ibSystemContextMaxChars, 4_000), 4_000);
  const textSections = [];
  if (shouldForwardTaskSystem({ systemText, messages, commandText })) {
    textSections.push(`【IB 单次任务说明】\n${systemText.slice(0, maxSystemChars)}`);
  }
  if (userContent.text) {
    textSections.push(userContent.text);
  } else if (userContent.images.length) {
    textSections.push("（苏苏从 IB 小手机发来了当前画面。）");
  }

  const maxImages = positiveInt(config?.ibMaxImagesPerTurn, 4);
  const attachments = userContent.images.slice(0, maxImages).map((dataUrl, index) => ({
    kind: "image",
    itemType: "image_url",
    fileName: `ib-frame-${index + 1}`,
    dataUrl,
  }));
  const requestId = normalizeText(event?.requestId);
  const senderId = normalizeText(config?.ibSenderId) || "ib:susu";
  const receivedAt = normalizeText(event?.receivedAt) || new Date().toISOString();

  if (!textSections.length && !attachments.length) {
    return null;
  }

  return {
    provider: "ib",
    accountId: normalizeText(account?.accountId) || "ib:local",
    workspaceId: normalizeText(config?.ibWorkspaceId) || "ib",
    senderId,
    chatId: senderId,
    messageId: requestId,
    threadKey: "ib:room",
    text: textSections.join("\n\n").trim(),
    commandText,
    attachments,
    contextToken: `ib:${requestId}`,
    receivedAt,
    externalSenderId: senderId,
    canonicalSenderId: senderId,
    canonicalAccountId: normalizeText(account?.accountId) || "ib:local",
  };
}

function shouldForwardTaskSystem({ systemText, messages, commandText }) {
  if (!systemText || normalizeText(commandText).startsWith("/")) return false;
  if (looksLikeIbConversationSystem(systemText)) return false;
  const assistantMessages = messages.filter((message) => normalizeRole(message?.role) === "assistant");
  return assistantMessages.length === 0;
}

function looksLikeIbConversationSystem(value) {
  const text = normalizeText(value);
  return /【欢迎来到InternalBeyond的世界】|【用户资料】|【ICode 工作区】|【最后说明】/.test(text);
}

function extractIbCurrentUserText(value) {
  const text = normalizeText(value);
  const marker = "【用户当前消息】";
  const markerIndex = text.lastIndexOf(marker);
  if (markerIndex < 0) return text;
  return text.slice(markerIndex + marker.length).trim();
}

function extractContent(content) {
  if (typeof content === "string") {
    return { text: content.trim(), images: [] };
  }
  if (!Array.isArray(content)) {
    return { text: "", images: [] };
  }

  const texts = [];
  const images = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item.trim()) texts.push(item.trim());
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const type = normalizeText(item.type).toLowerCase();
    if (type === "text" || type === "input_text") {
      const text = normalizeText(item.text || item.content);
      if (text) texts.push(text);
      continue;
    }
    if (type === "image_url" || item.image_url) {
      const url = typeof item.image_url === "string"
        ? item.image_url
        : normalizeText(item.image_url?.url);
      if (isSupportedImageDataUrl(url)) images.push(url);
    }
  }
  return { text: texts.join("\n\n").trim(), images };
}

function isSupportedImageDataUrl(value) {
  return /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(normalizeText(value));
}

function normalizeRole(value) {
  return normalizeText(value).toLowerCase();
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

module.exports = {
  createIbInboundMessage,
  extractContent,
  isSupportedImageDataUrl,
  extractIbCurrentUserText,
  looksLikeIbConversationSystem,
  shouldForwardTaskSystem,
};
