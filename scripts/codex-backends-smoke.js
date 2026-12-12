// Explicit paid, live test. No channel polling, deployment or global config edits.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const readline = require("node:readline/promises");
const { BackendHandoff } = require("../src/core/backend-handoff");
const { CodexHandoffAdapter } = require("../src/adapters/backend/codex");
const { createCodexBackendConfigs } = require("../src/adapters/backend/codex-profiles");

async function main() {
  if (!process.argv.includes("--live")) {
    console.log("授权后运行 node scripts/codex-backends-smoke.js --live：使用现有 ChatGPT 登录和 DS Key/额度，在临时目录验证两个真实后台。不会启动聊天渠道或更改登录。审批一律拒绝；只验证沙箱内工具。记录保留在输出的临时目录。");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-two-codex-smoke-"));
  const workspaceRoot = path.join(root, "workspace");
  fs.mkdirSync(workspaceRoot);
  const config = {
    stateDir: path.join(root, "state"), codexCommand: process.env.CYBERBOSS_CODEX_COMMAND,
    handoffCodexHome: process.env.CYBERBOSS_HANDOFF_CODEX_HOME,
    handoffCodexModel: process.env.CYBERBOSS_HANDOFF_CODEX_MODEL || process.env.CYBERBOSS_CODEX_MODEL,
    handoffDsModel: process.env.CYBERBOSS_HANDOFF_DS_MODEL,
    handoffDsKeyFile: process.env.CYBERBOSS_HANDOFF_DS_KEY_FILE || path.join(os.homedir(), ".cyberboss", "backend-secrets", "deepseek.dpapi"),
  };
  const profiles = createCodexBackendConfigs(config);
  // No project MCP during the paid smoke: it must not contact user channels.
  for (const profile of profiles.values()) profile.handoffProjectTools = false;
  let adapters, handoff;
  const reset = () => {
    adapters = new Map([...profiles].map(([id, profile]) => [id, new CodexHandoffAdapter(profile, { id })]));
    handoff = new BackendHandoff({ stateDir: config.stateDir, adapters });
  };
  reset();
  const terminal = process.argv.includes("--interactive")
    ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const scope = { bindingKey: "two-provider-smoke", workspaceRoot };
  const state = () => handoff.read(handoff.storeFor(scope.bindingKey, workspaceRoot));
  const select = backendId => handoff.select({ ...scope, backendId, signal: AbortSignal.timeout(120000) });
  const ask = async (backendId, text) => {
    handoff.captureInput({ ...scope, prepared: { senderId: "smoke", provider: "terminal", text } });
    const result = await handoff.runTurn({ ...scope, backendId, signal: AbortSignal.timeout(180000),
      onNotice: async notice => {
        let command = "no";
        if (terminal) {
          console.log(notice);
          command = (await terminal.question("仅审核本轮测试目录内的文件/命令；输入 yes 同意一次，其他输入拒绝：")).trim() === "yes" ? "yes" : "no";
        }
        await adapters.get(backendId).respondApproval({ threadId: state().threads[backendId].id, command });
      },
    });
    return result.events.filter(event => event.role === "assistant").map(event => event.text).join("\n");
  };
  console.log(`隔离测试目录：${root}`);
  try {
    await select("codex");
    const original = state().threads.codex.id;
    await ask("codex", "我们约定周六看电影。请在当前工作目录创建 movie.txt，正文只写周六；运行 node -e \"process.stdout.write('handoff-smoke-ok')\"。仅使用当前目录文件和本机命令，不联网、不调用 MCP、不读取任何凭据或其他目录。完成后简短确认。");
    assert.equal(fs.readFileSync(path.join(workspaceRoot, "movie.txt"), "utf8").trim(), "周六");
    assert.ok(state().history.some(event => event.toolName === "commandExecution" && event.output?.text?.includes("handoff-smoke-ok") && event.output.exitCode === 0));
    console.log("Codex 文件与命令成果通过。");
    await select("ds");
    const dsId = state().threads.ds.id;
    const changed = await ask("ds", "安排改成周日。请将当前工作目录 movie.txt 改为周日，并读取确认；仅使用当前目录，不联网、不调用 MCP、不读取任何凭据。回复周日。");
    assert.match(changed, /周日/);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, "movie.txt"), "utf8").trim(), "周日");
    assert.ok(state().history.some(event => event.backendId === "ds" && event.kind === "tool"));
    await select("codex");
    assert.match(await ask("codex", "根据刚才的聊天，最后约定哪天看电影？只回答周六或周日；不用工具。"), /周日/);
    assert.equal(state().threads.codex.id, original);
    const receiptFile = path.join(adapters.get("codex").directory(original), "imports.json");
    const receipt = fs.readFileSync(receiptFile, "utf8");
    console.log("Codex → DS → Codex 的原线程与上下文接续通过。");
    for (const adapter of adapters.values()) await adapter.close();
    reset();
    assert.equal(state().selected, "codex");
    assert.match(await ask("codex", "再确认，约定哪天看电影？只回答周六或周日；不用工具。"), /周日/);
    assert.equal(state().threads.codex.id, original);
    assert.equal(fs.readFileSync(receiptFile, "utf8"), receipt);
    await select("ds");
    assert.equal(state().threads.ds.id, dsId);
    assert.match(await ask("ds", "最后约定哪天看电影？只回答周六或周日；不用工具。"), /周日/);
    console.log("通过：两个真实后台、文件与命令、双向接续、重启恢复原线程、无重复补传。未启动渠道或部署。");
  } finally {
    terminal?.close();
    for (const adapter of adapters.values()) await adapter.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
