const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { CodexRpcClient } = require("../src/adapters/runtime/codex/rpc-client");
const { CodexHandoffAdapter } = require("../src/adapters/backend/codex");
const { GptBackend } = require("../src/adapters/backend/gpt");
const { createHarness } = require("./helpers/backend-handoff-harness");
const { CyberbossApp } = require("../src/core/app");
const { SystemMessageDispatcher } = require("../src/core/system-message-dispatcher");

// The real RPC serializer/parser is used, but no process, network or account is opened.
class ProtocolServer {
  constructor() {
    this.calls = [];
    this.threads = new Map();
    this.responses = [];
    this.counter = 0;
    this.client = new CodexRpcClient({});
    this.client.connect = async () => {};
    this.client.isTransportReady = () => true;
    this.client.sendRaw = raw => {
      const message = JSON.parse(raw);
      if (!message.method) { this.responses.push(message); this.onResponse?.(message); return; }
      this.calls.push(message);
      if (message.id == null) return;
      queueMicrotask(() => {
        try { this.handle(message); }
        catch (error) { this.emit({ id: message.id, error: { code: -32602, message: error.message } }); }
      });
    };
  }
  emit(message) { this.client.handleIncoming(JSON.stringify(message)); }
  reply(id, result) { this.emit({ id, result }); }
  handle({ id, method, params: p }) {
    if (method === "initialize") return this.reply(id, {});
    if (method === "thread/start") {
      const thread = { id: `native-${++this.counter}`, status: { type: "idle" }, items: [], turns: [] };
      this.threads.set(thread.id, thread);
      return this.reply(id, { thread });
    }
    const thread = this.threads.get(p.threadId);
    if (!thread) throw new Error("missing native thread");
    if (method === "thread/resume") {
      if (!thread.turns.length && this.legacyOnly) throw new Error(`no rollout found for thread id ${thread.id}`);
      thread.status = { type: "idle" };
      return this.reply(id, { thread });
    }
    if (method === "thread/read") {
      if (p.includeTurns && this.legacyOnly && !thread.turns.length) {
        throw new Error(`thread ${thread.id} is not materialized yet; includeTurns is unavailable before first user message`);
      }
      return this.reply(id, { thread: { ...thread, turns: thread.turns.map(turn => ({
        ...turn, items: thread.items.filter(entry => entry.turnId === turn.id).map((entry, index) =>
          this.legacyOnly && entry.item.type === "agentMessage" ? { ...entry.item, id: `item-${index + 1}` } : entry.item),
      })) } });
    }
    if (method === "thread/items/list") {
      if (this.historyError) throw new Error(this.historyError);
      if (this.legacyOnly) throw new Error("thread/items/list is not supported yet");
      const start = Number(p.cursor || 0);
      const limit = 2; // Deliberately paginate to verify complete ordered harvesting.
      return this.reply(id, { data: thread.items.slice(start, start + limit),
        nextCursor: start + limit < thread.items.length ? String(start + limit) : null });
    }
    if (method === "thread/turns/list") {
      if (this.legacyOnly) throw new Error("thread/turns/list is not supported yet");
      return this.reply(id, { data: thread.turns.slice(-1).reverse(), nextCursor: null });
    }
    if (method === "thread/inject_items") {
      if (this.rejectImport) return this.emit({ id, error: { code: -32601, message: "method unavailable" } });
      for (const item of p.items) thread.items.push({ turnId: "injected", item: {
        id: `context-${++this.counter}`, type: "userMessage", content: item.content,
      } });
      if (this.loseImportAck) return this.client.failPending(new Error("simulated disconnect after injection"));
      return this.reply(id, {});
    }
    if (method === "turn/interrupt") {
      const turn = thread.turns.find(turn => turn.id === p.turnId);
      if (turn) this.finish(thread, turn, "interrupted");
      return this.reply(id, {});
    }
    if (method === "turn/start") {
      const turn = { id: `turn-${++this.counter}`, status: "inProgress" };
      thread.turns.push(turn);
      thread.status = { type: "active", activeFlags: [] };
      this.emit({ method: "turn/started", params: { threadId: thread.id, turn } });
      this.reply(id, { turn });
      const input = p.input.map(item => item.text).join("\n");
      this.item(thread, turn, { type: "userMessage", content: p.input }, false);
      if (this.onTurn) return this.onTurn(thread, turn, input);
      const context = JSON.stringify(thread.items);
      this.item(thread, turn, { type: "agentMessage", text: context.includes("改成周日") || input.includes("改成周日") ? "周日。" : "周六。" });
      this.finish(thread, turn);
      return;
    }
    throw new Error(`unsupported fixture method ${method}`);
  }
  item(thread, turn, item, notify = true) {
    item = { id: `item-${++this.counter}`, ...item };
    thread.items.push({ turnId: turn.id, item });
    if (notify) this.emit({ method: "item/completed", params: { threadId: thread.id, turnId: turn.id, item } });
    return item;
  }
  finish(thread, turn, status = "completed") {
    turn.status = status;
    thread.status = { type: "idle" };
    this.emit({ method: "turn/completed", params: { threadId: thread.id, turn } });
  }
}

