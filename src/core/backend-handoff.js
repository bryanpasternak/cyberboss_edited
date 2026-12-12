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

  scopeId(store) { return path.basename(store.filePath, ".json"); }

  routeStore(bindingKey, workspaceRoot) {
    return new JsonCollectionStore({ filePath: path.join(this.stateDir, "routes", `${this.scopeId(this.storeFor(bindingKey, workspaceRoot))}.json`) });
  }

  rememberRoute(bindingKey, workspaceRoot, route) { this.routeStore(bindingKey, workspaceRoot).write([route]); }
  resolveRoute(bindingKey, workspaceRoot) { return this.routeStore(bindingKey, workspaceRoot).read()[0] || null; }

  // Upgrade the pre-release channel-scoped ledger without renumbering events or
  // losing import receipts. Multiple old ledgers need an explicit offline merge.
  ensureSharedScope(bindingKey, workspaceRoot, legacyKeys = [], identity = {}) {
    const route = this.resolveRoute(bindingKey, workspaceRoot);
    const candidates = [...new Set([...legacyKeys, route?.handoffBindingKey].filter(Boolean))]
      .filter(key => {
        try { return key !== bindingKey && JSON.parse(key)?.[0] === bindingKey; } catch { return false; }
      });
    const sharedStore = this.storeFor(bindingKey, workspaceRoot);
    const shared = sharedStore.read()[0];
    const old = candidates.map(key => ({ key, state: this.storeFor(key, workspaceRoot).read()[0] }))
      .filter(({ key, state }) => state && !shared?.legacySources?.includes(key)
        && (state.selected || Object.keys(state.threads || {}).length || state.history?.length || state.inbox?.length));
    if (old.length > 1 || (shared && old.length)) {
      throw new Error("发现多份旧版分渠道交接记录，需要先离线核对合并；原记录和当前选择均保留，未自动覆盖或重建线程。");
    }
    if (!shared && old.length === 1) {
      const { key, state } = old[0];
      const [, channelId, chatId] = JSON.parse(key);
      sharedStore.write([{ ...state, scopeVersion: 2, legacySources: [key],
        inbox: (state.inbox || []).map(message => ({ ...message,
          replyTarget: { ...message.replyTarget, channelId: message.channelId || channelId },
          toolContext: { bindingKey, accountId: identity.accountId,
            senderId: message.senderId || identity.senderId,
            provider: message.provider || channelId, channelId: message.channelId || channelId,
            externalUserId: chatId, contextToken: message.replyTarget?.contextToken,
            ...message.toolContext },
        })),
      }]);
    }
    return bindingKey;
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
      role: prepared.provider === "system" ? "system" : "user",
      provider: prepared.provider,
      senderId: prepared.senderId,
      channelId: prepared.channelId || prepared.provider,
      messageId: prepared.messageId,
      text: prepared.originalText ?? prepared.text,
      attachments: prepared.attachments || [],
      createdAt: prepared.receivedAt || new Date().toISOString(),
      replyTarget: { userId: prepared.senderId, contextToken: prepared.contextToken,
        channelId: prepared.channelId || prepared.provider },
      toolContext: {
        bindingKey: prepared.bindingKey || bindingKey, accountId: prepared.accountId,
        senderId: prepared.senderId, provider: prepared.provider,
        channelId: prepared.channelId || prepared.provider,
        externalUserId: prepared.chatId || prepared.externalSenderId || "",
        contextToken: prepared.contextToken,
      },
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

  async select({ bindingKey, workspaceRoot, backendId, replaceThread, signal, legacyThreadId = "" }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    if (legacyThreadId && !state.selected && !state.threads.codex && !replaceThread) {
      const adapter = this.adapters.get("codex");
      await adapter.resumeThread({ threadId: legacyThreadId, workspaceRoot, scopeId: this.scopeId(store), signal });
      await adapter.collectHistory({ threadId: legacyThreadId, signal, includeUserMessages: true,
        onEvent: event => {
          signal?.throwIfAborted();
          if (this.appendEvent(state, { ...event, threadId: legacyThreadId, backendId: "codex" })) this.saveProgress(store, state, signal);
        },
      });
      state.threads.codex = { id: legacyThreadId, syncedThrough: state.history.length };
      this.saveProgress(store, state, signal);
    }
    const current = state.threads[state.selected];
    if (current && !(replaceThread && backendId === state.selected)) {
      const sourceAdapter = this.adapters.get(state.selected);
      await sourceAdapter?.assertIdle?.({ threadId: current.id, workspaceRoot, scopeId: this.scopeId(store), signal });
      await this.collectNativeHistory({ store, state, adapter: sourceAdapter, thread: current, backendId: state.selected, signal });
    }
    if (backendId) {
      const { thread } = await this.syncThread({ store, state, backendId, workspaceRoot, replaceThread, signal });
      thread.syncedThrough = state.history.length;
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
        await adapter.resumeThread({ threadId: thread.id, workspaceRoot, scopeId: this.scopeId(store), signal });
        signal?.throwIfAborted();
      } catch (error) {
        throw new Error(`无法恢复 ${backendId} 的原线程 ${thread.id}。${error.message} 确认要另开时，请输入 /backend ${backendId} new。`, { cause: error });
      }
    } else {
      const id = await adapter.openThread({ workspaceRoot, scopeId: this.scopeId(store), signal });
      signal?.throwIfAborted();
      if (!id) throw new Error(`后端 ${backendId} 未返回线程 ID。`);
      thread = { id, syncedThrough: 0 };
      if (!replaceThread) {
        state.threads[backendId] = thread;
        this.saveProgress(store, state, signal);
      }
    }

    await this.collectNativeHistory({ store, state, adapter, thread, backendId, signal });
    const events = state.history.slice(thread.syncedThrough, through)
      .filter(event => event.backendId !== backendId || event.sourceThreadId !== thread.id);
    if (events.length) {
      try {
        await adapter.importHistory({ threadId: thread.id, events, workspaceRoot, signal });
        signal?.throwIfAborted();
      } catch (error) {
        throw new Error(`向 ${backendId} 补传历史失败。${error.message}`, { cause: error });
      }
      thread.syncedThrough = through;
      if (!replaceThread) this.saveProgress(store, state, signal);
    }
    return { adapter, thread };
  }

  appendEvent(state, event) {
    if (event.sourceId && state.history.some(record => record.backendId === event.backendId && record.sourceId === event.sourceId)) return null;
    const record = { createdAt: new Date().toISOString(), ...event, seq: state.history.length + 1 };
    state.history.push(record);
    return record;
  }

  async collectNativeHistory({ store, state, adapter, thread, backendId, signal }) {
    if (!adapter?.collectHistory) return;
    await adapter.collectHistory({
      threadId: thread.id, signal,
      onEvent: event => {
        signal?.throwIfAborted();
        if (this.appendEvent(state, { ...event, threadId: thread.id, backendId })) this.saveProgress(store, state, signal);
      },
    });
  }

  async runTurn({ bindingKey, workspaceRoot, backendId, signal, onNotice, onTarget = () => {} }) {
    const store = this.storeFor(bindingKey, workspaceRoot);
    const state = this.read(store);
    signal?.throwIfAborted();
    // Even recovery errors belong to the oldest pending input, not the channel
    // that happened to start draining this shared queue.
    if (state.inbox?.length) onTarget(state.inbox[0].replyTarget);
    // Input is already durable in inbox. Recover old output before appending the
    // next question, so a delayed native result cannot reorder the dialogue.
    const { adapter, thread } = await this.syncThread({ store, state, backendId, workspaceRoot, signal });
    signal?.throwIfAborted();
    const pending = this.read(store).inbox || [];
    // Batch only adjacent inputs with the same delivery target and turn kind.
    // Never mix replies/MCP context for Weixin, Telegram and QQ in one turn.
    const isSystem = pending[0]?.provider === "system";
    const targetKey = message => JSON.stringify([message.provider === "system", message.replyTarget]);
    const boundary = pending.findIndex(message => targetKey(message) !== targetKey(pending[0]));
    const messages = boundary < 0 ? pending : pending.slice(0, boundary);
    const replyTarget = messages.at(-1)?.replyTarget;
    onTarget(replyTarget);
    const append = event => this.appendEvent(state, { ...event, backendId });
    const toolContext = messages.at(-1)?.toolContext;
    const input = messages.map(({ replyTarget, toolContext, ...message }) => append(message));
    state.inbox = pending.slice(messages.length);
    store.write([state]);

    const output = [];
    await adapter.sendTurn({
      threadId: thread.id,
      workspaceRoot,
      scopeId: this.scopeId(store), toolContext,
      input,
      signal,
      onNotice: text => onNotice?.(text, replyTarget),
      onEvent: (event) => {
        signal?.throwIfAborted();
        const record = append({ ...event, threadId: thread.id, channelId: replyTarget?.channelId });
        if (record) {
          output.push(record);
          this.saveProgress(store, state, signal);
        }
      },
    });
    thread.syncedThrough = state.history.length;
    this.saveProgress(store, state, signal);
    return { events: output, replyTarget, isSystem };
  }
}

module.exports = { BackendHandoff };
