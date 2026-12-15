const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CyberbossApp } = require("../../src/core/app");
const { readConfig } = require("../../src/core/config");
const { JsonCollectionStore } = require("../../src/services/life-calendar/json-store");
const { DiaryService } = require("../../src/services/diary-service");

const monologue = "刚想到电影院门口那家爆米花。";
const diary = "今天约好了周六看电影。";

// Same MCP shape as the native ledger. Neither tool arguments nor raw output
// should be needed by a local backend to know the diary was written.
function movieDiary() {
  return { kind: "tool", toolName: "cyberboss_tools.cyberboss_diary_append",
    status: "completed", input: { text: "private diary body" },
    output: { content: [{ type: "text", text: "Diary appended to private/path" }] } };
}

class FakeBackend {
  constructor(stateDir, id, reply) {
    this.dir = path.join(stateDir, `fake-${id}`);
    this.reply = reply;
    this.opens = [];
    this.resumes = [];
    this.imports = [];
  }

  store(threadId) {
    return new JsonCollectionStore({ filePath: path.join(this.dir, `${threadId}.json`) });
  }

  read(threadId) {
    const thread = this.store(threadId).read()[0];
    if (!thread) throw new Error("simulated thread is missing");
    return thread;
  }

  async openThread() {
    const threadId = randomUUID();
    this.opens.push(threadId);
    this.store(threadId).write([{ events: [], requests: [] }]);
    return threadId;
  }

  async resumeThread({ threadId }) {
    this.read(threadId);
    this.resumes.push(threadId);
  }

  async importHistory({ threadId, events }) {
    this.imports.push({ threadId, events });
    if (this.failImport === "reject") throw new Error("simulated import rejection");
    const thread = this.read(threadId);
    const existing = new Set(thread.events.map((event) => event.seq));
    thread.events.push(...events.filter((event) => !existing.has(event.seq)));
    thread.requests.push({ type: "import", events });
    this.store(threadId).write([thread]);
    if (this.failImport === "lost-ack") throw new Error("simulated lost acknowledgement");
  }

  async sendTurn({ threadId, input, onEvent }) {
    const thread = this.read(threadId);
    thread.requests.push({ type: "turn", events: input });
    thread.events.push(...input);
    this.store(threadId).write([thread]);
    await this.reply(thread.events, (event) => {
      onEvent(event);
      const seq = thread.events.at(-1).seq + 1;
      thread.events.push({ ...event, seq });
      this.store(threadId).write([thread]);
    });
  }
}

function createHarness(t, existingConfig, createAdapters, contextBuilders) {
  let config = existingConfig;
  if (!config) {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-handoff-test-"));
    t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
    const previous = process.env.CYBERBOSS_STATE_DIR;
    process.env.CYBERBOSS_STATE_DIR = stateDir;
    try {
      config = {
        ...readConfig(),
        channels: ["telegram"],
        runtime: "codex",
        telegramBotToken: "",
        chatMemoryEnabled: false,
        chatMemoryDeepSeekEnabled: false,
        workspaceRoot: stateDir,
      };
    } finally {
      if (previous === undefined) delete process.env.CYBERBOSS_STATE_DIR;
      else process.env.CYBERBOSS_STATE_DIR = previous;
    }
  }

  const sent = [];
  let messageId = 0;
  const channel = {
    normalizeIncomingMessage: (message) => message,
    async sendTyping() {},
    async sendText(payload) { sent.push(payload); },
  };
  const diaryService = new DiaryService({ config });
  async function reply(events, emit) {
    const current = events.at(-1);
    if (current.text.trim() === "周六看电影") {
      emit({ kind: "message", role: "assistant", text: "好，周六看电影。" });
      await channel.sendText({ userId: current.senderId, text: monologue });
      emit({
        kind: "tool", toolName: "cyberboss_telegram_inner_monologue_send",
        input: { text: monologue }, output: { sent: true, text: monologue },
      });
      return;
    }
    if (current.text === "记到日记里") {
      const input = { text: diary, date: "2026-12-09", time: "12:00" };
      const output = await diaryService.append(input);
      emit({
        kind: "tool", toolName: "cyberboss_diary_append", input, output,
      });
      return;
    }
    const changed = events.some((event) => event.role === "user" && event.text === "改成周日");
    emit({ kind: "message", role: "assistant", text: changed ? "周日。" : "收到。" });
  }
  const a = new FakeBackend(config.stateDir, "a", reply);
  const b = new FakeBackend(config.stateDir, "b", reply);
  const app = new CyberbossApp(config, { contextBuilders,
    backendAdapters: createAdapters?.({ config, a, b }) || new Map([["a", a], ["b", b]]) });
  app.resolveChannelById = () => channel;
  const defaultInputs = [];
  app.runtimeAdapter.sendTurn = async (turn) => {
    defaultInputs.push(turn);
    return { threadId: "default-test-thread", turnId: "default-test-turn" };
  };

  const identity = { workspaceId: config.workspaceId, accountId: "fake-account", senderId: "fake-person" };
  const bindingKey = app.runtimeAdapter.getSessionStore().buildBindingKey(identity);
  const scope = (chatId, incomingIdentity = identity) => app.runtimeAdapter.getSessionStore().buildBindingKey(incomingIdentity);
  async function receive(text, chatId = "movie-chat", incomingIdentity = identity) {
    await app.handleIncomingMessageFromChannel("telegram", channel, {
      ...incomingIdentity,
      provider: "telegram",
      chatId,
      contextToken: `tg:${chatId}`,
      messageId: String(++messageId),
      text,
      receivedAt: "2026-12-09T04:00:00.000Z",
      attachments: [],
    });
  }
  async function send(text, chatId = "movie-chat", incomingIdentity = identity) {
    const key = `${scope(chatId, incomingIdentity)}::${config.workspaceRoot}`;
    const previous = app.backendOperations.get(key);
    await receive(text, chatId, incomingIdentity);
    const current = app.backendOperations.get(key);
    if (current && current !== previous) await current.promise;
  }
  const state = (chatId = "movie-chat", incomingIdentity = identity) => app.backendHandoff.read(
    app.backendHandoff.storeFor(scope(chatId, incomingIdentity), config.workspaceRoot)
  );
  return { a, b, app, config, defaultInputs, sent, send, receive, state, bindingKey, channel, identity };
}


module.exports = { createHarness, FakeBackend, monologue, diary, movieDiary };