function harness(t, server = new ProtocolServer(), config) {
  let codex;
  const h = createHarness(t, config, ({ config, b }) => {
    codex = new CodexHandoffAdapter(config, { client: server.client });
    return new Map([["codex", codex], ["b", b]]);
  });
  t.after(() => codex.close());
  return { ...h, codex, server };
}

test("Codex protocol → B → Codex restores the native ID and injects changes before the new question", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  const id = h.state().threads.codex.id;
  await h.send("周六看电影");
  await h.send("/backend b");
  assert.equal(h.b.read(h.state().threads.b.id).events[0].text, "周六看电影");
  await h.send("改成周日");
  const before = h.server.calls.filter(call => call.method === "turn/start").length;
  await h.send("/backend codex");
  assert.equal(h.state().selected, "codex");
  assert.equal(h.state().threads.codex.id, id);
  assert.equal(h.server.calls.filter(call => call.method === "thread/start").length, 1);
  assert.equal(h.server.calls.filter(call => call.method === "turn/start").length, before);
  const injected = h.server.calls.find(call => call.method === "thread/inject_items");
  assert.match(injected.params.items[0].content[0].text, /改成周日/);
  await h.send("最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  await h.send("再确认一下");
  assert.equal(h.server.calls.filter(call => call.method === "thread/inject_items").length, 1);
  assert.equal(h.state().history.filter(event => event.text === "周六。").length, 1);
  assert.equal(h.server.calls.at(-1).method, "thread/items/list");
  const nativePath = path.join(h.codex.directory(id), "native.jsonl");
  assert.ok(fs.readFileSync(nativePath, "utf8").includes("item/completed"));
});

test("completed commands, diffs, quiet MCP diary and missed notifications are handed off once", async t => {
  const h = harness(t);
  h.server.onTurn = (thread, turn) => {
    h.server.item(thread, turn, { type: "commandExecution", command: "test-only", cwd: h.config.workspaceRoot,
      status: "completed", aggregatedOutput: "tests passed", exitCode: 0 });
    h.server.item(thread, turn, { type: "fileChange", status: "completed",
      changes: [{ path: path.join(h.config.workspaceRoot, "example.txt"), kind: { type: "update" }, diff: "-周六\n+周日" }] });
    h.server.item(thread, turn, { type: "mcpToolCall", server: "cyberboss_tools", tool: "diary_append",
      status: "completed", arguments: { text: "今天约了周日" }, result: { content: [{ type: "text", text: "今天约了周日" }] }, error: null }, false);
    h.server.item(thread, turn, { type: "mcpToolCall", server: "cyberboss_tools", tool: "telegram_inner_monologue_send",
      status: "completed", arguments: { text: "想吃爆米花" }, result: { structuredContent: { sent: true, text: "想吃爆米花" } }, error: null });
    h.server.item(thread, turn, { type: "reasoning", content: ["fixture internal text"], summary: [] });
    h.server.finish(thread, turn);
  };
  await h.send("/backend codex");
  const sentBefore = h.sent.length;
  await h.send("记录并改文件");
  assert.equal(h.sent.length, sentBefore);
  assert.equal(h.state().history.filter(event => event.kind === "tool").length, 4);
  await h.send("/backend b");
  const events = h.b.read(h.state().threads.b.id).events;
  assert.match(events.find(event => event.toolName === "fileChange").output.changes[0].diff, /周日/);
  assert.equal(events.find(event => event.toolName === "commandExecution").output.text, "tests passed");
  assert.equal(events.find(event => event.toolName === "cyberboss_tools.diary_append").output.content[0].text, "今天约了周日");
  assert.ok(!JSON.stringify(events).includes("fixture internal text"));
  await h.send("/backend codex");
  assert.equal(h.state().history.filter(event => event.kind === "tool").length, 4);
});

