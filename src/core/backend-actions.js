const { resolveSystemReplyDelivery } = require("./stream-delivery");

// Recognize only project tools, including older short MCP names. Never send
// native arguments, output blobs, paths, error details or destination IDs.
function toolStatus(event, current) {
  const match = /^(?:cyberboss_tools\.(?:cyberboss_)?|cyberboss_)(diary_append|telegram_inner_monologue_send)$/.exec(event.toolName);
  if (!match) return "";
  const diary = match[1] === "diary_append";
  const result = event.output;
  const data = result?.structuredContent ?? result;
  const flag = diary ? data?.written : data?.sent;
  const status = event.status ?? result?.status;
  const failed = event.error || result?.isError || result?.is_error || data?.isError || data?.error ||
    flag === false || (status && status !== "completed");
  const confirmed = flag === true || (diary && data?.filePath && data?.body) ||
    (status === "completed" && (result?.content?.length || result?.structuredContent));
  if (failed || !confirmed) return diary ? "日记写入结果未确认" : "碎碎念发送结果未确认";
  if (diary) return "已写日记";
  // Preserve the existing same-session view of locally sent thoughts.
  if (current && result?.sent && result.text) return "碎碎念：" + result.text;
  return "已发送碎碎念";
}

function recentActions(history, afterSeq, backendId, selectedAt) {
  const actions = [];
  let wake = false;
  for (const event of history) {
    if (event.seq <= afterSeq) continue;
    const current = event.backendId === backendId && event.seq > selectedAt;
    if (event.role === "system" || event.role === "user") wake = event.role === "system";
    let text = "";
    if (event.kind === "tool") text = toolStatus(event, current);
    if (current && wake && event.role === "assistant") {
      const reply = resolveSystemReplyDelivery(event.text);
      if (reply.kind === "send_message") text = "主动消息：" + reply.message;
    }
    if (text) actions.push({ timestamp: event.createdAt, text: text.slice(0, 500) });
  }
  return actions.slice(-5);
}

module.exports = { recentActions };
