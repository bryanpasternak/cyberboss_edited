const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createHarness, monologue, diary } = require("./helpers/backend-handoff-harness");

test("A → B → A imports the actual conversation and silent tools, then resumes A without replaying B twice", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  const originalA = h.state().threads.a.id;
  await h.send("  周六看电影  ");
  const deliveryCount = h.sent.length;
  await h.send("记到日记里");
  assert.equal(h.sent.length, deliveryCount);
  const beforeSwitch = h.state().history;
  const [user, answer, note, diaryRequest, journal] = beforeSwitch;
  assert.equal(user.text, "  周六看电影  ");
  assert.equal(user.senderId, "fake-person");
  assert.equal(answer.text, "好，周六看电影。");
  assert.equal(note.output.text, monologue);
  assert.equal(note.output.sent, true);
  assert.equal(diaryRequest.text, "记到日记里");
  assert.equal(journal.output.body, diary);
  assert.equal(journal.output.date, "2026-12-09");
  assert.equal(journal.output.time, "12:00");
  assert.equal(fs.readFileSync(journal.output.filePath, "utf8"), `## 12:00\n\n${diary}`);
  assert.ok(h.sent.some(({ text }) => text === monologue));

  await h.send("/backend b");
  const threadB = h.state().threads.b.id;
  assert.notEqual(threadB, originalA);
  assert.deepEqual(h.b.read(threadB).requests, [{ type: "import", events: beforeSwitch }]);
  await h.send("改成周日");
  const missed = h.state().history.slice(beforeSwitch.length);
  await h.send("/backend a");
  await h.send("最后定在哪天");
  assert.deepEqual(h.a.opens, [originalA]);
  assert.ok(h.a.resumes.includes(originalA));
  assert.deepEqual(h.a.imports, [{ threadId: originalA, events: missed }]);
  const requests = h.a.read(originalA).requests;
  assert.equal(requests.at(-2).events[0].text, "改成周日");
  assert.equal(requests.at(-1).events[0].text, "最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  await h.send("再确认一下");
  assert.equal(h.a.imports.length, 1);
  assert.equal(h.sent.at(-1).text, "周日。");
});

test("busy or pending approval blocks switching, identities are independent, and state survives restart", async (t) => {
  const h = createHarness(t);
  const { app, config, bindingKey } = h;
  app.runtimeAdapter.getSessionStore().setThreadIdForWorkspace(bindingKey, config.workspaceRoot, "legacy-thread");
  app.threadStateStore.applyRuntimeEvent({
    type: "runtime.approval.requested", payload: { threadId: "legacy-thread", requestId: 0 },
  });
  await h.send("/backend a");
  assert.match(h.sent.at(-1).text, /稍后再切/);
  assert.equal(h.state().selected, "");
  app.threadStateStore.applyRuntimeEvent({
    type: "runtime.turn.completed", payload: { threadId: "legacy-thread" },
  });
  await h.send("/backend a");

  const turnStarted = Promise.withResolvers();
  const finishTurn = Promise.withResolvers();
  const reply = h.a.reply;
  h.a.reply = async (events, emit) => {
    turnStarted.resolve();
    await finishTurn.promise;
    await reply(events, emit);
  };
  const ongoing = h.send("周六看电影");
  await turnStarted.promise;
  try {
    await h.send("/backend b");
    assert.match(h.sent.at(-1).text, /稍后再切/);
    assert.equal(h.state().selected, "a");
    await h.send("排队第一句");
    await h.send("排队第二句");
    const otherIdentity = { ...h.identity, senderId: "other-person" };
    await h.send("/backend b", "other-chat", otherIdentity);
    assert.equal(h.state("other-chat", otherIdentity).selected, "b");
    assert.deepEqual(h.state("other-chat", otherIdentity).history, []);
  } finally {
    finishTurn.resolve();
    await ongoing;
  }
  assert.deepEqual(h.state().history.filter(({ role }) => role === "user").map(({ text }) => text), [
    "周六看电影", "排队第一句", "排队第二句",
  ]);
  const restored = createHarness(t, config);
  await restored.send("/backend");
  assert.match(restored.sent.at(-1).text, /当前后端：a/);
  await restored.send("同一条会话恢复后继续");
  assert.deepEqual(restored.a.opens, []);
  assert.deepEqual(restored.a.resumes, [h.state().threads.a.id]);
  await restored.send("/backend default");
  assert.equal(restored.state().selected, "");
  assert.equal(restored.state().threads.a.id, h.state().threads.a.id);
  await restored.send("原来的默认路径", "unselected-chat");
  assert.match(restored.defaultInputs[0].text, /原来的默认路径/);
  assert.equal(restored.state("unselected-chat").selected, "");
});

