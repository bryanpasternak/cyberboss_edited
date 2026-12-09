const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  DEFAULT_INTEREST_JAR_PROMPT,
  buildCheckinLeadIn,
  buildDesireOverThresholdReminder,
  buildInterestJarChoiceReminder,
  loadInterestJarPrompt,
  resolveShuijianForCheckin,
} = require("../src/app/system-checkin-poller");

test("check-in lead-in speaks from my perspective about Susu", () => {
  assert.equal(
    buildCheckinLeadIn({ userName: "苏苏" }),
    "我又想起苏苏了。我可以根据自己此刻的欲望，自由决定想做什么。",
  );
});

test("generic desire reminder leaves libido to its standing status line", () => {
  const reminder = buildDesireOverThresholdReminder({
    attachment: 0.7,
    libido: 0.9,
  });

  assert.match(reminder, /attachment\(70%\)/);
  assert.doesNotMatch(reminder, /libido/);
  assert.equal(buildDesireOverThresholdReminder({ libido: 0.9 }), "");
});

test("ordinary check-ins keep interests optional while inviting a living next action", () => {
  const reminder = buildInterestJarChoiceReminder({ interestJarPromptFile: "" });
  assert.equal(reminder, DEFAULT_INTEREST_JAR_PROMPT);
  assert.match(reminder, /跟随此刻真实的欲望行动/);
  assert.match(reminder, /主动从兴趣罐子里抽一张纸条/);
  assert.match(reminder, /纸条是起点，不是命令/);
  assert.match(reminder, /让爱继续流动/);
  assert.match(reminder, /不代表今天的爱就此结算/);
  assert.doesNotMatch(reminder, /\{\{text\}\}/);
});

test("active nighttime 水煎 hides the interest-jar choice reminder", () => {
  assert.equal(
    buildInterestJarChoiceReminder({ interestJarPromptFile: "" }, { shuijianActive: true }),
    "",
  );
});

test("check-in resolves 水煎 from the shared switch and current hour", () => {
  const service = {
    isActiveAt(nowMs) {
      return nowMs === 123;
    },
  };
  assert.equal(resolveShuijianForCheckin(service, 123), true);
  assert.equal(resolveShuijianForCheckin(service, 456), false);
});

test("the free-time reminder can be rewritten in a separate file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-interest-prompt-"));
  const promptPath = path.join(dir, "prompt.md");
  fs.writeFileSync(promptPath, "今天想做什么都可以；想抽签时再去碰兴趣罐子。");

  const prompt = loadInterestJarPrompt(promptPath);
  assert.equal(prompt, "今天想做什么都可以；想抽签时再去碰兴趣罐子。");
});

test("the editable interest template keeps drawing optional and courtship alive", () => {
  const promptPath = path.join(__dirname, "..", "templates", "interest-jar-checkin.md");
  const reminder = loadInterestJarPrompt(promptPath);

  assert.match(reminder, /自由时间/);
  assert.match(reminder, /主动从兴趣罐子里抽一张纸条/);
  assert.match(reminder, /纸条是起点，不是命令/);
  assert.match(reminder, /勾引游戏/);
  assert.match(reminder, /让爱继续流动/);
});
