const { createHash } = require("node:crypto");
const { recentActions } = require("./backend-actions");

// Resolve only the selected local backend. A bad API setting should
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

// A projection for local context and future incremental SM imports. No SM
// connection, delivery tokens, synthetic wake instructions or tool payloads.
function conversationRows(history, afterSeq = 0) {
  const rows = [];
  for (const event of chatMessages(history)) {
    const { seq, createdAt: timestamp, role } = event;
    let { text } = event;
    if (seq <= afterSeq || !text) continue;
    // Imported native opening turns may contain both persona and private
    // opening context, each followed by a Current user message delimiter.
    if (role === "user" && event.sourceThreadId) {
      if (/^WECHAT SESSION INSTRUCTIONS REFRESH|^<!-- cyberboss-internal:|^SYSTEM ACTION MODE:/m.test(text)) continue;
      const parts = text.split(/\r?\nCurrent user message:\r?\n/);
      if (parts.length === 1 && text.startsWith("WECHAT SESSION INSTRUCTIONS")) continue;
      text = parts.at(-1);
    }
    if (!text || /^CYBERBOSS_HANDOFF_CONTEXT\r?\n/.test(text)) continue;
    rows.push({ seq, timestamp, role, text });
  }
  return rows;
}

function windowStart(rows, selectedAt, initialMessages) {
  const before = rows.findIndex(row => row.seq > selectedAt);
  return Math.max(0, (before < 0 ? rows.length : before) - initialMessages);
}

function buildChatWindow({ history, selectedAt, options }) {
  const { initialMessages, rollAt, batchSize } = options;
  const chat = conversationRows(history);
  let start = windowStart(chat, selectedAt, initialMessages);
  const size = chat.length - start;
  if (rollAt !== undefined && size >= rollAt) {
    start += (1 + Math.floor((size - rollAt) / batchSize)) * batchSize;
  }
  return { messages: chat.slice(start).map(({ seq, role, text }) => ({ seq, role, text })) };
}

function batchLength(messages, start, options) {
  const { batchSize, maxHistoryBytes, rollAt } = options;
  if (!rollAt || start === messages.length) return 0;
  if (messages.length - start < rollAt && (maxHistoryBytes === undefined ||
      Buffer.byteLength(JSON.stringify(messages.slice(start))) <= maxHistoryBytes)) return 0;
  let end = Math.min(start + batchSize, messages.length);
  // Keep consecutive user inputs and the corresponding answer together.
  while (end < messages.length &&
    !(messages[end - 1].role === "assistant" && messages[end].role === "user")) end++;
  return end - start;
}

// The adapter supplies the summary store and generator. A null result defers
// summarization, while a thrown error leaves the pending turn in the inbox.
async function buildRollingContext({ history, selectedAt, options, backendId, signal }, { summaryStore, summarize } = {}) {
  signal?.throwIfAborted();
  if (options.summaries && (!summaryStore || !summarize || !options.rollAt)) {
    throw new Error("分批摘要需要提供滚动配置、摘要存储和生成函数。");
  }
  const rows = conversationRows(history);
  let start = windowStart(rows, selectedAt, options.initialMessages ?? 0);
  const saved = options.summaries ? summaryStore.read() : [];
  // On re-entry a raw message wins over any older summary that overlaps it.
  const summaries = options.initialMessages ? saved.filter(s => s.through < (rows[start]?.seq ?? Infinity)) : [];
  const byHash = new Map(saved.map(s => [s.hash, s]));
  let delayed = false;
  for (;;) {
    const count = batchLength(rows, start, options);
    if (!count) break;
    if (options.summaries) {
      const batch = rows.slice(start, start + count);
      const hash = createHash("sha256").update(JSON.stringify(batch)).digest("hex");
      let summary = byHash.get(hash);
      if (!summary) {
        const text = await summarize(batch);
        signal?.throwIfAborted();
        if (!text) {
          delayed = true;
          break;
        }
        summary = { from: batch[0].seq, through: batch.at(-1).seq, hash, text };
        saved.push(summary);
        summaryStore.write(saved);
      }
      summaries.push(summary);
    }
    start += count;
  }
  // A failed oversized turn must not block all future turns. Limit the raw
  // fallback to the most recent rows and keep all originals in the ledger.
  let first = rows.length, bytes = 2;
  if (options.maxHistoryBytes === undefined) first = start;
  while (first > start) {
    bytes += Buffer.byteLength(JSON.stringify(rows[first - 1])) + (first < rows.length ? 1 : 0);
    if (bytes > options.maxHistoryBytes) break;
    first--;
  }
  const recent = [];
  for (const item of summaries.sort((a, b) => b.through - a.through)) {
    if (!recent.length || item.through < recent[0].from) recent.unshift(item);
    if (recent.length === (options.summaryLimit ?? 5)) break;
  }
  // A zero entry window must also exclude actions from earlier selections.
  const cutoff = Math.max(options.initialMessages ? 0 : selectedAt, rows[first - 1]?.seq || 0);
  const actions = recentActions(history, cutoff, backendId, selectedAt);
  return { messages: rows.slice(first), summaries: recent, actions, delayed, omitted: first - start, options };
}

module.exports = { contextOptions, buildChatWindow, chatMessages, conversationRows, buildRollingContext };