test("normal channel polling remains responsive during a reply and drains subsequent messages automatically", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reply = h.a.reply;
  h.a.reply = async (events, emit) => {
    if (events.at(-1).text === "周六看电影") {
      started.resolve();
      await release.promise;
    }
    await reply(events, emit);
  };
  const shutdown = { stopped: false };
  let polls = 0;
  const channel = {
    ...h.channel,
    getUpdates: async () => {
      polls++;
      if (polls === 2) await started.promise;
      if (polls === 3) {
        shutdown.stopped = true;
        return { msgs: [] };
      }
      const texts = polls === 1 ? ["周六看电影"] : ["/backend b", "排队消息"];
      return { msgs: texts.map((text, i) => ({
        ...h.identity, provider: "telegram", chatId: "movie-chat",
        contextToken: "tg:movie-chat", text, attachments: [], messageId: `${polls}-${i}`,
      })) };
    },
  };
  h.app.flushDeliveryFailureNotices = async () => {};
  try {
    await h.app.runChannelPollLoop({ shutdown, channelId: "telegram", channel });
    assert.equal(polls, 3);
    assert.match(h.sent.at(-1).text, /稍后再切/);
    assert.equal(h.state().selected, "a");
    assert.equal(h.state().inbox[0].text, "排队消息");
  } finally {
    release.resolve();
    await Promise.all([...h.app.backendOperations.values()].map(operation => operation.promise));
  }
  assert.deepEqual(h.state().inbox, []);
  assert.ok(h.state().history.some(event => event.text === "排队消息"));
  await h.send("/backend b");
  assert.equal(h.state().selected, "b");
});

test("messages and repeated commands during switching only receive the switching notice", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  await h.send("周六看电影");
  const before = h.state().history;
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const importHistory = h.b.importHistory.bind(h.b);
  h.b.importHistory = async args => {
    entered.resolve();
    await finish.promise;
    return importHistory(args);
  };
  const switching = h.send("/backend b");
  await entered.promise;
  try {
    await h.receive("切换时误发");
    await h.receive("/backend a");
    assert.deepEqual(h.sent.slice(-2).map(item => item.text), ["切换中", "切换中"]);
    assert.deepEqual(h.state().history, before);
    assert.deepEqual(h.state().inbox, []);
    assert.equal(h.app.pendingInboundByScope.size, 0);
  } finally {
    finish.resolve();
    await switching;
  }
  await h.send("改成周日");
  assert.equal(h.state().history.find(event => event.text === "改成周日").backendId, "b");
});

test("a failed restore keeps the new user text and allows an explicit new thread", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  const original = h.state().threads.a.id;
  fs.unlinkSync(h.a.store(original).filePath);
  await h.send("改成周日");
  assert.equal(h.state().inbox[0].text, "改成周日");
  assert.equal(h.state().selected, "a");
  assert.equal(h.state().threads.a.id, original);
  assert.match(h.sent.at(-1).text, /无法恢复/);
  assert.equal(h.app.backendOperations.size, 0);
  await h.send("/backend a new");
  await h.send("最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
  assert.equal(h.state().history.filter(event => event.text === "改成周日").length, 1);
});

