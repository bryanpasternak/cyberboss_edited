const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHarness, movieDiary, monologue } = require("./helpers/backend-handoff-harness");
const { buildOpeningTurnText } = require("../src/adapters/runtime/shared-instructions");
const { exportDraft } = require("../scripts/gpt-persona-draft");
const { createBackendAdapters } = require("../src/adapters/backend");
const { GptBackend } = require("../src/adapters/backend/gpt");
const { measure } = require("../src/adapters/backend/gpt-responses");
const { conversationRows } = require("../src/adapters/backend/gpt-context");
const { SystemMessageDispatcher } = require("../src/core/system-message-dispatcher");
const { CyberbossApp } = require("../src/core/app");

const DIARY = "cyberboss_diary_append", THOUGHT = "cyberboss_telegram_inner_monologue_send";
const message = text => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const call = (name, text, id = "one") => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify({ text }) });
const usage = { input_tokens: 2000, output_tokens: 50, input_tokens_details: {
  cached_tokens: 1200, cache_write_tokens: 300, cache_write_tokens_details: { ttl_30m_tokens: 100, ttl_12h_tokens: 200 },
} };

function harness(t, options = {}, existing) {
  const calls = [], replies = [], deliveries = [];
  const fetchImpl = async (url, request) => {
    const body = JSON.parse(request.body);
    calls.push({ url, request, body });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    if (typeof reply === "function") return reply(request);
    return Response.json({ status: "completed", usage, output: reply || [message("收到。")] });
  };
  let gpt;
  const h = createHarness(t, existing, ({ config, a, b }) => {
    Object.assign(config, { handoffGptEnabled: true, handoffGptApiKey: "fake-gpt",
      handoffGptPersonaEnabled: false,
      handoffGptKeyFile: path.join(config.stateDir, "none.dpapi"),
      backendContext: { gpt: options } });
    gpt = new GptBackend(config, { fetchImpl });
    return new Map([["codex", a], ["ds", b], ["gpt", gpt]]);
  });
  gpt.toolHost = h.app.projectToolHost;
  h.app.channels.get("telegram").sendText = async payload => deliveries.push(payload);
  const send = (text, chatId = "101") => h.send(text, chatId);
  const drain = () => Promise.all([...h.app.backendOperations.values()].map(o => o.promise));
  const wake = async id => {
    h.app.systemMessageDispatcher = new SystemMessageDispatcher({ config: h.config, accountId: h.identity.accountId,
      queueStore: h.app.systemMessageQueue });
    assert.equal(await h.app.dispatchSystemMessage({ id, text: "fixture", senderId: h.identity.senderId,
      workspaceRoot: h.config.workspaceRoot }), true);
    await drain();
  };
  const scopeId = h.app.backendHandoff.scopeId(h.app.backendHandoff.storeFor(h.bindingKey, h.config.workspaceRoot));
  return { ...h, send, wake, calls, replies, gpt, deliveries, scopeId };
}

test("GPT registration is opt-in, independent of native profiles and never needs a live login or SM", t => {
  const h = harness(t);
  const disabled = { ...h.config, handoffCodexEnabled: false, handoffGptEnabled: false };
  assert.equal(createBackendAdapters(disabled).size, 0);
  const app = new CyberbossApp({ ...disabled, handoffGptEnabled: true });
  assert.deepEqual([...app.backendHandoff.adapters.keys()], ["gpt"]);
  assert.equal(app.backendHandoff.adapters.get("gpt").toolHost, app.projectToolHost);
});

test("missing key does not switch the prior backend or send requests", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  const state = h.state();
  h.app.backendHandoff.adapters.set("gpt", new GptBackend({ ...h.config, handoffGptApiKey: "" }));
  await h.send("/backend gpt");
  assert.match(h.sent.at(-1).text, /Key 尚未配置/);
  assert.deepEqual(h.state(), state);
  assert.equal(h.calls.length, 0);
});