test("native protocol and GPT exchange a quiet diary and a TG thought without replaying side effects", async t => {
  const h = harness(t);
  const calls = [], deliveries = [];
  const thought = "fixture thought from GPT";
  const diary = "private text from native";
  h.app.channels.get("telegram").sendText = async payload => deliveries.push(payload);
  const gpt = new GptBackend({ stateDir: h.config.stateDir, handoffGptApiKey: "fake" }, {
    toolHost: h.app.projectToolHost,
    fetchImpl: async (_, request) => {
      calls.push(JSON.parse(request.body));
      const output = calls.length === 2
        ? [{ type: "function_call", call_id: "thought", name: "cyberboss_telegram_inner_monologue_send",
          arguments: JSON.stringify({ text: thought }) }]
        : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "收到。" }] }];
      return Response.json({ status: "completed", output });
    },
  });
  h.app.backendHandoff.adapters.set("gpt", gpt);
  h.app.backendHandoff.contextSettings = {};
  const send = text => h.send(text, "101");
  await send("/backend gpt");
  await send("周六看电影");
  await send("/backend codex");
  const id = h.state().threads.codex.id;
  h.server.onTurn = (thread, turn) => {
    // Only visible in the paginated history. No assistant text confirms the action.
    h.server.item(thread, turn, { type: "mcpToolCall", server: "cyberboss_tools",
      tool: "cyberboss_diary_append", arguments: { text: diary }, status: "completed",
      result: { content: [{ type: "text", text: "Diary appended to private/path" }] } }, false);
    h.server.item(thread, turn, { type: "mcpToolCall", server: "cyberboss_tools",
      tool: "telegram_inner_monologue_send", status: "completed",
      result: { structuredContent: { sent: true, userId: "private target", text: "private thought" } } });
    h.server.finish(thread, turn);
  };
  await send("改成周日，记录一下");
  await send("/backend gpt");
  await send("最后哪天，发一段新碎碎念吧");
  assert.equal(calls.length, 3);
  const input = JSON.stringify(calls[1].input);
  // The missed notification is harvested after the live one. Keep ledger order.
  assert.deepEqual(input.match(/已写日记|已发送碎碎念/g), ["已发送碎碎念", "已写日记"]);
  assert.match(input, /周六看电影.*改成周日/);
  assert.doesNotMatch(input, /private|tg:101|cyberboss_tools|CYBERBOSS_HANDOFF_CONTEXT/);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].userId, "101");
  await send("/backend codex");
  await send("/backend gpt");
  await send("/backend codex");
  assert.equal(h.state().threads.codex.id, id);
  const imports = h.server.calls.filter(c => c.method === "thread/inject_items");
  assert.equal(imports.length, 2);
  const changes = imports[1].params.items[0].content[0].text;
  assert.ok(changes.includes(thought));
  assert.doesNotMatch(changes, /private|周六看电影/);
  assert.equal(h.state().history.filter(e => e.kind === "tool").length, 3);
  assert.equal(h.server.calls.filter(c => c.method === "turn/start").length, 1);
  assert.equal(deliveries.length, 1);
});

test("approval commands stay with the selected native thread and switching waits", async t => {
  const h = harness(t);
  const requested = Promise.withResolvers();
  let running;
  h.server.onTurn = (thread, turn) => {
    running = { thread, turn };
    h.server.emit({ id: 0, method: "item/commandExecution/requestApproval",
      params: { threadId: thread.id, turnId: turn.id, command: "fixture command" } });
    requested.resolve();
  };
  await h.send("/backend codex");
  const ongoing = h.send("运行命令");
  await requested.promise;
  await new Promise(resolve => setImmediate(resolve));
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /状态：等待审批/);
  await h.send("/backend b");
  assert.match(h.sent.at(-1).text, /稍后再切/);
  await h.send("/yes");
  assert.deepEqual(h.server.responses.at(-1), { id: 0, result: { decision: "accept" } });
  assert.equal(h.defaultInputs.length, 0);
  h.server.finish(running.thread, running.turn);
  await ongoing;
  await h.send("/backend b");
  assert.equal(h.state().selected, "b");
});

test("stop interrupts the original native turn, preserves the question and releases the bridge", async t => {
  const h = harness(t);
  const started = Promise.withResolvers();
  h.server.onTurn = () => started.resolve();
  await h.send("/backend codex");
  const ongoing = h.send("长任务");
  await started.promise;
  await h.send("/stop");
  await ongoing;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.app.backendOperations.size, 0);
  assert.equal(h.state().history[0].text, "长任务");
  assert.ok(h.server.calls.some(call => call.method === "turn/interrupt"));
  await h.send("/backend b");
  assert.equal(h.state().selected, "b");
});

