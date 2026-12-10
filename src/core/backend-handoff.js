const { createHash } = require("node:crypto");
const path = require("node:path");
const { JsonCollectionStore } = require("../services/life-calendar/json-store");

class BackendHandoff {
  constructor({ stateDir, adapters }) {
    this.stateDir = path.join(stateDir, "backend-handoff");
    this.adapters = adapters;
  }

  storeFor(bindingKey, workspaceRoot) {
    const key = createHash("sha256").update(JSON.stringify([bindingKey, workspaceRoot])).digest("hex");
    return new JsonCollectionStore({ filePath: path.join(this.stateDir, `${key}.json`) });
  }

  read(store) {
    return store.read()[0] || { selected: "", threads: {}, history: [] };
  }

  selected(bindingKey, workspaceRoot) {
    return this.read(this.storeFor(bindingKey, workspaceRoot)).selected;
  }

  captureInput({ bindingKey, workspaceRoot, prepared }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    state.inbox ||= [];
    state.inbox.push({
      kind: "message",
      role: "user",
      senderId: prepared.senderId,
      channelId: prepared.channelId || prepared.provider,
      messageId: prepared.messageId,
      text: prepared.originalText ?? prepared.text,
      attachments: prepared.attachments || [],
      createdAt: prepared.receivedAt || new Date().toISOString(),
      replyTarget: { userId: prepared.senderId, contextToken: prepared.contextToken },
    });
    store.write([state]);
  }

  hasPendingInput(bindingKey, workspaceRoot) {
    return Boolean(this.read(this.storeFor(bindingKey, workspaceRoot)).inbox?.length);
  }

  // Inbound capture can append to the inbox while an adapter is awaited.
  saveProgress(store, state, signal) {
    signal?.throwIfAborted();
    const inbox = this.read(store).inbox || [];
    store.write([{ ...state, inbox }]);
  }

  async select({ bindingKey, workspaceRoot, backendId, replaceThread, signal }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    if (backendId) {
      const { thread } = await this.syncThread({ store, state, backendId, workspaceRoot, replaceThread, signal });
      state.threads[backendId] = thread;
    }
    state.selected = backendId;
    this.saveProgress(store, state, signal);
  }

  async syncThread({ store, state, backendId, workspaceRoot, replaceThread = false, through = state.history.length, signal }) {
    signal?.throwIfAborted();
    const adapter = this.adapters.get(backendId);
    if (!adapter) throw new Error(`后端 ${backendId} 不可用，请手动选择其他后端。`);

    let thread = state.threads[backendId];
    if (thread && !replaceThread) {
      try {
        await adapter.resumeThread({ threadId: thread.id, workspaceRoot, signal });
        signal?.throwIfAborted();
      } catch (error) {
        throw new Error(`无法恢复 ${backendId} 的原线程 ${thread.id}。确认要另开时，请输入 /backend ${backendId} new。`, { cause: error });
      }
    } else {
      const id = await adapter.openThread({ workspaceRoot, signal });
      signal?.throwIfAborted();
      if (!id) throw new Error(`后端 ${backendId} 未返回线程 ID。`);
      thread = { id, syncedThrough: 0 };
      if (!replaceThread) {
        state.threads[backendId] = thread;
        this.saveProgress(store, state, signal);
      }
    }

    const events = state.history.slice(thread.syncedThrough, through);
    if (events.length) {
      try {
        await adapter.importHistory({ threadId: thread.id, events, workspaceRoot, signal });
        signal?.throwIfAborted();
      } catch (error) {
        throw new Error(`向 ${backendId} 补传历史失败。请重试。`, { cause: error });
      }
      thread.syncedThrough = through;
      if (!replaceThread) this.saveProgress(store, state, signal);
    }
    return { adapter, thread };
  }

  async runTurn({ bindingKey, workspaceRoot, backendId, signal }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    signal?.throwIfAborted();
    const messages = state.inbox || [];
    const replyTarget = messages.at(-1)?.replyTarget;
    const through = state.history.length;
    const append = (event) => {
      const record = { ...event, seq: state.history.length + 1, backendId };
      state.history.push(record);
      return record;
    };
    const input = messages.map(({ replyTarget, ...message }) => append(message));
    state.inbox = [];
    store.write([state]);
    const { adapter, thread } = await this.syncThread({ store, state, backendId, workspaceRoot, through, signal });

    const output = [];
    await adapter.sendTurn({
      threadId: thread.id,
      workspaceRoot,
      input,
      signal,
      onEvent: (event) => {
        signal?.throwIfAborted();
        output.push(append({ createdAt: new Date().toISOString(), ...event, threadId: thread.id }));
        this.saveProgress(store, state, signal);
      },
    });
    thread.syncedThrough = state.history.length;
    this.saveProgress(store, state, signal);
    return { events: output, replyTarget };
  }
}

module.exports = { BackendHandoff };
