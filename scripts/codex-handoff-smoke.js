// Opt-in live acceptance probe. Does not start CyberBoss channels or change login.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const { BackendHandoff } = require("../src/core/backend-handoff");
const { CodexHandoffAdapter } = require("../src/adapters/backend/codex");

async function main() {
  if (!process.argv.includes("--live")) {
    console.log("此脚本会使用当前 Codex 的 ChatGPT 登录和额度。确认后运行 node scripts/codex-handoff-smoke.js --live。它只创建测试线程和临时文件，不启动手机渠道、不更改登录。");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-codex-smoke-"));
  const workspaceRoot = path.join(root, "workspace");
  fs.mkdirSync(workspaceRoot);
  const config = {
    stateDir: path.join(root, "state"),
    codexCommand: process.env.CYBERBOSS_CODEX_COMMAND || "",
    // Explicit opt-in for issue #2's shared-server reconnect acceptance.
    codexEndpoint: process.argv.includes("--shared") ? process.env.CYBERBOSS_CODEX_ENDPOINT || "" : "",
    codexModel: process.env.CYBERBOSS_CODEX_MODEL || "",
    codexModelProvider: "openai",
  };
  if (process.argv.includes("--shared") && !config.codexEndpoint) throw new Error("--shared 需要显式 CYBERBOSS_CODEX_ENDPOINT。");
  let codex = new CodexHandoffAdapter(config);
  const mock = {
    events: [],
    async openThread() { return "smoke-b"; },
    async resumeThread() {},
    async importHistory({ events }) { this.events.push(...events); },
    async sendTurn({ onEvent }) { onEvent({ kind: "message", role: "assistant", text: "好，改成周日。" }); },
  };
  const createHandoff = () => new BackendHandoff({ stateDir: config.stateDir, adapters: new Map([["codex", codex], ["b", mock]]) });
  let handoff = createHandoff();
  const scope = { bindingKey: "isolated-live-smoke", workspaceRoot };
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`测试状态和文件保留在：${root}`);
  const timeout = () => AbortSignal.timeout(120_000);
  const select = backendId => handoff.select({ ...scope, backendId, signal: timeout() });
  const ask = async (backendId, text) => {
    handoff.captureInput({ ...scope, prepared: { senderId: "smoke-user", provider: "terminal", text } });
    const result = await handoff.runTurn({ ...scope, backendId, signal: timeout(), onNotice: async notice => {
      console.log(notice);
      const answer = await terminal.question("输入 yes 同意本次操作，其他输入均拒绝：");
      const state = handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot));
      await codex.respondApproval({ threadId: state.threads.codex.id, command: answer.trim() === "yes" ? "yes" : "no" });
    } });
    const reply = result.events.filter(event => event.role === "assistant").map(event => event.text).join("\n");
    if (reply) console.log(`${backendId}: ${reply}`);
    return reply;
  };
  try {
    await codex.ready(timeout());
    const account = await codex.request("account/read", { refreshToken: false }, timeout());
    if (account.result?.account?.type !== "chatgpt") throw new Error("需要当前 Codex 已登录 ChatGPT 账号；脚本不会替你登录或切换账号。");
    await select("codex");
    const original = handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot)).threads.codex.id;
    console.log("已建立测试线程，开始文件与命令验证。");
    await ask("codex", "我们周六看电影。请在当前工作目录新建 movie.txt，正文只写周六，读取确认；然后运行 node -e \"process.stdout.write('smoke-ok')\"。只使用当前目录和本机命令，不联网，不调用 MCP 或其他外部服务。完成后简短回复。");
    if (fs.readFileSync(path.join(workspaceRoot, "movie.txt"), "utf8").trim() !== "周六") throw new Error("文件检查未通过。");
    const first = handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot));
    if (!first.history.some(event => event.toolName === "commandExecution" && event.output?.text?.includes("smoke-ok") && event.output.exitCode === 0)) {
      throw new Error("没有取得成功的命令输出，请检查保留的原始记录。");
    }
    await select("b");
    if (!mock.events.some(event => event.toolName === "commandExecution" && event.output?.text?.includes("smoke-ok"))) {
      throw new Error("模拟 B 未收到 Codex 的工具结果。");
    }
    await ask("b", "改成周日");
    console.log("模拟 B 已收到工具结果，开始切回原 Codex 线程。");
    await select("codex");
    const answer = await ask("codex", "最后定在哪天？只回答周日或周六。");
    const final = handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot));
    if (final.threads.codex.id !== original || !answer.includes("周日")) throw new Error("原线程恢复或周日回答未通过，请检查测试记录。");
    const receiptPath = path.join(codex.directory(original), "imports.json");
    const receipt = fs.readFileSync(receiptPath, "utf8");
    console.log("切回回答通过，开始关闭连接并验证重启恢复。");
    await codex.close();
    codex = new CodexHandoffAdapter(config);
    handoff = createHandoff();
    if (handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot)).selected !== "codex") throw new Error("重启后后端选择丢失。");
    const confirmed = await ask("codex", "再确认一次，最后定在哪天？只回答周日或周六。");
    const restored = handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot));
    if (restored.threads.codex.id !== original || !confirmed.includes("周日")) throw new Error("重启后原线程或交接内容未恢复。");
    if (fs.readFileSync(receiptPath, "utf8") !== receipt) throw new Error("再次确认时发生了意外补传。");
    console.log("通过：文件、命令结果、Codex → 模拟 B → Codex、重启后原线程和选择恢复、确认时没有重复补传。测试线程与记录保留，未自动删除。");
  } finally {
    terminal.close();
    await codex.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
