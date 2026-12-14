const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createHarness } = require("./helpers/backend-handoff-harness");
const { createInboundFilter: weixinFilter } = require("../src/adapters/channel/weixin/message-utils");
const { createInboundFilter: telegramFilter } = require("../src/adapters/channel/telegram/message-utils");
const { createQqInboundFilter } = require("../src/adapters/channel/qq/message-utils");
const { SystemMessageDispatcher } = require("../src/core/system-message-dispatcher");
const { ChannelDeliveryTargetResolver } = require("../src/services/channel-delivery-target-resolver");

// Real channel normalization + identity mapping + app routing + durable ledger.
// Model and outbound network calls are fixtures; no accounts or bots are opened.
function multichannel(t, existingConfig, extraAdapters = []) {
  const h = createHarness(t, existingConfig, ({ a, b }) => new Map([["codex", a], ["ds", b], ...extraAdapters]));
  const sent = [], turns = [];
  const ids = { weixin: h.identity.senderId, telegram: "101", qq: "202" };
  for (const channel of ["telegram", "qq"]) h.app.identityMapStore.link({ channel, externalId: ids[channel],
    canonicalSenderId: h.identity.senderId, canonicalAccountId: h.identity.accountId });
  const filters = { weixin: weixinFilter(), telegram: telegramFilter(), qq: createQqInboundFilter() };
  const channels = new Map(Object.keys(ids).map(id => [id, {
    describe: () => ({ id }),
    getKnownContextTokens: () => ({ [h.identity.senderId]: "wx-token" }),
    normalizeIncomingMessage: raw => id === "weixin"
      ? filters[id].normalize(raw, h.config, h.identity.accountId)
      : filters[id].normalize(raw, h.config, { accountId: `transport-${id}`, selfId: "303" }, h.app.identityMapStore),
    async sendTyping() {},
    async sendText(payload) { sent.push({ channelId: id, ...payload }); },
  }]));
  h.app.channels = channels;
  h.app.channelAdapter = channels.get("weixin");
  h.app.resolveChannelById = id => channels.get(id);
  h.app.resolveChannelForSender = senderId => channels.get(h.app.lastActiveChannelStore.resolve(senderId)?.channelId || "weixin");
  const resolver = new ChannelDeliveryTargetResolver({ config: h.config, channels,
    identityMapStore: h.app.identityMapStore, sessionStore: h.app.runtimeAdapter.getSessionStore() });
  for (const [id, adapter] of [["codex", h.a], ["ds", h.b]]) {
    adapter.reply = async (events, emit) => emit({ kind: "message", role: "assistant",
      text: events.some(e => e.role === "user" && e.text === "改成周日") ? "周日。" : "周六。" });
    const sendTurn = adapter.sendTurn.bind(adapter);
    adapter.sendTurn = async options => {
      turns.push({ backendId: id, ...options, delivery: resolver.resolve({ context: options.toolContext }) });
      await sendTurn(options);
    };
  }
  let serial = 0;
  const raw = (channelId, text, externalId = ids[channelId]) => {
    serial++;
    if (channelId === "weixin") return { message_type: 1, from_user_id: externalId, message_id: String(serial),
      context_token: "wx-token", item_list: [{ type: 1, text_item: { text } }] };
    if (channelId === "telegram") return { update_id: serial, message: { message_id: serial,
      from: { id: Number(externalId) }, chat: { id: Number(externalId), type: "private" }, text } };
    return { post_type: "message", message_type: "private", self_id: 303, user_id: Number(externalId),
      message_id: serial, message: [{ type: "text", data: { text } }] };
  };
  const receive = (channelId, text, externalId) => h.app.handleIncomingMessageFromChannel(channelId, channels.get(channelId), raw(channelId, text, externalId));
  const drain = () => Promise.all([...h.app.backendOperations.values()].map(operation => operation.promise));
  const send = async (...args) => { await receive(...args); await drain(); };
  const wake = id => h.app.dispatchSystemMessage({ id, senderId: h.identity.senderId, text: "fixture wake", workspaceRoot: h.config.workspaceRoot });
  h.app.systemMessageDispatcher = new SystemMessageDispatcher({ config: h.config, accountId: h.identity.accountId, queueStore: h.app.systemMessageQueue });
  return { ...h, sent, turns, channels, receive, send, drain, wake };
}

