const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { detectSpeechLanguage, stripSpeechControlCues } = require("./minimax-tts-client");

const DEFAULT_MAX_TEXT_CHARS = 320;
const MAX_SENTENCES = 2;

class VoiceMessageService {
  constructor({ config = {}, ttsClient, channelFileService }) {
    this.ttsClient = ttsClient;
    this.channelFileService = channelFileService;
    this.tempDir = config.voiceTempDir || path.join(config.stateDir || process.cwd(), "tmp", "voice");
    this.maxTextChars = Math.max(1, Number(config.voiceMaxTextChars) || DEFAULT_MAX_TEXT_CHARS);
  }

  async sendToCurrentTelegram(args = {}, context = {}) {
    return this.sendToCurrentChannel(args, context, "telegram");
  }

  async sendToCurrentQq(args = {}, context = {}) {
    return this.sendToCurrentChannel(args, context, "qq");
  }

  async sendToCurrentChannel({ text = "", voice = "auto" } = {}, context = {}, requiredChannel) {
    const normalizedText = normalizeText(text);
    if (!normalizedText) {
      throw new Error("Voice message text is required.");
    }
    const channelId = normalizeText(context.channelId || context.provider).toLowerCase();
    if (channelId !== requiredChannel) {
      const channelLabel = requiredChannel === "qq" ? "QQ" : "Telegram";
      throw new Error(`Voice messages can only be sent from the current ${channelLabel} conversation.`);
    }
    if (Array.from(normalizedText).length > this.maxTextChars) {
      throw new Error(`Voice message text exceeds the ${this.maxTextChars}-character limit.`);
    }
    const sentenceCount = countSpokenSentences(normalizedText);
    if (sentenceCount > MAX_SENTENCES) {
      throw new Error(`Telegram voice messages are limited to ${MAX_SENTENCES} short sentences; put the details in the written reply.`);
    }
    const requestedLanguage = detectSpeechLanguage(normalizedText);
    if (!["Chinese", "English", "Russian"].includes(requestedLanguage)) {
      throw new Error("Telegram voice messages must contain spoken Chinese, English, or Russian text.");
    }
    if (!this.ttsClient || typeof this.ttsClient.synthesize !== "function") {
      throw new Error("Voice message TTS client is not initialized.");
    }
    if (!this.channelFileService || typeof this.channelFileService.sendToCurrentChat !== "function") {
      throw new Error("Voice message delivery service is not initialized.");
    }

    const synthesized = await this.ttsClient.synthesize(normalizedText, {
      voice: normalizeText(voice) || "auto",
    });
    const format = normalizeText(synthesized?.format).toLowerCase() || "mp3";
    if (format !== "mp3") {
      throw new Error(`Unsupported MiniMax voice format: ${format}`);
    }
    if (!Buffer.isBuffer(synthesized?.audioBuffer) || !synthesized.audioBuffer.length) {
      throw new Error("TTS synthesis returned no audio data.");
    }

    await fs.promises.mkdir(this.tempDir, { recursive: true });
    const tempFile = path.join(this.tempDir, `telegram-voice-${Date.now()}-${randomUUID()}.${format}`);
    try {
      await fs.promises.writeFile(tempFile, synthesized.audioBuffer, { flag: "wx" });
      const delivery = await this.channelFileService.sendToCurrentChat({
        filePath: tempFile,
        kind: "voice",
        fileName: `voice-message.${format}`,
      }, context);
      return {
        provider: normalizeText(synthesized.provider) || "minimax",
        model: normalizeText(synthesized.model),
        voiceId: normalizeText(synthesized.voiceId),
        voice: normalizeText(synthesized.voice),
        language: normalizeText(synthesized.language),
        durationMs: numberOrZero(synthesized.durationMs),
        usageCharacters: numberOrZero(synthesized.usageCharacters),
        traceId: normalizeText(synthesized.traceId),
        channelId: normalizeText(delivery?.channelId),
        userId: normalizeText(delivery?.userId),
        deliveryKind: normalizeText(delivery?.deliveryKind),
      };
    } finally {
      await fs.promises.rm(tempFile, { force: true }).catch(() => {});
    }
  }
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrZero(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function countSpokenSentences(text) {
  const spokenText = stripSpeechControlCues(text).trim();
  if (!spokenText) return 0;
  return spokenText
    .split(/[.!?。！？]+/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .length;
}

module.exports = { VoiceMessageService, DEFAULT_MAX_TEXT_CHARS, MAX_SENTENCES, countSpokenSentences };
