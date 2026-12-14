const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GptBackend } = require("../src/adapters/backend/gpt");

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--live") {
    console.log("未联网。加 --live 会用 GPT 专用密钥付费请求一次，只发基础提示和固定测试句，不带历史、人设、SM 或工具。");
    return;
  }
  const root = process.env.CYBERBOSS_STATE_DIR || path.join(os.homedir(), ".cyberboss");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-gpt-smoke-"));
  try {
    const gpt = new GptBackend({
      stateDir,
      handoffGptApiKey: process.env.CYBERBOSS_HANDOFF_GPT_API_KEY?.trim(),
      handoffGptKeyFile: process.env.CYBERBOSS_HANDOFF_GPT_KEY_FILE ||
        path.join(root, "backend-secrets", "gpt.dpapi"),
    });
    const scopeId = "smoke";
    await gpt.sendTurn({
      scopeId, signal: AbortSignal.timeout(60000),
      context: { messages: [], options: { ...gpt.contextDefaults, effort: "low" } },
      input: [{ role: "user", text: "这是连通性检查，请只回复 OK。" }],
      onEvent() { console.log(gpt.model + " 已返回有效文本。\n" + gpt.client.usageText(scopeId)); },
    });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
