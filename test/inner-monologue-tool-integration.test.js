const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { readConfig } = require("../src/core/config");
const { createProjectTooling } = require("../src/tools/create-project-tooling");

test("project tooling sends authored inner monologue through the current Telegram adapter", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-inner-monologue-tool-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const previousStateDir = process.env.CYBERBOSS_STATE_DIR;
  process.env.CYBERBOSS_STATE_DIR = stateDir;
  const config = readConfig();
  if (previousStateDir === undefined) {
    delete process.env.CYBERBOSS_STATE_DIR;
  } else {
    process.env.CYBERBOSS_STATE_DIR = previousStateDir;
  }

  const deliveries = [];
  const telegram = {
    describe() {
      return { id: "telegram", capabilities: { showThinking: true, supportsHtml: true } };
    },
    async sendText(payload) {
      deliveries.push(payload);
    },
  };
  const { toolHost } = createProjectTooling(config, {
    channels: new Map([["telegram", telegram]]),
    channelAdapter: telegram,
  });

  const result = await toolHost.invokeTool("cyberboss_telegram_inner_monologue_send", {
    text: "（她还在偷偷期待。）",
  }, {
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });

  assert.equal(result.data.deliveryKind, "inner-monologue");
  assert.deepEqual(deliveries, [{
    userId: "12345",
    text: "<blockquote expandable>💭 （她还在偷偷期待。）</blockquote>",
    contextToken: "tg:12345",
    preserveBlock: true,
  }]);
});
