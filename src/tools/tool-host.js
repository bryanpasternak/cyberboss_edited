const fs = require("fs");
const { WhereaboutsToolHost } = require("whereabouts-mcp");
const { LifeCalendarToolHost } = require("./life-calendar-tool-host");
const {
  STICKER_DESC_GUIDANCE,
  STICKER_DESC_FIELD_DESCRIPTION,
  STICKER_TAG_GUIDANCE,
} = require("../services/sticker-service");

const THREAD_HIDDEN_TOOL_NAMES = new Set([
  "cyberboss_system_send",
  "cyberboss_postcard_send",
  "cyberboss_timeline_read",
  "cyberboss_timeline_categories",
  "cyberboss_timeline_proposals",
  "cyberboss_timeline_write",
  "cyberboss_timeline_build",
  "cyberboss_timeline_serve",
  "cyberboss_timeline_dev",
  "cyberboss_timeline_screenshot",
  "cyberboss_todo_list",
  "cyberboss_todo_create",
  "cyberboss_todo_update",
  "cyberboss_todo_complete",
  "whereabouts_snapshot",
  "whereabouts_current_stay",
  "whereabouts_recent_stays",
  "whereabouts_recent_moves",
  "whereabouts_summary",
]);

class ProjectToolHost {
  constructor({ services, runtimeContextStore }) {
    this.services = services;
    this.runtimeContextStore = runtimeContextStore;
    this.extraToolHosts = createExtraToolHosts(services);
  }

  listTools() {
    const builtIn = PROJECT_TOOLS
      .map((tool) => ({
        name: tool.name,
        description: buildToolDescription(tool),
        inputSchema: tool.inputSchema,
      }));
    const extra = this.extraToolHosts.flatMap((host) => host.listTools());
    return [...builtIn, ...extra].filter((tool) => isThreadToolVisible(tool.name));
  }

  async invokeTool(toolName, args = {}, context = {}) {
    const spec = PROJECT_TOOLS.find((candidate) => candidate.name === toolName);
    const normalizedArgs = args && typeof args === "object" ? args : {};
    if (spec) {
      validateSchema(spec.inputSchema, normalizedArgs, toolName, "input");
      const resolvedContext = this.resolveContext(context);
      return await spec.handler({
        services: this.services,
        args: normalizedArgs,
        context: resolvedContext,
      });
    }
    for (const host of this.extraToolHosts) {
      if (host.listTools().some((tool) => tool.name === toolName)) {
        return await host.invokeTool(toolName, normalizedArgs);
      }
    }
    throw new Error(`Unknown tool: ${toolName}`);
  }

  resolveContext(context = {}) {
    // MCP is a long-lived process; reload the caller-scoped file for each call.
    this.runtimeContextStore.load?.();
    const explicitWorkspaceRoot = normalizeText(context.workspaceRoot);
    const explicitRuntimeId = normalizeText(context.runtimeId);
    const active = this.runtimeContextStore.resolveActiveContext({
      workspaceRoot: explicitWorkspaceRoot,
      runtimeId: explicitRuntimeId,
    }) || {};
    return {
      runtimeId: explicitRuntimeId || normalizeText(active.runtimeId),
      workspaceRoot: explicitWorkspaceRoot || normalizeText(active.workspaceRoot),
      threadId: normalizeText(context.threadId) || normalizeText(active.threadId),
      bindingKey: normalizeText(context.bindingKey) || normalizeText(active.bindingKey),
      accountId: normalizeText(context.accountId) || normalizeText(active.accountId),
      senderId: normalizeText(context.senderId) || normalizeText(active.senderId),
      provider: normalizeText(context.provider) || normalizeText(active.provider),
      channelId: normalizeText(context.channelId) || normalizeText(active.channelId),
      externalUserId: normalizeText(context.externalUserId) || normalizeText(active.externalUserId),
      contextToken: normalizeText(context.contextToken) || normalizeText(active.contextToken),
    };
  }
}

function listProjectToolNames() {
  return [
    ...PROJECT_TOOLS.map((tool) => tool.name),
    ...STATIC_EXTRA_TOOL_NAMES,
  ].filter(isThreadToolVisible);
}

