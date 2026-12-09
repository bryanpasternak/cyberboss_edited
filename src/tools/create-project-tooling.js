const { createWeixinChannelAdapter } = require("../adapters/channel/weixin");
const { createTelegramChannelAdapter } = require("../adapters/channel/telegram");
const { createQqChannelAdapter } = require("../adapters/channel/qq");
const { SessionStore } = require("../adapters/runtime/codex/session-store");
const { IdentityMapStore } = require("../core/identity-map-store");
const { LastActiveChannelStore } = require("../core/last-active-channel-store");
const { createTimelineIntegration } = require("../integrations/timeline");
const { ChannelFileService } = require("../services/channel-file-service");
const { ChannelDeliveryTargetResolver } = require("../services/channel-delivery-target-resolver");
const { DiaryService } = require("../services/diary-service");
const { ReminderService } = require("../services/reminder-service");
const { StickerService } = require("../services/sticker-service");
const { SystemMessageService } = require("../services/system-message-service");
const { TimelineService } = require("../services/timeline-service");
const { MiniMaxTtsClient } = require("../services/minimax-tts-client");
const { VoiceMessageService } = require("../services/voice-message-service");
const { InnerMonologueService } = require("../services/inner-monologue-service");
const { createDesireService } = require("../services/desire-service");
const { createInterestJarService } = require("../services/interest-jar-service");
const { createMaterialBasketService } = require("../services/material-basket-service");
const { createReadingRoomService } = require("../services/reading-room-service");
const { createShuijianService } = require("../services/shuijian-service");
const { createStardewCompanionService } = require("../services/stardew-companion-service");
const { createStardewMarriageMailRuntime } = require("../services/stardew-marriage-mail-runtime");
const {
  createLifeCalendarAnniversaryDayProvider,
  createStardewMarriageSurpriseRuntime,
} = require("../services/stardew-marriage-surprise-runtime");
const { createChatMemoryRuntime } = require("../services/chat-memory");
const { createMementoServices } = require("../services/mementos");
const { createLifeCalendarServices } = require("../services/life-calendar");
const { XhsReaderService } = require("../services/xhs-reader");
const { RuntimeContextStore } = require("./runtime-context-store");
const { ProjectToolHost } = require("./tool-host");
const { WhereaboutsService } = require("whereabouts-mcp");

