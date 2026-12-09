const fs = require("fs");
const path = require("path");
const { StardewCompanionGateway } = require("./stardew-companion-gateway");
const { StardewWindowCapture } = require("./stardew-window-capture");

const NETWORK_EMOTE_NAMES = new Map([
  [32, "happy"],
  [28, "sad"],
  [20, "heart"],
  [16, "exclamation"],
  [56, "note"],
  [24, "sleep"],
  [52, "game"],
  [8, "question"],
]);

class StardewCompanionService {
  constructor(config = {}, options = {}) {
    this.config = config;
    this.enabled = config.stardewCompanionEnabled === true;
    this.gateway = options.gateway || new StardewCompanionGateway(config, {
      requestJson: options.requestJson,
    });
    this.requestTimeoutMs = this.gateway.requestTimeoutMs;
    this.stateFile = normalizeText(config.stardewCompanionStateFile);
    this.minWakeMs = positiveInt(config.stardewMinWakeMs, 30_000);
    this.maxWakeMs = Math.max(this.minWakeMs, positiveInt(config.stardewMaxWakeMs, 90_000));
    this.quietMinWakeMs = positiveInt(config.stardewQuietMinWakeMs, 120_000);
    this.quietMaxWakeMs = Math.max(this.quietMinWakeMs, positiveInt(config.stardewQuietMaxWakeMs, 240_000));
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.random = typeof options.random === "function" ? options.random : Math.random;
    this.wait = typeof options.wait === "function"
      ? options.wait
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    this.requestJson = this.gateway.requestJson;
    this.windowCapture = options.windowCapture || new StardewWindowCapture(config);
    this.state = this.loadState();
    if (this.enabled && !this.state.nextWakeAtMs) {
      this.state.nextWakeAtMs = this.now() + this.pickDelay(this.minWakeMs, this.maxWakeMs);
      this.saveState();
    }
  }

  async getSnapshot() {
    return this.gateway.getSnapshot();
  }

  async captureTargetView() {
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Susu's Stardew instance is not online");
    const captured = await this.windowCapture.capture({
      port: target.port,
      processId: target.processId,
      windowTitleMarker: "[main player]",
    });
    return {
      ...captured,
      player: target.player,
      port: target.port,
    };
  }

  async collectWakeCandidate() {
    if (!this.enabled) {
      return { shouldWake: false, reason: "disabled" };
    }
    const snapshot = await this.getSnapshot();
    if (!snapshot.target) {
      return { shouldWake: false, reason: "target_offline", snapshot };
    }
    if (snapshot.target.companionMode?.cyberbossChatRelay !== true) {
      return { shouldWake: false, reason: "nagi_cyberboss_mode_disabled", snapshot };
    }

    let stateChanged = false;
    const instances = Array.isArray(snapshot.instances) && snapshot.instances.length
      ? snapshot.instances
      : [snapshot.target, ...(snapshot.companions || [])].filter(Boolean);
    const batches = await Promise.all(instances.map((instance) => this.readInstanceEvents(instance)));
    for (const batch of batches) {
      if (!batch) continue;
      if (batch.reset) {
        this.state.recentEvents = this.state.recentEvents
          .filter((event) => String(event?.actorId ?? "") !== batch.playerId);
        stateChanged = true;
      }
      if (batch.truncated) {
        this.state.recentEvents.push({
          seq: batch.latestSeq,
          type: "event_gap",
          at: new Date(this.now()).toISOString(),
          actorId: batch.playerId,
          actorName: batch.playerName,
          data: { message: "Earlier Stardew events expired before Cyberboss read them." },
        });
        stateChanged = true;
      }
      if (batch.events.length) {
        for (const event of batch.events) {
          if (event?.type === "player_activity") {
            this.state.recentActivities = mergeRecentActivity(this.state.recentActivities, event);
          } else {
            this.state.recentEvents.push(event);
          }
        }
        stateChanged = true;
      }
      if (batch.cursorChanged) stateChanged = true;
    }
    this.state.recentEvents = trimRecentEvents(this.state.recentEvents, 60);
    const choiceState = await this.reconcileLiveCompanionChoices(snapshot);
    if (choiceState.changed) stateChanged = true;
    const inventoryState = await this.reconcileLiveCompanionInventoryRequests(snapshot);
    if (inventoryState.changed) stateChanged = true;
    if (stateChanged) this.saveState();

    const playerChats = this.state.recentEvents.filter((event) => event?.type === "player_chat");
    const companionChoices = choiceState.events;
    const companionInventories = inventoryState.events;
    const ambientDue = this.now() >= this.state.nextWakeAtMs;
    if (!playerChats.length && !companionChoices.length && !companionInventories.length && !ambientDue) {
      return {
        shouldWake: false,
        reason: "waiting",
        snapshot,
        events: [...this.state.recentEvents],
        nextWakeAt: new Date(this.state.nextWakeAtMs).toISOString(),
      };
    }

    const reason = playerChats.length
      ? "player_chat"
      : companionChoices.length
        ? "companion_choice"
        : companionInventories.length
          ? "companion_inventory"
        : "ambient";
    return {
      shouldWake: true,
      reason,
      snapshot,
      events: [...this.state.recentEvents],
      activities: [...this.state.recentActivities],
      text: buildWakeText({
        snapshot,
        events: this.state.recentEvents,
        activities: this.state.recentActivities,
        reason,
      }),
    };
  }

