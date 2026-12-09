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

  async select({ bindingKey, workspaceRoot, backendId, replaceThread }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    if (backendId) {
      const { thread } = await this.syncThread({ store, state, backendId, workspaceRoot, replaceThread });
      state.threads[backendId] = thread;
    }
    state.selected = backendId;
    store.write([state]);
  }

  async syncThread({ store, state, backendId, workspaceRoot, replaceThread = false }) {
    const adapter = this.adapters.get(backendId);
    if (!adapter) throw new Error(`后端 ${backendId} 不可用，请手动选择其他后端。`);

    let thread = state.threads[backendId];
    if (thread && !replaceThread) {
      try {
        await adapter.resumeThread({ threadId: thread.id, workspaceRoot });
      } catch (error) {
        throw new Error(`无法恢复 ${backendId} 的原线程 ${thread.id}。确认要另开时，请输入 /backend ${backendId} new。`, { cause: error });
      }
    } else {
      const id = await adapter.openThread({ workspaceRoot });
      if (!id) throw new Error(`后端 ${backendId} 未返回线程 ID。`);
      thread = { id, syncedThrough: 0 };
      if (!replaceThread) {
        state.threads[backendId] = thread;
        store.write([state]);
      }
    }

    const events = state.history.slice(thread.syncedThrough);
    if (events.length) {
      try {
        await adapter.importHistory({ threadId: thread.id, events, workspaceRoot });
      } catch (error) {
        throw new Error(`向 ${backendId} 补传历史失败。请重试。`, { cause: error });
      }
      thread.syncedThrough = state.history.length;
      if (!replaceThread) store.write([state]);
    }
    return { adapter, thread };
  }

  async runTurn({ bindingKey, workspaceRoot, backendId, prepared, originalMessages }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    const { adapter, thread } = await this.syncThread({ store, state, backendId, workspaceRoot });
    const messages = (originalMessages || [prepared]).map((message) => ({
      kind: "message",
      role: "user",
      senderId: message.senderId,
      channelId: message.channelId || message.provider,
      messageId: message.messageId,
      text: message.originalText ?? message.text,
      attachments: message.attachments || [],
      createdAt: message.receivedAt || new Date().toISOString(),
    }));
    const append = (event) => {
      const record = { ...event, seq: state.history.length + 1, backendId, threadId: thread.id };
      state.history.push(record);
      return record;
    };
    const input = messages.map(append);
    store.write([state]);

    const output = [];
    await adapter.sendTurn({
      threadId: thread.id,
      workspaceRoot,
      input,
      onEvent: (event) => {
        output.push(append({ createdAt: new Date().toISOString(), ...event }));
        store.write([state]);
      },
    });
    thread.syncedThrough = state.history.length;
    store.write([state]);
    return output;
  }
}

module.exports = { BackendHandoff };