function createProjectTooling(config, options = {}) {
  const sessionStore = options.sessionStore || new SessionStore({
    filePath: config.sessionsFile,
    runtimeId: config.runtime || "codex",
  });
  const identityMapStore = options.identityMapStore || new IdentityMapStore({ filePath: config.identityMapFile });
  const channels = options.channels instanceof Map
    ? options.channels
    : createToolChannels(config, { identityMapStore, fallbackAdapter: options.channelAdapter });
  const channelAdapter = options.channelAdapter
    || channels.get("weixin")
    || channels.values().next().value
    || createWeixinChannelAdapter(config);
  if (!channels.size) {
    channels.set(channelAdapter.describe?.().id || "weixin", channelAdapter);
  }
  const lastActiveStore = options.lastActiveStore || new LastActiveChannelStore({
    filePath: config.lastActiveChannelFile,
  });
  const timelineIntegration = options.timelineIntegration || createTimelineIntegration(config);
  const runtimeContextStore = options.runtimeContextStore || new RuntimeContextStore({
    filePath: config.projectToolContextFile,
  });
  const deliveryTargetResolver = options.deliveryTargetResolver || new ChannelDeliveryTargetResolver({
    config,
    sessionStore,
    channels,
    identityMapStore,
    lastActiveStore,
    defaultChannelId: config.defaultOutboundChannel,
  });
  const channelFile = new ChannelFileService({
    resolveTarget: (payload) => deliveryTargetResolver.resolve(payload),
    resolveChannel: (channelId) => channels.get(String(channelId || "").trim().toLowerCase()) || null,
  });
  const voiceMessage = options.voiceMessageService || new VoiceMessageService({
    config,
    channelFileService: channelFile,
    ttsClient: options.ttsClient || new MiniMaxTtsClient({ config }),
  });
  const innerMonologue = options.innerMonologueService || new InnerMonologueService({
    resolveTarget: (payload) => deliveryTargetResolver.resolve(payload),
    resolveChannel: (channelId) => channels.get(String(channelId || "").trim().toLowerCase()) || null,
  });
  const chatMemoryRuntime = createChatMemoryRuntime({ config });
  const mementos = createMementoServices(config);
  const lifeCalendar = createLifeCalendarServices({
    stateDir: config.stateDir,
    timezone: "Asia/Shanghai",
  });
  const stardewCompanion = options.stardewCompanionService || createStardewCompanionService(config);
  const stardewMarriageMailRuntime = options.stardewMarriageMailRuntime
    || createStardewMarriageMailRuntime(config);
  const stardewMarriageAnniversaryDayProvider = options.stardewMarriageAnniversaryDayProvider
    || createLifeCalendarAnniversaryDayProvider({
      anniversaries: lifeCalendar.anniversaries,
      anniversaryId: config.stardewMarriageAnniversaryId,
    });
  const stardewMarriageSurpriseRuntime = options.stardewMarriageSurpriseRuntime
    || createStardewMarriageSurpriseRuntime(config, {
      anniversaryDayProvider: stardewMarriageAnniversaryDayProvider,
    });
  const services = {
    diary: new DiaryService({ config }),
    reminder: new ReminderService({ config, sessionStore }),
    system: new SystemMessageService({ config, sessionStore }),
    channelFile,
    voiceMessage,
    innerMonologue,
    chatMemory: chatMemoryRuntime.memory,
    promiseMemory: chatMemoryRuntime.promises,
    chatMemoryRuntime,
    desire: createDesireService(config),
    interestJar: createInterestJarService(config),
    materialBasket: createMaterialBasketService(config),
    readingRoom: createReadingRoomService(config),
    shuijian: createShuijianService(config),
    stardewCompanion,
    stardewMarriageMailRuntime,
    stardewMarriageSurpriseRuntime,
    memento: mementos.memento,
    gift: mementos.gift,
    postcard: mementos.postcard,
    travelCard: mementos.travelCard,
    lifeCalendar,
    sticker: new StickerService({ config, channelAdapter, sessionStore, channelFileService: channelFile }),
    timeline: new TimelineService({ config, timelineIntegration, sessionStore }),
    xhs: new XhsReaderService({ config }),
    whereabouts: new WhereaboutsService({
      config: {
        storeFile: config.locationStoreFile,
        host: config.locationHost,
        port: config.locationPort,
        token: config.locationToken,
        historyLimit: config.locationHistoryLimit,
        movementEventLimit: config.locationMovementEventLimit,
        batteryHistoryLimit: config.locationBatteryHistoryLimit,
        knownPlaces: config.locationKnownPlaces,
        knownPlaceRadiusMeters: config.locationKnownPlaceRadiusMeters,
        stayMergeRadiusMeters: config.locationStayMergeRadiusMeters,
        stayBreakConfirmRadiusMeters: config.locationStayBreakConfirmRadiusMeters,
        stayBreakConfirmSamples: config.locationStayBreakConfirmSamples,
        majorMoveThresholdMeters: config.locationMajorMoveThresholdMeters,
      },
    }),
  };
  const toolHost = new ProjectToolHost({
    services,
    runtimeContextStore,
  });
  return {
    services,
    toolHost,
    runtimeContextStore,
  };
}

function createToolChannels(config, { identityMapStore, fallbackAdapter = null } = {}) {
  const channels = new Map();
  const requested = Array.isArray(config.channels) && config.channels.length
    ? config.channels
    : [config.channel || "weixin"];
  for (const rawId of requested) {
    const channelId = String(rawId || "").trim().toLowerCase();
    if (!channelId || channels.has(channelId)) continue;
    if (channelId === "weixin") {
      channels.set(channelId, fallbackAdapter?.describe?.().id === "weixin"
        ? fallbackAdapter
        : createWeixinChannelAdapter(config));
    } else if (channelId === "telegram") {
      channels.set(channelId, fallbackAdapter?.describe?.().id === "telegram"
        ? fallbackAdapter
        : createTelegramChannelAdapter(config, { identityMapStore }));
    } else if (channelId === "qq") {
      channels.set(channelId, fallbackAdapter?.describe?.().id === "qq"
        ? fallbackAdapter
        : createQqChannelAdapter(config, { identityMapStore }));
    }
  }
  if (!channels.size && fallbackAdapter) {
    channels.set(fallbackAdapter.describe?.().id || "weixin", fallbackAdapter);
  }
  return channels;
}

module.exports = { createProjectTooling, createToolChannels };