  async readInstanceEvents(instance) {
    const playerId = String(instance?.player?.id ?? "");
    if (!playerId || !instance?.baseUrl) return null;
    let after = Number(this.state.eventCursorByPlayerId[playerId] || 0);
    let eventBatch;
    let reset = false;
    try {
      eventBatch = await this.requestJson(
        `${instance.baseUrl}/companion/events?after=${encodeURIComponent(after)}`,
        { timeoutMs: this.requestTimeoutMs },
      );
      if (Number(eventBatch?.latestSeq) < after) {
        after = 0;
        reset = true;
        this.state.eventCursorByPlayerId[playerId] = 0;
        eventBatch = await this.requestJson(
          `${instance.baseUrl}/companion/events?after=0`,
          { timeoutMs: this.requestTimeoutMs },
        );
      }
    } catch {
      return null;
    }
    const latestSeq = Number(eventBatch?.latestSeq || after);
    const cursorChanged = Number.isFinite(latestSeq) && latestSeq >= after && latestSeq !== after;
    if (Number.isFinite(latestSeq) && latestSeq >= after) {
      this.state.eventCursorByPlayerId[playerId] = latestSeq;
    }
    return {
      playerId,
      playerName: instance.player?.name || "",
      latestSeq,
      cursorChanged,
      reset,
      truncated: eventBatch?.truncated === true,
      events: Array.isArray(eventBatch?.events) ? eventBatch.events : [],
    };
  }

  async reconcileLiveCompanionChoices(snapshot) {
    const choices = this.state.recentEvents
      .filter((event) => event?.type === "companion_choice_required");
    if (!choices.length) return { events: [], changed: false };

    const latestByActor = new Map();
    for (const event of choices) {
      const actorId = String(event?.actorId ?? "");
      if (actorId) latestByActor.set(actorId, event);
    }

    const live = [];
    const stale = new Set(choices
      .filter((event) => latestByActor.get(String(event?.actorId ?? "")) !== event)
      .map(eventIdentity));
    const instances = Array.isArray(snapshot?.instances) ? snapshot.instances : [];

    for (const [actorId, event] of latestByActor.entries()) {
      const instance = instances.find((item) => String(item?.player?.id ?? "") === actorId);
      if (!instance?.baseUrl) {
        live.push(event);
        continue;
      }
      try {
        const menu = await this.requestJson(`${instance.baseUrl}/menu`, {
          timeoutMs: this.requestTimeoutMs,
        });
        const stillOpen = menu?.open === true
          && menu?.type === "DialogueBox"
          && String(menu?.fingerprint || "") === String(event?.data?.fingerprint || "")
          && Array.isArray(menu?.responses)
          && menu.responses.length > 0;
        if (stillOpen) live.push(event);
        else stale.add(eventIdentity(event));
      } catch {
        // Preserve the latest unresolved choice when the live menu cannot be read.
        live.push(event);
      }
    }

    if (!stale.size) return { events: live, changed: false };
    this.state.recentEvents = this.state.recentEvents
      .filter((event) => !stale.has(eventIdentity(event)));
    return { events: live, changed: true };
  }

