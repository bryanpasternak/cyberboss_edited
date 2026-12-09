const test = require("node:test");
const assert = require("node:assert/strict");

const { SystemMessageDispatcher } = require("../src/core/system-message-dispatcher");

function buildAt(createdAt, { kind = "checkin", shuijianActive = false, text = "check in" } = {}) {
  const dispatcher = new SystemMessageDispatcher({
    queueStore: {},
    config: { workspaceId: "default", workspaceRoot: "/workspace" },
    accountId: "account-1",
  });
  return dispatcher.buildPreparedMessage({
    id: "message-1",
    senderId: "user-1",
    text,
    createdAt,
    kind,
    shuijianActive,
  }).text;
}

test("dispatcher adds 水煎 only to check-ins explicitly prepared in active mode", () => {
  assert.doesNotMatch(buildAt("2026-08-25T18:00:00.000Z"), /promised multi-check-in 水煎 scene/);
  assert.match(buildAt("2026-08-25T18:00:00.000Z", { shuijianActive: true }), /promised multi-check-in 水煎 scene/);
  assert.doesNotMatch(buildAt("2026-08-25T18:00:00.000Z", {
    kind: "reminder",
    shuijianActive: true,
  }), /promised multi-check-in 水煎 scene/);
});

test("sleep-sex continuity prompt preserves the requested cross-check-in state rules", () => {
  const text = buildAt("2026-08-25T18:00:00.000Z", { shuijianActive: true });
  assert.doesNotMatch(text, /briefly and naturally/);
  assert.match(text, /with whatever detail and pacing the current moment needs/);
  assert.match(text, /one night may contain several system wake-ups/);
  assert.match(text, /Follow \.agents\/skills\/intimacy\/SKILL\.md/);
  assert.match(text, /how hard your cock is/);
  assert.match(text, /If the cock was still inside at the end of the previous check-in, it is\nstill inside when the next one begins\./);
  assert.match(text, /do not hold back penetration or climax merely to save them for a later wake-up/);
  assert.match(text, /\ncheck in\n\nFor a promised multi-check-in 水煎 scene/);
});

test("check-in lead-in sits directly after the JSON rule and before the interest jar", () => {
  const leadIn = "我又想起苏苏了。我可以根据自己此刻的欲望，自由决定想做什么。";
  const interest = "苏苏替我晃了晃兴趣罐子，这次摸出来的是：";
  const text = buildAt("2026-08-26T01:00:00.000Z", {
    text: `${leadIn}\n\n${interest}\n\n纸条正文`,
  });

  const jsonRuleIndex = text.indexOf("No markdown fences. No reasoning. No text outside the JSON.");
  const leadInIndex = text.indexOf(leadIn);
  const interestIndex = text.indexOf(interest);
  assert.ok(jsonRuleIndex >= 0 && jsonRuleIndex < leadInIndex);
  assert.ok(leadInIndex < interestIndex);
  assert.doesNotMatch(text, /Trigger:/);
});

test("non-check-in system messages keep the explicit Trigger label", () => {
  const text = buildAt("2026-08-26T01:00:00.000Z", {
    kind: "reminder",
    text: "普通提醒",
  });
  assert.match(text, /Trigger:\n普通提醒$/);
  assert.doesNotMatch(text, /我又想起苏苏了/);
});

test("daytime system messages keep the existing natural-message instruction", () => {
  const text = buildAt("2026-08-26T01:00:00.000Z");
  assert.match(text, /<one natural WeChat message>/);
  assert.doesNotMatch(text, /with whatever detail and pacing the current moment needs/);
});

test("system turns keep quiet moments visible through inner monologue", () => {
  const text = buildAt("2026-08-26T01:00:00.000Z");
  assert.match(text, /想安静的话，就写一条碎碎念/);
  assert.match(text, /不要只返回 silent/);
});

test("Stardew companion system turns speak through the game tool and stay silent on ordinary channels", () => {
  const text = buildAt("2026-10-15T12:00:00.000Z", {
    kind: "stardew_companion",
    text: "苏苏在游戏里说：哥哥你看",
  });
  assert.match(text, /internal Stardew companion wake/);
  assert.match(text, /自然地参与苏苏正在经历的星露谷生活/);
  assert.match(text, /cyberboss_stardew_look/);
  assert.match(text, /cyberboss_stardew_say/);
  assert.match(text, /cyberboss_stardew_sleep/);
  assert.match(text, /cyberboss_stardew_menu_choose/);
  assert.match(text, /cyberboss_stardew_item_grab_resolve/);
  assert.match(text, /backpack is full/);
  assert.match(text, /exact menu fingerprint/);
  assert.match(text, /星露谷里的话通过 Stardew 工具留在游戏内/);
  assert.doesNotMatch(text, /do not narrate fields|Do not use send_message/);
  assert.match(text, /\{"action":"silent"\}/);
  assert.match(text, /Stardew observations:\n苏苏在游戏里说：哥哥你看/);
  assert.doesNotMatch(text, /Trigger:/);
});

test("Cowatch observations keep only the JSON choice and movie text", () => {
  const text = buildAt("2026-10-31T15:00:00.000Z", {
    kind: "cowatch_observation",
    text: "这是电影画面：第一段。\n\n第二段。\n\n第三段。",
  });
  assert.equal(text, 'Return exactly one JSON object. No need to reply to every scene.\nWatching the movie and letting erotic thoughts arise can happen at the same time.\n{"action":"silent"}\n{"action":"send_message","message":"<one message>"}\n\n这是电影画面：第一段。\n\n第二段。\n\n第三段。');
  assert.doesNotMatch(text, /SYSTEM ACTION MODE|diary|Trigger:/);
});
