const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JsonCollectionStore } = require("../src/services/life-calendar/json-store");

// Only inspect already imported Codex user events. Never scan native session
// files or guess where an arbitrary SM prompt ends and private chat begins.
function draftFromLedger(state) {
  const thread = state?.threads?.codex?.id;
  if (!thread) return "";
  for (const event of state.history.toReversed()) {
    if (event.backendId !== "codex" || event.sourceThreadId !== thread || event.role !== "user") continue;
    const text = event.text.replaceAll("\r\n", "\n");
    if (text.startsWith("WECHAT SESSION INSTRUCTIONS REFRESH\nRe-read and adopt")) {
      return text.split("\n\n").slice(1).join("\n\n").trim();
    }
    if (!text.startsWith("WECHAT SESSION INSTRUCTIONS\nThese instructions define")) continue;
    const end = text.indexOf("\n\nCurrent user message:\n");
    if (end < 0) return "";
    return text.slice(0, end).split("\n\n").slice(2).join("\n\n").trim();
  }
  return "";
}

function exportDraft(stateDir, prefix = "") {
  const root = path.join(stateDir, "backend-handoff");
  const scopes = fs.existsSync(root) ? fs.readdirSync(root)
    .filter(name => /^[a-f0-9]{64}\.json$/.test(name) && name.startsWith(prefix))
    .map(name => name.slice(0, 64)) : [];
  if (!scopes.length) throw new Error("未找到会话账本。请核对状态目录和 /backend 的会话编号。");
  if (scopes.length > 1) throw new Error("有多个会话，请在 --export 后加上 /backend 显示的会话编号。");
  const id = scopes[0];
  const state = new JsonCollectionStore({ filePath: path.join(root, id + ".json") }).read()[0];
  const directory = path.join(root, "gpt", id);
  const draft = draftFromLedger(state);
  if (!draft) throw new Error("未识别到标准 Codex 开场设定。可手动把人设段落另存到 " + path.join(directory, "persona.md"));
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "persona.draft.md");
  fs.writeFileSync(file, draft + "\n", { flag: "wx", mode: 0o600 });
  return file;
}

if (require.main === module) {
  if (process.argv[2] !== "--export") {
    console.log("未读取账本。使用 --export [会话编号] 在本地生成候选草稿，不联网，不启用。");
  } else {
    try {
      const file = exportDraft(process.env.CYBERBOSS_STATE_DIR || path.join(os.homedir(), ".cyberboss"), process.argv[3]);
      console.log("已生成本地草稿 " + file + "\n请先删除操作说明、记忆和不想发送的内容，再另存为同目录的 persona.md。");
    } catch (error) {
      console.error(error.code === "EEXIST" ? "草稿已存在，未覆盖。" : error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { exportDraft };