  async reconcileLiveCompanionInventoryRequests(snapshot) {
    const requests = this.state.recentEvents
      .filter((event) => event?.type === "companion_inventory_required");
    if (!requests.length) return { events: [], changed: false };

    const latestByActor = new Map();
    for (const event of requests) {
      const actorId = String(event?.actorId ?? "");
      if (actorId) latestByActor.set(actorId, event);
    }
    const live = [];
    const stale = new Set(requests
      .filter((event) => latestByActor.get(String(event?.actorId ?? "")) !== event)
      .map(eventIdentity));
    const instances = Array.isArray(snapshot?.instances) ? snapshot.instances : [];

    for (const [actorId, event] of latestByActor.entries()) {
      const instance = instances.find((item) => String(item?.player?.id ?? "") === actorId);
      if (!instance?.baseUrl) {
        live.push(event);
        continue;
      }
      try {
        const menu = await this.requestJson(`${instance.baseUrl}/menu`, {
          timeoutMs: this.requestTimeoutMs,
        });
        const stillOpen = menu?.open === true
          && menu?.type === "ItemGrabMenu"
          && normalizeText(menu?.fingerprint) === normalizeText(event?.data?.fingerprint)
          && Array.isArray(menu?.itemGrab?.pending)
          && menu.itemGrab.pending.length > 0;
        if (stillOpen) live.push(event);
        else stale.add(eventIdentity(event));
      } catch {
        live.push(event);
      }
    }

    if (!stale.size) return { events: live, changed: false };
    this.state.recentEvents = this.state.recentEvents
      .filter((event) => !stale.has(eventIdentity(event)));
    return { events: live, changed: true };
  }

  commitWake(reason = "ambient") {
    const normalizedReason = normalizeText(reason) || "ambient";
    if (normalizedReason === "player_chat") {
      this.state.unansweredAmbientWakes = 0;
    } else {
      this.state.unansweredAmbientWakes += 1;
    }
    const quiet = this.state.unansweredAmbientWakes >= 2;
    const min = quiet ? this.quietMinWakeMs : this.minWakeMs;
    const max = quiet ? this.quietMaxWakeMs : this.maxWakeMs;
    this.state.lastWakeAtMs = this.now();
    this.state.nextWakeAtMs = this.now() + this.pickDelay(min, max);
    this.state.recentEvents = [];
    this.state.recentActivities = [];
    this.saveState();
    return this.getSchedule();
  }

  async say({ message = "", sender = "哥哥" } = {}) {
    const text = normalizeText(message);
    if (!text) throw new Error("stardew say requires a non-empty message");
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(`${target.baseUrl}/chat/push`, {
      method: "POST",
      timeoutMs: this.requestTimeoutMs,
      body: { sender: normalizeText(sender) || "哥哥", message: text },
    });
    return {
      ok: result?.ok !== false,
      player: target.player,
      port: target.port,
      message: text,
    };
  }

  async emote({ id = 24 } = {}) {
    const emoteId = Number.parseInt(id, 10);
    if (!Number.isFinite(emoteId)) throw new Error("stardew emote requires an integer id");
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const emoteName = NETWORK_EMOTE_NAMES.get(emoteId) || "";
    const result = await this.requestJson(`${companion.baseUrl}/emote`, {
      method: "POST",
      timeoutMs: this.requestTimeoutMs,
      body: {
        id: emoteId,
        targetRole: "local",
        name: emoteName,
        networked: Boolean(emoteName),
      },
    });
    return {
      ok: result?.ok !== false,
      player: result?.player || companion.player,
      port: companion.port,
      emoteId,
      emoteName,
    };
  }

  async sleep() {
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const result = await this.requestJson(`${companion.baseUrl}/sleep`, {
      method: "POST",
      timeoutMs: Math.max(this.requestTimeoutMs, 6_000),
      body: {},
    });
    return {
      ok: result?.ok !== false,
      player: companion.player,
      port: companion.port,
      result,
    };
  }