test("failed or interrupted completion is not treated as successful synchronization", async t => {
  const h = harness(t);
  h.server.onTurn = (thread, turn) => h.server.finish(thread, turn, "failed");
  await h.send("/backend codex");
  await h.send("不能丢的问题");
  assert.match(h.sent.at(-1).text, /failed/);
  assert.equal(h.state().history[0].text, "不能丢的问题");
  assert.equal(h.state().threads.codex.syncedThrough, 0);
});

test("lost injection acknowledgement survives restart without blind duplicate injection", async t => {
  const h = harness(t);
  await h.send("/backend b");
  await h.send("改成周日");
  h.server.loseImportAck = true;
  await h.send("/backend codex");
  assert.equal(h.state().selected, "b");
  assert.equal(h.state().threads.codex.syncedThrough, 0);
  h.server.loseImportAck = false;
  const restored = harness(t, h.server, h.config);
  await restored.send("/backend codex");
  assert.equal(restored.state().selected, "b");
  assert.match(restored.sent.at(-1).text, /未能确认/);
  assert.equal(h.server.calls.filter(call => call.method === "thread/inject_items").length, 1);
  await restored.send("/backend codex new");
  assert.equal(restored.state().selected, "codex");
});

test("missing original thread never silently creates a replacement", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  const id = h.state().threads.codex.id;
  h.server.threads.delete(id);
  await h.send("保存这条问题");
  assert.match(h.sent.at(-1).text, /无法恢复/);
  assert.equal(h.state().threads.codex.id, id);
  assert.equal(h.server.calls.filter(call => call.method === "thread/start").length, 1);
  await h.send("/backend codex new");
  assert.notEqual(h.state().threads.codex.id, id);
});

test("RPC abort and disconnect reject pending requests and remove listeners", async () => {
  const server = new ProtocolServer();
  server.client.sendRaw = () => {};
  const controller = new AbortController();
  const pending = server.client.sendRequest("fixture", {}, { signal: controller.signal });
  controller.abort(new Error("cancelled fixture"));
  await assert.rejects(pending, /cancelled fixture/);
  assert.equal(server.client.pending.size, 0);
  const disconnected = server.client.sendRequest("fixture", {});
  server.client.failPending(new Error("disconnected fixture"));
  await assert.rejects(disconnected, /disconnected fixture/);
  assert.equal(server.client.pending.size, 0);
});

test("switching away harvests completed native results missed before a restart", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  await h.send("周六看电影");
  const thread = h.server.threads.get(h.state().threads.codex.id);
  h.server.item(thread, thread.turns[0], { type: "mcpToolCall", server: "fixture", tool: "diary",
    status: "completed", arguments: {}, result: { content: [{ type: "text", text: "断线期间完成的日记" }] }, error: null }, false);
  const restored = harness(t, h.server, h.config);
  await restored.send("/backend b");
  const received = restored.b.read(restored.state().threads.b.id).events;
  assert.equal(received.find(event => event.toolName === "fixture.diary").output.content[0].text, "断线期间完成的日记");
  assert.equal(received.filter(event => event.text === "周六。").length, 1);
});

test("an active native thread prevents switching even if the bridge has no in-memory operation", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  const thread = h.server.threads.get(h.state().threads.codex.id);
  thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
  await h.send("/backend b");
  assert.equal(h.state().selected, "codex");
  assert.match(h.sent.at(-1).text, /原线程仍在运行/);
  assert.equal(h.state().threads.b, undefined);
});

test("unsupported injection is explicit and preserves the old backend and cursor", async t => {
  const h = harness(t);
  await h.send("/backend b");
  await h.send("周六看电影");
  h.server.rejectImport = true;
  await h.send("/backend codex");
  assert.equal(h.state().selected, "b");
  assert.equal(h.state().threads.codex.syncedThrough, 0);
  assert.match(h.sent.at(-1).text, /method unavailable/);
  h.server.rejectImport = false;
  await h.send("/backend codex");
  assert.equal(h.state().selected, "codex");
});

test("registration is opt-in and constructing the app does not start a Codex client", async t => {
  const h = harness(t);
  const disabled = new CyberbossApp({ ...h.config, handoffCodexEnabled: false });
  assert.equal(disabled.backendHandoff, null);
  const enabled = new CyberbossApp({ ...h.config, handoffCodexEnabled: true });
  const adapter = enabled.backendHandoff.adapters.get("codex");
  assert.ok(adapter instanceof CodexHandoffAdapter);
  assert.equal(adapter.client.isReady, false);
  assert.equal(adapter.client.child, null);
  assert.equal(adapter.client.socket, null);
  assert.ok(enabled.backendHandoff.adapters.get("ds") instanceof CodexHandoffAdapter);
  assert.notEqual(adapter.client.env.CODEX_HOME, enabled.backendHandoff.adapters.get("ds").client.env.CODEX_HOME);
  await enabled.closeBackendAdapters();
});

