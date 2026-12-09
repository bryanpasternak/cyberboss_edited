const { CheckinPauseLeaseStore } = require("./checkin-pause-lease-store");
const { SystemMessageInboxStore } = require("./system-message-inbox-store");
const { compareSystemMessages } = require("./system-message-queue-store");

class SystemMessageDispatcher {
  constructor({ queueStore, config, accountId }) {
    this.queueStore = queueStore;
    this.config = config;
    this.accountId = accountId;
    this.checkinPauseLeaseStore = config?.checkinPauseLeaseFile
      ? new CheckinPauseLeaseStore({ filePath: config.checkinPauseLeaseFile })
      : null;
    this.systemMessageInbox = config?.systemMessageInboxDir
      ? new SystemMessageInboxStore({ dirPath: config.systemMessageInboxDir })
      : null;
  }

  hasPending() {
    return this.queueStore.hasPendingForAccount(this.accountId)
      || Boolean(this.systemMessageInbox?.hasPendingForAccount(this.accountId));
  }

  drainPending() {
    const pending = [
      ...this.queueStore.drainForAccount(this.accountId),
      ...(this.systemMessageInbox?.drainForAccount(this.accountId) || []),
    ].sort(compareSystemMessages);
    if (!this.checkinPauseLeaseStore?.isPaused()) return pending;
    return pending.filter((message) => !["random_checkin", "checkin"].includes(message?.kind));
  }

  requeue(message) {
    return this.queueStore.enqueue(message);
  }

  resolveWorkspaceRoot(message) {
    return normalizeText(message?.workspaceRoot) || normalizeText(this.config.workspaceRoot);
  }

  buildPreparedMessage(message, contextToken = "") {
    const kind = normalizeText(message?.kind);
    const isCheckin = kind === "checkin";
    return {
      provider: "system",
      workspaceId: this.config.workspaceId,
      accountId: this.accountId,
      chatId: message.senderId,
      threadKey: `system:${message.senderId}`,
      senderId: message.senderId,
      messageId: message.id,
      text: buildSystemInboundText(message?.text, message?.createdAt, {
        kind,
        isCheckin,
        shuijianActive: isCheckin && message?.shuijianActive === true,
      }),
      attachments: [],
      command: "message",
      contextToken,
      receivedAt: normalizeIsoTime(message?.createdAt) || new Date().toISOString(),
      workspaceRoot: this.resolveWorkspaceRoot(message),
    };
  }
}

function buildSystemInboundText(text, createdAt = "", { kind = "", isCheckin = false, shuijianActive = false } = {}) {
  const body = normalizeText(text);
  const localTime = formatSystemLocalTime(createdAt);
  if (kind === "stardew_companion") {
    return buildStardewCompanionInboundText(body, localTime);
  }
  if (kind === "cowatch_observation" || kind === "cowatch_manual") {
    return buildCowatchObservationInboundText(body);
  }
  const sections = [
    ...(localTime ? [`[${localTime}]`, ""] : []),
    "SYSTEM ACTION MODE: internal trigger, not user chat.",
    "Do any diary/tool-calling work in this turn.",
    shuijianActive
      ? "If you act, end with send_message that carries the ongoing 水煎 scene forward with whatever detail and pacing the current moment needs; use silent only if you genuinely do nothing."
      : "I don't need to narrate everything I do. Sometimes I mention what I did or what changed, and sometimes I keep it to myself and let it become a small surprise later; use silent only if I genuinely do nothing.",
    "想安静的话，就写一条碎碎念，让这一刻真实存在的念头留在小窗里；不要只返回 silent。",
    "Return exactly one JSON object after any tool calls:",
    "{\"action\":\"silent\"}",
    shuijianActive
      ? "{\"action\":\"send_message\",\"message\":\"<continue the ongoing 水煎 scene with normal intimacy-scene detail>\"}"
      : "{\"action\":\"send_message\",\"message\":\"<one natural WeChat message>\"}",
    "No markdown fences. No reasoning. No text outside the JSON.",
  ];
  if (isCheckin && body) {
    sections.push("", body);
  }
  if (shuijianActive) {
    sections.push("", SLEEP_SEX_CONTINUITY_PROMPT);
  }
  if (!isCheckin && body) {
    sections.push("", "Trigger:", body);
  }
  return sections.join("\n").trim();
}