test("Codex → GPT → DS → Codex uses zero SM, history once, no transport metadata, usage and native continuity", async t => {
  const h = harness(t);
  await h.send("/backend codex");
  await h.send("周六看电影");
  const original = h.state().threads.codex.id;
  await h.send("/backend gpt");
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /gpt-5.6-sol/);
  assert.match(h.sent.at(-1).text, /SM 记忆：0 条/);
  assert.match(h.sent.at(-1).text, /基础提示/);
  assert.equal(h.calls.length, 0);
  await h.send("改成周日");
  const { url, request, body } = h.calls[0];
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.Authorization, "Bearer fake-gpt");
  assert.equal(body.store, false);
  assert.equal(body.model, "gpt-5.6-sol");
  assert.equal(body.input[0].content[0].prompt_cache_breakpoint.ttl, "12h");
  assert.deepEqual(body.prompt_cache_options, { mode: "implicit", ttl: "30m" });
  assert.deepEqual(body.input.map(m => m.role), ["developer", "user", "user", "assistant", "user"]);
  assert.match(body.input[1].content, /已发送碎碎念/);
  assert.ok(!request.body.includes(monologue));
  assert.match(body.input[2].content, /周六看电影/);
  assert.equal(request.body.split("改成周日").length, 2);
  assert.doesNotMatch(request.body, /fake-gpt|tg:101|fake-person|fake-account|CYBERBOSS_HANDOFF_CONTEXT/);
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /请求 1 次.*缓存读取 1200/);
  await h.send("/backend ds");
  await h.send("最后定哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  await h.send("/backend codex");
  await h.send("再确认");
  assert.equal(h.state().threads.codex.id, original);
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.state().threads.gpt, undefined);
});

test("GPT → Codex → GPT keeps the correction and quiet diary across cache states and restart", async t => {
  let baseline;
  for (const mode of ["cold", "hit", "expired", "off", "restart"]) {
    const options = { cache: mode !== "off", summaries: false };
    let h = harness(t, options);
    const response = cached => Response.json({ status: "completed", output: [message("收到。")],
      usage: { input_tokens: 2000, output_tokens: 5, input_tokens_details: { cached_tokens: cached } } });
    await h.send("/backend gpt");
    h.replies.push(response(mode === "expired" ? 1200 : 0));
    await h.send("周六看电影");
    await h.send("/backend codex");
    const id = h.state().threads.codex.id;
    let writes = 0;
    h.a.reply = (_, emit) => { writes++; emit(movieDiary()); };
    await h.send("改成周日，记进日记");
    await h.send("/backend gpt");
    const before = h.state();
    if (mode === "restart") h = harness(t, options, h.config);
    h.replies.push(response(mode === "hit" ? 1200 : 0));
    await h.send("最后定哪天，写好了吗？");
    const { body, request } = h.calls.at(-1);
    assert.match(request.body, /已写日记/);
    assert.doesNotMatch(request.body, /private|tg:101|fake-person|cyberboss_tools/);
    assert.equal(request.body.split("最后定哪天").length, 2);
    assert.equal(request.body.split("改成周日").length, 2);
    const dialog = body.input.slice(1).map(m => m.content.replace(/"timestamp":"[^"]+"/g, '"timestamp":"time"'));
    baseline ||= dialog;
    assert.deepEqual(dialog, baseline, mode);
    assert.equal(body.prompt_cache_options.mode, options.cache ? "implicit" : "explicit");
    assert.deepEqual(h.state().threads, before.threads);
    assert.equal(h.state().contextStart, before.contextStart);
    assert.deepEqual(h.state().history.slice(0, -2), before.history);
    assert.equal(h.state().history.filter(e => e.kind === "tool").length, 1);
    assert.equal(writes, 1);
    await h.send("/backend codex");
    await h.send("/backend codex");
    assert.equal(h.state().threads.codex.id, id);
    assert.deepEqual(h.a.imports.at(-1).events.map(e => e.text), ["最后定哪天，写好了吗？", "收到。"]);
    assert.equal(h.a.read(id).requests.filter(r => r.type === "import").length, 2);
    assert.equal(h.a.read(id).events.filter(e => e.kind === "tool").length, 1);
  }
});

test("rolling summaries survive restart, never enter shared history and reuse stable prefixes", async t => {
  const options = { initialMessages: 0, rollAt: 4, batchSize: 2, summaryLimit: 2 };
  const h = harness(t, options);
  h.config.weixinOperationsFile = path.join(h.config.stateDir, "weixin-operations.md");
  fs.writeFileSync(h.config.weixinInstructionsFile, "fixture persona");
  fs.writeFileSync(h.config.weixinOperationsFile, "fixture operations");
  await h.send("/backend gpt");
  await h.send("第一轮");
  await h.send("第二轮");
  assert.deepEqual(h.calls[1].body.input.slice(0, 2), h.calls[0].body.input);
  h.replies.push([message("摘要甲")]);
  await h.send("第三轮");
  assert.equal(h.calls.length, 4);
  const summary = h.calls[2].request.body;
  assert.match(summary, /第一轮/);
  assert.doesNotMatch(summary, /第二轮|第三轮|fixture persona|diary_append/);
  assert.match(h.calls[3].request.body, /摘要甲.*第二轮.*第三轮/);
  for (const { request } of h.calls) assert.doesNotMatch(request.body, /fixture persona|fixture operations/);
  assert.doesNotMatch(h.calls[3].request.body, /第一轮/);
  const r = harness(t, options, h.config);
  r.replies.push([message("摘要乙")]);
  await r.send("第四轮");
  assert.equal(r.calls.length, 2);
  assert.match(r.calls[0].request.body, /第二轮/);
  assert.match(r.calls[1].request.body, /摘要甲.*摘要乙.*第三轮.*第四轮/);
  assert.equal(r.state().history.length, 8);
  assert.doesNotMatch(JSON.stringify(r.state()), /摘要甲|摘要乙/);
  assert.deepEqual(conversationRows(r.state().history, 6).map(m => m.text), ["第四轮", "收到。"]);
});

test("re-entry reuses only non-overlapping summaries and reads the current memory snapshot even with cache off", async t => {
  const options = { initialMessages: 2, rollAt: 4, batchSize: 2 };
  const h = harness(t, options);
  h.gpt.readMemories = async () => [{ version: 1, text: "旧记忆" }];
  await h.send("/backend gpt");
  await h.send("原文甲");
  await h.send("原文乙");
  h.replies.push([message("短摘要甲")]);
  await h.send("周六看电影");
  assert.match(h.calls.at(-1).request.body, /旧记忆.*短摘要甲.*原文乙/);
  assert.doesNotMatch(h.calls.at(-2).request.body, /旧记忆|周六看电影/);
  await h.send("/backend codex");
  await h.send("改成周日");
  await h.send("/backend gpt");
  const r = harness(t, { ...options, cache: false }, h.config);
  r.gpt.readMemories = async ({ scopeId }) => {
    assert.equal(scopeId, r.scopeId);
    return [{ version: 2, text: "新记忆" }];
  };
  await r.send("最后哪天");
  assert.equal(r.calls.length, 1);
  const { request, body } = r.calls[0];
  assert.match(request.body, /新记忆.*短摘要甲.*改成周日.*最后哪天/);
  assert.doesNotMatch(request.body, /旧记忆|原文甲|原文乙|周六看电影/);
  assert.equal(body.prompt_cache_options.mode, "explicit");
  assert.equal(request.body.split("最后哪天").length, 2);
  assert.doesNotMatch(JSON.stringify(r.state().history), /旧记忆|新记忆|短摘要甲/);
});

test("failed summary retains originals for chat then retries without losing or duplicating messages", async t => {
  const h = harness(t, { initialMessages: 0, rollAt: 2, batchSize: 2 });
  await h.send("/backend gpt");
  await h.send("原文");
  h.replies.push(new Error("summary failed"));
  await h.send("继续");
  assert.match(h.calls[2].request.body, /原文/);
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /整理失败/);
  h.replies.push([message("甲")], [message("乙")]);
  await h.send("下轮");
  assert.match(h.calls.at(-1).request.body, /甲.*乙.*下轮/);
  assert.equal(h.state().history.filter(m => m.text === "原文").length, 1);
});