test("OpenAI profile rejects API-key authentication without changing the previous selection or creating a thread", async t => {
  const h = harness(t);
  await h.send("/backend b");
  h.codex.config = { ...h.codex.config, handoffAuthType: "chatgpt" };
  const original = h.server.handle.bind(h.server);
  h.server.handle = message => message.method === "account/read"
    ? h.server.reply(message.id, { account: { type: "apiKey" } }) : original(message);
  await h.send("/backend codex");
  assert.equal(h.state().selected, "b");
  assert.match(h.sent.at(-1).text, /登录 ChatGPT/);
  assert.equal(h.server.calls.filter(call => call.method === "thread/start").length, 0);
  assert.equal(h.server.client.isReady, false);
});

test("two Codex providers with colliding native IDs keep separate histories, receipts and threads after restart", async t => {
  const openai = new ProtocolServer(), ds = new ProtocolServer();
  const make = ({ config }) => new Map([
    ["codex", new CodexHandoffAdapter({ ...config, codexModel: "openai-fixture", codexModelProvider: "openai" }, { client: openai.client, id: "codex" })],
    ["ds", new CodexHandoffAdapter({ ...config, codexModel: "ds-fixture", codexModelProvider: "deepseek" }, { client: ds.client, id: "ds" })],
  ]);
  const h = createHarness(t, undefined, make);
  await h.send("/backend codex");
  const aId = h.state().threads.codex.id;
  await h.send("周六看电影");
  await h.send("/backend ds");
  const bId = h.state().threads.ds.id;
  assert.equal(aId, bId, "fixture intentionally uses same ID in two independent servers");
  assert.match(ds.calls.find(call => call.method === "thread/inject_items").params.items[0].content[0].text, /周六看电影/);
  await h.send("改成周日");
  await h.send("/backend codex");
  await h.send("最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.state().history.filter(event => event.role === "assistant").length, 3);
  assert.equal(h.state().threads.codex.id, aId);
  assert.equal(h.state().threads.ds.id, bId);
  for (const [server, provider] of [[openai, "openai"], [ds, "deepseek"]]) {
    assert.ok(server.calls.filter(call => ["thread/start", "turn/start"].includes(call.method)).every(call => call.params.modelProvider === provider));
  }
  const imports = openai.calls.filter(call => call.method === "thread/inject_items").length;
  await h.app.closeBackendAdapters();
  const restored = createHarness(t, h.config, make);
  await restored.send("再确认一次");
  assert.equal(restored.sent.at(-1).text, "周日。");
  assert.equal(restored.state().threads.codex.id, aId);
  assert.equal(openai.calls.filter(call => call.method === "thread/inject_items").length, imports);
  await restored.send("/backend ds");
  await restored.send("最后定在哪天");
  assert.equal(restored.sent.at(-1).text, "周日。");
  await restored.app.closeBackendAdapters();
});

test("Codex → threadless API → restart → Codex imports only the missed exchange once", async t => {
  const server = new ProtocolServer(), calls = [];
  const make = ({ config }) => {
    config.backendContext = JSON.stringify({ api: { initialMessages: 2, rollAt: 6, batchSize: 4 } });
    return new Map([
      ["codex", new CodexHandoffAdapter(config, { client: server.client })],
      ["api", { contextMode: "local", model: "fixture",
        async sendTurn({ threadId, context, input, onEvent }) {
          calls.push({ threadId, context, input });
          onEvent({ kind: "message", role: "assistant", text: "已改为周日。" });
        } }],
    ]);
  };
  const h = createHarness(t, undefined, make);
  await h.send("/backend codex");
  await h.send("早期闲聊");
  await h.send("周六看电影");
  const id = h.state().threads.codex.id;
  await h.send("/backend api");
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /模型：fixture/);
  assert.equal(calls.length, 0);
  await h.send("改成周日");
  assert.equal(calls[0].threadId, undefined);
  assert.deepEqual(calls[0].context.messages.map(e => e.text), ["周六看电影", "周六。"]);
  assert.deepEqual(calls[0].input.map(e => e.text), ["改成周日"]);
  assert.equal(h.state().threads.api, undefined);
  await h.app.closeBackendAdapters();
  const restored = createHarness(t, h.config, make);
  await restored.send("再确认一下");
  assert.deepEqual(calls[1].context.messages.map(e => e.seq), [3, 4, 5, 6]);
  await restored.send("/backend codex");
  await restored.send("最后定哪天");
  assert.equal(restored.sent.at(-1).text, "周日。");
  assert.equal(restored.state().threads.codex.id, id);
  assert.equal(restored.state().history[0].text, "早期闲聊");
  const injections = server.calls.filter(c => c.method === "thread/inject_items");
  assert.equal(injections.length, 1);
  const imported = JSON.parse(injections[0].params.items[0].content[0].text.split("\n").at(-1));
  assert.deepEqual(imported.map(e => e.seq), [5, 6, 7, 8]);
  await restored.app.closeBackendAdapters();
});

