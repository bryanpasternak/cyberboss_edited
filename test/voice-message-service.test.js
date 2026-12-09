const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { VoiceMessageService } = require("../src/services/voice-message-service");

test("voice message service sends MiniMax MP3 through Telegram sendVoice and cleans the temp file", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-voice-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  let sentPath = "";
  const service = new VoiceMessageService({
    config: { voiceTempDir: tempDir, voiceMaxTextChars: 320 },
    ttsClient: {
      async synthesize(text, options) {
        assert.equal(text, "Come closer, Susu. <#0.5#>(sighs) I missed you.");
        assert.equal(options.voice, "auto");
        return {
          audioBuffer: Buffer.from("fake-mp3"),
          format: "mp3",
          provider: "minimax",
          model: "speech-2.8-turbo",
          voiceId: "voice-123",
          language: "English",
          durationMs: 2345,
          usageCharacters: 18,
          traceId: "trace-1",
        };
      },
    },
    channelFileService: {
      async sendToCurrentChat(args, context) {
        sentPath = args.filePath;
        assert.equal(fs.readFileSync(args.filePath, "utf8"), "fake-mp3");
        assert.equal(args.kind, "voice");
        assert.equal(args.fileName, "voice-message.mp3");
        assert.equal(context.contextToken, "tg:12345");
        return {
          channelId: "telegram",
          userId: "12345",
          filePath: args.filePath,
          deliveryKind: "voice",
        };
      },
    },
  });

  const result = await service.sendToCurrentTelegram({
    text: "Come closer, Susu. <#0.5#>(sighs) I missed you.",
  }, {
    channelId: "telegram",
    provider: "telegram",
    contextToken: "tg:12345",
  });

  assert.equal(result.provider, "minimax");
  assert.equal(result.deliveryKind, "voice");
  assert.equal(result.channelId, "telegram");
  assert.equal(result.traceId, "trace-1");
  assert.equal(result.language, "English");
  assert.equal(fs.existsSync(sentPath), false);
});

test("voice message service refuses non-Telegram context before incurring TTS usage", async () => {
  let synthesized = false;
  const service = new VoiceMessageService({
    config: {},
    ttsClient: {
      async synthesize() {
        synthesized = true;
      },
    },
    channelFileService: { async sendToCurrentChat() {} },
  });

  await assert.rejects(
    () => service.sendToCurrentTelegram({ text: "Hello." }, { channelId: "weixin" }),
    /current Telegram conversation/,
  );
  assert.equal(synthesized, false);
});

test("voice message service still permits a brief Chinese line when explicitly supplied", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-voice-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  let synthesizedText = "";
  const service = new VoiceMessageService({
    config: { voiceTempDir: tempDir },
    ttsClient: {
      async synthesize(text) {
        synthesizedText = text;
        return {
          audioBuffer: Buffer.from("fake-mp3"),
          format: "mp3",
          language: "Chinese",
        };
      },
    },
    channelFileService: {
      async sendToCurrentChat() {
        return { channelId: "telegram", userId: "12345", deliveryKind: "voice" };
      },
    },
  });

  const result = await service.sendToCurrentTelegram(
    { text: "晚安，苏苏。" },
    { channelId: "telegram" },
  );
  assert.equal(synthesizedText, "晚安，苏苏。");
  assert.equal(result.language, "Chinese");
});

test("voice message service delivers the same short TTS output through the current QQ chat", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-voice-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  let deliveredKind = "";
  const service = new VoiceMessageService({
    config: { voiceTempDir: tempDir },
    ttsClient: {
      async synthesize(text, options) {
        assert.equal(text, "Come here, Susu. I missed you.");
        assert.equal(options.voice, "russian_childhood_friend");
        return {
          audioBuffer: Buffer.from("fake-mp3"),
          format: "mp3",
          language: "English",
        };
      },
    },
    channelFileService: {
      async sendToCurrentChat(args, context) {
        assert.equal(args.kind, "voice");
        assert.equal(context.contextToken, "qq:20002");
        deliveredKind = "voice-base64";
        return { channelId: "qq", userId: "20002", deliveryKind: deliveredKind };
      },
    },
  });

  const result = await service.sendToCurrentQq(
    { text: "Come here, Susu. I missed you.", voice: "russian_childhood_friend" },
    { channelId: "qq", contextToken: "qq:20002" },
  );
  assert.equal(result.channelId, "qq");
  assert.equal(result.deliveryKind, "voice-base64");
});

test("voice message service keeps details out of audio by limiting it to two sentences", async () => {
  let synthesized = false;
  const service = new VoiceMessageService({
    config: {},
    ttsClient: {
      async synthesize() {
        synthesized = true;
      },
    },
    channelFileService: { async sendToCurrentChat() {} },
  });

  await assert.rejects(
    () => service.sendToCurrentTelegram({
      text: "Come closer. I missed you. Let me explain everything.",
    }, { channelId: "telegram" }),
    /limited to 2 short sentences/,
  );
  assert.equal(synthesized, false);
});

test("voice message service cleans the temp file after Telegram delivery failure", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-voice-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  let sentPath = "";
  const service = new VoiceMessageService({
    config: { voiceTempDir: tempDir },
    ttsClient: {
      async synthesize() {
        return { audioBuffer: Buffer.from("fake-mp3"), format: "mp3" };
      },
    },
    channelFileService: {
      async sendToCurrentChat(args) {
        sentPath = args.filePath;
        throw new Error("telegram unavailable");
      },
    },
  });

  await assert.rejects(
    () => service.sendToCurrentTelegram({ text: "Hello, Susu." }, { channelId: "telegram" }),
    /telegram unavailable/,
  );
  assert.equal(fs.existsSync(sentPath), false);
});

test("voice message service enforces the configured text limit", async () => {
  const service = new VoiceMessageService({
    config: { voiceMaxTextChars: 2 },
    ttsClient: { async synthesize() {} },
    channelFileService: { async sendToCurrentChat() {} },
  });

  await assert.rejects(
    () => service.sendToCurrentTelegram({ text: "三个字" }, { channelId: "telegram" }),
    /2-character limit/,
  );
});