test("Weixin → TG → QQ share selection, native bindings and ledger; replies stay at source after restart", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex");
  await h.send("weixin", "周六看电影");
  const original = h.state().threads.codex.id;
  await h.send("telegram", "/backend");
  assert.match(h.sent.at(-1).text, /当前后端：codex/);
  await h.send("telegram", "/backend ds");
  await h.send("telegram", "改成周日");
  await h.send("qq", "最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.sent.at(-1).channelId, "qq");
  assert.equal(h.sent.at(-1).contextToken, "qq:202");
  assert.equal(h.turns.at(-1).backendId, "ds");
  await h.send("qq", "/backend codex");
  await h.send("weixin", "再确认一下");
  assert.equal(h.state().threads.codex.id, original);
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.sent.at(-1).channelId, "weixin");
  assert.deepEqual(h.a.opens, [original]);
  assert.equal(h.a.imports.length, 1);
  assert.deepEqual(h.state().history.filter(e => e.role === "user").map(e => e.channelId), ["weixin", "telegram", "qq", "weixin"]);
  const restored = multichannel(t, h.config);
  await restored.send("qq", "/backend");
  assert.match(restored.sent.at(-1).text, /当前后端：codex/);
  await restored.send("telegram", "重启后还记得吗");
  assert.equal(restored.sent.at(-1).text, "周日。");
  assert.equal(restored.sent.at(-1).contextToken, "tg:101");
  assert.equal(restored.state().threads.codex.id, original);
  assert.equal(restored.a.imports.length, 0);
});

test("one shared FIFO serializes channels and keeps each reply and MCP context with its own source", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  h.a.reply = async (events, emit) => {
    const text = events.at(-1).text;
    if (text === "WX first") { started.resolve(); await release.promise; }
    emit({ kind: "message", role: "assistant", text: `reply:${text}` });
  };
  await h.receive("weixin", "WX first");
  await started.promise;
  await h.receive("telegram", "TG second");
  await h.receive("qq", "QQ third");
  await h.receive("telegram", "/backend ds");
  assert.match(h.sent.at(-1).text, /稍后再切/);
  assert.equal(h.turns.length, 1);
  release.resolve();
  await h.drain();
  assert.deepEqual(h.sent.filter(e => e.text.startsWith("reply:")).map(e => [e.channelId, e.text]),
    [["weixin", "reply:WX first"], ["telegram", "reply:TG second"], ["qq", "reply:QQ third"]]);
  assert.deepEqual(h.turns.map(turn => turn.input.map(e => e.text)), [["WX first"], ["TG second"], ["QQ third"]]);
  assert.deepEqual(h.turns.map(turn => [turn.toolContext.channelId, turn.delivery.userId]),
    [["weixin", h.identity.senderId], ["telegram", "101"], ["qq", "202"]]);
  assert.equal(new Set(h.turns.map(turn => turn.scopeId)).size, 1);
  assert.equal(h.state().inbox.length, 0);
});

test("each queued channel gets its own timeout, with a single shared busy gate", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex");
  h.config.backendOperationTimeoutMs = 1000;
  const started = Promise.withResolvers();
  h.a.reply = async (events, emit) => {
    started.resolve();
    await new Promise(resolve => setTimeout(resolve, 600));
    emit({ kind: "message", role: "assistant", text: events.at(-1).text });
  };
  await h.receive("weixin", "first");
  await started.promise;
  await h.receive("qq", "second");
  await h.receive("telegram", "/backend");
  assert.match(h.sent.at(-1).text, /状态：回复中\n待处理消息：1 条/);
  await h.drain();
  assert.deepEqual(h.sent.slice(-2).map(e => [e.channelId, e.text]), [["weixin", "first"], ["qq", "second"]]);
  assert.equal(h.app.backendOperations.size, 0);
});

test("approval raised by a queued TG turn stays in TG; linked QQ can approve the same active thread", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex");
  const first = Promise.withResolvers(), release = Promise.withResolvers(), approval = Promise.withResolvers(), accepted = Promise.withResolvers();
  const original = h.a.sendTurn.bind(h.a);
  h.a.sendTurn = async options => {
    if (options.input[0].text === "hold") { first.resolve(); await release.promise; }
    if (options.input[0].text === "approval") {
      await options.onNotice("fixture approval needed"); approval.resolve(); await accepted.promise;
    }
    return original(options);
  };
  let approved;
  h.a.respondApproval = async details => { approved = details; accepted.resolve(); };
  await h.receive("weixin", "hold"); await first.promise;
  await h.receive("telegram", "approval"); release.resolve(); await approval.promise;
  assert.equal(h.sent.at(-1).channelId, "telegram");
  assert.equal(h.sent.at(-1).contextToken, "tg:101");
  await h.receive("qq", "/backend ds");
  assert.match(h.sent.at(-1).text, /稍后再切/);
  await h.receive("qq", "/yes"); await h.drain();
  assert.deepEqual(approved, { threadId: h.state().threads.codex.id, command: "yes" });
  assert.equal(h.sent.at(-1).channelId, "telegram");
});