test("new transport explicitly resumes an idle snapshot before first turn; reconnect unload race regression", async t => {
  const server = new ProtocolServer();
  const h = harness(t, server);
  await h.send("/backend codex");
  await h.send("周六看电影");
  const id = h.state().threads.codex.id;
  await h.codex.close();
  let claimed = false;
  const original = server.handle.bind(server);
  server.handle = message => {
    if (message.method === "thread/resume") claimed = true;
    if (message.method === "turn/start" && !claimed) throw new Error("stale idle snapshot: old connection unloaded thread");
    original(message);
  };
  const restored = harness(t, server, h.config);
  await restored.send("最后定在哪天");
  assert.equal(restored.sent.at(-1).text, "周六。");
  assert.ok(claimed);
  assert.equal(restored.state().threads.codex.id, id);
  assert.equal(server.calls.filter(call => call.method === "thread/start").length, 1);
});

test("real Codex adapter protocol shares native threads across channels and refreshes tool destination per turn", async t => {
  const openai = new ProtocolServer(), ds = new ProtocolServer();
  const h = createHarness(t, undefined, ({ config }) => new Map([
    ["codex", new CodexHandoffAdapter({ ...config, handoffProjectTools: true, codexModelProvider: "openai" }, { id: "codex", client: openai.client })],
    ["ds", new CodexHandoffAdapter({ ...config, handoffProjectTools: true, codexModelProvider: "deepseek" }, { id: "ds", client: ds.client })],
  ]));
  const sent = [];
  const channels = new Map(["weixin", "telegram", "qq"].map(id => [id, { ...h.channel,
    async sendText(payload) { sent.push({ channelId: id, ...payload }); },
  }]));
  h.app.resolveChannelById = id => channels.get(id);
  let messageId = 0;
  async function send(channelId, text) {
    await h.app.handleIncomingMessageFromChannel(channelId, channels.get(channelId), {
      ...h.identity, provider: channelId, channelId, chatId: `${channelId}-chat`,
      text, messageId: String(++messageId), attachments: [], contextToken: `${channelId}-context`,
    });
    await Promise.all([...h.app.backendOperations.values()].map(operation => operation.promise));
  }
  await send("weixin", "/backend codex");
  await send("weixin", "周六看电影");
  const originalId = h.state().threads.codex.id;
  await send("telegram", "/backend ds");
  await send("qq", "改成周日");
  await send("telegram", "最后定在哪天");
  assert.equal(sent.at(-1).text, "周日。");
  assert.equal(sent.at(-1).channelId, "telegram");
  const scopeId = h.app.backendHandoff.scopeId(h.app.backendHandoff.storeFor(h.bindingKey, h.config.workspaceRoot));
  const adapter = h.app.backendHandoff.adapters.get("ds");
  const contextFile = adapter.toolParams(scopeId, h.config.workspaceRoot).config["mcp_servers.cyberboss_tools"].env.CYBERBOSS_PROJECT_TOOL_CONTEXT_FILE;
  const context = Object.values(JSON.parse(fs.readFileSync(contextFile, "utf8")).contextsByWorkspaceRoot)[0];
  assert.equal(context.channelId, "telegram");
  assert.equal(context.contextToken, "telegram-context");
  assert.equal(context.threadId, h.state().threads.ds.id);
  await send("qq", "/backend codex");
  await send("weixin", "最后定在哪天");
  assert.equal(sent.at(-1).text, "周日。");
  assert.equal(sent.at(-1).channelId, "weixin");
  assert.equal(h.state().threads.codex.id, originalId);
  assert.equal(openai.calls.filter(c => c.method === "thread/start").length, 1);
  assert.equal(ds.calls.filter(c => c.method === "thread/start").length, 1);
  await h.app.closeBackendAdapters();
});