test("system wake writes an actual temporary diary, delivers one TG thought, stays silent and hands off results", async t => {
  const h = harness(t);
  h.app.projectServices.lifeCalendar.dailySystemContext = { preview: () => assert.fail("private daily context") };
  await h.send("/backend gpt");
  const reasoning = { type: "reasoning", encrypted_content: "opaque-fixture" };
  h.replies.push([reasoning, call(DIARY, "测试日记")], [call(THOUGHT, "测试碎碎念", "two")], [message('{"action":"silent"}')]);
  const count = h.sent.length;
  await h.wake("wake1");
  assert.equal(h.calls.length, 3, h.sent.at(-1).text);
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.calls[0].body.tools.map(t => t.name), [DIARY, THOUGHT]);
  assert.equal(h.calls[0].body.parallel_tool_calls, false);
  assert.deepEqual(h.calls[1].body.input.at(-3), reasoning);
  assert.equal(h.calls[1].body.input.at(-1).call_id, "one");
  assert.equal(h.calls[2].body.input.at(-1).call_id, "two");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0].userId, "101");
  assert.match(h.deliveries[0].text, /expandable.*测试碎碎念/);
  const diary = h.state().history.find(e => e.toolName === DIARY);
  assert.equal(path.dirname(diary.output.filePath), h.config.diaryDir);
  assert.match(fs.readFileSync(diary.output.filePath, "utf8"), /测试日记/);
  assert.doesNotMatch(JSON.stringify(h.state()), /opaque-fixture|fake-gpt/);
  assert.deepEqual(conversationRows(h.state().history), []);
  h.replies.push([message('{"action":"send_message","message":"早安"}')]);
  await h.wake("wake2");
  assert.equal(h.sent.at(-1).text, "早安");
  await h.send("昨天做了什么");
  assert.match(h.calls.at(-1).request.body, /已写日记.*测试碎碎念.*主动消息：早安/);
  assert.doesNotMatch(h.calls.at(-1).request.body, /测试日记|SYSTEM ACTION MODE|opaque-fixture|tg:101/);
  await h.send("/backend codex");
  assert.equal(h.a.imports[0].events.filter(e => e.kind === "tool").length, 2);
});