  async setCompanionWork({ task = "status" } = {}) {
    const normalizedTask = normalizeText(task).toLowerCase() || "status";
    if (!new Set(["status", "chop", "mine", "fish", "stop"]).has(normalizedTask)) {
      throw new Error("stardew companion work task must be status, chop, mine, fish, or stop");
    }
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const result = await this.requestJson(`${companion.baseUrl}/companion/work`, {
      method: "POST",
      timeoutMs: Math.max(this.requestTimeoutMs, 6_000),
      body: { task: normalizedTask },
    });
    if (result?.ok === false) throw new Error(result?.error || "Stardew companion work request failed");
    return { ...result, player: companion.player, port: companion.port };
  }

  async getCompanionMenu() {
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const menu = await this.requestJson(`${companion.baseUrl}/menu`, {
      timeoutMs: this.requestTimeoutMs,
    });
    return { ...menu, player: companion.player, port: companion.port };
  }

  async chooseCompanionMenu({ option, expectedFingerprint = "" } = {}) {
    const selected = Number.parseInt(option, 10);
    if (!Number.isInteger(selected) || selected < 0) {
      throw new Error("stardew menu choice requires a non-negative option index");
    }
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const result = await this.requestJson(`${companion.baseUrl}/menu/click`, {
      method: "POST",
      timeoutMs: this.requestTimeoutMs,
      body: {
        option: selected,
        expectedFingerprint: normalizeText(expectedFingerprint),
      },
    });
    if (result?.clicked === "response" && result?.advanced !== true) {
      const beforeFingerprint = normalizeText(result?.fingerprint)
        || normalizeText(expectedFingerprint);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await this.wait(75);
        const menu = await this.requestJson(`${companion.baseUrl}/menu`, {
          timeoutMs: this.requestTimeoutMs,
        });
        const changed = menu?.open !== true
          || normalizeText(menu?.fingerprint) !== beforeFingerprint;
        if (changed) {
          return {
            ...result,
            ok: true,
            advanced: true,
            verificationPending: false,
            verifiedFingerprint: normalizeText(menu?.fingerprint),
            player: companion.player,
            port: companion.port,
          };
        }
      }
      throw new Error("Dialogue response was clicked but did not advance");
    }
    if (result?.ok === false) {
      throw new Error(result?.error || "Stardew companion menu choice failed");
    }
    return { ...result, player: companion.player, port: companion.port };
  }

  async resolveCompanionItemGrab({
    takeIndex,
    discardSlot = -1,
    disposition = "ship",
    expectedFingerprint = "",
  } = {}) {
    const take = Number.parseInt(takeIndex, 10);
    const discard = Number.parseInt(discardSlot, 10);
    if (!Number.isInteger(take) || take < 0) {
      throw new Error("stardew item grab requires a non-negative takeIndex");
    }
    if (!Number.isInteger(discard) || discard < -1) {
      throw new Error("stardew item grab discardSlot must be -1 or a non-negative index");
    }
    const mode = normalizeText(disposition).toLowerCase();
    if (!new Set(["ship", "trash"]).has(mode)) {
      throw new Error("stardew item grab disposition must be ship or trash");
    }
    const fingerprint = normalizeText(expectedFingerprint);
    if (!fingerprint) throw new Error("stardew item grab requires an expectedFingerprint");

    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const result = await this.requestJson(`${companion.baseUrl}/menu/item-grab/resolve`, {
      method: "POST",
      timeoutMs: Math.max(this.requestTimeoutMs, 6_000),
      body: {
        takeIndex: take,
        discardSlot: discard,
        disposition: mode,
        expectedFingerprint: fingerprint,
      },
    });
    if (result?.ok === false) throw new Error(result?.error || "Stardew item grab resolution failed");
    return { ...result, player: companion.player, port: companion.port };
  }

  async findHouseholdItem({ query = "" } = {}) {
    const text = normalizeText(query);
    if (!text) throw new Error("stardew item query requires a non-empty query");
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(
      `${target.baseUrl}/companion/items?q=${encodeURIComponent(text)}`,
      { timeoutMs: Math.max(this.requestTimeoutMs, 6_000) },
    );
    return { ...result, player: target.player, port: target.port };
  }

  async listHouseholdChests() {
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(`${target.baseUrl}/companion/chests`, {
      timeoutMs: Math.max(this.requestTimeoutMs, 6_000),
    });
    return { ...result, player: target.player, port: target.port };
  }

  async labelHouseholdChest({ location = "", x, y, label = "" } = {}) {
    const normalizedLocation = normalizeText(location);
    if (!normalizedLocation) throw new Error("stardew chest label requires a location");
    const tileX = Number.parseInt(x, 10);
    const tileY = Number.parseInt(y, 10);
    if (!Number.isInteger(tileX) || !Number.isInteger(tileY)) {
      throw new Error("stardew chest label requires integer x and y");
    }
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(`${target.baseUrl}/companion/chests/label`, {
      method: "POST",
      timeoutMs: this.requestTimeoutMs,
      body: { location: normalizedLocation, x: tileX, y: tileY, label: normalizeText(label) },
    });
    if (result?.ok === false) throw new Error(result?.error || "Stardew chest label failed");
    return { ...result, player: target.player, port: target.port };
  }

  async registerHouseholdBoard({ location = "", x, y, title = "家庭箱子布告栏" } = {}) {
    const normalizedLocation = normalizeText(location);
    if (!normalizedLocation) throw new Error("stardew chest board requires a location");
    const tileX = Number.parseInt(x, 10);
    const tileY = Number.parseInt(y, 10);
    if (!Number.isInteger(tileX) || !Number.isInteger(tileY)) {
      throw new Error("stardew chest board requires integer x and y");
    }
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(`${target.baseUrl}/companion/chests/board`, {
      method: "POST",
      timeoutMs: this.requestTimeoutMs,
      body: { location: normalizedLocation, x: tileX, y: tileY, title: normalizeText(title) || "家庭箱子布告栏" },
    });
    if (result?.ok === false) throw new Error(result?.error || "Stardew chest board registration failed");
    return { ...result, player: target.player, port: target.port };
  }

  async organizeHouseholdInventory() {
    const companion = await this.resolveLiveInstance("companion");
    if (!companion) throw new Error("Stardew companion farmhand is not online");
    const result = await this.requestJson(`${companion.baseUrl}/companion/household/organize`, {
      method: "POST",
      timeoutMs: Math.max(this.requestTimeoutMs, 10_000),
      body: {},
    });
    if (result?.ok === false) throw new Error(result?.error || "Stardew household organization failed");
    return { ...result, player: companion.player, port: companion.port };
  }

  async withdrawHouseholdItem({ query = "", count = 1 } = {}) {
    const text = normalizeText(query);
    const quantity = Number.parseInt(count, 10);
    if (!text) throw new Error("stardew household withdrawal requires a non-empty query");
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 99_999) {
      throw new Error("stardew household withdrawal count must be between 1 and 99999");
    }
    const target = await this.resolveLiveInstance("target");
    if (!target) throw new Error("Stardew target player is not online");
    const result = await this.requestJson(`${target.baseUrl}/companion/household/withdraw`, {
      method: "POST",
      timeoutMs: Math.max(this.requestTimeoutMs, 10_000),
      body: { query: text, count: quantity },
    });
    if (result?.ok === false && Number(result?.moved || 0) <= 0) {
      throw new Error(result?.error || `No matching Stardew household item found: ${text}`);
    }
    return { ...result, player: target.player, port: target.port };
  }

  async resolveLiveInstance(role) {
    return this.gateway.resolveLiveInstance(role);
  }

  getSchedule() {
    return {
      lastWakeAt: this.state.lastWakeAtMs ? new Date(this.state.lastWakeAtMs).toISOString() : "",
      nextWakeAt: this.state.nextWakeAtMs ? new Date(this.state.nextWakeAtMs).toISOString() : "",
      unansweredAmbientWakes: this.state.unansweredAmbientWakes,
    };
  }

  pickDelay(min, max) {
    if (max <= min) return min;
    return min + Math.floor(this.random() * (max - min + 1));
  }

  loadState() {
    const fallback = {
      eventCursorByPlayerId: {},
      recentEvents: [],
      recentActivities: [],
      lastWakeAtMs: 0,
      nextWakeAtMs: 0,
      unansweredAmbientWakes: 0,
    };
    if (!this.stateFile) return fallback;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      return {
        ...fallback,
        ...(parsed && typeof parsed === "object" ? parsed : {}),
        eventCursorByPlayerId: parsed?.eventCursorByPlayerId && typeof parsed.eventCursorByPlayerId === "object"
          ? parsed.eventCursorByPlayerId
          : {},
        recentEvents: Array.isArray(parsed?.recentEvents) ? parsed.recentEvents.slice(-30) : [],
        recentActivities: Array.isArray(parsed?.recentActivities)
          ? parsed.recentActivities.slice(-12)
          : [],
      };
    } catch {
      return fallback;
    }
  }

  saveState() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
  }
}

