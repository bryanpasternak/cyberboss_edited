const test = require("node:test");
const assert = require("node:assert/strict");
const { createHarness } = require("./helpers/backend-handoff-harness");
const { buildChatWindow, contextOptions } = require("../src/core/backend-context");
const { BackendHandoff } = require("../src/core/backend-handoff");

function fixture(t, settings = {}, builder) {
  const calls = [];
  const api = {
    contextMode: "local",
    async sendTurn({ context, input, onEvent }) {
      calls.push({ context, input });
      onEvent({ kind: "message", role: "assistant", text: "收到" });
    },
  };
  const h = createHarness(t, undefined, ({ config, a }) => {
    config.backendContext = settings;
    return new Map([["a", a], ["api", api]]);
  }, builder && new Map([["api", builder]]));
  return { ...h, api, calls };
}

test("registration rejects reserved names, unknown modes and incomplete native implementations", () => {
  const register = (id, adapter) => new BackendHandoff({ stateDir: ".", adapters: new Map([[id, adapter]]) });
  assert.throws(() => register("default", {}), /保留/);
  assert.throws(() => register("api", { contextMode: "other" }), /模式/);
  assert.throws(() => register("api", { sendTurn() {} }), /openThread/);
  assert.throws(() => register("api", { contextMode: "local" }), /sendTurn/);
});

test("per-backend settings, zero entry history, message limits and repeated batch boundaries", () => {
  const settings = { api: { initialMessages: 50, rollAt: 80, batchSize: 30 }, other: { initialMessages: 1 } };
  const history = Array.from({ length: 184 }, (_, i) =>
    ({ seq: i + 1, kind: "message", role: i % 2 ? "assistant" : "user", text: String(i + 1) }));
  const window = (size, id = "api") => buildChatWindow({
    selectedAt: 100, history: history.slice(0, size), options: contextOptions(settings, id),
  }).messages;
  assert.equal(window(100)[0].seq, 51);
  assert.equal(window(129).length, 79);
  assert.equal(window(130).length, 50);
  assert.equal(window(130)[0].seq, 81);
  assert.equal(window(161)[0].seq, 111);
  assert.equal(window(161).length, 51);
  assert.equal(window(100, "other").length, 1);
  assert.deepEqual(window(100, "unset"), []);
  assert.equal(history.length, 184);
});

test("environment settings survive reselection and only reset the window on actual re-entry", async t => {
  const previous = process.env.CYBERBOSS_BACKEND_CONTEXT_JSON;
  process.env.CYBERBOSS_BACKEND_CONTEXT_JSON = '{"api":{"initialMessages":1,"rollAt":5,"batchSize":4}}';
  let h;
  const windows = [];
  try {
    h = createHarness(t, undefined, ({ a }) => new Map([
      ["a", a], ["api", { contextMode: "local", async sendTurn({ context, onEvent }) {
        windows.push(context.messages.map(m => m.text));
        onEvent({ kind: "message", role: "assistant", text: "reply" });
      } }],
    ]));
  } finally {
    if (previous === undefined) delete process.env.CYBERBOSS_BACKEND_CONTEXT_JSON;
    else process.env.CYBERBOSS_BACKEND_CONTEXT_JSON = previous;
  }
  await h.send("/backend a");
  await h.send("previous");
  await h.send("/backend api");
  await h.send("one");
  await h.send("/backend api");
  await h.send("two");
  await h.send("three");
  await h.send("/backend a");
  await h.send("next");
  await h.send("/backend api");
  await h.send("four");
  assert.deepEqual(windows, [["收到。"], ["收到。", "one", "reply"], ["reply"], ["收到。"]]);
  assert.equal(h.state().history.length, 12);
});

test("default window excludes routing, system wake instructions, silent actions and tool payloads", () => {
  const history = [
    { role: "user", text: "hello", senderId: "private" },
    { kind: "tool", output: "sensitive" },
    { role: "assistant", text: "ok" },
    { role: "system", text: "hidden" },
    { role: "assistant", text: '{"action":"silent"}' },
    { role: "user", text: "next" },
  ].map((entry, i) => ({ kind: "message", seq: i + 1, ...entry }));
  const { messages } = buildChatWindow({ history, selectedAt: 5, options: { initialMessages: 2 } });
  assert.deepEqual(messages, [
    { seq: 1, role: "user", text: "hello" }, { seq: 3, role: "assistant", text: "ok" },
    { seq: 6, role: "user", text: "next" },
  ]);
});