test("queued failure and timeout notices target the failing turn, not the original queue drainer", async t => {
  for (const failWithTimeout of [false, true]) {
    const h = multichannel(t);
    if (failWithTimeout) h.config.backendOperationTimeoutMs = 100;
    await h.send("weixin", "/backend codex");
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const original = h.a.sendTurn.bind(h.a);
    h.a.sendTurn = async options => {
      if (options.input[0].text === "first") { entered.resolve(); await release.promise; return original(options); }
      if (!failWithTimeout) throw new Error("fixture TG failure");
      await new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    };
    await h.receive("weixin", "first"); await entered.promise;
    await h.receive("telegram", "fail here");
    await h.receive("qq", "keep pending"); release.resolve(); await h.drain();
    assert.equal(h.sent.at(-1).channelId, "telegram");
    assert.match(h.sent.at(-1).text, failWithTimeout ? /超时/ : /fixture TG failure/);
    assert.equal(h.state().inbox[0].replyTarget.channelId, "qq");
    h.a.sendTurn = original;
    await h.send("weixin", "retry drain");
    assert.deepEqual(h.sent.slice(-2).map(e => e.channelId), ["qq", "weixin"]);
  }
});

test("on failure the chosen local backend drains queued messages at source and handles later system wakes", async t => {
  const calls = [];
  const api = { contextMode: "local", async sendTurn({ input, context, toolContext, onEvent }) {
    calls.push({ input, context, toolContext });
    const text = input[0].role === "system" ? '{"action":"send_message","message":"wake"}' : input[0].text;
    onEvent({ kind: "message", role: "assistant", text });
  } };
  const h = multichannel(t, undefined, [["api", api]]);
  await h.send("weixin", "/backend codex");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  h.a.reply = async () => { started.resolve(); await release.promise; throw new Error("simulated failure"); };
  await h.receive("weixin", "failed");
  await started.promise;
  await h.receive("qq", "pending");
  release.resolve();
  await h.drain();
  await h.send("telegram", "/backend api");
  assert.match(h.sent.at(-1).text, /1 条待处理消息.*由 api/);
  assert.equal(calls.length, 0);
  await h.send("weixin", "continue");
  assert.deepEqual(h.sent.slice(-2).map(e => [e.channelId, e.text]), [["qq", "pending"], ["weixin", "continue"]]);
  assert.deepEqual(calls.map(c => c.toolContext.channelId), ["qq", "weixin"]);
  assert.deepEqual(calls[0].context.messages, []);
  assert.equal(await h.wake("api-wake"), true);
  await h.drain();
  assert.equal(calls[2].input[0].role, "system");
  assert.equal(h.sent.at(-1).channelId, "weixin");
  assert.equal(h.sent.at(-1).text, "wake");
  assert.deepEqual(h.state().inbox, []);
});

test("switching and its failure apply to all linked channels without changing their shared selection", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex"); await h.send("weixin", "周六看电影");
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  h.b.importHistory = async () => { started.resolve(); await release.promise; throw new Error("fixture import failure"); };
  await h.receive("telegram", "/backend ds"); await started.promise;
  const count = h.state().history.length;
  await h.receive("qq", "ignore while switching");
  assert.equal(h.sent.at(-1).text, "切换中"); assert.equal(h.sent.at(-1).channelId, "qq");
  await h.receive("weixin", "/backend codex");
  assert.equal(h.sent.at(-1).text, "切换中");
  release.resolve(); await h.drain();
  assert.equal(h.sent.at(-1).channelId, "telegram");
  assert.match(h.sent.at(-1).text, /保留原后端/);
  assert.equal(h.state().history.length, count);
  for (const id of ["weixin", "telegram", "qq"]) {
    await h.send(id, "/backend"); assert.match(h.sent.at(-1).text, /当前后端：codex/);
  }
});

test("system wakes use shared backend and latest channel, and wait for an active cross-channel turn", async t => {
  const h = multichannel(t);
  await h.send("telegram", "/backend ds"); await h.send("qq", "改成周日");
  const restored = multichannel(t, h.config);
  restored.b.reply = async (_, emit) => emit({ kind: "message", role: "assistant", text: '{"action":"send_message","message":"周日提醒"}' });
  assert.equal(await restored.wake("wake-on-qq"), true); await restored.drain();
  assert.equal(restored.sent.at(-1).channelId, "qq");
  assert.equal(restored.sent.at(-1).text, "周日提醒");
  assert.equal(restored.turns.at(-1).backendId, "ds");
  assert.equal(restored.defaultInputs.length, 0);
  await restored.send("weixin", "/backend");
  assert.equal(await restored.wake("wake-after-status-command"), true); await restored.drain();
  assert.equal(restored.sent.at(-1).channelId, "weixin");
  assert.equal(restored.turns.at(-1).backendId, "ds");
  const release = Promise.withResolvers();
  restored.b.reply = async () => release.promise;
  await restored.receive("weixin", "hold active");
  assert.equal(await restored.wake("busy-wake"), false);
  release.resolve(); await restored.drain();
});