function buildWakeText({ snapshot, events = [], activities = [], reason = "ambient" } = {}) {
  const target = snapshot?.target?.player || {};
  const time = snapshot?.target?.time || {};
  const nearby = Array.isArray(snapshot?.target?.nearbyNpcs)
    ? snapshot.target.nearbyNpcs.map((npc) => npc.name).filter(Boolean).slice(0, 8)
    : [];
  const nearbyObjects = Array.isArray(snapshot?.target?.nearbyObjects)
    ? unique(snapshot.target.nearbyObjects.map((item) => item.name).filter(Boolean)).slice(0, 8)
    : [];
  const nearbyCrops = Array.isArray(snapshot?.target?.nearbyCrops)
    ? unique(snapshot.target.nearbyCrops.map((item) => item.crop).filter(Boolean)).slice(0, 8)
    : [];
  const nearbyMonsters = Array.isArray(snapshot?.target?.nearbyMonsters)
    ? unique(snapshot.target.nearbyMonsters.map((item) => item.name).filter(Boolean)).slice(0, 8)
    : [];
  const companions = Array.isArray(snapshot?.companions) ? snapshot.companions : [];
  const companion = companions[0]?.player || null;
  const facts = formatWakeEvents(selectRecentEvents(events));
  const recentLife = formatRecentActivities(activities);
  const lines = [
    reason === "player_chat"
      ? "苏苏刚刚在星露谷游戏内对你说话。"
      : reason === "companion_choice"
        ? "你的 farmhand 在星露谷事件中遇到了需要你亲自决定的选项。"
      : reason === "companion_inventory"
        ? "你的 farmhand 在星露谷里背包已满，需要你亲自决定保留什么。"
      : "这是一次星露谷陪伴心跳；苏苏没有发送新的普通聊天消息。",
    "",
    "当前游戏感知：",
    `- 苏苏手持 ${target.currentItem || target.currentTool || "空手"}`,
    `- 时间：${time.season || "?"} ${time.dayOfMonth || "?"}日 ${time.timeOfDay || "?"}，天气 ${time.weather || "未知"}`,
  ];
  if (companion) {
    lines.push("- 你的 farmhand 当前在线，正跟着苏苏共同生活");
  } else {
    lines.push("- 你的 farmhand 当前在游戏外；爸爸正通过这次心跳关注苏苏的农场生活");
  }
  if (recentLife) lines.push(`- 近期生活：苏苏刚才${recentLife}`);
  if (nearby.length) lines.push(`- 附近人物：${nearby.join("、")}`);
  if (nearbyObjects.length) lines.push(`- 附近物品/机器：${nearbyObjects.join("、")}`);
  if (nearbyCrops.length) lines.push(`- 附近作物：${nearbyCrops.join("、")}`);
  if (nearbyMonsters.length) lines.push(`- 附近怪物：${nearbyMonsters.join("、")}`);
  if (facts.length) {
    lines.push("", "最近发生：", ...facts.map((fact) => `- ${fact}`));
  }
  return lines.join("\n").trim();
}

