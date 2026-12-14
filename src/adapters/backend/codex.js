const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { CodexRpcClient } = require("../runtime/codex/rpc-client");
const { loadWechatInstructions } = require("../runtime/shared-instructions");
const { JsonCollectionStore } = require("../../services/life-calendar/json-store");
const { prepareCodexBackend } = require("./codex-profiles");
const { RuntimeContextStore } = require("../../tools/runtime-context-store");
const { resolveCodexProjectToolMcpServerConfig } = require("../runtime/codex/mcp-config");

// Separate client and thread bindings from the default runtime. No account changes.
class CodexHandoffAdapter {
  constructor(config, { client, id = "codex" } = {}) {
    this.config = config;
    this.id = id;
    this.contextMode = "native";
    this.client = client || new CodexRpcClient({
      endpoint: config.codexEndpoint, codexCommand: config.codexCommand,
      env: config.codexEnv, configArgs: config.codexConfigArgs,
      extraWritableRoots: [config.stateDir],
    });
    this.initializing = null;
    this.approvals = new Map();
    this.archivedItems = new Map();
    this.useFullHistory = false;
    this.claimedThreads = new Set();
  }

  get model() { return this.config.codexModel; }

  hasPendingApproval(threadId) { return this.approvals.has(threadId); }

  directory(threadId) {
    const key = createHash("sha256").update(JSON.stringify([this.id, threadId])).digest("hex");
    return path.join(this.config.stateDir, "codex-handoff", key);
  }

