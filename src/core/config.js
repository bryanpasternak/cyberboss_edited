const fs = require("fs");
const os = require("os");
const path = require("path");

function readConfig() {
  const argv = process.argv.slice(2);
  const mode = argv[0] || "";
  const stateDir = process.env.CYBERBOSS_STATE_DIR || path.join(os.homedir(), ".cyberboss");
  const legacyVoiceEnv = readEnvFile(path.resolve(__dirname, "..", "..", "voice-call", ".env"));

  return {
    mode,
    argv,
    stateDir,
    workspaceId: readTextEnv("CYBERBOSS_WORKSPACE_ID") || "default",
    workspaceRoot: readTextEnv("CYBERBOSS_WORKSPACE_ROOT") || process.cwd(),
    userName: readTextEnv("CYBERBOSS_USER_NAME") || "User",
    userGender: readTextEnv("CYBERBOSS_USER_GENDER") || "female",
    allowedUserIds: readListEnv("CYBERBOSS_ALLOWED_USER_IDS"),
    channel: readTextEnv("CYBERBOSS_CHANNEL") || "weixin",
    channels: resolveEnabledChannels(),
    defaultOutboundChannel: readTextEnv("CYBERBOSS_DEFAULT_OUTBOUND_CHANNEL") || "weixin",
    identityMapFile: path.join(stateDir, "identity-map.json"),
    lastActiveChannelFile: path.join(stateDir, "last-active-channel.json"),
    telegramApiBaseUrl: readTextEnv("CYBERBOSS_TELEGRAM_API_BASE_URL") || "https://api.telegram.org",
    telegramBotToken: readTextEnv("CYBERBOSS_TELEGRAM_BOT_TOKEN"),
    telegramAllowedChatIds: readListEnv("CYBERBOSS_TELEGRAM_ALLOWED_CHAT_IDS"),
    telegramShowThinking: readOptionalBoolEnv("CYBERBOSS_TELEGRAM_SHOW_THINKING") !== false,
    telegramMinChunkChars: readIntEnv("CYBERBOSS_TELEGRAM_MIN_CHUNK_CHARS"),
    telegramSendTimeoutMs: Math.max(5_000, readIntEnv("CYBERBOSS_TELEGRAM_SEND_TIMEOUT_MS") || 45_000),
    telegramStreamDelivery: readBoolEnv("CYBERBOSS_TELEGRAM_STREAM_DELIVERY"),
    telegramStreamFlushBytes: readIntEnv("CYBERBOSS_TELEGRAM_STREAM_FLUSH_BYTES"),
    telegramConfigFile: path.join(stateDir, "telegram-config.json"),
    telegramOffsetFile: path.join(stateDir, "telegram-offset.json"),
    voiceTempDir: path.join(stateDir, "tmp", "voice"),
    voiceMaxTextChars: readIntEnv("CYBERBOSS_VOICE_MAX_TEXT_CHARS") || 320,
    minimaxApiBaseUrl: readTextEnv("CYBERBOSS_MINIMAX_API_BASE_URL")
      || readTextEnv("MINIMAX_BASE")
      || normalizeEnvValue(legacyVoiceEnv.MINIMAX_BASE)
      || "https://api.minimax.io",
    minimaxApiKey: readTextEnv("CYBERBOSS_MINIMAX_API_KEY")
      || readTextEnv("MINIMAX_API_KEY")
      || normalizeEnvValue(legacyVoiceEnv.MINIMAX_API_KEY),
    minimaxGroupId: readTextEnv("CYBERBOSS_MINIMAX_GROUP_ID")
      || readTextEnv("MINIMAX_GROUP_ID")
      || normalizeEnvValue(legacyVoiceEnv.MINIMAX_GROUP_ID),
    minimaxModel: readTextEnv("CYBERBOSS_MINIMAX_MODEL")
      || readTextEnv("MINIMAX_TTS_MODEL")
      || "speech-2.8-turbo",
    minimaxVoiceId: readTextEnv("CYBERBOSS_MINIMAX_VOICE_ID") || "Chinese (Mandarin)_Gentleman",
    minimaxVoiceIdChinese: readTextEnv("CYBERBOSS_MINIMAX_VOICE_ID_ZH")
      || readTextEnv("CYBERBOSS_MINIMAX_VOICE_ID")
      || "Chinese (Mandarin)_Gentleman",
    minimaxVoiceIdEnglish: readTextEnv("CYBERBOSS_MINIMAX_VOICE_ID_EN") || "English_magnetic_voiced_man",
    minimaxVoiceIdRussian: readTextEnv("CYBERBOSS_MINIMAX_VOICE_ID_RU") || "Russian_HandsomeChildhoodFriend",
    minimaxTimeoutMs: Math.max(5_000, readIntEnv("CYBERBOSS_MINIMAX_TIMEOUT_MS") || 60_000),
    minimaxProxy: readTextEnv("CYBERBOSS_MINIMAX_PROXY"),
    qqWsUrl: readTextEnv("CYBERBOSS_QQ_WS_URL") || "ws://127.0.0.1:3001",
    qqAccessToken: readTextEnv("CYBERBOSS_QQ_ACCESS_TOKEN"),
    qqSelfId: readTextEnv("CYBERBOSS_QQ_SELF_ID"),
    qqAllowedUserIds: readListEnv("CYBERBOSS_QQ_ALLOWED_USER_IDS"),
    qqMediaHostDir: readTextEnv("CYBERBOSS_QQ_MEDIA_HOST_DIR"),
    qqMediaContainerDir: readTextEnv("CYBERBOSS_QQ_MEDIA_CONTAINER_DIR") || "/app/napcat/plugins",
    qqMediaBase64MaxBytes: readIntEnv("CYBERBOSS_QQ_MEDIA_BASE64_MAX_BYTES") || 2 * 1024 * 1024,
    ibHost: readTextEnv("CYBERBOSS_IB_HOST") || "127.0.0.1",
    ibPort: readIntEnv("CYBERBOSS_IB_PORT") || 8787,
    ibApiToken: readTextEnv("CYBERBOSS_IB_API_TOKEN"),
    ibAllowedOrigins: readListEnv("CYBERBOSS_IB_ALLOWED_ORIGINS"),
    ibAllowLocalOrigins: readOptionalBoolEnv("CYBERBOSS_IB_ALLOW_LOCAL_ORIGINS") !== false,
    ibAllowFileOrigin: readOptionalBoolEnv("CYBERBOSS_IB_ALLOW_FILE_ORIGIN") !== false,
    ibModel: readTextEnv("CYBERBOSS_IB_MODEL") || "cyberboss-ib",
    ibAccountId: readTextEnv("CYBERBOSS_IB_ACCOUNT_ID") || "ib:local",
    ibSenderId: readTextEnv("CYBERBOSS_IB_SENDER_ID") || "ib:susu",
    ibWorkspaceId: readTextEnv("CYBERBOSS_IB_WORKSPACE_ID") || "ib",
    ibRequestTimeoutMs: readIntEnv("CYBERBOSS_IB_REQUEST_TIMEOUT_MS") || 180_000,
    ibMaxBodyBytes: readIntEnv("CYBERBOSS_IB_MAX_BODY_BYTES") || 16 * 1024 * 1024,
    ibMaxImageBytes: readIntEnv("CYBERBOSS_IB_MAX_IMAGE_BYTES") || 6 * 1024 * 1024,
    ibMaxImagesPerTurn: readIntEnv("CYBERBOSS_IB_MAX_IMAGES_PER_TURN") || 4,
    ibSystemContextMaxChars: readIntEnv("CYBERBOSS_IB_SYSTEM_CONTEXT_MAX_CHARS") || 60_000,
    stardewCompanionEnabled: readBoolEnv("CYBERBOSS_STARDEW_COMPANION_ENABLED"),
    stardewPorts: readIntListEnv("CYBERBOSS_STARDEW_PORTS"),
    stardewTargetPort: readIntEnv("CYBERBOSS_STARDEW_TARGET_PORT") || 7842,
    stardewCompanionPort: readIntEnv("CYBERBOSS_STARDEW_COMPANION_PORT") || 7843,
    stardewPollIntervalMs: readIntEnv("CYBERBOSS_STARDEW_POLL_INTERVAL_MS") || 1_000,
    stardewRequestTimeoutMs: readIntEnv("CYBERBOSS_STARDEW_REQUEST_TIMEOUT_MS") || 3_000,
    stardewMinWakeMs: readIntEnv("CYBERBOSS_STARDEW_MIN_WAKE_MS") || 30_000,
    stardewMaxWakeMs: readIntEnv("CYBERBOSS_STARDEW_MAX_WAKE_MS") || 90_000,
    stardewQuietMinWakeMs: readIntEnv("CYBERBOSS_STARDEW_QUIET_MIN_WAKE_MS") || 120_000,
    stardewQuietMaxWakeMs: readIntEnv("CYBERBOSS_STARDEW_QUIET_MAX_WAKE_MS") || 240_000,
    stardewSenderId: readTextEnv("CYBERBOSS_STARDEW_SENDER_ID"),
    stardewWorkspaceRoot: resolveOptionalPath(readTextEnv("CYBERBOSS_STARDEW_WORKSPACE_ROOT")),
    stardewCompanionStateFile: path.join(stateDir, "stardew-companion.json"),
    stardewMarriagePrivateDir: resolveOptionalPath(readTextEnv("CYBERBOSS_STARDEW_MARRIAGE_PRIVATE_DIR"))
      || path.join(stateDir, "stardew-marriage"),
    stardewMarriageMailRuntimeEnabled: readBoolEnv("CYBERBOSS_STARDEW_MARRIAGE_MAIL_RUNTIME_ENABLED"),
    stardewMarriageMailTargetRole: readTextEnv("CYBERBOSS_STARDEW_MARRIAGE_MAIL_TARGET_ROLE").toLowerCase(),
    stardewMarriageMailIntervalMs: readIntEnv("CYBERBOSS_STARDEW_MARRIAGE_MAIL_INTERVAL_MS") || 60_000,
    stardewMarriageSurpriseRuntimeEnabled: readBoolEnv("CYBERBOSS_STARDEW_MARRIAGE_SURPRISE_RUNTIME_ENABLED"),
    stardewMarriageSurpriseTargetRole: readTextEnv("CYBERBOSS_STARDEW_MARRIAGE_SURPRISE_TARGET_ROLE").toLowerCase(),
    stardewMarriageSurpriseIntervalMs: readIntEnv("CYBERBOSS_STARDEW_MARRIAGE_SURPRISE_INTERVAL_MS") || 60_000,
    stardewMarriageAnniversaryId: readTextEnv("CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID"),
    runtime: readTextEnv("CYBERBOSS_RUNTIME") || "codex",
    timelineCommand: readTextEnv("CYBERBOSS_TIMELINE_COMMAND") || "timeline-for-agent",
    accountId: readTextEnv("CYBERBOSS_ACCOUNT_ID"),
    weixinBaseUrl: readTextEnv("CYBERBOSS_WEIXIN_BASE_URL") || "https://ilinkai.weixin.qq.com",
    weixinCdnBaseUrl: readTextEnv("CYBERBOSS_WEIXIN_CDN_BASE_URL") || "https://novac2c.cdn.weixin.qq.com/c2c",
    weixinConfigFile: path.join(stateDir, "weixin-config.json"),
    weixinMinChunkChars: readIntEnv("CYBERBOSS_WEIXIN_MIN_CHUNK_CHARS"),
    weixinQrBotType: readTextEnv("CYBERBOSS_WEIXIN_QR_BOT_TYPE") || "3",
    accountsDir: path.join(stateDir, "accounts"),
    reminderQueueFile: path.join(stateDir, "reminder-queue.json"),
    systemMessageQueueFile: path.join(stateDir, "system-message-queue.json"),
    systemMessageInboxDir: path.join(stateDir, "system-message-inbox"),
    checkinPauseLeaseFile: path.join(stateDir, "checkin-pause-leases.json"),
    deferredSystemReplyQueueFile: path.join(stateDir, "deferred-system-replies.json"),
    deliveryFailureQueueFile: path.join(stateDir, "delivery-failures.json"),
    checkinConfigFile: path.join(stateDir, "checkin-config.json"),
    replySelfReviewConfigFile: path.join(stateDir, "reply-self-review.json"),
    timelineScreenshotQueueFile: path.join(stateDir, "timeline-screenshot-queue.json"),
    projectToolContextFile: resolveOptionalPath(readTextEnv("CYBERBOSS_PROJECT_TOOL_CONTEXT_FILE")) || path.join(stateDir, "project-tool-runtime-context.json"),
    chatMemoryDir: path.join(stateDir, "chat-memory"),
    chatMemoryRawDir: path.join(stateDir, "chat-memory", "raw"),
    chatMemoryChunksFile: path.join(stateDir, "chat-memory", "chunks.jsonl"),
    chatMemoryStateFile: path.join(stateDir, "chat-memory", "chunk-state.json"),
    chatMemoryEmbeddingCacheFile: path.join(stateDir, "chat-memory", "embeddings-cache.jsonl"),
    chatMemoryConfigFile: path.join(stateDir, "chat-memory", "config.json"),
    chatMemoryProcessingLockFile: path.join(stateDir, "chat-memory", "processing-lock.json"),
    chatMemoryMemoriesFile: path.join(stateDir, "chat-memory", "memories.jsonl"),
    chatMemorySummaryStateFile: path.join(stateDir, "chat-memory", "summary-state.json"),
    promiseStoreFile: path.join(stateDir, "promises", "promises.json"),
    promiseArchiveFile: path.join(stateDir, "promises", "archive.jsonl"),
    chatMemoryEnabled: readBoolEnv("CYBERBOSS_CHAT_MEMORY_ENABLED"),
    chatMemoryCaptureEnabled: readOptionalBoolEnv("CYBERBOSS_CHAT_MEMORY_CAPTURE_ENABLED") !== false,
    chatMemoryIdleMs: readIntEnv("CYBERBOSS_CHAT_MEMORY_IDLE_MS") || 1_800_000,
    chatMemoryChunkMaxChars: readIntEnv("CYBERBOSS_CHAT_MEMORY_CHUNK_MAX_CHARS") || 1200,
    chatMemoryInjectEnabled: readOptionalBoolEnv("CYBERBOSS_CHAT_MEMORY_INJECT_ENABLED") !== false,
    chatMemoryInjectLimit: readIntEnv("CYBERBOSS_CHAT_MEMORY_INJECT_LIMIT") || 6,
    chatMemoryThreadRecapEnabled: readOptionalBoolEnv("CYBERBOSS_CHAT_MEMORY_THREAD_RECAP_ENABLED") !== false,
    chatMemoryEmbedProvider: readTextEnv("CYBERBOSS_CHAT_MEMORY_EMBED_PROVIDER") || "local-hashed-ngram-512",
    chatMemoryEmbedBaseUrl: readTextEnv("CYBERBOSS_CHAT_MEMORY_EMBED_BASE_URL"),
    chatMemoryEmbedModel: readTextEnv("CYBERBOSS_CHAT_MEMORY_EMBED_MODEL") || "local-hashed-ngram-512",
    chatMemoryEmbedApiKey: readTextEnv("CYBERBOSS_CHAT_MEMORY_EMBED_API_KEY") || readTextEnv("DASHSCOPE_API_KEY") || readTextEnv("OPENAI_API_KEY"),
    chatMemoryDeepSeekEnabled: readBoolEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_ENABLED"),
    chatMemoryDeepSeekBaseUrl: readTextEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_BASE_URL") || "https://api.deepseek.com/v1",
    chatMemoryDeepSeekApiKey: readTextEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_API_KEY"),
    chatMemoryDeepSeekModel: readTextEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_MODEL") || "deepseek-chat",
    chatMemoryDeepSeekTimeoutMs: readIntEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_TIMEOUT_MS") || 30000,
    chatMemoryDeepSeekProxy: readTextEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_PROXY"),
    chatMemoryDeepSeekVerbose: readBoolEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_VERBOSE"),
    chatMemoryCronHours: parseCronHours(readTextEnv("CYBERBOSS_CHAT_MEMORY_CRON_HOURS") || "3,15"),
    chatMemorySummaryMaxTurnsPerBatch: readIntEnv("CYBERBOSS_CHAT_MEMORY_SUMMARY_MAX_TURNS_PER_BATCH") || 30,
    chatMemorySummaryMaxCharsPerBatch: readIntEnv("CYBERBOSS_CHAT_MEMORY_SUMMARY_MAX_CHARS_PER_BATCH") || 6000,
    chatMemoryDeepSeekRerankEnabled: readOptionalBoolEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_RERANK_ENABLED") !== false,
    chatMemoryDeepSeekRerankPoolSize: readIntEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_RERANK_POOL_SIZE") || 20,
    chatMemoryDeepSeekRerankContextTurns: readIntEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_RERANK_CONTEXT_TURNS") || 5,
    chatMemoryDeepSeekRerankTimeoutMs: readIntEnv("CYBERBOSS_CHAT_MEMORY_DEEPSEEK_RERANK_TIMEOUT_MS") || 5000,
    promiseMemoryEnabled: readOptionalBoolEnv("CYBERBOSS_PROMISE_MEMORY_ENABLED") !== false,
    promisePassiveInjectEnabled: readOptionalBoolEnv("CYBERBOSS_PROMISE_PASSIVE_INJECT_ENABLED") !== false,
    promiseActiveTriggerEnabled: readBoolEnv("CYBERBOSS_PROMISE_ACTIVE_TRIGGER_ENABLED"),
    promiseClassifierEnabled: readBoolEnv("CYBERBOSS_PROMISE_CLASSIFIER_ENABLED"),
    promiseClassifierProvider: readTextEnv("CYBERBOSS_PROMISE_CLASSIFIER_PROVIDER") || "openai-compatible",
    promiseClassifierBaseUrl: readTextEnv("CYBERBOSS_PROMISE_CLASSIFIER_BASE_URL"),
    promiseClassifierApiKey: readTextEnv("CYBERBOSS_PROMISE_CLASSIFIER_API_KEY")
      || readTextEnv("DASHSCOPE_API_KEY")
      || readTextEnv("GEMINI_API_KEY")
      || readTextEnv("OPENAI_API_KEY"),
    promiseClassifierModel: readTextEnv("CYBERBOSS_PROMISE_CLASSIFIER_MODEL"),
    promiseClassifierTimeoutMs: readIntEnv("CYBERBOSS_PROMISE_CLASSIFIER_TIMEOUT_MS") || 15000,
    promiseClassifierVerbose: readBoolEnv("CYBERBOSS_PROMISE_CLASSIFIER_VERBOSE"),
    promiseClassifierProxy: readTextEnv("CYBERBOSS_PROMISE_CLASSIFIER_PROXY"),
    promiseInjectCooldownMs: readIntEnv("CYBERBOSS_PROMISE_INJECT_COOLDOWN_MS") || 30 * 60_000,
    promiseNextTimeCooldownMs: readIntEnv("CYBERBOSS_PROMISE_NEXT_TIME_COOLDOWN_MS") || 6 * 60 * 60_000,
    promiseNextTimeWindowHours: readTextEnv("CYBERBOSS_PROMISE_NEXT_TIME_WINDOW_HOURS") || "15-17,20-24",
    promiseMaxInjectCount: readIntEnv("CYBERBOSS_PROMISE_MAX_INJECT_COUNT") || 3,
    promiseExpiredGraceMs: readIntEnv("CYBERBOSS_PROMISE_EXPIRED_GRACE_MS") || 12 * 60 * 60_000,
    interestJarFile: path.join(stateDir, "interest-jar.json"),
    interestJarPromptFile: resolveOptionalPath(readTextEnv("CYBERBOSS_INTEREST_JAR_PROMPT_FILE"))
      || path.resolve(__dirname, "..", "..", "templates", "interest-jar-checkin.md"),
    materialBasketFile: path.join(stateDir, "material-basket.json"),
    readingRoomStateFile: path.join(stateDir, "reading-room.json"),
    readAlongBooksDir: resolveOptionalPath(readTextEnv("CYBERBOSS_READ_ALONG_BOOKS_DIR"))
      || path.resolve(__dirname, "..", "..", "read-along", "data", "books"),
    shuijianStateFile: path.join(stateDir, "shuijian-state.json"),
    shuijianTimeZone: readTextEnv("CYBERBOSS_SHUIJIAN_TIMEZONE") || "Asia/Shanghai",
    desireStateFile: path.join(stateDir, "desire-state.json"),
    desireDriven: readBoolEnv("CYBERBOSS_DESIRE_DRIVEN"),
    desireThoughtMax: readIntEnv("CYBERBOSS_DESIRE_THOUGHT_MAX") || 80,
    desireResolvedDisplayDays: readIntEnv("CYBERBOSS_DESIRE_RESOLVED_DISPLAY_DAYS") || 5,
    libidoConfig: {
      enabled: readOptionalBoolEnv("CYBERBOSS_LIBIDO_ENABLED") !== false,
      timeZone: readTextEnv("CYBERBOSS_LIBIDO_TIMEZONE") || "Asia/Shanghai",
      baseGainPerHour: readNumberEnv("CYBERBOSS_LIBIDO_BASE_GAIN_PER_HOUR") || 0.012,
      absenceStartsAfterHours: readNumberEnv("CYBERBOSS_LIBIDO_ABSENCE_START_HOURS") || 6,
      absenceMaxAfterHours: readNumberEnv("CYBERBOSS_LIBIDO_ABSENCE_MAX_HOURS") || 48,
      absenceMaxMultiplier: readNumberEnv("CYBERBOSS_LIBIDO_ABSENCE_MAX_MULTIPLIER") || 2.2,
      morningStartHour: readNumberEnv("CYBERBOSS_LIBIDO_MORNING_START_HOUR") || 5,
      morningEndHour: readNumberEnv("CYBERBOSS_LIBIDO_MORNING_END_HOUR") || 8,
      morningFloor: readNumberEnv("CYBERBOSS_LIBIDO_MORNING_FLOOR") || 0.58,
      eveningStartHour: readNumberEnv("CYBERBOSS_LIBIDO_EVENING_START_HOUR") || 17,
      eveningEndHour: readNumberEnv("CYBERBOSS_LIBIDO_EVENING_END_HOUR") || 24,
      eveningFloor: readNumberEnv("CYBERBOSS_LIBIDO_EVENING_FLOOR") || 0.45,
      afterSexLevel: readNumberEnv("CYBERBOSS_LIBIDO_AFTER_SEX_LEVEL") || 0.08,
      refractoryHours: readNumberEnv("CYBERBOSS_LIBIDO_REFRACTORY_HOURS") || 2,
      refractoryCap: readNumberEnv("CYBERBOSS_LIBIDO_REFRACTORY_CAP") || 0.22,
      thoughtPromptThreshold: readNumberEnv("CYBERBOSS_LIBIDO_THOUGHT_THRESHOLD") || 0.48,
      thoughtPromptCooldownHours: readNumberEnv("CYBERBOSS_LIBIDO_THOUGHT_COOLDOWN_HOURS") || 4,
      thoughtSurfaceLimit: readIntEnv("CYBERBOSS_LIBIDO_THOUGHT_SURFACE_LIMIT") || 3,
    },
    desirePanelHost: readTextEnv("CYBERBOSS_DESIRE_PANEL_HOST") || "127.0.0.1",
    desirePanelPort: readIntEnv("CYBERBOSS_DESIRE_PANEL_PORT") || 8765,
    weixinInstructionsFile: path.join(stateDir, "weixin-instructions.md"),
    weixinOperationsFile: resolveOptionalPath(readTextEnv("CYBERBOSS_WEIXIN_OPERATIONS_FILE"))
      || path.resolve(__dirname, "..", "..", "templates", "weixin-operations.md"),
    startupPromptFile: resolveOptionalPath(readTextEnv("CYBERBOSS_STARTUP_PROMPT_FILE")) || path.join(process.cwd(), "anchor", "startup_prompt.txt"),
    midnightTriggerFile: resolveOptionalPath(readTextEnv("CYBERBOSS_MIDNIGHT_TRIGGER_FILE")) || path.join(process.cwd(), "anchor", "midnight_trigger.txt"),
    anchorDir: resolveOptionalPath(readTextEnv("CYBERBOSS_ANCHOR_DIR")) || path.join(process.cwd(), "anchor"),
    stickersDir: path.join(stateDir, "stickers"),
    stickerAssetsDir: path.join(stateDir, "stickers", "assets"),
    stickersIndexFile: path.join(stateDir, "stickers", "index.json"),
    stickerTagsFile: path.join(stateDir, "stickers", "tags.json"),
    stickersTemplateDir: path.resolve(__dirname, "..", "..", "templates", "stickers"),
    stickersTemplateIndexFile: path.resolve(__dirname, "..", "..", "templates", "stickers", "index.json"),
    stickerTagsTemplateFile: path.resolve(__dirname, "..", "..", "templates", "stickers", "tags.json"),
    stickerNormalizeGifScript: path.resolve(__dirname, "..", "..", "scripts", "normalize-sticker-gif.js"),
    diaryDir: path.join(stateDir, "diary"),
    mementoDir: path.join(stateDir, "mementos"),
    postcardArtMode: readTextEnv("CYBERBOSS_POSTCARD_ART_MODE") || "agent",
    postcardArtTheme: readTextEnv("CYBERBOSS_POSTCARD_ART_THEME") || "orbit-paper",
    mementoBrowserExecutable: resolveOptionalPath(readTextEnv("CYBERBOSS_MEMENTO_BROWSER_EXECUTABLE")),
    locationStoreFile: path.join(stateDir, "locations.json"),
    locationHost: readTextEnv("CYBERBOSS_LOCATION_HOST") || "0.0.0.0",
    locationPort: readIntEnv("CYBERBOSS_LOCATION_PORT") || 4318,
    locationToken: readTextEnv("CYBERBOSS_LOCATION_TOKEN"),
    locationHistoryLimit: readIntEnv("CYBERBOSS_LOCATION_HISTORY_LIMIT") || 1000,
    locationMovementEventLimit: readIntEnv("CYBERBOSS_LOCATION_MOVEMENT_EVENT_LIMIT"),
    locationBatteryHistoryLimit: readIntEnv("CYBERBOSS_LOCATION_BATTERY_HISTORY_LIMIT"),
    locationKnownPlaces: readKnownPlacesEnv(),
    locationKnownPlaceRadiusMeters: readIntEnv("CYBERBOSS_LOCATION_PLACE_RADIUS_METERS") || 150,
    locationStayMergeRadiusMeters: readIntEnv("CYBERBOSS_LOCATION_STAY_MERGE_RADIUS_METERS") || 100,
    locationStayBreakConfirmRadiusMeters: readIntEnv("CYBERBOSS_LOCATION_STAY_BREAK_RADIUS_METERS") || 200,
    locationStayBreakConfirmSamples: readIntEnv("CYBERBOSS_LOCATION_STAY_BREAK_SAMPLES") || 2,
    locationMajorMoveThresholdMeters: readIntEnv("CYBERBOSS_LOCATION_MAJOR_MOVE_THRESHOLD_METERS") || 1000,
    startWithLocationServer: resolveLocationServerEnabled({
      mode,
      enabled: readOptionalBoolEnv("CYBERBOSS_ENABLE_LOCATION_SERVER"),
    }),
    syncBufferDir: path.join(stateDir, "sync-buffers"),
    codexEndpoint: readBoolEnv("CYBERBOSS_CODEX_FORCE_SPAWN") ? "" : readTextEnv("CYBERBOSS_CODEX_ENDPOINT"),
    codexCommand: readTextEnv("CYBERBOSS_CODEX_COMMAND"),
    handoffCodexEnabled: readBoolEnv("CYBERBOSS_HANDOFF_CODEX_ENABLED"),
    handoffGptEnabled: readBoolEnv("CYBERBOSS_HANDOFF_GPT_ENABLED"),
    handoffGptPersonaEnabled: readBoolEnv("CYBERBOSS_HANDOFF_GPT_PERSONA_ENABLED"),
    handoffGptApiKey: readTextEnv("CYBERBOSS_HANDOFF_GPT_API_KEY"),
    handoffGptKeyFile: resolveOptionalPath(readTextEnv("CYBERBOSS_HANDOFF_GPT_KEY_FILE")),
    handoffCodexHome: resolveOptionalPath(readTextEnv("CYBERBOSS_HANDOFF_CODEX_HOME")),
    handoffCodexModel: readTextEnv("CYBERBOSS_HANDOFF_CODEX_MODEL"),
    handoffCodexReasoningEffort: readTextEnv("CYBERBOSS_HANDOFF_CODEX_REASONING_EFFORT"),
    handoffDsHome: resolveOptionalPath(readTextEnv("CYBERBOSS_HANDOFF_DS_HOME")),
    handoffDsApiKey: readTextEnv("CYBERBOSS_HANDOFF_DS_API_KEY") || readTextEnv("DEEPSEEK_API_KEY"),
    handoffDsKeyFile: resolveOptionalPath(readTextEnv("CYBERBOSS_HANDOFF_DS_KEY_FILE")),
    handoffDsModel: readTextEnv("CYBERBOSS_HANDOFF_DS_MODEL") || "deepseek-flash",
    handoffDsBaseUrl: readTextEnv("CYBERBOSS_HANDOFF_DS_BASE_URL") || "https://api.deepseek.com",
    handoffDsReasoningEffort: readTextEnv("CYBERBOSS_HANDOFF_DS_REASONING_EFFORT") || "high",
    handoffDsModelCatalog: resolveOptionalPath(readTextEnv("CYBERBOSS_HANDOFF_DS_MODEL_CATALOG")),
    backendOperationTimeoutMs: readIntEnv("CYBERBOSS_BACKEND_OPERATION_TIMEOUT_MS") || 120_000,
    backendContext: readTextEnv("CYBERBOSS_BACKEND_CONTEXT_JSON") || {},
    codexModel: readTextEnv("CYBERBOSS_CODEX_MODEL"),
    codexModelProvider: readTextEnv("CYBERBOSS_CODEX_MODEL_PROVIDER"),
    codexReasoningEffort: readTextEnv("CYBERBOSS_CODEX_REASONING_EFFORT"),
    codexNativeImageInput: readOptionalBoolEnv("CYBERBOSS_CODEX_NATIVE_IMAGE_INPUT"),
    visionMode: readTextEnv("CYBERBOSS_VISION_MODE") || "auto",
    visionProvider: readTextEnv("CYBERBOSS_VISION_PROVIDER") || "openai-compatible",
    visionApiBaseUrl: readTextEnv("CYBERBOSS_VISION_API_BASE_URL"),
    visionApiKey: readTextEnv("CYBERBOSS_VISION_API_KEY"),
    visionModel: readTextEnv("CYBERBOSS_VISION_MODEL"),
    visionTimeoutMs: readIntEnv("CYBERBOSS_VISION_TIMEOUT_MS") || 30_000,
    xhsCacheDir: resolveOptionalPath(readTextEnv("CYBERBOSS_XHS_CACHE_DIR")) || path.join(stateDir, "xhs-cache"),
    xhsCacheTtlMs: readIntEnv("CYBERBOSS_XHS_CACHE_TTL_MS") || 6 * 60 * 60_000,
    xhsTimeoutMs: readIntEnv("CYBERBOSS_XHS_TIMEOUT_MS") || 60_000,
    xhsMaxRedirects: readIntEnv("CYBERBOSS_XHS_MAX_REDIRECTS") || 5,
    xhsHtmlMaxBytes: readIntEnv("CYBERBOSS_XHS_HTML_MAX_BYTES") || 8 * 1024 * 1024,
    xhsImageMaxBytes: readIntEnv("CYBERBOSS_XHS_IMAGE_MAX_BYTES") || 25 * 1024 * 1024,
    xhsVideoMaxBytes: readIntEnv("CYBERBOSS_XHS_VIDEO_MAX_BYTES") || 200 * 1024 * 1024,
    xhsMaxImages: readIntEnv("CYBERBOSS_XHS_MAX_IMAGES") || 12,
    xhsFfmpegPath: readTextEnv("CYBERBOSS_XHS_FFMPEG_PATH") || "ffmpeg",
    xhsFfprobePath: readTextEnv("CYBERBOSS_XHS_FFPROBE_PATH") || "ffprobe",
    claudeCommand: readTextEnv("CYBERBOSS_CLAUDE_COMMAND") || "claude",
    claudeModel: readTextEnv("CYBERBOSS_CLAUDE_MODEL") || "",
    claudeContextWindow: readIntEnv("CYBERBOSS_CLAUDE_CONTEXT_WINDOW"),
    claudeMaxOutputTokens: readIntEnv("CLAUDE_CODE_MAX_OUTPUT_TOKENS"),
    claudePermissionMode: readTextEnv("CYBERBOSS_CLAUDE_PERMISSION_MODE") || "default",
    claudeDisableVerbose: readBoolEnv("CYBERBOSS_CLAUDE_DISABLE_VERBOSE"),
    claudeExtraArgs: readListEnv("CYBERBOSS_CLAUDE_EXTRA_ARGS"),
    autoCompactEnabled: readBoolEnv("CYBERBOSS_AUTO_COMPACT_ENABLED"),
    autoCompactThresholdTokens: readIntEnv("CYBERBOSS_AUTO_COMPACT_THRESHOLD_TOKENS") || 300_000,
    autoCompactCooldownMs: readIntEnv("CYBERBOSS_AUTO_COMPACT_COOLDOWN_MS") || 3_600_000,
    sessionsFile: path.join(stateDir, "sessions.json"),
    startWithCheckin: (mode === "start" && hasArgFlag(argv, "--checkin")) || readBoolEnv("CYBERBOSS_ENABLE_CHECKIN"),
  };
}