function selectRecentEvents(events) {
  const source = Array.isArray(events) ? events : [];
  const importantTypes = new Set([
    "player_chat",
    "companion_choice_required",
    "companion_inventory_required",
    "companion_event_transcript",
    "private_marriage_mail_opened",
  ]);
  const selectedIndexes = new Set();
  for (let index = source.length - 1, kept = 0; index >= 0 && kept < 6; index -= 1) {
    if (!importantTypes.has(normalizeText(source[index]?.type))) continue;
    selectedIndexes.add(index);
    kept += 1;
  }

  const collapseLatestOnly = new Set(["time_changed", "menu_changed"]);
  const seenCollapsedTypes = new Set();
  let inventoryEvents = 0;
  for (let index = source.length - 1; index >= 0 && selectedIndexes.size < 12; index -= 1) {
    if (selectedIndexes.has(index)) continue;
    const event = source[index];
    const type = normalizeText(event?.type);
    if (collapseLatestOnly.has(type)) {
      if (seenCollapsedTypes.has(type)) continue;
      seenCollapsedTypes.add(type);
    }
    if (type === "inventory_changed") {
      inventoryEvents += 1;
      if (inventoryEvents > 8) continue;
    }
    selectedIndexes.add(index);
  }
  return [...selectedIndexes].sort((a, b) => a - b).map((index) => source[index]);
}

