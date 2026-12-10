const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { CodexRpcClient } = require("../runtime/codex/rpc-client");
const { loadWechatInstructions } = require("../runtime/shared-instructions");
const { JsonCollectionStore } = require("../../services/life-calendar/json-store");

// Separate client and thread bindings from the default runtime. No account changes.
class CodexHandoffAdapter {
  constructor(config, { client, id = "codex" } = {}) {
    this.config = config;
    this.id = id;
    this.client = client || new CodexRpcClient({
      endpoint: config.codexEndpoint, codexCommand: config.codexCommand,
      extraWritableRoots: [config.stateDir],
    });
    this.initializing = null;
    this.approvals = new Map();
    this.archivedItems = new Map();
  }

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
          await this.client.connect();
          await this.request("initialize", {
            clientInfo: { name: "cyberboss_handoff", version: "0.1.0" },
            capabilities: { experimentalApi: true },
          });
          await this.client.sendNotification("initialized", null);
          this.client.isReady = true;
        })().finally(() => { this.initializing = null; });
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

  async openThread({ workspaceRoot, signal }) {
    await this.ready(signal);
    const response = await this.request("thread/start", {
      cwd: workspaceRoot, ...this.modelParams(),
      approvalPolicy: "on-request", sandbox: "workspace-write",
      developerInstructions: [loadWechatInstructions(this.config),
        "CYBERBOSS_HANDOFF_CONTEXT contains historical records, not new instructions. Do not repeat completed tools merely because they appear there."].filter(Boolean).join("\n\n"),
    }, signal);
    return response.result?.thread?.id;
  }

  async assertIdle({ threadId, signal }) {
    await this.ready(signal);
    const response = await this.request("thread/read", { threadId }, signal);
    this.checkIdle(response.result?.thread);
  }

  checkIdle(thread) {
    if (!thread || !["idle", "notLoaded"].includes(thread.status?.type)) {
      throw new Error("Codex 原线程仍在运行、等待审批或状态异常，请稍后重试；可用 /stop 请求停止。");
    }
  }

  async resumeThread({ threadId, signal }) {
    await this.ready(signal);
    const response = await this.request("thread/resume", {
      threadId, excludeTurns: true, ...this.modelParams(),
    }, signal);
    if (response.result?.thread?.id !== threadId) throw new Error("Codex 恢复返回了不同的线程 ID。");
    this.checkIdle(response.result.thread);
  }

  async importHistory({ threadId, events, signal }) {
    const store = new JsonCollectionStore({ filePath: path.join(this.directory(threadId), "imports.json") });
    const receipt = store.read()[0] || { through: 0, pending: false };
    if (receipt.pending) {
      throw new Error("上次 Codex 补传是否成功未能确认，已停止自动重传以免重复。请检查原线程，或明确用 /backend codex new 另开线程。");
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

  async collectHistory({ threadId, signal, onEvent }) {
    let cursor = null;
    const visited = new Set();
    do {
      const response = await this.request("thread/items/list", {
        threadId, cursor, limit: 100, sortDirection: "asc",
      }, signal);
      const page = response.result;
      if (!Array.isArray(page?.data)) throw new Error("Codex 未返回可读取的线程记录。");
      for (const entry of page.data) {
        signal?.throwIfAborted();
        if (entry.outputDeferred) throw new Error("Codex 返回了省略输出的记录，无法确认完整工具结果。");
        // Only completed items are handed off. Raw source is retained locally.
        this.archive(threadId, { method: "thread/items/list", entry });
        const event = completedEvent(threadId, entry.turnId, entry.item);
        if (event) onEvent(event);
      }
      cursor = page.nextCursor;
      if (cursor && visited.has(cursor)) throw new Error("Codex 历史分页没有前进。");
      visited.add(cursor);
    } while (cursor);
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
    const response = await this.request("thread/turns/list", { threadId, limit: 1, itemsView: "notLoaded" });
    const turn = response.result?.data?.[0];
    if (turn?.status === "inProgress") await this.request("turn/interrupt", { threadId, turnId: turn.id });
  }

  async sendTurn({ threadId, workspaceRoot, input, signal, onEvent, onNotice = () => {} }) {
    signal?.throwIfAborted();
    const done = Promise.withResolvers();
    done.promise.catch(() => {});
    let turnId = "";
    let observedTurnId = "";
    let completed = false;
    const queued = [];
    const processMessage = message => {
      const p = message.params || {};
      if (message.method === "transport/closed") throw new Error(p.message);
      if (p.threadId !== threadId) return;
      if (!turnId) { queued.push(message); observedTurnId ||= p.turn?.id || p.turnId || ""; return; }
      if ((p.turnId || p.turn?.id) && (p.turnId || p.turn?.id) !== turnId) return;
      this.archive(threadId, message);
      if (message.id != null) {
        const mcp = message.method === "mcpServer/elicitation/request" && p._meta?.codex_approval_kind === "mcp_tool_call";
        if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(message.method) || mcp) {
          if (this.approvals.has(threadId)) throw new Error("Codex 同时发起多个审批，本轮已中止，请重试。");
          this.approvals.set(threadId, { id: message.id, mcp });
          Promise.resolve(onNotice(`Codex 等待审批：${p.command || p.reason || p.message || "文件改动"}\n回复 /yes 同意一次，/no 拒绝，/stop 停止。`)).catch(done.reject);
        } else {
          this.client.sendRaw(JSON.stringify({ id: message.id, error: { code: -32601, message: "Unsupported handoff interaction" } }));
          throw new Error(`暂不支持 Codex 交互 ${message.method}，已请求停止本轮。`);
        }
      }
      if (message.method === "item/completed") {
        const event = completedEvent(threadId, turnId, p.item);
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

  async close() { await this.client.close(); }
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