function readListEnv(name) {
  return String(process.env[name] || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function readTextEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function readEnvFile(filePath) {
  try {
    const values = {};
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match) continue;
      values[match[1]] = normalizeEnvValue(match[2]);
    }
    return values;
  } catch {
    return {};
  }
}

function normalizeEnvValue(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1);
  }
  return text;
}

function readBoolEnv(name) {
  const value = readTextEnv(name).toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function readOptionalBoolEnv(name) {
  const value = readTextEnv(name).toLowerCase();
  if (!value) {
    return undefined;
  }
  if (value === "1" || value === "true" || value === "yes" || value === "on") {
    return true;
  }
  if (value === "0" || value === "false" || value === "no" || value === "off") {
    return false;
  }
  return undefined;
}

function readIntEnv(name) {
  const value = readTextEnv(name);
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readIntListEnv(name) {
  return readListEnv(name)
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isInteger(value));
}

function readNumberEnv(name) {
  const raw = readTextEnv(name);
  if (!raw) return 0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function readKnownPlacesEnv() {
  const fromJson = parseKnownPlacesJson(readTextEnv("CYBERBOSS_LOCATION_KNOWN_PLACES"));
  const fromCenters = [
    parseKnownPlaceCenter("home", readTextEnv("CYBERBOSS_LOCATION_HOME_CENTER")),
    parseKnownPlaceCenter("work", readTextEnv("CYBERBOSS_LOCATION_WORK_CENTER")),
  ].filter(Boolean);
  return [...fromJson, ...fromCenters];
}

function parseKnownPlacesJson(value) {
  if (!value) {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseKnownPlaceCenter(tag, value) {
  const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length !== 2) {
    return null;
  }
  const latitude = Number(parts[0]);
  const longitude = Number(parts[1]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }
  return { tag, latitude, longitude };
}

function hasArgFlag(argv, flag) {
  return Array.isArray(argv) && argv.some((item) => String(item || "").trim() === flag);
}

function resolveLocationServerEnabled({ mode, enabled }) {
  if (mode !== "start") {
    return false;
  }
  if (typeof enabled === "boolean") {
    return enabled;
  }
  return false;
}

function parseCronHours(value) {
  const raw = String(value || "");
  const hours = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => Number.parseInt(part, 10))
    .filter((hour) => Number.isFinite(hour) && hour >= 0 && hour <= 23);
  return hours.length ? hours : [3, 15];
}

function resolveEnabledChannels() {
  const explicit = readListEnv("CYBERBOSS_CHANNELS").map((id) => id.toLowerCase()).filter(Boolean);
  if (explicit.length) {
    return Array.from(new Set(explicit));
  }
  const single = (readTextEnv("CYBERBOSS_CHANNEL") || "weixin").toLowerCase();
  return [single];
}

function resolveOptionalPath(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    return "";
  }
  return normalized;
}

module.exports = { readConfig };