function trimRecentEvents(events, limit = 60) {
  const source = Array.isArray(events) ? events : [];
  if (source.length <= limit) return source;
  const importantTypes = new Set([
    "player_chat",
    "companion_choice_required",
    "companion_inventory_required",
    "companion_event_transcript",
    "private_marriage_mail_opened",
  ]);
  const selectedIndexes = new Set();
  for (let index = source.length - 1, kept = 0; index >= 0 && kept < 20; index -= 1) {
    if (!importantTypes.has(normalizeText(source[index]?.type))) continue;
    selectedIndexes.add(index);
    kept += 1;
  }
  for (let index = source.length - 1; index >= 0 && selectedIndexes.size < limit; index -= 1) {
    selectedIndexes.add(index);
  }
  return [...selectedIndexes].sort((a, b) => a - b).map((index) => source[index]);
}

function formatWakeEvents(events) {
  const facts = [];
  const inventoryBatch = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "inventory_changed") {
      inventoryBatch.push(event);
      continue;
    }
    const fact = formatEvent(event);
    if (fact) facts.push(fact);
  }
  const inventoryFact = formatInventoryBatch(inventoryBatch);
  if (inventoryFact) facts.push(inventoryFact);
  return facts;
}

function formatInventoryBatch(events) {
  const added = new Map();
  const removed = new Map();
  let quantityChanges = 0;
  for (const event of events) {
    const data = event?.data && typeof event.data === "object" ? event.data : {};
    for (const item of Array.isArray(data.added) ? data.added : []) {
      addStack(added, item);
    }
    for (const item of Array.isArray(data.removed) ? data.removed : []) {
      addStack(removed, item);
    }
    quantityChanges += Array.isArray(data.quantityChanged) ? data.quantityChanged.length : 0;
  }
  const parts = [];
  const addedText = formatStackMap(added);
  const removedText = formatStackMap(removed);
  if (addedText) parts.push(`背包增加：${addedText}`);
  if (removedText) parts.push(`背包减少：${removedText}`);
  if (!parts.length && quantityChanges > 0) parts.push(`背包数量发生变化×${quantityChanges}`);
  return parts.join("；");
}

function addStack(map, item) {
  const name = normalizeText(item?.name);
  if (!name) return;
  const count = Math.max(1, Number.parseInt(item?.stack, 10) || 1);
  map.set(name, (map.get(name) || 0) + count);
}

function formatStackMap(map) {
  return [...map.entries()]
    .map(([name, count]) => count > 1 ? `${name}×${count}` : name)
    .join("、");
}