test("system wake follows selected backend after restart, honors silent, and waits while busy", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  await h.send("周六看电影");
  await h.send("/backend b");
  const restored = harness(t, h.server, h.config);
  restored.app.systemMessageDispatcher = new SystemMessageDispatcher({ config: h.config,
    queueStore: restored.app.systemMessageQueue, accountId: h.identity.accountId });
  restored.b.reply = async (_, emit) => emit({ kind: "message", role: "assistant", text: '{"action":"send_message","message":"提醒：周六看电影。"}' });
  const message = { id: "wake-fixture", senderId: h.identity.senderId, text: "check fixture", workspaceRoot: h.config.workspaceRoot };
  const before = restored.sent.length;
  assert.equal(await restored.app.dispatchSystemMessage(message), true);
  await Promise.all([...restored.app.backendOperations.values()].map(operation => operation.promise));
  assert.equal(restored.sent.at(-1).text, "提醒：周六看电影。");
  assert.equal(restored.defaultInputs.length, 0);
  assert.equal(restored.state().history.find(event => event.messageId === "wake-fixture").role, "system");
  restored.b.reply = async (_, emit) => emit({ kind: "message", role: "assistant", text: '{"action":"silent"}' });
  await restored.app.dispatchSystemMessage({ ...message, id: "silent-fixture" });
  await Promise.all([...restored.app.backendOperations.values()].map(operation => operation.promise));
  assert.equal(restored.sent.length, before + 1);
  const gate = Promise.withResolvers();
  restored.b.reply = async () => gate.promise;
  await restored.receive("正在处理");
  assert.equal(await restored.app.dispatchSystemMessage({ ...message, id: "busy-wake" }), false);
  gate.resolve();
  await Promise.all([...restored.app.backendOperations.values()].map(operation => operation.promise));
});

test("first selection can adopt existing default Codex thread including its original user messages", async t => {
  const h = harness(t);
  const id = await h.codex.openThread({ workspaceRoot: h.config.workspaceRoot });
  const thread = h.server.threads.get(id);
  thread.turns.push({ id: "prior-turn", status: "completed" });
  h.server.item(thread, thread.turns[0], { type: "userMessage", content: [{ type: "text", text: "周六看电影" }] }, false);
  h.server.item(thread, thread.turns[0], { type: "agentMessage", text: "好，周六。" }, false);
  h.config.handoffCodexEnabled = true;
  h.app.runtimeAdapter.getSessionStore().setThreadIdForWorkspace(h.bindingKey, h.config.workspaceRoot, id);
  await h.send("/backend b");
  assert.equal(h.state().threads.codex.id, id);
  assert.equal(h.state().history[0].text, "周六看电影");
  assert.equal(h.b.read(h.state().threads.b.id).events[0].text, "周六看电影");
  await h.send("改成周日");
  await h.send("/backend codex");
  await h.send("最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.state().threads.codex.id, id);
});

test("MCP denial is delivered to the original request without approving other tools", async t => {
  const h = harness(t);
  const requested = Promise.withResolvers();
  h.server.onTurn = (thread, turn) => {
    h.server.onResponse = () => h.server.finish(thread, turn);
    h.server.emit({ id: "mcp-approval", method: "mcpServer/elicitation/request", params: {
      threadId: thread.id, turnId: turn.id, message: "fixture tool approval",
      _meta: { codex_approval_kind: "mcp_tool_call" },
    } });
    requested.resolve();
  };
  await h.send("/backend codex");
  const ongoing = h.send("工具测试");
  await requested.promise;
  await new Promise(resolve => setImmediate(resolve));
  await h.send("/no");
  await ongoing;
  assert.deepEqual(h.server.responses, [{ id: "mcp-approval", result: { action: "cancel" } }]);
  assert.equal(h.codex.approvals.size, 0);
  assert.equal(h.server.client.messageListeners.size, 0);
});

test("unsupported interactive requests stop with an explicit error instead of hanging", async t => {
  const h = harness(t);
  h.server.onTurn = (thread, turn) => {
    h.server.emit({ id: "question", method: "item/tool/requestUserInput", params: { threadId: thread.id, turnId: turn.id } });
  };
  await h.send("/backend codex");
  await h.send("需要额外交互");
  assert.match(h.sent.at(-1).text, /暂不支持 Codex 交互/);
  assert.equal(h.server.responses[0].error.code, -32601);
  assert.ok(h.server.calls.some(call => call.method === "turn/interrupt"));
  assert.equal(h.app.backendOperations.size, 0);
});

test("recovered native reply precedes the next incoming question in the common history", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  await h.send("周六看电影");
  const thread = h.server.threads.get(h.state().threads.codex.id);
  h.server.item(thread, thread.turns[0], { type: "agentMessage", text: "补充：已经记录电影安排。" }, false);
  await h.send("下一条问题");
  const events = h.state().history;
  assert.ok(events.findIndex(event => event.text === "补充：已经记录电影安排。") <
    events.findIndex(event => event.text === "下一条问题"));
});

