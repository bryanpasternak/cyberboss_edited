const { createHash } = require("node:crypto");
const { stateFile } = require("./gpt-responses");

const DIARY = "cyberboss_diary_append";
const THOUGHT = "cyberboss_telegram_inner_monologue_send";

function definition(name, description) {
  return { type: "function", name, description, strict: true,
    parameters: { type: "object", properties: { text: { type: "string" } },
      required: ["text"], additionalProperties: false } };
}

function availableTools(toolContext) {
  const tools = [definition(DIARY, "把日记正文追加到今天的本地日记，默认不向聊天发送。每轮最多一次。")];
  if (toolContext?.channelId === "telegram" && /^tg:-?\d+$/.test(toolContext.contextToken) &&
      toolContext.externalUserId === toolContext.contextToken.slice(3)) {
    tools.push(definition(THOUGHT, "写一段给对方看的原创碎碎念，单独发送到当前 Telegram 折叠小窗。不是内部推理。每轮最多一次。"));
  }
  return tools;
}

// Reserve one slot per kind and inbound turn before any side effect. An
// interrupted send may already have reached Telegram. Never retry it blindly.
async function performTool(call, tools, turn, host, stateDir) {
  const { scopeId, toolContext, workspaceRoot, signal, input, onEvent } = turn;
  if (!host || !call.call_id || !tools.some(tool => tool.name === call.name)) {
    throw new Error("本轮未开放该 GPT 工具。");
  }
  let args;
  try { args = JSON.parse(call.arguments); }
  catch { throw new Error("GPT 工具参数不是有效 JSON。"); }
  if (typeof args?.text !== "string" || !args.text.trim() || Object.keys(args).length !== 1) {
    throw new Error("GPT 工具只接受非空正文。");
  }
  const identity = input.map(e => [e.provider, e.channelId, e.messageId || e.seq]);
  const id = createHash("sha256").update(JSON.stringify([toolContext.externalUserId, identity, call.name])).digest("hex");
  const receipt = stateFile(stateDir, scopeId, "effects/" + id);
  const prior = receipt.read()[0];
  if (prior?.done) return "本轮该工具已完成，不会重复执行。";
  if (prior) throw new Error("上次工具执行结果不确定，请先核对日记或 TG，未重复执行。");
  signal?.throwIfAborted();
  receipt.write([{ done: false }]);
  let result;
  try {
    result = await host.invokeTool(call.name, { text: args.text }, {
      ...toolContext, workspaceRoot, runtimeId: "gpt",
    });
  } catch {
    onEvent({ kind: "tool", toolName: call.name, sourceId: "gpt-tool:" + id, status: "unconfirmed" });
    throw new Error("工具执行结果未确认，请核对日记或 TG，未自动重试。");
  }
  const output = call.name === DIARY
    ? { written: true, filePath: result.data.filePath, body: result.data.body }
    : { sent: true, text: result.data.text };
  receipt.write([{ done: true, output }]);
  signal?.throwIfAborted();
  onEvent({ kind: "tool", toolName: call.name, sourceId: "gpt-tool:" + id, input: args, output });
  return call.name === DIARY ? "日记已写入。" : "碎碎念已发送，不要在普通回复中复述。";
}

module.exports = { availableTools, performTool };