test("a switch timeout releases the conversation and late completion cannot change the selected thread", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  const original = h.state().threads.a;
  h.config.backendOperationTimeoutMs = 30;
  const finish = Promise.withResolvers();
  const open = h.b.openThread.bind(h.b);
  h.b.openThread = async () => { await finish.promise; return open(); };
  await h.send("/backend b");
  assert.match(h.sent.at(-1).text, /超时/);
  assert.equal(h.state().selected, "a");
  assert.deepEqual(h.state().threads.a, original);
  assert.equal(h.app.backendOperations.size, 0);
  finish.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state().selected, "a");
  assert.equal(h.state().threads.b, undefined);
  h.config.backendOperationTimeoutMs = 120_000;
  await h.send("周六看电影");
  assert.ok(h.state().history.some(event => event.text === "好，周六看电影。"));
});

test("tool file changes, command output and tool errors are retained for the next backend", async (t) => {
  const h = createHarness(t);
  const filePath = path.join(h.config.workspaceRoot, "example.txt");
  fs.writeFileSync(filePath, "周六", "utf8");
  h.a.reply = async (events, emit) => {
    const before = fs.readFileSync(filePath, "utf8");
    emit({ kind: "tool", toolName: "file.read", input: { filePath }, output: { text: before } });
    fs.writeFileSync(filePath, "周日", "utf8");
    emit({
      kind: "tool", toolName: "file.write", input: { filePath, text: "周日" },
      output: { filePath, written: true, before, after: "周日" },
    });
    const stdout = require("node:child_process").execFileSync(process.execPath,
      ["-e", "process.stdout.write('command passed')"],
      { cwd: h.config.workspaceRoot, encoding: "utf8" });
    emit({
      kind: "tool", toolName: "command.run",
      input: { command: "test-only node stdout", cwd: h.config.workspaceRoot },
      output: { stdout, exitCode: 0 },
    });
    emit({ kind: "tool", toolName: "file.read", input: { filePath: "missing.txt" }, error: "ENOENT (simulated)" });
  };
  await h.send("/backend a");
  await h.send("修改文件并运行测试命令");
  await h.send("/backend b");
  const actual = h.b.read(h.state().threads.b.id).events;
  assert.equal(fs.readFileSync(filePath, "utf8"), "周日");
  assert.equal(actual.find(event => event.toolName === "file.read").output.text, "周六");
  assert.equal(actual.find(event => event.toolName === "file.write").output.written, true);
  assert.equal(actual.find(event => event.toolName === "file.write").output.after, "周日");
  assert.equal(actual.find(event => event.toolName === "command.run").output.stdout, "command passed");
  assert.match(actual.find(event => event.error).error, /ENOENT/);
});

test("reply timeout preserves incoming text across restart and rejects late events", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  h.config.backendOperationTimeoutMs = 50;
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  h.a.reply = async (events, emit) => {
    emit({ kind: "tool", toolName: "test.partial", output: { completed: true } });
    started.resolve();
    await finish.promise;
    emit({ kind: "message", role: "assistant", text: "过期的回复" });
  };
  const ongoing = h.send("第一条问题");
  await started.promise;
  await h.receive("改成周日");
  await ongoing;
  assert.match(h.sent.at(-1).text, /超时/);
  assert.equal(h.app.backendOperations.size, 0);
  assert.equal(h.state().history[0].text, "第一条问题");
  assert.equal(h.state().history[1].output.completed, true);
  assert.equal(h.state().inbox[0].text, "改成周日");
  const saved = h.state();
  finish.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.state(), saved);
  assert.ok(!h.sent.some(event => event.text === "过期的回复"));

  h.config.backendOperationTimeoutMs = 120_000;
  const restored = createHarness(t, h.config);
  await restored.send("/backend b");
  await restored.send("最后定在哪天");
  assert.equal(restored.sent.at(-1).text, "周日。");
  assert.deepEqual(restored.state().inbox, []);
  assert.deepEqual(restored.state().history.filter(event => event.role === "user").map(event => event.text),
    ["第一条问题", "改成周日", "最后定在哪天"]);
  const requests = restored.b.read(restored.state().threads.b.id).requests;
  assert.equal(requests[0].type, "import");
  assert.deepEqual(requests[1].events.map(event => event.text), ["改成周日", "最后定在哪天"]);
});