test("legacy history supports an unmaterialized new thread, recovery and handoff without duplicates", async t => {
  const server = new ProtocolServer();
  server.legacyOnly = true;
  const h = harness(t, server);
  await h.send("/backend codex");
  const id = h.state().threads.codex.id;
  assert.equal(server.calls.find(call => call.method === "thread/start").params.historyMode, "legacy");
  await h.send("周六看电影");
  assert.equal(h.sent.at(-1).text, "周六。");
  assert.equal(server.calls.filter(call => call.method === "thread/resume").length, 0);
  const thread = server.threads.get(id);
  server.item(thread, thread.turns[0], { type: "commandExecution", command: "fixture", status: "completed",
    aggregatedOutput: "missed result", exitCode: 0 }, false);
  thread.status = { type: "notLoaded" };
  const restored = harness(t, server, h.config);
  await restored.send("/backend b");
  assert.ok(server.calls.some(call => call.method === "thread/resume"));
  assert.equal(restored.b.read(restored.state().threads.b.id).events.find(event => event.toolName === "commandExecution").output.text, "missed result");
  await restored.send("改成周日");
  await restored.send("/backend codex");
  await restored.send("最后定在哪天");
  assert.equal(restored.sent.at(-1).text, "周日。");
  await restored.send("再确认一下");
  assert.equal(restored.state().threads.codex.id, id);
  assert.equal(restored.state().history.filter(event => event.output?.text === "missed result").length, 1);
  assert.equal(server.calls.filter(call => call.method === "thread/inject_items").length, 1);
});

test("history errors other than unsupported pagination preserve the selection and show the error", async t => {
  const h = harness(t);
  await h.send("/backend b");
  h.server.historyError = "fixture history read failure";
  await h.send("/backend codex");
  assert.equal(h.state().selected, "b");
  assert.match(h.sent.at(-1).text, /fixture history read failure/);
  assert.ok(!h.server.calls.some(call => call.method === "thread/read" && call.params.includeTurns));
});

test("stop finds an active turn through full history when pagination is unavailable", async t => {
  const server = new ProtocolServer();
  server.legacyOnly = true;
  const h = harness(t, server);
  const started = Promise.withResolvers();
  server.onTurn = () => started.resolve();
  await h.send("/backend codex");
  const ongoing = h.send("长任务");
  await started.promise;
  await h.send("/stop");
  await ongoing;
  assert.ok(server.calls.some(call => call.method === "turn/interrupt"));
  assert.equal(h.app.backendOperations.size, 0);
});

test("approval notice includes the operation from item/started when the request only has a reason", async t => {
  const h = harness(t);
  const requested = Promise.withResolvers();
  h.server.onTurn = (thread, turn) => {
    h.server.emit({ method: "item/started", params: { threadId: thread.id, turnId: turn.id,
      item: { type: "commandExecution", id: "approval-item", command: "node fixture.js" } } });
    h.server.onResponse = () => h.server.finish(thread, turn);
    h.server.emit({ id: "retry", method: "item/fileChange/requestApproval", params: {
      threadId: thread.id, turnId: turn.id, itemId: "approval-item", reason: "retry without sandbox?",
    } });
    requested.resolve();
  };
  await h.send("/backend codex");
  const ongoing = h.send("工具测试");
  await requested.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.sent.at(-1).text, /node fixture.js/);
  assert.match(h.sent.at(-1).text, /retry without sandbox/);
  await h.send("/no");
  await ongoing;
});

test("legacy reconstructed message IDs deduplicate live replies while retaining genuine repetitions", async t => {
  const server = new ProtocolServer();
  server.legacyOnly = true;
  const h = harness(t, server);
  server.onTurn = (thread, turn) => {
    server.item(thread, turn, { type: "agentMessage", text: "确认。", phase: "commentary" });
    server.item(thread, turn, { type: "agentMessage", text: "确认。", phase: "commentary" });
    server.item(thread, turn, { type: "agentMessage", text: "确认。", phase: "final_answer" });
    server.finish(thread, turn);
  };
  await h.send("/backend codex");
  await h.send("请确认");
  assert.equal(h.state().history.filter(event => event.role === "assistant").length, 3);
  const restored = harness(t, server, h.config);
  await restored.send("/backend b");
  assert.equal(restored.state().history.filter(event => event.role === "assistant").length, 3);
  assert.equal(restored.b.read(restored.state().threads.b.id).events.filter(event => event.role === "assistant").length, 3);
});