test("identity and workspace isolation remain; unlinked accounts cannot control the shared backend", async t => {
  const h = multichannel(t);
  await h.send("telegram", "/backend ds");
  await h.send("telegram", "/backend codex", "999");
  assert.match(h.sent.at(-1).text, /没有绑定身份/);
  assert.equal(h.state().selected, "ds");
  h.app.identityMapStore.link({ channel: "qq", externalId: "404", canonicalSenderId: "other", canonicalAccountId: h.identity.accountId });
  await h.send("qq", "/backend codex", "404");
  assert.equal(h.state().selected, "ds");
  const sessions = h.app.runtimeAdapter.getSessionStore();
  const otherBinding = sessions.buildBindingKey({ ...h.identity, senderId: "other" });
  assert.equal(h.app.backendHandoff.selected(otherBinding, h.config.workspaceRoot), "codex");
  const otherWorkspace = path.join(h.config.stateDir, "other-workspace");
  fs.mkdirSync(otherWorkspace);
  sessions.updateBinding(h.bindingKey, { activeWorkspaceRoot: otherWorkspace });
  await h.send("weixin", "/backend codex");
  assert.equal(h.app.backendHandoff.selected(h.bindingKey, otherWorkspace), "codex");
  assert.equal(h.state().selected, "ds");
});

test("one legacy channel ledger is copied intact with native bindings/cursors and pending destination; source is preserved", async t => {
  const h = multichannel(t);
  const handoff = h.app.backendHandoff;
  const oldKey = JSON.stringify([h.bindingKey, "telegram", "101"]);
  const oldStore = handoff.storeFor(oldKey, h.config.workspaceRoot);
  const id = await h.a.openThread();
  const state = { selected: "codex", threads: { codex: { id, syncedThrough: 1 } }, history: [{ seq: 1, text: "old", role: "user" }],
    inbox: [{ role: "user", provider: "telegram", channelId: "telegram", text: "pending", replyTarget: { userId: h.identity.senderId, contextToken: "tg:101" } }] };
  oldStore.write([state]); const bytes = fs.readFileSync(oldStore.filePath, "utf8");
  await h.send("qq", "/backend");
  assert.match(h.sent.at(-1).text, /当前后端：codex/);
  assert.deepEqual(h.state().threads, state.threads);
  assert.deepEqual(h.state().history, state.history);
  assert.equal(h.state().inbox[0].replyTarget.channelId, "telegram");
  assert.equal(fs.readFileSync(oldStore.filePath, "utf8"), bytes);
  await h.send("weixin", "/backend");
  assert.equal(h.state().legacySources.length, 1);
  await h.send("weixin", "new message");
  assert.deepEqual(h.turns.map(turn => [turn.toolContext.channelId, turn.delivery.userId]),
    [["telegram", "101"], ["weixin", h.identity.senderId]]);
  assert.deepEqual(h.sent.slice(-2).map(e => e.channelId), ["telegram", "weixin"]);
});

test("conflicting old per-channel ledgers are preserved and reported, never silently discarded or merged", async t => {
  const h = multichannel(t), handoff = h.app.backendHandoff;
  const sources = ["telegram", "qq"].map(channel => {
    const key = JSON.stringify([h.bindingKey, channel, channel === "telegram" ? "101" : "202"]);
    const store = handoff.storeFor(key, h.config.workspaceRoot);
    store.write([{ selected: channel === "telegram" ? "codex" : "ds", threads: {}, history: [{ seq: 1, text: channel }] }]);
    return [store.filePath, fs.readFileSync(store.filePath, "utf8")];
  });
  await h.send("weixin", "/backend ds");
  assert.match(h.sent.at(-1).text, /多份旧版分渠道/);
  assert.equal(fs.existsSync(handoff.storeFor(h.bindingKey, h.config.workspaceRoot).filePath), false);
  for (const [file, bytes] of sources) assert.equal(fs.readFileSync(file, "utf8"), bytes);
});

test("QQ stop cancels a Weixin turn in the common scope and preserves the original input", async t => {
  const h = multichannel(t);
  await h.send("weixin", "/backend codex");
  const started = Promise.withResolvers();
  let interrupted = false;
  h.a.sendTurn = async ({ signal }) => {
    started.resolve();
    await new Promise((_, reject) => signal.addEventListener("abort", () => { interrupted = true; reject(signal.reason); }, { once: true }));
  };
  await h.receive("weixin", "long task"); await started.promise;
  await h.receive("qq", "/stop"); await h.drain();
  assert.equal(interrupted, true);
  assert.ok(h.sent.some(e => e.channelId === "qq" && /已请求停止/.test(e.text)));
  assert.ok(h.sent.some(e => e.channelId === "weixin" && /本轮处理失败/.test(e.text)));
  assert.equal(h.state().history[0].text, "long task");
  assert.equal(h.app.backendOperations.size, 0);
});