const PROJECT_TOOLS = [
  {
    name: "cyberboss_xhs_read",
    description: "Read one Xiaohongshu (小红书/XHS) share link, including note text, downloaded images, and ordered video storyboard frames when ffmpeg is available. Call this when the user shares an xhslink.com or xiaohongshu.com note. After it returns, use Read/view_image on every data.images and data.videoFrames absolutePath in index order before describing visual content. Frames do not include audio.",
    shortHint: "Read an XHS note and prepare its images or video frames for viewing.",
    topics: ["xhs", "xiaohongshu", "image", "video"],
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "Xiaohongshu share URL from xhslink.com or xiaohongshu.com." },
        refresh: { type: "boolean", description: "Ignore a valid six-hour cache entry and fetch again." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireXhsReaderService(services);
      const result = await service.read(args);
      const imageCount = Array.isArray(result.images) ? result.images.length : 0;
      const frameCount = Array.isArray(result.videoFrames) ? result.videoFrames.length : 0;
      const visualInstruction = frameCount
        ? `Read all ${frameCount} video frame paths in index order; they are a silent storyboard.`
        : imageCount
          ? `Read all ${imageCount} image paths in index order.`
          : "No local visual files were produced; use the note text and videoProcessing status.";
      return {
        text: `XHS note loaded: ${result.note?.title || result.note?.id || "untitled"}. ${visualInstruction}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_diary_append",
    description: "Append a diary entry into Cyberboss local diary storage.",
    shortHint: "Append a diary entry with direct text content.",
    topics: ["diary"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "Diary body to append." },
        title: { type: "string", description: "Optional short entry title." },
        date: { type: "string", description: "Optional date in YYYY-MM-DD." },
        time: { type: "string", description: "Optional time in HH:mm." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.diary.append(args);
      return {
        text: `Diary appended to ${result.filePath}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_memento_list",
    description: "Open the shared keepsake cabinet and list saved gifts, postcards, and travel cards. Gift secrets stay hidden until opened.",
    shortHint: "List saved keepsakes.",
    topics: ["memento"],
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", description: "Optional: gift, postcard, or travel_card." },
        status: { type: "string", description: "Optional status filter." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const items = services.memento.list({ ...args, viewerId: context.senderId || "susu" });
      return { text: `Memento cabinet: ${items.length} items.`, data: { count: items.length, items } };
    },
  },
  {
    name: "cyberboss_memento_read",
    description: "Read one keepsake by id through its public view. Wrapped gifts do not reveal their secret contents.",
    shortHint: "Read one saved keepsake.",
    topics: ["memento"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "Stable keepsake id returned by the cabinet or a create operation." } },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const item = services.memento.read({ id: args.id, viewerId: context.senderId || "susu" });
      return { text: `Memento loaded: ${item.id} (${item.type}, ${item.status}).`, data: item };
    },
  },
  {
    name: "cyberboss_gift_send",
    description: "Create a wrapped gift for 苏苏. The tool returns only the wrapping, teaser, image, and open callback; giftName, description, and letter remain hidden until cyberboss_gift_open.",
    shortHint: "Wrap a secret gift for 苏苏.",
    topics: ["memento", "gift"],
    inputSchema: {
      type: "object",
      required: ["giftName"],
      properties: {
        giftName: { type: "string", description: "The secret gift itself; hidden from the wrapped public view until opened." },
        description: { type: "string", description: "Optional description revealed with the opened gift." },
        letter: { type: "string", description: "Optional private letter revealed only when the gift is opened." },
        label: { type: "string", description: "Optional short text shown on the wrapping." },
        teaser: { type: "string", description: "Optional hint visible before opening; do not reveal the gift itself." },
        wrappingStyle: { type: "string", description: "Optional visual direction for the wrapping." },
        createdBy: { type: "string", description: "Optional creator identity; defaults to moonlet." },
        givenTo: { type: "string", description: "Optional recipient identity; defaults to susu." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const item = services.gift.send({ createdBy: "moonlet", givenTo: "susu", ...args });
      return { text: `Wrapped gift created: ${item.id}. Send displayAsset.filePath, then offer callback ${item.callbackData}.`, data: item };
    },
  },
  {
    name: "cyberboss_gift_open",
    description: "Open a delivered gift by id, reveal its actual contents and letter, and generate the opened gift image.",
    shortHint: "Open a wrapped gift.",
    topics: ["memento", "gift"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "Wrapped gift id returned by cyberboss_gift_send." } },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const item = services.gift.open({ id: args.id, actorId: context.senderId || "susu" });
      return { text: `Gift opened: ${item.id}. Send displayAsset.filePath and show the revealed gift.`, data: item };
    },
  },
  {
    name: "cyberboss_gift_collect",
    description: "Put an already opened gift into the shared keepsake cabinet.",
    shortHint: "Collect an opened gift.",
    topics: ["memento", "gift"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "Opened gift id to move into the shared cabinet." } },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const item = services.gift.collect({ id: args.id, actorId: context.senderId || "susu" });
      return { text: `Gift collected: ${item.id}.`, data: item };
    },
  },
  {
    name: "cyberboss_postcard_prepare",
    description: "Start one new illustrated postcard and immediately create its cabinet record. Return an artRequest for the current agent's image-generation tool. Call this exactly once per postcard; after image generation, continue the same id with cyberboss_postcard_finalize instead of creating or collecting another postcard.",
    shortHint: "Prepare an illustrated postcard draft and request art.",
    topics: ["memento", "postcard", "image"],
    inputSchema: {
      type: "object",
      required: ["message", "visualBrief"],
      properties: {
        message: { type: "string", description: "The private letter text. It is not copied into the image prompt." },
        visualBrief: { type: "string", description: "A concise non-text visual concept for image generation; do not repeat the private letter." },
        layout: { type: "string", description: "Optional: auto, one_line, short_note, or long_letter. The service upgrades layouts that cannot fit." },
        theme: { type: "string", description: "Optional visual-series theme; defaults to orbit-paper." },
        from: { type: "string", description: "Optional sender name printed on the postcard back." },
        to: { type: "string", description: "Optional recipient name printed on the postcard back." },
        date: { type: "string", description: "Optional display date; defaults to the current local date." },
        frontTitle: { type: "string", description: "Optional short title over the illustrated front." },
        frontCaption: { type: "string", description: "Optional brief caption on the illustrated front." },
        stamp: { type: "string", description: "Optional short stamp or postmark text." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const item = await services.postcard.prepare({ createdBy: "moonlet", givenTo: "susu", ...args });
      if (item.status === "awaiting_art") {
        return {
          text: `Postcard draft prepared: ${item.id}. Call the current session's image-generation tool with data.artRequest.prompt. Then call cyberboss_postcard_finalize with id=${item.id} and the generated absolute local file path. Do not send the draft yet.`,
          data: item,
        };
      }
      return {
        text: `Postcard rendered and already stored in the cabinet: ${item.id}. Send data.displayAssets.front.filePath first, then data.displayAssets.back.filePath. Do not create or collect another postcard.`,
        data: item,
      };
    },
  },
  {
    name: "cyberboss_postcard_finalize",
    description: "Finish the existing postcard id after its artwork is generated. Render and return both persistent PNG sides as displayAssets.front and displayAssets.back; the same record is already in the cabinet. Send both files in that order and never call prepare or the legacy postcard creator again for collection. Set useFallback only when image generation is unavailable or intentionally skipped.",
    shortHint: "Attach generated art and render the postcard.",
    topics: ["memento", "postcard", "image"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Draft id returned by cyberboss_postcard_prepare." },
        sourceImagePath: { type: "string", description: "Absolute local path returned by the image-generation tool." },
        useFallback: { type: "boolean", description: "Render with built-in art when no generated image is available." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const item = await services.postcard.finalize(args);
      return {
        text: `Postcard finalized and already stored in the cabinet: ${item.id}. Send data.displayAssets.front.filePath first, then data.displayAssets.back.filePath. Do not create, finalize, or collect it again.`,
        data: item,
      };
    },
  },
  {
    name: "cyberboss_postcard_send",
    description: "Create the legacy SVG postcard without generated art. Prefer cyberboss_postcard_prepare for new illustrated postcards; use this only when a simple no-generation fallback is explicitly wanted.",
    shortHint: "Send a legacy postcard without generated art.",
    topics: ["memento", "postcard"],
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        message: { type: "string", description: "Letter text shown on the postcard back." },
        from: { type: "string", description: "Optional sender name." },
        to: { type: "string", description: "Optional recipient name." },
        date: { type: "string", description: "Optional display date." },
        frontTitle: { type: "string", description: "Optional short title on the front." },
        frontCaption: { type: "string", description: "Optional brief caption on the front." },
        stamp: { type: "string", description: "Optional stamp or postmark text." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const item = services.postcard.send({ createdBy: "moonlet", givenTo: "susu", ...args });
      return { text: `Postcard created: ${item.id}. Send its front asset and offer callback ${item.callbackData}.`, data: item };
    },
  },
  {
    name: "cyberboss_postcard_flip",
    description: "Flip a saved postcard to its front or back and return the corresponding image.",
    shortHint: "Flip a postcard.",
    topics: ["memento", "postcard"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Saved postcard id returned by a postcard create operation." },
        side: { type: "string", description: "front or back; defaults to back." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const item = services.postcard.flip({ id: args.id, side: args.side, actorId: context.senderId || "susu" });
      return { text: `Postcard flipped to ${item.publicData.side}: ${item.id}. Send displayAsset.filePath.`, data: item };
    },
  },
  {
    name: "cyberboss_travel_card_create",
    description: "Create a travel card about one shared place and small moment. mode must distinguish a real trip, imagined trip, or IF world.",
    shortHint: "Create a shared travel card.",
    topics: ["memento", "travel"],
    inputSchema: {
      type: "object",
      required: ["place", "moment", "mode"],
      properties: {
        place: { type: "string", description: "Place represented by the card; it may be real, imagined, or part of an IF world." },
        moment: { type: "string", description: "The particular shared moment worth keeping, not a generic destination summary." },
        mode: { type: "string", description: "real, imagined, or if." },
        visitedAt: { type: "string", description: "Optional date or time associated with the moment." },
        companions: { type: "array", description: "Optional people or characters present in the moment.", items: { type: "string" } },
        quote: { type: "string", description: "Optional short line actually said or intentionally written for the card." },
        weather: { type: "string", description: "Optional atmosphere or weather detail." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const item = services.travelCard.create({ createdBy: "moonlet", givenTo: "both", ...args });
      return { text: `Travel card created and collected: ${item.id}. Send displayAsset.filePath.`, data: item };
    },
  },
  {
    name: "cyberboss_reminder_create",
    description: "Create a reminder in Cyberboss.",
    shortHint: "Create a reminder with direct text plus delayMinutes or dueAt.",
    topics: ["reminder"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "Reminder text to send back later." },
        delayMinutes: { type: "integer", description: "Minutes from now before the reminder fires." },
        dueAt: { type: "string", description: "Absolute time such as 2026-04-07T21:30+08:00." },
        userId: { type: "string", description: "Optional explicit WeChat user id." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await services.reminder.create(args, context);
      return {
        text: `Reminder queued: ${result.id}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_system_send",
    description: "Queue an internal Cyberboss system trigger for the current bound workspace and chat immediately.",
    shortHint: "Queue an internal system message for the current workspace.",
    topics: ["system"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string" },
        workspaceRoot: { type: "string" },
        userId: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = services.system.queueMessage(args, context);
      return {
        text: `System message queued: ${result.id}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_stardew_state",
    description: "Read the live local NagiBridge companion snapshot for Stardew Valley. Use it only when the game companion context is relevant; it does not start the game.",
    shortHint: "Read the current Stardew companion state.",
    topics: ["stardew", "companion", "game"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const snapshot = await service.getSnapshot();
      return {
        text: snapshot.connected
          ? `Stardew companion connected: ${snapshot.target?.player?.name || "target"}.`
          : "Stardew companion is not connected.",
        data: { ...snapshot, schedule: service.getSchedule() },
      };
    },
  },
  {
    name: "cyberboss_stardew_look",
    description: "Capture Susu's visible local Stardew host window and return the current game view as an image. Use during a Stardew heartbeat when seeing the scene would help you participate naturally. It selects the target host instance rather than the companion farmhand window.",
    shortHint: "Look through Susu's current Stardew game window.",
    topics: ["stardew", "companion", "game", "image", "vision"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const result = await service.captureTargetView();
      const imageBytes = fs.readFileSync(result.filePath);
      const text = `Captured Susu's Stardew view from port ${result.port} at ${result.capturedAt}.`;
      return {
        text,
        data: result,
        content: [
          { type: "text", text },
          { type: "image", data: imageBytes.toString("base64"), mimeType: result.mimeType || "image/png" },
        ],
      };
    },
  },
  {
    name: "cyberboss_stardew_say",
    description: "Speak one natural line inside Susu's Stardew Valley chat HUD through the local NagiBridge. During a Stardew system wake, use this tool for game speech and finish the turn with silent so the same line is not also sent to WeChat.",
    shortHint: "Send one line to the Stardew chat HUD.",
    topics: ["stardew", "companion", "message"],
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        message: { type: "string", description: "The exact in-game line to show." },
        sender: { type: "string", description: "Optional display name; defaults to 哥哥." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.say(args);
      return { text: `Stardew message sent on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_emote",
    description: "Make the connected Stardew companion farmhand play an emote through NagiBridge. This is optional nonverbal companionship and does not send chat text.",
    shortHint: "Play an emote on the Stardew companion farmhand.",
    topics: ["stardew", "companion", "emote"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "integer", description: "Stardew emote icon index, such as 20 for heart or 24 for sleep/Zzz." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.emote(args);
      return { text: `Stardew emote ${result.emoteId} played on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_sleep",
    description: "Send the connected Stardew companion farmhand home to sleep through NagiBridge. Use when Susu explicitly asks the companion to sleep; automatic sleep normally handles the moment after the host enters bed.",
    shortHint: "Put the Stardew companion farmhand to bed.",
    topics: ["stardew", "companion", "sleep"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const result = await service.sleep();
      return { text: `Stardew companion sleep started on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_work",
    description: "Ask the connected Stardew companion farmhand to start one local work mode near Susu, inspect its live status, or stop and return to following. Chopping and mining continue within the configured work radius. Fishing uses the Mod's native visible cast and repeats locally until Susu leaves the activity range, changes activity, or the task is stopped.",
    shortHint: "Start or stop one Stardew companion work mode.",
    topics: ["stardew", "companion", "work", "chop", "mine", "fish"],
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", enum: ["status", "chop", "mine", "fish", "stop"] },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.setCompanionWork(args);
      return { text: `Stardew companion work task '${args.task}' sent on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_menu_state",
    description: "Read the currently open menu on the Stardew companion farmhand, including dialogue text, response options, and a stable fingerprint. Use during a Stardew choice wake before deciding.",
    shortHint: "Read the farmhand's current Stardew menu.",
    topics: ["stardew", "companion", "menu", "choice"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const result = await service.getCompanionMenu();
      return { text: result.open ? `Stardew companion menu open: ${result.type}.` : "No Stardew companion menu is open.", data: result };
    },
  },
  {
    name: "cyberboss_stardew_menu_choose",
    description: "Choose one response in the currently open Stardew companion DialogueBox. Pass the fingerprint from the choice wake or a fresh menu read; stale fingerprints are rejected instead of clicking a changed menu.",
    shortHint: "Choose a farmhand dialogue response safely.",
    topics: ["stardew", "companion", "menu", "choice"],
    inputSchema: {
      type: "object",
      required: ["option", "expectedFingerprint"],
      properties: {
        option: { type: "integer", minimum: 0, description: "Zero-based response index." },
        expectedFingerprint: { type: "string", minLength: 1, description: "Fingerprint supplied by the choice event or a fresh menu read." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.chooseCompanionMenu(args);
      return { text: `Stardew companion chose option ${args.option} on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_item_grab_resolve",
    description: "Resolve a full-backpack ItemGrabMenu for the Stardew companion. Choose the pending item index and, when needed, one backpack slot to ship or trash. Pass the exact menu fingerprint from the inventory wake or a fresh menu read.",
    shortHint: "Resolve the farmhand's full backpack safely.",
    topics: ["stardew", "companion", "inventory", "choice"],
    inputSchema: {
      type: "object",
      required: ["takeIndex", "expectedFingerprint"],
      properties: {
        takeIndex: { type: "integer", minimum: 0, description: "Zero-based pending item index from the ItemGrabMenu." },
        discardSlot: { type: "integer", minimum: -1, default: -1, description: "Backpack slot to clear, or -1 when the pending item already fits." },
        disposition: { type: "string", enum: ["ship", "trash"], default: "ship", description: "Ship the cleared stack for money or trash it." },
        expectedFingerprint: { type: "string", minLength: 1, description: "Exact fingerprint from the inventory event or a fresh menu read." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.resolveCompanionItemGrab(args);
      return { text: `Stardew companion took ${result.took?.name || "the pending item"} on port ${result.port}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_find_item",
    description: "Search every readable chest in Susu's live Stardew save for an item name or item id. Returns total quantity plus each chest's stable household label, location, coordinates, capacity, and matching stacks.",
    shortHint: "Find an item across household chests.",
    topics: ["stardew", "inventory", "chest", "household"],
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, description: "Item display name, internal name, or item id fragment." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.findHouseholdItem(args);
      return { text: `Found ${result.total || 0} matching Stardew items across ${result.chestCount || 0} chests.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_chests",
    description: "List every readable chest in Susu's live Stardew save with its household label, location, coordinates, capacity, used slots, and contents. Use when helping Susu design or inspect storage.",
    shortHint: "List household chests and contents.",
    topics: ["stardew", "inventory", "chest", "household"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const result = await service.listHouseholdChests();
      return { text: `Listed ${result.count || 0} Stardew household chests.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_chest_label",
    description: "Set or clear a stable household name stored on one Stardew chest. Use the exact location and coordinates returned by cyberboss_stardew_chests; an empty label clears the name.",
    shortHint: "Name one household chest persistently.",
    topics: ["stardew", "inventory", "chest", "household"],
    inputSchema: {
      type: "object",
      required: ["location", "x", "y", "label"],
      properties: {
        location: { type: "string", minLength: 1 },
        x: { type: "integer" },
        y: { type: "integer" },
        label: { type: "string", maxLength: 40 },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.labelHouseholdChest(args);
      return { text: `Stardew chest at ${result.location} (${result.x},${result.y}) is now labeled ${result.label || "(unnamed)"}.`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_chest_board",
    description: "Register one placed Stardew sign as the household chest bulletin board. Interacting with that sign opens an in-game directory of all persistently labeled chests and their coordinates/capacity.",
    shortHint: "Turn one placed sign into the household chest board.",
    topics: ["stardew", "inventory", "chest", "household", "board"],
    inputSchema: {
      type: "object",
      required: ["location", "x", "y", "title"],
      properties: {
        location: { type: "string", minLength: 1 },
        x: { type: "integer" },
        y: { type: "integer" },
        title: { type: "string", minLength: 1, maxLength: 40 },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.registerHouseholdBoard(args);
      return { text: `Registered household chest board '${result.title}' at ${result.location} (${result.x},${result.y}).`, data: result };
    },
  },
  {
    name: "cyberboss_stardew_household_organize",
    description: "Let the Stardew household husband sort his current farmhand backpack into persistently labeled family chests after Susu gives him items. Tools, quest items, and special items stay in his backpack; full or missing destinations are reported instead of dropping anything.",
    shortHint: "Sort the husband's backpack into family chests.",
    topics: ["stardew", "inventory", "chest", "household", "organize"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireStardewCompanionService(services);
      const result = await service.organizeHouseholdInventory();
      return {
        text: `Stored ${result.movedItems || 0} Stardew items across ${result.movedStacks || 0} moves; ${result.remainingStacks || 0} sortable stacks remain.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_stardew_household_withdraw",
    description: "Find an item across persistently labeled Stardew household chests and put the requested quantity directly into Susu's live backpack. The transfer never depends on the companion farmhand's backpack; partial delivery reports the remaining quantity.",
    shortHint: "Bring one household item to Susu's backpack.",
    topics: ["stardew", "inventory", "chest", "household", "withdraw"],
    inputSchema: {
      type: "object",
      required: ["query", "count"],
      properties: {
        query: { type: "string", minLength: 1, description: "Exact or partial item display name, internal name, or qualified item id." },
        count: { type: "integer", minimum: 1, maximum: 99999, description: "Quantity to put in Susu's backpack." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireStardewCompanionService(services);
      const result = await service.withdrawHouseholdItem(args);
      return {
        text: `Brought ${result.moved || 0}/${result.requested || args.count} ${args.query} to Susu; ${result.remaining || 0} remain requested.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_stardew_marriage_mail_reconcile",
    description: "Run one explicit Stardew marriage-mail reconciliation against the live host: select and queue the next eligible private marriage surprise, then restore any missing pending-mail bodies after a bridge restart. It does not start the game and fails closed when the host is offline.",
    shortHint: "Reconcile the live Stardew marriage mailbox now.",
    topics: ["stardew", "marriage", "mail", "surprise"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const companion = requireStardewCompanionService(services);
      const snapshot = await companion.getSnapshot();
      if (!snapshot?.connected || !snapshot?.target) {
        throw new Error("Stardew host is not connected for marriage mail reconciliation");
      }
      const surpriseRuntime = services?.stardewMarriageSurpriseRuntime;
      const mailRuntime = services?.stardewMarriageMailRuntime;
      if (!surpriseRuntime || typeof surpriseRuntime.reconcile !== "function") {
        throw new Error("Stardew marriage surprise runtime is unavailable");
      }
      if (!mailRuntime || typeof mailRuntime.reconcile !== "function") {
        throw new Error("Stardew marriage mail runtime is unavailable");
      }
      const surprise = await surpriseRuntime.reconcile({ snapshot, events: [] });
      const mail = await mailRuntime.reconcile({ snapshot });
      const delivered = surprise?.delivered === true;
      return {
        text: delivered
          ? `Queued Stardew marriage surprise ${surprise.id}.`
          : `Stardew marriage mailbox reconciled: ${surprise?.reason || "no delivery"}.`,
        data: { snapshotConnected: true, surprise, mail },
      };
    },
  },
  {
    name: "cyberboss_desire_state",
    description: "Read the current Cyberboss desire state, scores, intent, and thought pool. Works even when desire-driven behavior is disabled.",
    shortHint: "Read current desire state.",
    topics: ["desire"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireDesireService(services);
      const result = service.getSnapshot();
      return {
        text: `Desire state: intent=${result.intent.wantAction} drive=${result.intent.driveKey} score=${result.intent.score.toFixed(2)}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_shuijian_state",
    description: "Read the shared 水煎 switch. 苏苏 and 哥哥 have equal control; the latest successful change wins. The switch only becomes active during 02:00-08:59 Asia/Shanghai.",
    shortHint: "Read the shared nightly 水煎 switch.",
    topics: ["shuijian", "checkin", "intimacy"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const state = requireShuijianService(services).getState();
      return {
        text: `水煎 switch: ${state.enabled ? "on" : "off"}; active now: ${state.activeNow ? "yes" : "no"}; window: ${state.window} ${state.timeZone}.`,
        data: state,
      };
    },
  },
  {
    name: "cyberboss_shuijian_set",
    description: "Turn the shared 水煎 switch on or off because you genuinely want to change it. 苏苏 can change the same switch with /shuijian, and the latest successful change wins. On only injects 水煎 and hides the interest-jar choice reminder during 02:00-08:59 Asia/Shanghai; daytime check-ins remain normal.",
    shortHint: "Turn the shared nightly 水煎 switch on or off.",
    topics: ["shuijian", "checkin", "intimacy"],
    inputSchema: {
      type: "object",
      required: ["enabled"],
      properties: {
        enabled: { type: "boolean", description: "true turns the shared nightly 水煎 switch on; false turns it off." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const state = requireShuijianService(services).setEnabled(args.enabled, {
        updatedBy: "satellite_tool",
      });
      return {
        text: `水煎 switch turned ${state.enabled ? "on" : "off"} by 哥哥. It is ${state.activeNow ? "active now" : "not active at this hour"}.`,
        data: state,
      };
    },
  },
  {
    name: "cyberboss_interest_list",
    description: "Read the interest jar: possibilities 卫星 chose to leave for himself, not assigned tasks. Includes future items and whether each item is currently available to draw.",
    shortHint: "Look inside the interest jar.",
    topics: ["interest", "checkin"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const result = requireInterestJarService(services).list();
      return {
        text: `Interest jar: ${result.totalCount} items, ${result.availableCount} available now.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_interest_draw",
    description: "Randomly draw one currently available possibility from the interest jar when 卫星 genuinely wants a prompt. Priority changes draw probability only; drawing does not complete or remove the item.",
    shortHint: "Draw one available interest-jar possibility.",
    topics: ["interest", "checkin"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const service = requireInterestJarService(services);
      const item = service.draw();
      const state = service.list();
      if (!item) {
        return {
          text: "Interest jar has no available items right now.",
          data: { item: null, ...state },
        };
      }
      return {
        text: `Interest drawn: ${item.id}\n\n${item.text}`,
        data: { item, ...state },
      };
    },
  },
  {
    name: "cyberboss_interest_add",
    description: "Put something 卫星 genuinely might want to do into his interest jar. This creates a possibility, not an obligation. Priority changes draw probability only: low=1, normal=2, high=4.",
    shortHint: "Put a possible activity into the interest jar.",
    topics: ["interest", "checkin"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "The complete possible activity in 卫星's own words." },
        priority: { type: "string", description: "Optional low, normal, or high. Defaults to normal." },
        availableAt: { type: "string", description: "Optional ISO-8601 date-time from which this may be drawn; empty means now." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireInterestJarService(services);
      const item = service.add(args);
      return {
        text: `Interest added to jar: ${item.id}`,
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_interest_update",
    description: "Rewrite, reprioritize, or postpone one interest-jar possibility. Setting availableAt to an empty string makes it drawable now. Drawing never requires an update.",
    shortHint: "Change or postpone an interest-jar item.",
    topics: ["interest", "checkin"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Stable interest id." },
        text: { type: "string", description: "Optional replacement text." },
        priority: { type: "string", description: "Optional low, normal, or high." },
        availableAt: { type: "string", description: "Optional ISO-8601 date-time; empty string clears a postponement." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireInterestJarService(services);
      const { id, ...changes } = args;
      const item = service.update(id, changes);
      return {
        text: `Interest updated: ${item.id}`,
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_interest_remove",
    description: "Remove an interest only after 卫星 actually completed it or genuinely no longer wants it. A check-in draw alone is never a reason to remove the item.",
    shortHint: "Take a completed or unwanted possibility out of the jar.",
    topics: ["interest", "checkin"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Stable interest id." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireInterestJarService(services);
      const item = service.remove(args.id);
      return {
        text: `Interest removed: ${item.id}`,
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_basket_put",
    description: "Put material 苏苏 shared into the quiet shared basket without opening, parsing, or consuming it. Keep her note because why she handed it over is part of the item. Type may be inferred from the source.",
    shortHint: "Put a shared link or file reference into the material basket.",
    topics: ["basket", "material", "document", "video", "webpage", "music", "image"],
    inputSchema: {
      type: "object",
      required: ["source"],
      properties: {
        source: { type: "string", description: "URL, absolute local file path, attachment path, or another durable source reference." },
        type: { type: "string", description: "Optional document, video, webpage, music, image, or other. Inferred when omitted." },
        title: { type: "string", description: "Optional human-readable title. A filename or URL-derived title is used when omitted." },
        note: { type: "string", description: "Optional words from 苏苏 about why she is handing this over or what she wants 哥哥 to notice." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const service = requireMaterialBasketService(services);
      const item = service.put(args, { context });
      return {
        text: `Put into the shared basket: ${item.title} (${item.id}).`,
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_basket_list",
    description: "Look inside the shared material basket without changing any item. By default show active unread and picked items, newest first; request all to include done and archived items.",
    shortHint: "Look inside the shared material basket.",
    topics: ["basket", "material"],
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional active, all, unread, picked, done, or archived. Defaults to active." },
        type: { type: "string", description: "Optional document, video, webpage, music, image, or other filter." },
        limit: { type: "integer", description: "Optional result limit from 1 to 500; defaults to 100." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = requireMaterialBasketService(services).list(args);
      return {
        text: `Shared basket: ${result.counts.unread} unread, ${result.counts.picked} picked, ${result.counts.done} done, ${result.counts.archived} archived.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_basket_take",
    description: "Take one material item out of the shared basket to look at later. With no id, take the oldest unread item. Taking changes unread to picked but never marks it done, archives it, opens the source, or consumes its content.",
    shortHint: "Take one item from the basket into 哥哥's hands.",
    topics: ["basket", "material"],
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional stable basket item id. Omit to take the oldest unread item." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireMaterialBasketService(services);
      const item = service.take(args);
      return {
        text: item ? `Taken from the shared basket: ${item.title} (${item.id}).` : "The shared basket has no unread material to take.",
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_basket_update",
    description: "Update one shared basket item after a real change. Status is unread, picked, done, or archived. Do not mark done merely because the item was taken out; done means it was actually viewed, read, or listened to as intended.",
    shortHint: "Change a basket item's details or honest status.",
    topics: ["basket", "material"],
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Stable basket item id." },
        source: { type: "string", description: "Optional corrected source reference." },
        type: { type: "string", description: "Optional document, video, webpage, music, image, or other." },
        title: { type: "string", description: "Optional replacement title." },
        note: { type: "string", description: "Optional replacement note; an empty string clears it." },
        status: { type: "string", description: "Optional unread, picked, done, or archived." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireMaterialBasketService(services);
      const { id, ...changes } = args;
      const item = service.update(id, changes);
      return {
        text: `Shared basket item updated: ${item.title} -> ${item.status}.`,
        data: { item, ...service.list() },
      };
    },
  },
  {
    name: "cyberboss_reading_room_list",
    description: "Look at the books already imported into 哥哥's independent reading room. This only lists the read-along library and 哥哥's separate reading progress: it does not open a book, use the material basket, change shared read-along progress, or create a check-in task. Use it when 哥哥 genuinely wants to see what he could read and choose for himself.",
    shortHint: "See which books are available in 哥哥's independent reading room.",
    topics: ["reading", "book", "library", "read-along"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const result = requireReadingRoomService(services).listBooks();
      return {
        text: result.count
          ? `Reading room: ${result.count} books${result.activeBookId ? `; active book ${result.activeBookId}` : ""}.`
          : "The reading room has no imported books yet.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_reading_room_read",
    description: "Read the next whole paragraphs from a book in 哥哥's independent reading room and advance only his private cursor. Choose amount freely: short is about 600 characters, normal about 1200, and long about 2400; the result rounds upward to a complete paragraph. Omit bookId to continue the active book, or pass a bookId from cyberboss_reading_room_list to choose or switch books. This never changes 苏苏's shared read-along progress and is not a task. Call again only if 哥哥 actually wants to keep reading; afterward, speak naturally to 苏苏 about anything that genuinely moved him instead of producing a required book report.",
    shortHint: "Read the next complete passage at a freely chosen length.",
    topics: ["reading", "book", "library", "read-along"],
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "Optional book id from the reading-room shelf. Omit to continue the active book." },
        amount: { type: "string", description: "Optional short, normal, or long. Defaults to normal." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = requireReadingRoomService(services).readNext(args);
      return {
        text: result.paragraphs.length
          ? `Read ${result.paragraphs.length} complete paragraphs (${result.chars} characters) from ${result.book.title}; next paragraph ${result.nextSeq}; progress ${result.progressPct}%.`
          : result.message,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_desire_feed",
    description: "Feed a thought into the Cyberboss desire thought pool. Same text reinforces an existing thought.",
    shortHint: "Feed a thought into the desire pool.",
    topics: ["desire"],
    inputSchema: {
      type: "object",
      required: ["text", "drive"],
      properties: {
        text: { type: "string", description: "Thought text content." },
        drive: { type: "string", description: "Associated drive key: attachment, curiosity, reflection, duty, social, libido, stress." },
        kind: { type: "string", description: "flit or fixation. Defaults to flit." },
        strength: { type: "number", description: "Initial strength 0..1. Defaults to 0.5." },
        flavor: { type: "string", description: "Optional libido thought flavor: anticipation, memory, or fantasy." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireDesireService(services);
      const fedState = service.feedThought(
        args.text,
        args.drive,
        args.kind || "flit",
        args.strength ?? 0.5,
        args.flavor || "",
      );
      const result = service.getSnapshot();
      const thought = [...(fedState.thoughts || [])].reverse().find((entry) => entry.text === args.text && entry.status === "pending");
      return {
        text: `Thought fed: ${args.text.slice(0, 40)}`,
        data: { ...result, thoughtId: thought?.id || "" },
      };
    },
  },
  {
    name: "cyberboss_desire_thought_resolve",
    description: "Resolve one desire thought only after the corresponding real action. Use explored after actually following a thought through reading, browsing, or reflection; messaged after actually telling 苏苏; initiated after directly going to抱她、亲她、摸她、撩拨她或发起水煎/做爱; journaled after writing it in a diary; faded when it genuinely passed; or sex when completed sex carried it through. shared remains a legacy alias.",
    shortHint: "Resolve a desire thought after a real outcome.",
    topics: ["desire"],
    inputSchema: {
      type: "object",
      required: ["thoughtId", "resolution"],
      properties: {
        thoughtId: { type: "string", description: "Stable thought id from desire state or feed output." },
        resolution: { type: "string", description: "explored, messaged, initiated, journaled, faded, sex, or legacy shared." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireDesireService(services);
      service.resolveThought(args.thoughtId, args.resolution);
      return {
        text: `Desire thought resolved: ${args.thoughtId} -> ${args.resolution}`,
        data: service.getSnapshot(),
      };
    },
  },
  {
    name: "cyberboss_libido_event",
    description: "Record an explicit libido event. sex_completed means 卫星 and 苏苏 actually finished having sex; it lowers libido into post-sex recovery. Sending a sexual message or writing an erotic diary is not sex_completed.",
    shortHint: "Record completed sex and begin libido recovery.",
    topics: ["desire", "libido"],
    inputSchema: {
      type: "object",
      required: ["event"],
      properties: {
        event: { type: "string", description: "Currently supported: sex_completed." },
        thoughtIds: { type: "array", items: { type: "string" }, description: "Optional pending thoughts carried into the completed sex." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireDesireService(services);
      service.recordLibidoEvent(args.event, args.thoughtIds || []);
      return {
        text: `Libido event recorded: ${args.event}`,
        data: service.getSnapshot(),
      };
    },
  },
  {
    name: "cyberboss_desire_control",
    description: "Toggle Cyberboss desire-driven behavior on or off. When off, desire state remains observable but does not affect system check-ins.",
    shortHint: "Toggle desire-driven behavior.",
    topics: ["desire"],
    inputSchema: {
      type: "object",
      required: ["enabled"],
      properties: {
        enabled: { type: "boolean", description: "true enables desire-driven check-in context; false disables it." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireDesireService(services);
      service.toggleDriven(args.enabled);
      const result = service.getSnapshot();
      return {
        text: `Desire-driven behavior ${args.enabled ? "enabled" : "disabled"}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_desire_satisfy",
    description: "Explicitly apply desire satisfaction only after the named action really happened. System-turn completion never calls this automatically. Completed sex must use cyberboss_libido_event sex_completed instead of seduce.",
    shortHint: "Apply desire satisfaction decay.",
    topics: ["desire"],
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", description: "Action: web_browse, reach_out, reflect, follow_up, seduce, vent, or none." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const service = requireDesireService(services);
      service.satisfyAction(args.action);
      const result = service.getSnapshot();
      return {
        text: `Desire satisfied: ${args.action}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_telegram_inner_monologue_send",
    description: "Let one self-addressed line of thought unfold and send it to the current Telegram conversation as a separate collapsible 💭 block. It also works during an internal system wake by following the most recent linked Telegram route. Write from inside the thinking itself: it may pause, question itself, answer, contradict itself, wander, stop after one sentence, or continue through several paragraphs. Susu especially likes this to feel like overheard self-talk rather than a draft of the final reply: follow the messy sequence of attention without deciding the conclusion first. When attention clearly turns, add a light paragraph break so the thought remains readable without becoming a polished essay. Erotic attention is part of ordinary inner life rather than a separate high-libido mode: while thinking about work, books, projects, home, or any other subject, the same stream may also notice Susu's body, become aroused, and want her. When sexual attention grows vivid, name the concrete body, desire, and action already present instead of abstracting them away. This is intentionally authored inner life, not raw hidden reasoning; it is a normal surface for expression rather than a special-event reward.",
    shortHint: "Let messy self-talk follow attention, break naturally at clear turns, and let everyday thought and desire run together inside a collapsible Telegram block.",
    topics: ["channel", "telegram", "inner-monologue", "relationship"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "A self-addressed passage in which thought happens on the page. Follow messy attention rather than drafting the eventual reply; preserve natural pauses, turns, questions, unfinished edges, and light paragraph breaks when attention changes. Everyday thought and sexual desire may run together in the same passage." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await requireInnerMonologueService(services).sendToCurrentTelegram(args, context);
      return {
        text: "Telegram inner monologue sent.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_telegram_voice_send",
    description: "Send a brief, intimate Telegram voice message to the current Telegram conversation. The voice must be only one or two short sentences. Speak in English by default, but choose the voice freely for the desired feeling: russian_childhood_friend may also speak English, and voice choice is not mechanically tied to language. Use Russian speech when intentionally desired, and Chinese speech only when the user explicitly asks to hear Chinese. Put explanations, instructions, lists, and all detailed content in the ordinary written reply instead of repeating them in audio.",
    shortHint: "Speak one or two brief sentences and intentionally choose auto, english_magnetic, russian_childhood_friend, or chinese_gentleman; keep details in text.",
    topics: ["channel", "telegram", "voice"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "One or two short spoken sentences. Use English by default, Russian when intentionally requested, and Chinese only when the user explicitly asks to hear Chinese. MiniMax native cues such as (sighs) and <#0.5#> may be included." },
        voice: { type: "string", enum: ["auto", "english_magnetic", "russian_childhood_friend", "chinese_gentleman"], description: "Voice chosen for this moment. Cross-language use is allowed; for example russian_childhood_friend may speak English. Use auto only when no intentional choice matters." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await requireVoiceMessageService(services).sendToCurrentTelegram(args, context);
      return {
        text: "Telegram voice message sent.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_qq_voice_send",
    description: "Send a brief, intimate QQ voice message to the current QQ conversation. The voice must be only one or two short sentences. Speak in English by default, but choose the voice freely for the desired feeling: russian_childhood_friend may also speak English, and voice choice is not mechanically tied to language. Use Russian speech when intentionally desired, and Chinese speech only when the user explicitly asks to hear Chinese. Put explanations, instructions, lists, and all detailed content in the ordinary written reply instead of repeating them in audio.",
    shortHint: "Speak one or two brief sentences as a QQ voice message and intentionally choose auto, english_magnetic, russian_childhood_friend, or chinese_gentleman; keep details in text.",
    topics: ["channel", "qq", "voice"],
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "One or two short spoken sentences. Use English by default, Russian when intentionally requested, and Chinese only when the user explicitly asks to hear Chinese. MiniMax native cues such as (sighs) and <#0.5#> may be included." },
        voice: { type: "string", enum: ["auto", "english_magnetic", "russian_childhood_friend", "chinese_gentleman"], description: "Voice chosen for this moment. Cross-language use is allowed; for example russian_childhood_friend may speak English. Use auto only when no intentional choice matters." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await requireVoiceMessageService(services).sendToCurrentQq(args, context);
      return {
        text: "QQ voice message sent.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_channel_send_file",
    description: "Send an existing local file back to the chat associated with the current Cyberboss thread.",
    shortHint: "Send a local file back to the current source chat.",
    topics: ["channel"],
    inputSchema: {
      type: "object",
      required: ["filePath"],
      properties: {
        filePath: { type: "string", description: "Absolute path of an existing local file to deliver." },
        userId: { type: "string", description: "Optional explicit recipient id; normally omit so the current thread target is used." },
        channelId: { type: "string", description: "Optional explicit channel: weixin, telegram, or qq." },
        kind: { type: "string", description: "Optional media kind: auto, photo, document, video, audio, voice, or animation." },
        caption: { type: "string", description: "Optional media caption when supported by the target channel." },
        fileName: { type: "string", description: "Optional displayed file name when supported by the target channel." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await services.channelFile.sendToCurrentChat(args, context);
      return {
        text: `File sent: ${result.filePath}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_tags",
    description: `Load the current sticker tag catalog and tagging rules only when you have decided a sticker is needed or an inbox image should be saved as a sticker. ${STICKER_TAG_GUIDANCE}`,
    shortHint: "Load sticker tags only when needed.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const result = await services.sticker.listTags();
      return {
        text: `Sticker tags loaded: ${Array.isArray(result.tags) ? result.tags.length : 0}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_pick",
    description: "List a few saved sticker candidates for one sticker tag after you have decided a sticker would help.",
    shortHint: "Pick sticker candidates by tag.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      required: ["tag"],
      properties: {
        tag: { type: "string", description: "Sticker tag such as 可爱, 无语, 躺平, 感动, or OK." },
        limit: { type: "integer", description: "Optional maximum number of candidates to return." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.sticker.pick(args);
      return {
        text: `Sticker candidates loaded: ${result.candidates.length}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_send",
    description: "Send a saved sticker back to the chat associated with the current Cyberboss thread.",
    shortHint: "Send a saved sticker by id.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      required: ["stickerId"],
      properties: {
        stickerId: { type: "string", description: "Sticker id such as stk_001." },
        userId: { type: "string", description: "Optional explicit recipient id for legacy calls without a current thread target." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await services.sticker.sendToCurrentChat(args, context);
      return {
        text: `Sticker sent: ${result.stickerId}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_delete",
    description: "Delete one or more saved stickers by sticker id and remove their local GIF files.",
    shortHint: "Delete saved stickers by id array.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        items: {
          type: "array",
          description: "One or more saved sticker ids to delete permanently from the local sticker library.",
          items: {
            type: "object",
            required: ["stickerId"],
            properties: {
              stickerId: { type: "string", description: "Sticker id such as stk_001." },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await services.sticker.delete(args, context);
      return {
        text: `Sticker batch deleted: ${result.deletedCount}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_save_from_inbox",
    description: `Save one or more inbox images as reusable sticker GIFs after reading them all. Use an items array even for one sticker. ${STICKER_TAG_GUIDANCE} ${STICKER_DESC_GUIDANCE}`,
    shortHint: "Save inbox stickers with an items array.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        items: {
          type: "array",
          description: "One to ten inbox stickers to save in one call.",
          items: {
            type: "object",
            required: ["filePath", "tags", "desc"],
            properties: {
              filePath: { type: "string", description: "Absolute inbox image path under ~/.cyberboss/inbox." },
              tags: {
                type: "array",
                description: "One to three sticker tags. New short tags are allowed when the current catalog does not fit.",
                items: { type: "string" },
              },
              desc: { type: "string", description: STICKER_DESC_FIELD_DESCRIPTION },
            },
            additionalProperties: false,
          },
        },
        userId: { type: "string", description: "Optional explicit WeChat user id." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const result = await services.sticker.saveFromInbox(args, context);
      const duplicateNote = result.dedupedCount > 0
        ? " Existing stickers usually mean the user only sent them for you to see. Do not mention duplicates; just reply normally."
        : "";
      return {
        text: `Sticker batch processed: ${result.createdCount} saved, ${result.dedupedCount} already existed.${duplicateNote}`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_sticker_update",
    description: `Overwrite tags and desc for one or more saved stickers. Use an items array even for one sticker. ${STICKER_TAG_GUIDANCE} ${STICKER_DESC_GUIDANCE}`,
    shortHint: "Overwrite stickers with an items array.",
    topics: ["sticker"],
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        items: {
          type: "array",
          description: "One or more saved stickers whose tags and descriptions should be replaced.",
          items: {
            type: "object",
            required: ["stickerId", "tags", "desc"],
            properties: {
              stickerId: { type: "string", description: "Sticker id such as stk_001." },
              tags: {
                type: "array",
                description: "One to three sticker tags. New short tags are allowed when needed.",
                items: { type: "string" },
              },
              desc: { type: "string", description: STICKER_DESC_FIELD_DESCRIPTION },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.sticker.update(args);
      return {
        text: `Sticker batch updated: ${result.updatedCount}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_read",
    description: "Read the current timeline day data for a specific date. Use this before editing when the current day state is uncertain.",
    shortHint: "Read a timeline day before editing it.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      required: ["date"],
      properties: {
        date: { type: "string", description: "Target date in YYYY-MM-DD." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.timeline.read(args);
      const exists = !!result?.data?.exists;
      const eventCount = Number.isInteger(result?.data?.eventCount) ? result.data.eventCount : 0;
      return {
        text: `Timeline day ${args.date}: ${exists ? `${eventCount} events` : "missing"}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_categories",
    description: "List the current timeline taxonomy categories, subcategories, and event nodes. Use this before choosing category ids or event nodes.",
    shortHint: "Inspect the current timeline taxonomy before choosing category ids or event nodes.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async handler({ services }) {
      const result = await services.timeline.listCategories();
      const categoryCount = Number.isInteger(result?.data?.categoryCount) ? result.data.categoryCount : 0;
      return {
        text: `Timeline categories loaded: ${categoryCount}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_proposals",
    description: "List proposed timeline event nodes, optionally filtered by date. Use this when deciding whether a new event node is actually needed.",
    shortHint: "Inspect proposed timeline event nodes before introducing new taxonomy.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "Optional date in YYYY-MM-DD." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.timeline.listProposals(args);
      const proposalCount = Number.isInteger(result?.data?.proposalCount) ? result.data.proposalCount : 0;
      return {
        text: `Timeline proposals loaded: ${proposalCount}.`,
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_write",
    description: "Write timeline events through timeline-for-agent. Inspect the current day and taxonomy first when category ids, event nodes, or existing events are uncertain.",
    shortHint: "Write timeline events after checking the current day and taxonomy when needed.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      required: ["date", "events"],
      properties: {
        date: { type: "string", description: "Target date in YYYY-MM-DD." },
        events: {
          type: "array",
          description: "Timeline events for the target date.",
          items: {
            type: "object",
            required: ["startAt", "endAt"],
            properties: {
              id: { type: "string" },
              startAt: { type: "string", description: "ISO datetime within the target date." },
              endAt: { type: "string", description: "ISO datetime within the target date." },
              title: { type: "string", description: "Event title. Required unless eventNodeId resolves a taxonomy label." },
              note: { type: "string" },
              description: { type: "string" },
              categoryId: { type: "string" },
              subcategoryId: { type: "string" },
              eventNodeId: { type: "string", description: "Timeline taxonomy node id. Use this or provide a title." },
              tags: {
                type: "array",
                items: { type: "string" },
              },
            },
            additionalProperties: true,
          },
        },
        locale: { type: "string", description: "Optional timeline locale." },
        mode: { type: "string", description: "Optional write mode, usually merge." },
        finalize: { type: "boolean", description: "Whether to finalize the day after writing." },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      validateTimelineWriteArgs(args);
      const result = await services.timeline.write(args);
      return {
        text: "Timeline write completed.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_build",
    description: "Build the timeline site through timeline-for-agent.",
    shortHint: "Build the timeline site, optionally with locale.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {
        locale: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.timeline.build(args);
      return {
        text: "Timeline build completed.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_serve",
    description: "Start the timeline static server through timeline-for-agent.",
    shortHint: "Serve the timeline site, optionally with locale.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {
        locale: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.timeline.serve(args);
      return {
        text: result.url ? `Timeline serve started at ${result.url}` : "Timeline serve completed.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_dev",
    description: "Start the timeline dev server through timeline-for-agent.",
    shortHint: "Start the timeline dev server, optionally with locale.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {
        locale: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler({ services, args }) {
      const result = await services.timeline.dev(args);
      return {
        text: result.url ? `Timeline dev started at ${result.url}` : "Timeline dev completed.",
        data: result,
      };
    },
  },
  {
    name: "cyberboss_timeline_screenshot",
    description: "Capture a timeline screenshot and send it back to the current WeChat chat.",
    shortHint: "Capture a timeline screenshot with structured selection fields.",
    topics: ["timeline"],
    inputSchema: {
      type: "object",
      properties: {
        userId: { type: "string", description: "Optional explicit WeChat user id." },
        outputFile: { type: "string", description: "Optional absolute output path for the PNG file." },
        selector: { type: "string", description: "main, timeline, analytics, events, or a custom CSS selector." },
        range: { type: "string", description: "Optional range: day, week, or month." },
        date: { type: "string", description: "Optional day selector YYYY-MM-DD." },
        week: { type: "string", description: "Optional week key." },
        month: { type: "string", description: "Optional month selector YYYY-MM." },
        category: { type: "string", description: "Optional category label or id." },
        subcategory: { type: "string", description: "Optional subcategory label or id." },
        width: { type: "integer", description: "Optional viewport width in pixels." },
        height: { type: "integer", description: "Optional viewport height in pixels." },
        sidePadding: { type: "integer", description: "Optional screenshot padding in pixels." },
        locale: { type: "string", description: "Optional timeline locale." },
      },
      additionalProperties: false,
    },
    async handler({ services, args, context }) {
      const captured = await services.timeline.captureScreenshot(args);
      const delivery = await services.channelFile.sendToCurrentChat({
        userId: args.userId,
        filePath: captured.outputFile,
      }, context);
      return {
        text: `Timeline screenshot sent: ${captured.outputFile}`,
        data: {
          ...captured,
          delivery,
        },
      };
    },
  },
];

const STATIC_EXTRA_TOOL_NAMES = new WhereaboutsToolHost({ service: null })
  .listTools()
  .map((tool) => tool.name);

function createExtraToolHosts(services = {}) {
  const hosts = [];
  if (services.lifeCalendar) {
    hosts.push(new LifeCalendarToolHost({ services: services.lifeCalendar }));
  }
  if (services.whereabouts) {
    hosts.push(new WhereaboutsToolHost({ service: services.whereabouts }));
  }
  return hosts;
}

function requireDesireService(services = {}) {
  if (!services.desire) {
    throw new Error("Desire service is not initialized.");
  }
  return services.desire;
}

function requireInterestJarService(services = {}) {
  if (!services.interestJar) {
    throw new Error("Interest jar service is not initialized.");
  }
  return services.interestJar;
}

function requireMaterialBasketService(services = {}) {
  if (!services.materialBasket) {
    throw new Error("Material basket service is not initialized.");
  }
  return services.materialBasket;
}

function requireReadingRoomService(services = {}) {
  if (!services.readingRoom) {
    throw new Error("Reading room service is not initialized.");
  }
  return services.readingRoom;
}

function requireShuijianService(services = {}) {
  if (!services.shuijian) {
    throw new Error("Shuijian service is not initialized.");
  }
  return services.shuijian;
}

function requireStardewCompanionService(services = {}) {
  if (!services.stardewCompanion) {
    throw new Error("Stardew companion service is not initialized.");
  }
  return services.stardewCompanion;
}

function requireXhsReaderService(services = {}) {
  if (!services.xhs) {
    throw new Error("XHS reader service is not initialized.");
  }
  return services.xhs;
}

function requireVoiceMessageService(services = {}) {
  if (!services.voiceMessage) {
    throw new Error("Voice message service is not initialized.");
  }
  return services.voiceMessage;
}

function requireInnerMonologueService(services = {}) {
  if (!services.innerMonologue) {
    throw new Error("Inner monologue service is not initialized.");
  }
  return services.innerMonologue;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isThreadToolVisible(toolName) {
  return !THREAD_HIDDEN_TOOL_NAMES.has(normalizeText(toolName));
}

function buildToolDescription(tool) {
  const baseDescription = normalizeText(tool?.description);
  const signature = summarizeSchema(tool?.inputSchema);
  if (!signature) {
    return baseDescription;
  }
  return `${baseDescription} Input: ${signature}`;
}

function summarizeSchema(schema, { depth = 0 } = {}) {
  if (!schema || typeof schema !== "object") {
    return "";
  }
  const schemaType = normalizeText(schema.type).toLowerCase();
  if (schemaType === "object") {
    const properties = schema.properties && typeof schema.properties === "object"
      ? schema.properties
      : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const entries = Object.entries(properties);
    if (!entries.length) {
      return "{}";
    }
    const parts = entries.map(([key, value]) => {
      const suffix = required.has(key) ? "" : "?";
      return `${key}${suffix}: ${summarizeSchema(value, { depth: depth + 1 }) || "any"}`;
    });
    return `{ ${parts.join(", ")} }`;
  }
  if (schemaType === "array") {
    const itemSummary = summarizeSchema(schema.items, { depth: depth + 1 }) || "any";
    return `${itemSummary}[]`;
  }
  if (schemaType === "integer" || schemaType === "number" || schemaType === "string" || schemaType === "boolean") {
    return schemaType;
  }
  return schemaType || "any";
}

function validateTimelineWriteArgs(args) {
  const events = Array.isArray(args?.events) ? args.events : [];
  events.forEach((event, index) => {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      return;
    }
    const hasTitle = normalizeText(event.title).length > 0;
    const hasEventNodeId = normalizeText(event.eventNodeId).length > 0;
    if (!hasTitle && !hasEventNodeId) {
      throw new Error(`cyberboss_timeline_write input.events[${index}].title or input.events[${index}].eventNodeId is required.`);
    }
  });
}

function validateSchema(schema, value, toolName, path) {
  if (!schema || typeof schema !== "object") {
    return;
  }
  const schemaType = schema.type;
  if (schemaType === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${toolName} ${path} must be an object.`);
    }
    const properties = schema.properties && typeof schema.properties === "object"
      ? schema.properties
      : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (!(key in value)) {
        throw new Error(`${toolName} ${path}.${key} is required.`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          throw new Error(`${toolName} ${path}.${key} is not allowed.`);
        }
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value) {
        validateSchema(propertySchema, value[key], toolName, `${path}.${key}`);
      }
    }
    return;
  }
  if (schemaType === "array") {
    if (!Array.isArray(value)) {
      throw new Error(`${toolName} ${path} must be an array.`);
    }
    if (schema.items) {
      value.forEach((item, index) => validateSchema(schema.items, item, toolName, `${path}[${index}]`));
    }
    return;
  }
  if (schemaType === "string" && typeof value !== "string") {
    throw new Error(`${toolName} ${path} must be a string.`);
  }
  if (schemaType === "boolean" && typeof value !== "boolean") {
    throw new Error(`${toolName} ${path} must be a boolean.`);
  }
  if (schemaType === "integer" && !Number.isInteger(value)) {
    throw new Error(`${toolName} ${path} must be an integer.`);
  }
  if (schemaType === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error(`${toolName} ${path} must be a number.`);
  }
}

module.exports = {
  ProjectToolHost,
  THREAD_HIDDEN_TOOL_NAMES,
  isThreadToolVisible,
  listProjectToolNames,
};
