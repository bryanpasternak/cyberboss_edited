const test = require("node:test");
const assert = require("node:assert/strict");

const { MiniMaxTtsClient, buildTtsEndpoint, detectSpeechLanguage } = require("../src/services/minimax-tts-client");

test("MiniMax TTS client sends the synchronous MP3 request and decodes hex audio", async () => {
  const calls = [];
  const client = new MiniMaxTtsClient({
    config: {
      minimaxApiBaseUrl: "https://api.minimax.test/",
      minimaxApiKey: "secret-key",
      minimaxModel: "speech-2.8-turbo",
      minimaxVoiceId: "voice-123",
      minimaxTimeoutMs: 5_000,
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            data: { audio: Buffer.from("fake-mp3").toString("hex"), status: 2 },
            extra_info: { audio_length: 1250, usage_characters: 4 },
            trace_id: "trace-1",
            base_resp: { status_code: 0, status_msg: "success" },
          });
        },
      };
    },
  });

  const result = await client.synthesize("你好(sighs)");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.minimax.test/v1/t2a_v2");
  assert.equal(calls[0].options.headers.authorization, "Bearer secret-key");
  const request = JSON.parse(calls[0].options.body);
  assert.equal(request.model, "speech-2.8-turbo");
  assert.equal(request.text, "你好(sighs)");
  assert.equal(request.stream, false);
  assert.equal(request.output_format, "hex");
  assert.equal(request.language_boost, "Chinese");
  assert.equal(request.voice_setting.voice_id, "voice-123");
  assert.equal(request.audio_setting.format, "mp3");
  assert.equal(request.audio_setting.channel, 1);
  assert.equal(result.audioBuffer.toString(), "fake-mp3");
  assert.equal(result.durationMs, 1250);
  assert.equal(result.usageCharacters, 4);
  assert.equal(result.traceId, "trace-1");
  assert.equal(result.language, "Chinese");
  assert.equal(result.voice, "auto");
});

test("MiniMax TTS client selects the configured English and Russian voices", async () => {
  const requests = [];
  const client = new MiniMaxTtsClient({
    config: {
      minimaxApiKey: "secret-key",
      minimaxVoiceIdChinese: "voice-zh",
      minimaxVoiceIdEnglish: "English_magnetic_voiced_man",
      minimaxVoiceIdRussian: "Russian_HandsomeChildhoodFriend",
    },
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            data: { audio: Buffer.from("fake-mp3").toString("hex") },
            base_resp: { status_code: 0, status_msg: "success" },
          });
        },
      };
    },
  });

  const english = await client.synthesize("I missed you. (sighs)");
  const russian = await client.synthesize("Я скучал по тебе. (sighs)");
  const englishWithRussianVoice = await client.synthesize("Come closer.", {
    voice: "russian_childhood_friend",
  });

  assert.equal(requests[0].language_boost, "English");
  assert.equal(requests[0].voice_setting.voice_id, "English_magnetic_voiced_man");
  assert.equal(english.language, "English");
  assert.equal(requests[1].language_boost, "Russian");
  assert.equal(requests[1].voice_setting.voice_id, "Russian_HandsomeChildhoodFriend");
  assert.equal(russian.language, "Russian");
  assert.equal(requests[2].language_boost, "English");
  assert.equal(requests[2].voice_setting.voice_id, "Russian_HandsomeChildhoodFriend");
  assert.equal(englishWithRussianVoice.language, "English");
  assert.equal(englishWithRussianVoice.voice, "russian_childhood_friend");
});

test("MiniMax TTS client rejects invented voice choices before network access", async () => {
  let fetchCalled = false;
  const client = new MiniMaxTtsClient({
    config: { minimaxApiKey: "secret-key", minimaxVoiceId: "voice-123" },
    fetchImpl: async () => {
      fetchCalled = true;
    },
  });

  await assert.rejects(
    () => client.synthesize("Hello.", { voice: "hallucinated_voice" }),
    /Unknown MiniMax voice choice/,
  );
  assert.equal(fetchCalled, false);
});

test("language detection ignores MiniMax speech cues and follows the spoken text", () => {
  assert.equal(detectSpeechLanguage("想你了。<#0.5#>(sighs)"), "Chinese");
  assert.equal(detectSpeechLanguage("Come closer. (breath)"), "English");
  assert.equal(detectSpeechLanguage("Иди ко мне. (inhale)"), "Russian");
});

test("MiniMax TTS endpoint includes GroupId only for legacy credentials", () => {
  assert.equal(
    buildTtsEndpoint("https://api.minimaxi.com/", "group-123"),
    "https://api.minimaxi.com/v1/t2a_v2?GroupId=group-123",
  );
  assert.equal(
    buildTtsEndpoint("https://api.minimax.io", ""),
    "https://api.minimax.io/v1/t2a_v2",
  );
});

test("MiniMax TTS client fails before network access when required configuration is missing", async () => {
  let fetchCalled = false;
  const client = new MiniMaxTtsClient({
    config: {},
    fetchImpl: async () => {
      fetchCalled = true;
    },
  });

  await assert.rejects(() => client.synthesize("你好"), /CYBERBOSS_MINIMAX_API_KEY/);
  assert.equal(fetchCalled, false);
});

test("MiniMax TTS client surfaces API-level failures returned with HTTP 200", async () => {
  const client = new MiniMaxTtsClient({
    config: {
      minimaxApiKey: "secret-key",
      minimaxVoiceId: "voice-123",
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          base_resp: { status_code: 1004, status_msg: "invalid api key" },
        });
      },
    }),
  });

  await assert.rejects(() => client.synthesize("你好"), /invalid api key/);
});

test("MiniMax TTS client rejects malformed audio instead of writing a corrupt file", async () => {
  const client = new MiniMaxTtsClient({
    config: {
      minimaxApiKey: "secret-key",
      minimaxVoiceId: "voice-123",
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          data: { audio: "not-hex" },
          base_resp: { status_code: 0, status_msg: "success" },
        });
      },
    }),
  });

  await assert.rejects(() => client.synthesize("你好"), /invalid hex audio/);
});