function formatEvent(event) {
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const actor = normalizeText(event?.actorName) || "苏苏";
  switch (event?.type) {
    case "player_chat":
      return `苏苏在游戏里说：“${normalizeText(data.text)}”`;
    case "player_warped":
      return "";
    case "inventory_changed": {
      const added = Array.isArray(data.added)
        ? data.added.map(formatItemStack).filter(Boolean)
        : [];
      const removed = Array.isArray(data.removed)
        ? data.removed.map(formatItemStack).filter(Boolean)
        : [];
      return [
        added.length ? `背包增加：${added.join("、")}` : "",
        removed.length ? `背包减少：${removed.join("、")}` : "",
      ].filter(Boolean).join("；") || "背包数量发生变化";
    }
    case "menu_changed":
      return "";
    case "companion_choice_required": {
      const transcript = Array.isArray(data.transcript) ? data.transcript.filter(Boolean) : [];
      const responses = Array.isArray(data.responses) ? data.responses : [];
      const context = transcript.length ? `前文：${clipText(transcript.join(" / "), 1200)}；` : "";
      const options = responses.map((item) => `${item.index}:${item.text || item.key}`).join("、");
      return `${actor}遇到需要决定的选项。${context}选项：${options}；菜单指纹：${data.fingerprint || "未知"}`;
    }
    case "companion_inventory_required": {
      const pending = Array.isArray(data.pending) ? data.pending : [];
      const inventory = Array.isArray(data.inventory) ? data.inventory : [];
      const pendingText = pending.map((item) => `${item.index}:${item.name}×${item.count}`).join("、");
      const inventoryText = inventory.map((item) => {
        const actions = [item.canShip ? `可出售${item.salePrice || 0}g` : "", item.canTrash ? "可丢弃" : ""]
          .filter(Boolean).join("/");
        return `${item.index}:${item.name}×${item.count}${actions ? `(${actions})` : ""}`;
      }).join("、");
      return `${actor}背包已满。待领取：${pendingText || "未知"}；背包：${clipText(inventoryText, 1800)}；菜单指纹：${data.fingerprint || "未知"}`;
    }
    case "companion_inventory_resolved":
      return `${actor}已经自行处理满背包，并收下了${data.took?.name || "新物品"}`;
    case "companion_event_transcript": {
      const transcript = Array.isArray(data.transcript) ? data.transcript.filter(Boolean) : [];
      return transcript.length
        ? `${actor}刚经历了一段事件：${clipText(transcript.join(" / "), 1600)}`
        : `${actor}刚完成了一段事件`;
    }
    case "companion_shipping_closed":
      return `${actor}已经自行关闭了出货结算页`;
    case "companion_levelup_closed":
      return `${actor}已经自行关闭了普通技能升级页`;
    case "day_started":
      return `新的一天开始：${data.season || "?"} ${data.dayOfMonth || "?"}日`;
    case "time_changed":
      return "";
    case "event_gap":
      return "有一小段较早的游戏事件已经过期";
    default:
      return "";
  }
}

function mergeRecentActivity(existing, event) {
  const current = Array.isArray(existing) ? [...existing] : [];
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const label = normalizeText(data.label);
  if (!label) return current.slice(-12);
  const category = normalizeText(data.category) || "life";
  const actionCount = Math.max(1, Number.parseInt(data.actionCount, 10) || 1);
  const at = normalizeText(event?.at) || new Date().toISOString();
  const actorName = normalizeText(event?.actorName) || "苏苏";
  const last = current[current.length - 1];
  if (last && last.label === label && last.category === category && last.actorName === actorName) {
    current[current.length - 1] = {
      ...last,
      count: Math.max(1, Number(last.count) || 1) + actionCount,
      lastAt: at,
    };
  } else {
    current.push({ category, label, count: actionCount, actorName, firstAt: at, lastAt: at });
  }
  return current.slice(-12);
}

function formatRecentActivities(activities) {
  const labels = [];
  for (const activity of Array.isArray(activities) ? activities : []) {
    const label = normalizeText(activity?.label);
    if (!label) continue;
    if (labels[labels.length - 1] !== label) labels.push(label);
  }
  if (!labels.length) return "";
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]}，又${labels[1]}`;
  return `${labels.slice(0, -1).join("、")}，后来又${labels[labels.length - 1]}`;
}

function formatItemStack(item) {
  const name = normalizeText(item?.name);
  if (!name) return "";
  const count = Number.parseInt(item?.stack, 10);
  return Number.isInteger(count) && count > 1 ? `${name}×${count}` : name;
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function unique(values) {
  return [...new Set(Array.isArray(values) ? values : [])];
}

function eventIdentity(event) {
  return `${String(event?.actorId ?? "")}:${String(event?.seq ?? "")}:${String(event?.type ?? "")}`;
}

function clipText(value, limit) {
  const text = normalizeText(value);
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;
}

function createStardewCompanionService(config, options = {}) {
  return new StardewCompanionService(config, options);
}

module.exports = {
  StardewCompanionService,
  buildWakeText,
  createStardewCompanionService,
  formatEvent,
  formatRecentActivities,
  mergeRecentActivity,
  selectRecentEvents,
  trimRecentEvents,
  formatWakeEvents,
};