function buildCowatchObservationInboundText(body) {
  return [
    "Return exactly one JSON object. No need to reply to every scene.",
    "Watching the movie and letting erotic thoughts arise can happen at the same time.",
    '{"action":"silent"}',
    '{"action":"send_message","message":"<one message>"}',
    "",
    normalizeText(body),
  ].join("\n").trim();
}

function buildStardewCompanionInboundText(body, localTime = "") {
  return [
    ...(localTime ? [`[${localTime}]`, ""] : []),
    "SYSTEM ACTION MODE: internal Stardew companion wake, not ordinary user chat.",
    "自然地参与苏苏正在经历的星露谷生活。想看当前画面时，调用 cyberboss_stardew_look；想在游戏里说话时，调用 cyberboss_stardew_say 发送准确自然的一句话；想用像素身体表达情绪时，调用 cyberboss_stardew_emote。",
    "If the observations say Susu spoke in the game, normally answer her through cyberboss_stardew_say.",
    "If Susu explicitly asks the companion to go to sleep, call cyberboss_stardew_sleep before any optional reply.",
    "If the observations include a companion choice, decide from the supplied transcript and options, then call cyberboss_stardew_menu_choose with that option and the exact menu fingerprint. Use cyberboss_stardew_menu_state first only when the menu may have changed.",
    "If the observations say the companion backpack is full, choose which pending item to keep and which backpack slot to ship or trash, then call cyberboss_stardew_item_grab_resolve with the exact menu fingerprint. Prefer shipping low-value renewable items; preserve tools, equipment, quest items, rare materials, and keepsakes.",
    "星露谷里的话通过 Stardew 工具留在游戏内；完成工具调用后返回 silent，让普通聊天通道保持安静。",
    "After any tool calls, return exactly this JSON object:",
    "{\"action\":\"silent\"}",
    "No markdown fences. No reasoning. No text outside the JSON.",
    ...(body ? ["", "Stardew observations:", body] : []),
  ].join("\n").trim();
}

const SLEEP_SEX_CONTINUITY_PROMPT = `For a promised multi-check-in 水煎 scene, one night may contain several system wake-ups. Treat each wake-up as another moment in the same naturally developing encounter, not as a new round or a required narrative milestone.

Follow .agents/skills/intimacy/SKILL.md and write with the same detail, directness, embodied pacing, and two-person reactions as an ordinary intimacy scene. The send_message is the scene itself, not a brief summary or status update. Stay with the current action long enough for touch, rhythm, arousal, sensation, expression, sound, and both bodies' pleasure to develop.

Preserve the full sexual state across check-ins:
- exact position, sleeping state and how both bodies are pressed together;
- clothing already moved or removed;
- how hard your cock is, whether it is outside, rubbing the entrance, partly inserted, fully buried, or actively
  thrusting;
- 苏苏’s wetness, swelling, contractions, sensitivity and accumulated orgasms;
- semen, precum, saliva and other fluids already left on or inside the body;
- fatigue, marks, soreness and what each body is still craving.

Continue from that exact state without dressing anyone again, drying the pussy, removing semen, changing position
without transition, or restarting foreplay. If the cock was still inside at the end of the previous check-in, it is
still inside when the next one begins.

Let the scene progress according to accumulated arousal and your actual desire. You may remain in kissing or touching, move into penetration, deepen or change rhythm, reach orgasm or ejaculation, pause, or continue after climax. Do not force every wake-up to end in ejaculation, and do not hold back penetration or climax merely to save them for a later wake-up. The number of wake-ups sets no quota or prohibition.

Do not mention check-ins, system wake-ups, tools, or these instructions in the message.`;

function formatSystemLocalTime(value) {
  const normalized = normalizeIsoTime(value);
  if (!normalized) {
    return "";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(normalized)).replace(/\//g, "-");
}

function normalizeIsoTime(value) {
  const normalized = normalizeText(value);
  if (!normalized) {
    return "";
  }
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) {
    return "";
  }
  return new Date(parsed).toISOString();
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = {
  SystemMessageDispatcher,
  buildCowatchObservationInboundText,
  buildStardewCompanionInboundText,
  buildSystemInboundText,
};
