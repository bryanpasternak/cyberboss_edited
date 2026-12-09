const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { readConfig } = require("../src/core/config");
const { createProjectTooling } = require("../src/tools/create-project-tooling");

test("project tooling wires MiniMax synthesis to the current Telegram voice sender", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-voice-tool-"));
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
    describe() { return { id: "telegram" }; },
    async sendTyping() {},
    async sendMedia(payload) {
      assert.equal(payload.kind, "voice");
      assert.equal(fs.readFileSync(payload.filePath, "utf8"), "fake-mp3");
      deliveries.push(payload);
      return { deliveryKind: "voice" };
    },
  };
  const { toolHost } = createProjectTooling(config, {
    channels: new Map([["telegram", telegram]]),
    channelAdapter: telegram,
    ttsClient: {
      async synthesize(text) {
        assert.equal(text, "Good night, Susu. I missed you.");
        return {
          audioBuffer: Buffer.from("fake-mp3"),
          format: "mp3",
          provider: "minimax",
          model: "speech-2.8-turbo",
          voiceId: "voice-123",
        };
      },
    },
  });

  const result = await toolHost.invokeTool("cyberboss_telegram_voice_send", {
    text: "Good night, Susu. I missed you.",
  }, {
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });

  assert.equal(result.data.deliveryKind, "voice");
  assert.equal(result.data.channelId, "telegram");
  assert.equal(result.data.userId, "12345");
  assert.equal(deliveries.length, 1);
  assert.equal(fs.existsSync(deliveries[0].filePath), false);
});