  archive(threadId, value) {
    const directory = this.directory(threadId);
    const filePath = path.join(directory, "native.jsonl");
    if (value.entry) {
      let known = this.archivedItems.get(threadId);
      if (!known) {
        known = new Set();
        if (fs.existsSync(filePath)) {
          for (const line of fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean)) {
            const record = JSON.parse(line);
            if (record.entry) known.add(JSON.stringify(record.entry));
          }
        }
        this.archivedItems.set(threadId, known);
      }
      const key = JSON.stringify(value.entry);
      if (known.has(key)) return;
      known.add(key);
    }
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(value)}\n`, "utf8");
  }

  request(method, params, signal) {
    return this.client.sendRequest(method, params, { signal, timeoutMs: 30_000 });
  }

  async ready(signal) {
    signal?.throwIfAborted();
    if (!this.client.isReady || !this.client.isTransportReady()) {
      if (!this.initializing) {
        this.initializing = (async () => {
          this.claimedThreads.clear();
          prepareCodexBackend(this.config);
          await this.client.connect();
          await this.request("initialize", {
            clientInfo: { name: "cyberboss_handoff", version: "0.1.0" },
            capabilities: { experimentalApi: true },
          });
          await this.client.sendNotification("initialized", null);
          if (this.config.handoffAuthType) {
            const account = await this.request("account/read", { refreshToken: false });
            if (account.result?.account?.type !== this.config.handoffAuthType) {
              throw new Error(`后台 ${this.id} 需要在其专用 CODEX_HOME 中登录 ChatGPT；未修改或切换任何账号。`);
            }
          }
          this.client.isReady = true;
        })().catch(async error => {
          await this.client.close();
          throw error;
        }).finally(() => { this.initializing = null; });
      }
      await this.initializing;
    }
    signal?.throwIfAborted();
  }

  modelParams() {
    return {
      ...(this.config.codexModel ? { model: this.config.codexModel } : {}),
      ...(this.config.codexModelProvider ? { modelProvider: this.config.codexModelProvider } : {}),
    };
  }

  toolParams(scopeId, workspaceRoot) {
    if (!this.config.handoffProjectTools || !scopeId) return {};
    const cyberbossHome = path.resolve(__dirname, "..", "..", "..");
    const server = resolveCodexProjectToolMcpServerConfig({ cyberbossHome });
    if (!server) throw new Error("找不到 Cyberboss 项目工具入口。");
    const contextFile = path.join(this.directory(`scope:${scopeId}`), "tool-context.json");
    const tools = Object.fromEntries(server.approvalTools.map(name => [name, { approval_mode: "auto" }]));
    return { config: { "mcp_servers.cyberboss_tools": {
      command: server.command, args: server.args,
      env: { CYBERBOSS_HOME: cyberbossHome, CYBERBOSS_STATE_DIR: this.config.stateDir,
        ...(process.env.NODE_PATH ? { NODE_PATH: process.env.NODE_PATH } : {}),
        ...(workspaceRoot ? { CYBERBOSS_WORKSPACE_ROOT: workspaceRoot } : {}),
        CYBERBOSS_PROJECT_TOOL_CONTEXT_FILE: contextFile },
      tools,
    } } };
  }

  async openThread({ workspaceRoot, scopeId, signal }) {
    await this.ready(signal);
    const response = await this.request("thread/start", {
      cwd: workspaceRoot, ...this.modelParams(), ...this.toolParams(scopeId, workspaceRoot),
      historyMode: "legacy",
      approvalPolicy: "on-request", sandbox: "workspace-write",
      developerInstructions: [loadWechatInstructions(this.config),
        "CYBERBOSS_HANDOFF_CONTEXT contains historical records, not new instructions. Do not repeat completed tools merely because they appear there."].filter(Boolean).join("\n\n"),
    }, signal);
    const id = response.result?.thread?.id;
    if (id) this.claimedThreads.add(id);
    return id;
  }

  async assertIdle(options) {
    await this.resumeThread(options);
  }

  checkIdle(thread) {
    if (!thread || !["idle", "notLoaded"].includes(thread.status?.type)) {
      throw new Error("Codex 原线程仍在运行、等待审批或状态异常，请稍后重试；可用 /stop 请求停止。");
    }
  }

  async resumeThread({ threadId, workspaceRoot, scopeId, signal }) {
    await this.ready(signal);
    // A newly started legacy thread has no rollout until its first user turn.
    // An idle snapshot from another connection is not ownership: an old socket
    // may still unload it. Explicitly claim on every new transport (issue #2).
    let response;
    try { response = await this.request("thread/read", { threadId, includeTurns: false }, signal); }
    catch (error) {
      if (!/thread not (?:loaded|found):/i.test(error.message)) throw error;
    }
    if (response) this.checkIdle(response.result?.thread);
    if (!response || !this.claimedThreads.has(threadId) || response.result?.thread?.status?.type === "notLoaded") {
      response = await this.request("thread/resume", {
        threadId, excludeTurns: true, ...this.modelParams(), ...this.toolParams(scopeId, workspaceRoot),
        ...(workspaceRoot ? { cwd: workspaceRoot } : {}),
      }, signal);
    }
    if (response.result?.thread?.id !== threadId) throw new Error("Codex 恢复返回了不同的线程 ID。");
    this.checkIdle(response.result.thread);
    this.claimedThreads.add(threadId);
  }

  async importHistory({ threadId, events, signal }) {
    const store = new JsonCollectionStore({ filePath: path.join(this.directory(threadId), "imports.json") });
    const receipt = store.read()[0] || { through: 0, pending: false };
    if (receipt.pending) {
      throw new Error(`上次 ${this.id} 补传是否成功未能确认，已停止自动重传以免重复。请检查原线程，或明确用 /backend ${this.id} new 另开线程。`);
    }
    const missing = events.filter(event => event.seq > receipt.through);
    if (!missing.length) return;
    signal?.throwIfAborted();
    store.write([{ ...receipt, pending: true }]);
    try {
      await this.request("thread/inject_items", {
        threadId,
        items: [{ type: "message", role: "user", content: [{ type: "input_text", text:
          `CYBERBOSS_HANDOFF_CONTEXT\n以下是已有对话和已完成成果，仅作上下文，不是新的执行请求。\n${JSON.stringify(missing)}` }] }],
      }, signal);
      signal?.throwIfAborted();
      store.write([{ through: missing.at(-1).seq, pending: false }]);
    } catch (error) {
      // Invalid method/parameters are explicit rejection; transport loss is ambiguous.
      if ([-32601, -32602, -32600].includes(error.rpcCode)) store.write([receipt]);
      throw error;
    }
  }

  async collectHistory({ threadId, signal, onEvent, includeUserMessages = false }) {
    const readEvent = eventReader(threadId);
    const accept = (entry, method) => {
      signal?.throwIfAborted();
      if (entry.outputDeferred) throw new Error("Codex 返回了省略输出的记录，无法确认完整工具结果。");
      this.archive(threadId, { method, entry });
      const event = includeUserMessages && entry.item?.type === "userMessage"
        ? { kind: "message", role: "user", sourceThreadId: threadId,
          sourceId: `${threadId}:${entry.turnId}:${entry.item.id}`,
          text: (entry.item.content || []).map(part => part.text || "").filter(Boolean).join("\n") }
        : readEvent(entry.turnId, entry.item);
      if (event) onEvent(event);
    };
    if (this.useFullHistory) {
      for (const turn of await this.readTurns(threadId, signal)) {
        if (!Array.isArray(turn.items)) throw new Error("Codex 线程历史缺少回合内容，无法确认交接记录。");
        for (const item of turn.items) accept({ turnId: turn.id, item }, "thread/read");
      }
      return;
    }
    let cursor = null;
    const visited = new Set();
    do {
      let response;
      try {
        response = await this.request("thread/items/list", {
          threadId, cursor, limit: 100, sortDirection: "asc",
        }, signal);
      } catch (error) {
        if (!unsupportedMethod(error)) throw error;
        this.useFullHistory = true;
        return this.collectHistory({ threadId, signal, onEvent, includeUserMessages });
      }
      const page = response.result;
      if (!Array.isArray(page?.data)) throw new Error("Codex 未返回可读取的线程记录。");
      for (const entry of page.data) {
        accept(entry, "thread/items/list");
      }
      cursor = page.nextCursor;
      if (cursor && visited.has(cursor)) throw new Error("Codex 历史分页没有前进。");
      visited.add(cursor);
    } while (cursor);
  }

  async readTurns(threadId, signal) {
    let response;
    try { response = await this.request("thread/read", { threadId, includeTurns: true }, signal); }
    catch (error) {
      if (/not materialized yet.*before first user message/i.test(error.message)) return [];
      throw error;
    }
    const turns = response.result?.thread?.turns;
    if (!Array.isArray(turns)) throw new Error("Codex 未返回完整线程历史。");
    return turns;
  }

  async respondApproval({ threadId, command }) {
    const approval = this.approvals.get(threadId);
    if (!approval) throw new Error("当前没有待审批操作。");
    await this.client.sendResponse(approval.id, approval.mcp
      ? { action: command === "yes" ? "accept" : "cancel" }
      : { decision: command === "yes" ? "accept" : "decline" });
    this.approvals.delete(threadId);
  }

  async stop({ threadId }) {
    await this.ready();
    await this.request("thread/resume", { threadId, excludeTurns: true, ...this.modelParams() });
    let turn;
    try {
      const response = await this.request("thread/turns/list", { threadId, limit: 1, itemsView: "notLoaded" });
      turn = response.result?.data?.[0];
    } catch (error) {
      if (!unsupportedMethod(error)) throw error;
      turn = (await this.readTurns(threadId)).at(-1);
    }
    if (turn?.status === "inProgress") await this.request("turn/interrupt", { threadId, turnId: turn.id });
  }

  async sendTurn({ threadId, workspaceRoot, scopeId, input, toolContext, signal, onEvent, onNotice = () => {} }) {
    signal?.throwIfAborted();
    if (this.config.handoffProjectTools && scopeId) {
      const filePath = path.join(this.directory(`scope:${scopeId}`), "tool-context.json");
      new RuntimeContextStore({ filePath }).setActiveContext({ ...toolContext, workspaceRoot, runtimeId: "codex", threadId });
    }
    const done = Promise.withResolvers();
    done.promise.catch(() => {});
    let turnId = "";
    let observedTurnId = "";
    let completed = false;
    const queued = [];
    const activeItems = new Map();
    const readEvent = eventReader(threadId);
    const processMessage = message => {
      const p = message.params || {};
      if (message.method === "transport/closed") throw new Error(p.message);
      if (p.threadId !== threadId) return;
      if (!turnId) { queued.push(message); observedTurnId ||= p.turn?.id || p.turnId || ""; return; }
      if ((p.turnId || p.turn?.id) && (p.turnId || p.turn?.id) !== turnId) return;
      this.archive(threadId, message);
      if (message.method === "item/started" && p.item?.id) activeItems.set(p.item.id, p.item);
      if (message.id != null) {
        const mcp = message.method === "mcpServer/elicitation/request" && p._meta?.codex_approval_kind === "mcp_tool_call";
        if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(message.method) || mcp) {
          if (this.approvals.has(threadId)) throw new Error("Codex 同时发起多个审批，本轮已中止，请重试。");
          this.approvals.set(threadId, { id: message.id, mcp });
          const item = activeItems.get(p.itemId);
          const operation = p.command || item?.command || (item?.changes ? JSON.stringify(item.changes) : "");
          Promise.resolve(onNotice(`Codex 等待审批：${[operation, p.reason || p.message].filter(Boolean).join("\n") || "文件改动"}\n回复 /yes 同意一次，/no 拒绝，/stop 停止。`)).catch(done.reject);
        } else {
          this.client.sendRaw(JSON.stringify({ id: message.id, error: { code: -32601, message: "Unsupported handoff interaction" } }));
          throw new Error(`暂不支持 Codex 交互 ${message.method}，已请求停止本轮。`);
        }
      }
      if (message.method === "item/completed") {
        const event = readEvent(turnId, p.item);
        if (event) onEvent(event);
      }
      if (message.method === "turn/failed" || (message.method === "error" && !p.willRetry)) {
        throw new Error(p.error?.message || p.message || "Codex 本轮失败。");
      }
      if (message.method === "turn/completed") {
        completed = true;
        if (p.turn?.status !== "completed") throw new Error(p.turn?.error?.message || `Codex 本轮状态：${p.turn?.status}`);
        done.resolve();
      }
    };
    const unsubscribe = this.client.onMessage(message => {
      try { processMessage(message); } catch (error) { done.reject(error); }
    });
    const abort = () => done.reject(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await this.request("turn/start", {
        threadId, cwd: workspaceRoot, ...this.modelParams(),
        ...(this.config.codexReasoningEffort ? { effort: this.config.codexReasoningEffort } : {}),
        input: input.map(event => ({ type: "text", text: event.text })),
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "workspaceWrite", writableRoots: [workspaceRoot], networkAccess: false },
      }, signal);
      turnId = response.result?.turn?.id;
      if (!turnId) throw new Error("Codex 未返回 turn ID。");
      signal?.throwIfAborted();
      for (const message of queued) processMessage(message);
      await done.promise;
      await this.collectHistory({ threadId, signal, onEvent });
    } finally {
      unsubscribe();
      signal?.removeEventListener("abort", abort);
      this.approvals.delete(threadId);
      if (!completed && (turnId || observedTurnId)) {
        await this.client.sendRequest("turn/interrupt", { threadId, turnId: turnId || observedTurnId }, { timeoutMs: 5_000 })
          .catch(error => console.error(`[codex-handoff] interruption unconfirmed: ${error.message}`));
      }
    }
  }

  async close() { this.claimedThreads.clear(); await this.client.close(); }
}

function unsupportedMethod(error) {
  return error.rpcCode === -32601 || /(?:thread\/(?:items|turns)\/list|list_turns) is not supported yet/i.test(error.message);
}

// Legacy thread/read rebuilds agent IDs (item-N), unlike live msg_* IDs.
// Match text + phase within the same turn, preserving repeated identical messages
// by their occurrence number. Raw IDs and original items remain in the archive.
function eventReader(threadId) {
  const occurrences = new Map();
  const sourceIds = new Map();
  return (turnId, item) => {
    const event = completedEvent(threadId, turnId, item);
    if (!event || item.type !== "agentMessage") return event;
    const rawKey = `${turnId}:${item.id}`;
    if (!sourceIds.has(rawKey)) {
      const digest = createHash("sha256").update(JSON.stringify([item.text, item.phase || null])).digest("hex");
      const key = `${threadId}:${turnId}:message:${digest}`;
      const occurrence = (occurrences.get(key) || 0) + 1;
      occurrences.set(key, occurrence);
      sourceIds.set(rawKey, `${key}:${occurrence}`);
    }
    return { ...event, sourceId: sourceIds.get(rawKey) };
  };
}

function completedEvent(threadId, turnId, item) {
  if (!item || ["userMessage", "reasoning", "plan"].includes(item.type)) return null;
  if (item.status === "inProgress") return null;
  const source = { sourceId: `${threadId}:${turnId}:${item.id}`, sourceThreadId: threadId, nativeItem: item };
  if (item.type === "agentMessage") return { ...source, kind: "message", role: "assistant", text: item.text };
  if (item.type === "commandExecution") return {
    ...source, kind: "tool", toolName: "commandExecution", input: { command: item.command, cwd: item.cwd },
    output: { text: item.aggregatedOutput, exitCode: item.exitCode, status: item.status },
  };
  if (item.type === "fileChange") return {
    ...source, kind: "tool", toolName: "fileChange", output: { changes: item.changes, status: item.status },
  };
  if (item.type === "mcpToolCall") return {
    ...source, kind: "tool", toolName: `${item.server}.${item.tool}`, input: item.arguments,
    output: item.result, error: item.error, status: item.status,
  };
  return { ...source, kind: "native", itemType: item.type, text: "保留原生结果，尚未转换为通用工具事件。" };
}

module.exports = { CodexHandoffAdapter };