test("cache pricing separates ordinary input, reads, both writes and total output", () => {
  assert.equal(measure(usage).usd, (500 * 5 + 1200 * .5 + 100 * 6.25 + 200 * 12.5 + 50 * 30) / 1e6);
  assert.equal(measure({ input_tokens: 100, output_tokens: 2, input_tokens_details: {
    cache_write_tokens: 100, cache_write_tokens_details: { ttl_30m_tokens: 100 },
  } }).usd, (625 + 60) / 1e6);
  assert.equal(measure({ input_tokens: 50, output_tokens: 1, input_tokens_details: { cache_write_tokens: 25 } }).usd, null);
});

test("legacy native opening turns contribute only chat, never repeated persona, private context or handoff packets", () => {
  const messages = [
    "WECHAT SESSION INSTRUCTIONS\nprivate instructions\n\nCurrent user message:\nprivate background\n\nCurrent user message:\nhello",
    "WECHAT SESSION INSTRUCTIONS REFRESH\nprivate",
    "CYBERBOSS_HANDOFF_CONTEXT\nprivate",
    "[time]\n\nSYSTEM ACTION MODE: internal trigger, not user chat.\nprivate",
    "world",
  ].map((text, i) => ({ kind: "message", role: "user", sourceThreadId: "native", seq: i + 1, text }));
  assert.deepEqual(conversationRows(messages).map(row => row.text), ["hello", "world"]);
  assert.deepEqual(conversationRows(messages, 1).map(row => row.text), ["world"]);
});

test("thread draft is local, never overwrites or activates, and only a reviewed scope-specific persona is sent", async t => {
  const h = harness(t);
  const config = { ...h.config, weixinOperationsFile: path.join(h.config.stateDir, "ops.md") };
  fs.writeFileSync(config.weixinInstructionsFile, "familiar voice");
  fs.writeFileSync(config.weixinOperationsFile, "private ops");
  const text = buildOpeningTurnText(config, "private memory\n\nCurrent user message:\nhi");
  const store = h.app.backendHandoff.storeFor(h.bindingKey, h.config.workspaceRoot);
  store.write([{ threads: { codex: { id: "old" } }, selected: "", history: [
    { kind: "message", role: "user", seq: 1, backendId: "codex", sourceThreadId: "old", text },
  ] }]);
  const draft = exportDraft(config.stateDir, h.scopeId.slice(0, 12));
  assert.equal(fs.readFileSync(draft, "utf8"), "familiar voice\n\nprivate ops\n");
  assert.throws(() => exportDraft(config.stateDir), { code: "EEXIST" });
  await h.send("/backend gpt");
  h.gpt.personaEnabled = true;
  await h.send("first");
  assert.doesNotMatch(h.calls[0].request.body, /familiar voice|private ops|private memory/);
  fs.writeFileSync(path.join(path.dirname(draft), "persona.md"), "familiar voice");
  assert.equal(h.gpt.persona("other"), "");
  await h.send("second");
  assert.match(h.calls[1].body.input[0].content[0].text, /familiar voice/);
  assert.doesNotMatch(h.calls[1].request.body, /private ops|private memory/);
  h.gpt.personaEnabled = false;
  assert.equal(h.gpt.persona(h.scopeId), "");
});

test("zero history on re-entry, disabled summaries and caching keep all originals local", async t => {
  const h = harness(t, { initialMessages: 0, rollAt: 2, batchSize: 2, cache: false, summaries: false });
  await h.send("/backend gpt");
  await h.send("one");
  await h.send("two");
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].body.input.length, 2);
  assert.deepEqual(h.calls[1].body.prompt_cache_options, { mode: "explicit" });
  assert.equal(h.calls[1].body.input[0].content[0].prompt_cache_breakpoint, undefined);
  await h.send("/backend codex");
  await h.send("three");
  await h.send("/backend gpt");
  await h.send("four");
  assert.equal(h.calls[2].body.input.length, 2);
  assert.equal(h.state().history.length, 8);
});

