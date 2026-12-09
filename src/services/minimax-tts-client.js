class MiniMaxTtsClient {
  constructor({ config = {}, fetchImpl = null } = {}) {
    this.baseUrl = normalizeBaseUrl(config.minimaxApiBaseUrl || "https://api.minimax.io");
    this.apiKey = normalizeText(config.minimaxApiKey);
    this.groupId = normalizeText(config.minimaxGroupId);
    this.model = normalizeText(config.minimaxModel) || "speech-2.8-turbo";
    const fallbackVoiceId = normalizeText(config.minimaxVoiceId);
    this.voiceIds = {
      Chinese: normalizeText(config.minimaxVoiceIdChinese) || fallbackVoiceId,
      English: normalizeText(config.minimaxVoiceIdEnglish) || fallbackVoiceId,
      Russian: normalizeText(config.minimaxVoiceIdRussian) || fallbackVoiceId,
    };
    this.timeoutMs = Math.max(1_000, Number(config.minimaxTimeoutMs) || 60_000);
    this.proxyUrl = normalizeText(config.minimaxProxy)
      || normalizeText(process.env.HTTPS_PROXY)
      || normalizeText(process.env.https_proxy)
      || normalizeText(process.env.HTTP_PROXY)
      || normalizeText(process.env.http_proxy)
      || normalizeText(process.env.ALL_PROXY)
      || normalizeText(process.env.all_proxy);

    const undiciHandles = loadUndici();
    this.fetchImpl = fetchImpl || undiciHandles.fetch || (typeof fetch === "function" ? fetch : null);
    this.dispatcher = !fetchImpl && this.proxyUrl && undiciHandles.ProxyAgent
      ? new undiciHandles.ProxyAgent(this.proxyUrl)
      : null;
  }

  async synthesize(text, { voice = "auto" } = {}) {
    const normalizedText = normalizeText(text);
    if (!normalizedText) {
      throw new Error("MiniMax TTS requires non-empty text.");
    }
    if (!this.apiKey) {
      throw new Error("MiniMax TTS is not configured: CYBERBOSS_MINIMAX_API_KEY is missing.");
    }
    const language = detectSpeechLanguage(normalizedText);
    const voiceChoice = normalizeVoiceChoice(voice);
    const voiceLanguage = VOICE_CHOICE_TO_LANGUAGE[voiceChoice] || language;
    const voiceId = this.voiceIds[voiceLanguage] || this.voiceIds[language] || this.voiceIds.Chinese;
    if (!voiceId) {
      throw new Error("MiniMax TTS is not configured: CYBERBOSS_MINIMAX_VOICE_ID is missing.");
    }
    if (!this.fetchImpl) {
      throw new Error("MiniMax TTS is unavailable: no fetch implementation was found.");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const requestOptions = {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          text: normalizedText,
          stream: false,
          language_boost: language,
          text_normalization_mode: "basic",
          output_format: "hex",
          voice_setting: {
            voice_id: voiceId,
            speed: 1,
            vol: 1,
            pitch: 0,
          },
          audio_setting: {
            sample_rate: 32_000,
            bitrate: 128_000,
            format: "mp3",
            channel: 1,
          },
        }),
        signal: controller.signal,
      };
      if (this.dispatcher) {
        requestOptions.dispatcher = this.dispatcher;
      }

      const response = await this.fetchImpl(buildTtsEndpoint(this.baseUrl, this.groupId), requestOptions);
      const raw = await response.text();
      const payload = parseJson(raw);
      if (!response.ok) {
        throw new Error(`MiniMax TTS HTTP ${response.status}: ${describeFailure(payload, raw)}`);
      }
      const statusCode = Number(payload?.base_resp?.status_code);
      if (!Number.isFinite(statusCode) || statusCode !== 0) {
        throw new Error(`MiniMax TTS API error: ${describeFailure(payload, raw)}`);
      }

      const audioHex = normalizeText(payload?.data?.audio);
      if (!audioHex || audioHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(audioHex)) {
        throw new Error("MiniMax TTS returned missing or invalid hex audio.");
      }
      const audioBuffer = Buffer.from(audioHex, "hex");
      if (!audioBuffer.length) {
        throw new Error("MiniMax TTS returned an empty audio file.");
      }

      return {
        audioBuffer,
        format: "mp3",
        provider: "minimax",
        model: this.model,
        voiceId,
        voice: voiceChoice,
        language,
        durationMs: numberOrZero(payload?.extra_info?.audio_length),
        usageCharacters: numberOrZero(payload?.extra_info?.usage_characters),
        traceId: normalizeText(payload?.trace_id),
      };
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new Error(`MiniMax TTS timed out after ${this.timeoutMs} ms.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

function loadUndici() {
  try {
    const mod = require("undici");
    return { fetch: mod.fetch || null, ProxyAgent: mod.ProxyAgent || null };
  } catch {
    return { fetch: null, ProxyAgent: null };
  }
}

function normalizeBaseUrl(value) {
  return (normalizeText(value) || "https://api.minimax.io").replace(/\/+$/, "");
}

function buildTtsEndpoint(baseUrl, groupId) {
  const endpoint = new URL(`${normalizeBaseUrl(baseUrl)}/v1/t2a_v2`);
  const normalizedGroupId = normalizeText(groupId);
  if (normalizedGroupId) {
    endpoint.searchParams.set("GroupId", normalizedGroupId);
  }
  return endpoint.toString();
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function detectSpeechLanguage(text) {
  const spokenText = stripSpeechControlCues(text);
  const counts = {
    Chinese: countMatches(spokenText, /\p{Script=Han}/gu),
    English: countMatches(spokenText, /[A-Za-z]/g),
    Russian: countMatches(spokenText, /[А-Яа-яЁё]/g),
  };
  const ranked = Object.entries(counts)
    .sort((left, right) => right[1] - left[1]);
  return ranked[0][1] > 0 ? ranked[0][0] : "Chinese";
}

const VOICE_CHOICE_TO_LANGUAGE = Object.freeze({
  auto: "",
  english_magnetic: "English",
  russian_childhood_friend: "Russian",
  chinese_gentleman: "Chinese",
});

function normalizeVoiceChoice(value) {
  const choice = normalizeText(value).toLowerCase() || "auto";
  if (!Object.prototype.hasOwnProperty.call(VOICE_CHOICE_TO_LANGUAGE, choice)) {
    throw new Error(`Unknown MiniMax voice choice: ${choice}`);
  }
  return choice;
}

function stripSpeechControlCues(text) {
  return String(text || "")
    .replace(/<#\d+(?:\.\d+)?#>/g, " ")
    .replace(/\((?:laughs|chuckle|coughs|clear-throat|groans|breath|pant|inhale|exhale|gasps|sniffs|sighs|snorts|burps|lip-smacking|humming|hissing|emm|sneezes)\)/gi, " ");
}

function countMatches(text, pattern) {
  return Array.from(String(text || "").matchAll(pattern)).length;
}

function numberOrZero(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parseJson(raw) {
  try {
    return JSON.parse(String(raw || ""));
  } catch {
    return null;
  }
}

function describeFailure(payload, raw) {
  const message = normalizeText(payload?.base_resp?.status_msg)
    || normalizeText(payload?.message)
    || normalizeText(payload?.error?.message)
    || normalizeText(raw)
    || "unknown error";
  return truncate(message, 300);
}

function truncate(value, maxLength) {
  const text = String(value || "");
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`;
}

module.exports = {
  MiniMaxTtsClient,
  VOICE_CHOICE_TO_LANGUAGE,
  buildTtsEndpoint,
  detectSpeechLanguage,
  normalizeVoiceChoice,
  stripSpeechControlCues,
};
