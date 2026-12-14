// Resolve only the selected local backend. A bad future API setting should
// never disable the native backends or prevent falling back to default.
function contextOptions(settings, id, defaults = {}) {
  if (typeof settings === "string") {
    try { settings = JSON.parse(settings); }
    catch { throw new Error("CYBERBOSS_BACKEND_CONTEXT_JSON 不是有效的 JSON。"); }
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("后台上下文配置应为按后台名分组的对象。");
  }
  const options = Object.hasOwn(settings, id) ? settings[id] : {};
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error(`${id} 上下文配置应为对象。`);
  }
  // Providers can declare their own entry window. Explicit settings win.
  const merged = { ...defaults, ...options };
  const { initialMessages = 0, rollAt, batchSize } = merged;
  if (!Number.isSafeInteger(initialMessages) || initialMessages < 0) {
    throw new Error(`${id} 的 initialMessages 必须是非负整数。`);
  }
  if ((rollAt !== undefined || batchSize !== undefined) &&
      (!Number.isSafeInteger(rollAt) || !Number.isSafeInteger(batchSize) ||
       rollAt <= initialMessages || batchSize < 1 || batchSize > rollAt)) {
    throw new Error(`${id} 需同时配置整数 rollAt 和 batchSize，rollAt 须大于 initialMessages，batchSize 在 1 到 rollAt 之间。`);
  }
  return { ...merged, initialMessages };
}

// The entry cursor counts ledger events. The window counts chat messages only.
// Recompute from immutable sequence numbers so a restart needs no rolling state.
function chatMessages(history) {
  const chat = [];
  let systemTurn = false;
  for (const event of history) {
    if (event.kind !== "message") continue;
    if (event.role === "system" || event.role === "user") systemTurn = event.role === "system";
    if (systemTurn || !["user", "assistant"].includes(event.role)) continue;
    chat.push(event);
  }
  return chat;
}

function buildChatWindow({ history, selectedAt, options }) {
  const { initialMessages, rollAt, batchSize } = options;
  const chat = chatMessages(history);
  const before = chat.filter(event => event.seq <= selectedAt).length;
  let start = Math.max(0, before - initialMessages);
  const size = chat.length - start;
  if (rollAt !== undefined && size >= rollAt) {
    start += (1 + Math.floor((size - rollAt) / batchSize)) * batchSize;
  }
  return { messages: chat.slice(start).map(({ seq, role, text }) => ({ seq, role, text })) };
}

module.exports = { contextOptions, buildChatWindow, chatMessages };