test("the first switch from default ignores incoming text and a failed switch leaves default usable", async (t) => {
  const h = createHarness(t);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  h.a.openThread = async () => {
    started.resolve();
    await finish.promise;
    throw new Error("simulated opening failure");
  };
  const switching = h.send("/backend a");
  await started.promise;
  await h.receive("切换时误发");
  assert.equal(h.sent.at(-1).text, "切换中");
  assert.deepEqual(h.defaultInputs, []);
  finish.resolve();
  await switching;
  assert.match(h.sent.at(-1).text, /切换失败/);
  assert.equal(h.state().selected, "");
  assert.deepEqual(h.state().history, []);
  await h.send("仍走默认路径");
  assert.match(h.defaultInputs[0].text, /仍走默认路径/);
});

test("a stalled error notice does not hold the conversation gate", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  await h.send("周六看电影");
  const notifying = Promise.withResolvers();
  const finishNotice = Promise.withResolvers();
  const sendText = h.channel.sendText;
  h.channel.sendText = async payload => {
    if (payload.text.startsWith("切换失败")) {
      notifying.resolve();
      await finishNotice.promise;
    }
    await sendText(payload);
  };
  h.b.failImport = "reject";
  const switching = h.send("/backend b");
  await notifying.promise;
  try {
    assert.equal(h.app.backendOperations.size, 0);
    assert.equal(h.state().selected, "a");
    await h.send("改成周日");
    assert.equal(h.sent.at(-1).text, "周日。");
  } finally {
    finishNotice.resolve();
    await switching;
  }
});

test("failed delivery of a success notice does not report a failed switch", async (t) => {
  const h = createHarness(t);
  const errors = [];
  t.mock.method(console, "error", message => errors.push(message));
  const sendText = h.channel.sendText;
  h.channel.sendText = async payload => {
    if (payload.text === "已切到后端 a。") throw new Error("simulated delivery failure");
    await sendText(payload);
  };
  await h.send("/backend a");
  assert.equal(h.state().selected, "a");
  assert.equal(h.app.backendOperations.size, 0);
  assert.ok(errors.some(message => message.includes("simulated delivery failure")));
  assert.ok(!h.sent.some(payload => payload.text.includes("切换失败")));
  await h.send("/backend");
  assert.match(h.sent.at(-1).text, /当前后端：a/);
});

test("failed sync or resume preserves the selected backend and cursor until a deliberate recovery", async (t) => {
  const h = createHarness(t);
  await h.send("/backend a");
  await h.send("周六看电影");
  h.b.failImport = "lost-ack";
  await h.send("/backend b");
  const firstFailure = h.state();
  assert.match(h.sent.at(-1).text, /补传历史失败/);
  assert.equal(firstFailure.selected, "a");
  assert.equal(firstFailure.threads.b.syncedThrough, 0);
  h.b.failImport = "";
  await h.send("/backend b");
  assert.deepEqual(h.b.opens, [firstFailure.threads.b.id]);
  assert.deepEqual(h.b.read(h.state().threads.b.id).events, firstFailure.history);
  assert.equal(h.state().threads.b.syncedThrough, firstFailure.history.length);
  await h.send("改成周日");

  const original = h.state().threads.a;
  fs.unlinkSync(h.a.store(original.id).filePath);
  await h.send("/backend a");
  assert.match(h.sent.at(-1).text, /无法恢复.*原线程/);
  assert.equal(h.state().selected, "b");
  assert.deepEqual(h.state().threads.a, original);
  assert.deepEqual(h.a.opens, [original.id]);
  h.a.failImport = "reject";
  await h.send("/backend a new");
  assert.equal(h.state().selected, "b");
  assert.deepEqual(h.state().threads.a, original);
  h.a.failImport = "";
  await h.send("/backend a new");
  assert.equal(h.state().selected, "a");
  assert.notEqual(h.state().threads.a.id, original.id);
  await h.send("最后定在哪天");
  assert.equal(h.sent.at(-1).text, "周日。");
});