test("failed HTTP responses never expose provider data and allow switching back", async t => {
  const h = harness(t);
  await h.send("/backend gpt");
  for (const status of [401, 403, 429]) {
    h.replies.push(new Response("fixture sensitive provider error", { status }));
    await h.send("try");
    assert.match(h.sent.at(-1).text, new RegExp("HTTP " + status));
    assert.doesNotMatch(h.sent.at(-1).text, /sensitive|fake-gpt/);
  }
  assert.equal(h.calls.length, 3);
  await h.send("/backend codex");
  assert.equal(h.state().selected, "codex");
});

test("summary rate limit stops before a second request and keeps pending input for the next backend", async t => {
  const h = harness(t, { initialMessages: 0, rollAt: 2, batchSize: 2 });
  await h.send("/backend gpt");
  await h.send("old");
  h.replies.push(new Response("", { status: 429 }));
  await h.send("pending");
  assert.equal(h.calls.length, 2);
  assert.match(h.sent.at(-1).text, /429/);
  assert.equal(h.state().inbox[0].text, "pending");
  await h.send("/backend codex");
  assert.match(h.sent.at(-1).text, /1 条待处理消息/);
});

test("an unconfirmed TG delivery cannot be blindly replayed", async t => {
  const h = harness(t);
  await h.send("/backend gpt");
  let attempts = 0;
  h.gpt.toolHost = { async invokeTool() { attempts++; throw new Error("delivery uncertain"); } };
  h.replies.push([call(THOUGHT, "once")], [call(THOUGHT, "again")]);
  await h.wake("same");
  await h.wake("same");
  assert.equal(attempts, 1);
  assert.match(h.sent.at(-1).text, /结果不确定/);
  await h.send("刚才发了吗");
  assert.match(h.calls.at(-1).request.body, /碎碎念发送结果未确认/);
  assert.doesNotMatch(h.calls.at(-1).request.body, /delivery uncertain|once|again/);
  assert.equal(h.state().history.filter(e => e.status === "unconfirmed").length, 1);
});

test("oversized input stays in ledger, no fetch and the next small turn recovers", async t => {
  const h = harness(t, { maxHistoryBytes: 3000, maxRequestBytes: 5000 });
  await h.send("/backend gpt");
  const large = "甲".repeat(5000);
  await h.send(large);
  assert.match(h.sent.at(-1).text, /字节上限/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.state().history[0].text, large);
  await h.send("short");
  assert.equal(h.calls.length, 1);
  assert.doesNotMatch(h.calls[0].request.body, /甲/);
  assert.equal(h.sent.at(-1).text, "收到。");
});

test("tool allowlist blocks wrong chat, invalid arguments and incomplete responses", async t => {
  const h = harness(t);
  await h.send("/backend gpt");
  const forged = { ...call(THOUGHT, "test"), arguments: JSON.stringify({ text: "test", userId: "202" }) };
  h.replies.push([forged], [call("unknown", "x")],
    Response.json({ status: "incomplete", output: [call(THOUGHT, "test")] }), [call(THOUGHT, "test")]);
  await h.send("forged");
  await h.send("unknown");
  await h.send("incomplete");
  await h.send("invalid chat", "invalid");
  assert.equal(h.deliveries.length, 0);
  assert.ok(h.state().history.every(e => e.kind !== "tool"));
});

test("a replay after lost tool follow-up never sends the same thought twice, even after restart", async t => {
  const h = harness(t);
  await h.send("/backend gpt");
  h.replies.push([call(THOUGHT, "once")], new Error("lost response"));
  await h.wake("fixed-id");
  assert.equal(h.deliveries.length, 1);
  const r = harness(t, {}, h.config);
  r.replies.push([call(THOUGHT, "once")], [message('{"action":"silent"}')]);
  await r.wake("fixed-id");
  assert.equal(r.deliveries.length, 0);
  assert.match(r.calls.at(-1).body.input.at(-1).output, /不会重复/);
});

test("stop cancels fetch without committing late GPT output", async t => {
  const h = harness(t);
  await h.send("/backend gpt");
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  h.replies.push(request => { started.resolve(request.signal); return late.promise; });
  const pending = h.send("waiting");
  const signal = await started.promise;
  await h.send("/stop");
  assert.equal(signal.aborted, true);
  late.resolve(Response.json({ status: "completed", output: [message("late")], usage }));
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state().history.length, 1);
});