test("invalid settings and failed preparation leave native thread, cursor and selection usable", async t => {
  const options = { initialMessages: 1 };
  const h = fixture(t, { api: options });
  await h.send("/backend a");
  await h.send("hello");
  const before = h.state();
  for (const bad of ["{", "null", { api: [] }, { api: { initialMessages: -1 } },
    { api: { rollAt: 1 } }, { api: { rollAt: 2, batchSize: 0 } }, { api: { rollAt: 2, batchSize: 3 } }]) {
    h.app.backendHandoff.contextSettings = bad;
    await h.send("/backend api");
    assert.match(h.sent.at(-1).text, /切换失败/);
    assert.deepEqual(h.state(), before);
  }
  h.app.backendHandoff.contextSettings = { api: options };
  await h.send("/backend api new");
  assert.match(h.sent.at(-1).text, /不支持 new/);
  h.api.prepare = async () => { throw new Error("unavailable"); };
  await h.send("/backend api");
  assert.match(h.sent.at(-1).text, /unavailable/);
  assert.deepEqual(h.state(), before);
  assert.equal(h.calls.length, 0);
  await h.send("继续");
  assert.equal(h.sent.at(-1).text, "收到。");
});

test("async custom context is separate from the current turn and cannot overwrite concurrent inbox additions", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), seen = [];
  const h = fixture(t, { api: { initialMessages: 1, custom: "fixture" } }, async args => {
    seen.push(args);
    if (seen.length === 1) {
      entered.resolve();
      await release.promise;
    }
    args.history[0].text = "edited copy";
    args.input[0].text = "edited copy";
    return { messages: [{ role: "assistant", text: "local summary" }] };
  });
  await h.send("/backend a");
  await h.send("original");
  await h.send("/backend api");
  const ongoing = h.send("first");
  await entered.promise;
  await h.receive("second");
  release.resolve();
  await ongoing;
  assert.deepEqual(seen.map(a => a.history.length), [2, 4]);
  assert.equal(seen[0].options.custom, "fixture");
  assert.equal(seen[0].selectedAt, 2);
  assert.equal(seen[0].scopeId, seen[1].scopeId);
  assert.deepEqual(h.calls.map(c => c.input[0].text), ["first", "second"]);
  assert.equal(h.calls[0].context.messages[0].text, "local summary");
  assert.deepEqual(h.state().history.filter(e => e.role === "user").map(e => e.text), ["original", "first", "second"]);
  assert.deepEqual(h.state().inbox, []);
});

test("failed build preserves pending input across fallback, then the chosen backend handles it exactly once", async t => {
  const h = fixture(t, {}, async () => { throw new Error("build failed"); });
  await h.send("/backend api");
  await h.send("pending");
  assert.match(h.sent.at(-1).text, /build failed/);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.state().history, []);
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /有消息待处理\n待处理消息：1 条/);
  await h.send("/backend default");
  assert.match(h.sent.at(-1).text, /已保留 1 条/);
  await h.send("/backend a");
  assert.match(h.sent.at(-1).text, /1 条待处理消息.*由 a/);
  assert.equal(h.state().inbox.length, 1);
  await h.send("continue");
  assert.deepEqual(h.state().history.filter(e => e.role === "user").map(e => [e.text, e.backendId]),
    [["pending", "a"], ["continue", "a"]]);
  assert.deepEqual(h.state().inbox, []);
});

test("late callbacks cannot rewind the ledger while the next queued turn is running", async t => {
  const h = fixture(t);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let previous;
  h.api.sendTurn = async args => {
    if (!previous) {
      previous = args;
      entered.resolve();
      await release.promise;
      return;
    }
    previous.onEvent({ kind: "message", role: "assistant", text: "late" });
    await previous.onNotice("late notice");
    assert.deepEqual(h.state().history.map(e => e.text), ["first", "second"]);
    args.onEvent({ kind: "message", role: "assistant", text: "ok" });
  };
  await h.send("/backend api");
  const ongoing = h.send("first");
  await entered.promise;
  await h.receive("second");
  release.resolve();
  await ongoing;
  assert.equal(h.sent.at(-1).text, "ok");
  assert.ok(!h.sent.some(e => e.text === "late notice"));
});

test("stopping an async builder prevents delayed dispatch or state overwrite after switching", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const h = fixture(t, {}, async () => { entered.resolve(); await release.promise; return { messages: [] }; });
  await h.send("/backend api");
  const ongoing = h.send("pending");
  await entered.promise;
  await h.receive("/stop");
  await ongoing;
  await h.send("/backend a");
  await h.send("continue");
  const saved = h.state();
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.state(), saved);
});
