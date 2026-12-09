const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const test = require("node:test");

const {
  buildWakeText,
  createStardewCompanionService,
  formatWakeEvents,
  formatRecentActivities,
  mergeRecentActivity,
  selectRecentEvents,
  trimRecentEvents,
} = require("../src/services/stardew-companion-service");
const { StardewCompanionPoller } = require("../src/app/stardew-companion-poller");
const { ProjectToolHost } = require("../src/tools/tool-host");

test("Stardew companion discovers host and farmhand, wakes for game chat, and sends back to the right body", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-"));
  let now = Date.parse("2026-10-15T12:00:00.000Z");
  let failStateReads = false;
  const calls = [];
  const requestJson = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === "http://localhost:7842/companion/state") {
      if (failStateReads) throw new Error("temporary state timeout");
      return {
        ok: true,
        worldReady: true,
        companionMode: { cyberbossChatRelay: true },
        player: { id: 1, name: "苏苏", isMainPlayer: true, location: "Farm", x: 10, y: 12 },
        time: { season: "spring", dayOfMonth: 6, timeOfDay: 900, weather: "sunny" },
        nearbyNpcs: [{ name: "Leah" }],
      };
    }
    if (url === "http://localhost:7843/companion/state") {
      if (failStateReads) throw new Error("temporary state timeout");
      return {
        ok: true,
        worldReady: true,
        companionMode: { cyberbossChatRelay: true },
        player: { id: 2, name: "哥哥", isMainPlayer: false, location: "Farm", x: 9, y: 12 },
      };
    }
    if (url.startsWith("http://localhost:7842/companion/events?after=")) {
      if (url.endsWith("after=1")) {
        return { ok: true, latestSeq: 1, events: [] };
      }
      return {
        ok: true,
        latestSeq: 1,
        events: [{ seq: 1, type: "player_chat", data: { text: "哥哥你看" } }],
      };
    }
    if (url === "http://localhost:7842/chat/push") return { ok: true };
    if (url === "http://localhost:7843/emote") return { ok: true, player: { name: "阿星" } };
    if (url === "http://localhost:7843/sleep") return { ok: true, action: "sleeping" };
    if (url === "http://localhost:7842/status") return { ok: true, worldReady: true };
    if (url === "http://localhost:7843/status") return { ok: true, worldReady: true };
    throw new Error(`unexpected request ${url}`);
  };

  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842, 7843],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 30_000,
      stardewMaxWakeMs: 90_000,
    }, {
      now: () => now,
      random: () => 0,
      requestJson,
    });

    const candidate = await service.collectWakeCandidate();
    assert.equal(candidate.shouldWake, true);
    assert.equal(candidate.reason, "player_chat");
    assert.match(candidate.text, /苏苏在游戏里说：“哥哥你看”/);
    assert.match(candidate.text, /你的 farmhand 当前在线/);
    assert.doesNotMatch(candidate.text, /\(10,12\)|\(9,12\)/);

    service.commitWake(candidate.reason);
    assert.equal(service.getSchedule().unansweredAmbientWakes, 0);
    assert.equal(Date.parse(service.getSchedule().nextWakeAt), now + 30_000);

    const said = await service.say({ message: "看见啦" });
    assert.equal(said.port, 7842);
    const emoted = await service.emote({ id: 20 });
    assert.equal(emoted.port, 7843);
    assert.equal(emoted.emoteName, "heart");
    const slept = await service.sleep();
    assert.equal(slept.port, 7843);
    failStateReads = true;
    const cachedSay = await service.say({ message: "菜单里也能听见" });
    assert.equal(cachedSay.port, 7842);
    assert.equal(calls.some((call) => call.url.endsWith(":7842/chat/push") && call.options.body.message === "看见啦"), true);
    assert.equal(calls.some((call) => call.url.endsWith(":7843/emote")
      && call.options.body.id === 20
      && call.options.body.name === "heart"
      && call.options.body.networked === true), true);
    assert.equal(calls.some((call) => call.url.endsWith(":7843/sleep") && call.options.method === "POST"), true);

    now += 29_000;
    const waiting = await service.collectWakeCandidate();
    assert.equal(waiting.shouldWake, false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Stardew wake carries a compact recent-life note without waking for each activity", () => {
  let activities = [];
  activities = mergeRecentActivity(activities, {
    type: "player_activity",
    at: "2026-12-01T00:00:00.000Z",
    actorName: "苏苏",
    data: { category: "farming", label: "浇地", actionCount: 5 },
  });
  activities = mergeRecentActivity(activities, {
    type: "player_activity",
    at: "2026-12-01T00:01:00.000Z",
    actorName: "苏苏",
    data: { category: "farming", label: "收菜", actionCount: 1 },
  });
  activities = mergeRecentActivity(activities, {
    type: "player_activity",
    at: "2026-12-01T00:02:00.000Z",
    actorName: "苏苏",
    data: { category: "artisan", label: "加工农产品", actionCount: 1 },
  });

  assert.equal(formatRecentActivities(activities), "浇地、收菜，后来又加工农产品");
  const text = buildWakeText({
    reason: "player_chat",
    snapshot: {
      target: {
        player: { name: "苏苏", currentTool: "Watering Can" },
        time: { season: "summer", dayOfMonth: 2, timeOfDay: 930, weather: "sunny" },
      },
      companions: [{ player: { name: "卫见衡" } }],
    },
    activities,
    events: [{ type: "player_chat", data: { text: "爸爸，我们去钓鱼吧" } }],
  });
  assert.match(text, /近期生活：苏苏刚才浇地、收菜，后来又加工农产品/);
  assert.match(text, /苏苏在游戏里说：“爸爸，我们去钓鱼吧”/);
});

test("Stardew wake describes an offline farmhand from the game-outside perspective", () => {
  const text = buildWakeText({
    reason: "ambient",
    snapshot: {
      target: {
        player: { name: "苏苏", currentTool: "Hoe" },
        time: { season: "fall", dayOfMonth: 3, timeOfDay: 900, weather: "sunny" },
      },
      companions: [],
    },
  });
  assert.match(text, /farmhand 当前在游戏外/);
  assert.match(text, /爸爸正通过这次心跳关注苏苏的农场生活/);
  assert.doesNotMatch(text, /不要声称|未连接/);
});

test("event transcripts survive dense inventory noise and remain visible in the wake", () => {
  const transcript = {
    seq: 1,
    type: "companion_event_transcript",
    actorName: "卫见衡",
    data: { transcript: ["马龙递来一把剑。", "收好它。"] },
  };
  const noise = Array.from({ length: 30 }, (_, index) => ({
    seq: index + 2,
    type: "inventory_changed",
    actorName: "卫见衡",
    data: { added: [{ name: "Stone", stack: 1 }], removed: [], quantityChanged: [] },
  }));
  const selected = selectRecentEvents([transcript, ...noise]);
  assert.equal(selected.includes(transcript), true);
  const facts = formatWakeEvents(selected);
  assert.equal(facts.some((fact) => fact.includes("马龙递来一把剑")), true);
  assert.equal(facts.filter((fact) => fact.startsWith("背包增加")).length, 1);
});

test("persistent recent-event trimming pins important transcripts before ambient delivery", () => {
  const transcript = {
    seq: 1,
    type: "companion_event_transcript",
    actorName: "卫见衡",
    data: { transcript: ["重要剧情"] },
  };
  const noise = Array.from({ length: 90 }, (_, index) => ({
    seq: index + 2,
    type: index % 2 === 0 ? "time_changed" : "inventory_changed",
    data: {},
  }));
  const trimmed = trimRecentEvents([transcript, ...noise], 60);
  assert.equal(trimmed.length, 60);
  assert.equal(trimmed.includes(transcript), true);
});

test("Stardew activity events accumulate silently until the next meaningful wake", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-activities-"));
  let now = Date.parse("2026-12-01T00:00:00.000Z");
  let batch = 0;
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 300_000,
      stardewMaxWakeMs: 300_000,
    }, {
      now: () => now,
      random: () => 0,
      requestJson: async (url) => {
        if (url.endsWith("/companion/state")) {
          return {
            ok: true,
            worldReady: true,
            companionMode: { cyberbossChatRelay: true },
            player: { id: 1, name: "苏苏", isMainPlayer: true, currentTool: "Axe" },
            time: { season: "summer", dayOfMonth: 2, timeOfDay: 900, weather: "sunny" },
          };
        }
        if (url.includes("/companion/events")) {
          batch += 1;
          if (batch === 1) {
            return {
              ok: true,
              latestSeq: 1,
              events: [{
                seq: 1,
                type: "player_activity",
                actorName: "苏苏",
                data: { category: "gathering", label: "砍树", actionCount: 1 },
              }],
            };
          }
          return {
            ok: true,
            latestSeq: 2,
            events: [{
              seq: 2,
              type: "player_chat",
              actorName: "苏苏",
              data: { text: "爸爸回家啦" },
            }],
          };
        }
        throw new Error(`unexpected request ${url}`);
      },
    });

    const waiting = await service.collectWakeCandidate();
    assert.equal(waiting.shouldWake, false);
    assert.equal(waiting.reason, "waiting");

    const chatWake = await service.collectWakeCandidate();
    assert.equal(chatWake.shouldWake, true);
    assert.equal(chatWake.reason, "player_chat");
    assert.match(chatWake.text, /苏苏刚才砍树/);
    service.commitWake(chatWake.reason);
    assert.deepEqual(service.state.recentActivities, []);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Stardew poller queues one existing system-message kind instead of inventing a channel", async () => {
  const queued = [];
  const commits = [];
  const service = {
    async collectWakeCandidate() {
      return { shouldWake: true, reason: "ambient", text: "game facts" };
    },
    commitWake(reason) {
      commits.push(reason);
      return { nextWakeAt: "2026-10-15T12:01:00.000Z" };
    },
  };
  const queue = {
    hasPendingForAccount() { return false; },
    enqueue(message) {
      queued.push(message);
      return message;
    },
  };
  const poller = new StardewCompanionPoller({
    config: {
      stardewCompanionEnabled: true,
      stardewSenderId: "susu",
      stardewWorkspaceRoot: "C:\\repo",
      workspaceId: "default",
    },
    service,
    queue,
    sessionStore: {},
    accountId: "weixin:main",
    setTimer() { return { unref() {} }; },
    clearTimer() {},
  });
  poller.start();
  const result = await poller.tick();
  poller.stop();

  assert.equal(result.queued, true);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].kind, "stardew_companion");
  assert.equal(queued[0].senderId, "susu");
  assert.equal(queued[0].workspaceRoot, "C:\\repo");
  assert.deepEqual(commits, ["ambient"]);
});

test("a fresh Stardew tool process falls back to fixed host and farmhand ports when state reads time out", async () => {
  const calls = [];
  const service = createStardewCompanionService({
    stardewCompanionEnabled: true,
    stardewPorts: [7842, 7843],
    stardewTargetPort: 7842,
    stardewCompanionPort: 7843,
  }, {
    requestJson: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith("/companion/state")) throw new Error("temporary state timeout");
      if (url.endsWith("/status")) return { ok: true, worldReady: true };
      if (url.endsWith("/chat/push")) return { ok: true };
      if (url.endsWith("/emote")) return { ok: true, player: { name: "阿星" } };
      throw new Error(`unexpected request ${url}`);
    },
  });
  const said = await service.say({ message: "兜底发送" });
  assert.equal(said.port, 7842);
  const emoted = await service.emote({ id: 20 });
  assert.equal(emoted.port, 7843);
  assert.equal(calls.some((call) => call.url === "http://localhost:7842/status"), true);
  assert.equal(calls.some((call) => call.url === "http://localhost:7843/status"), true);
  assert.equal(calls.some((call) => call.url === "http://localhost:7843/emote"
    && call.options.body.name === "heart"
    && call.options.body.networked === true), true);
});

test("event polling resets its persisted cursor when NagiBridge restarts its in-memory sequence", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-seq-reset-"));
  const stateFile = path.join(tempDir, "state.json");
  await fs.writeFile(stateFile, JSON.stringify({
    eventCursorByPlayerId: { "1": 217 },
    recentEvents: [],
    lastWakeAtMs: 0,
    nextWakeAtMs: Date.parse("2026-10-15T13:00:00.000Z"),
    unansweredAmbientWakes: 0,
  }));
  const requested = [];
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842],
      stardewCompanionStateFile: stateFile,
    }, {
      now: () => Date.parse("2026-10-15T12:00:00.000Z"),
      requestJson: async (url) => {
        requested.push(url);
        if (url.endsWith("/companion/state")) {
          return {
            ok: true,
            worldReady: true,
            companionMode: { cyberbossChatRelay: true },
            player: { id: 1, name: "苏苏", isMainPlayer: true, location: "Farm" },
            time: {},
          };
        }
        if (url.endsWith("after=217")) return { ok: true, latestSeq: 41, events: [] };
        if (url.endsWith("after=0")) {
          return {
            ok: true,
            latestSeq: 41,
            events: [{ seq: 24, type: "player_chat", data: { text: "哥哥！我们的牛牛！" } }],
          };
        }
        throw new Error(`unexpected request ${url}`);
      },
    });
    const candidate = await service.collectWakeCandidate();
    assert.equal(candidate.shouldWake, true);
    assert.equal(candidate.reason, "player_chat");
    assert.match(candidate.text, /哥哥！我们的牛牛！/);
    assert.equal(requested.some((url) => url.endsWith("after=217")), true);
    assert.equal(requested.some((url) => url.endsWith("after=0")), true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Stardew poller leaves a wake candidate uncommitted while the system queue is busy", async () => {
  let committed = false;
  const poller = new StardewCompanionPoller({
    config: {
      stardewCompanionEnabled: true,
      stardewSenderId: "susu",
      stardewWorkspaceRoot: "C:\\repo",
    },
    service: {
      async collectWakeCandidate() { return { shouldWake: true, reason: "player_chat", text: "hi" }; },
      commitWake() { committed = true; },
    },
    queue: {
      hasPendingForAccount() { return true; },
      enqueue() { throw new Error("should not enqueue"); },
    },
    sessionStore: {},
    accountId: "weixin:main",
  });
  poller.running = true;
  const result = await poller.tick();
  assert.equal(result.reason, "system_queue_busy");
  assert.equal(committed, false);
});

test("Stardew poller runs the default-off mail handshake even when no companion wake is due", async () => {
  const snapshot = { target: { baseUrl: "http://localhost:7842", worldReady: true } };
  const calls = [];
  const poller = new StardewCompanionPoller({
    config: { stardewCompanionEnabled: true },
    service: {
      async collectWakeCandidate() { return { shouldWake: false, reason: "waiting", snapshot }; },
    },
    mailRuntime: {
      async reconcile(input) {
        calls.push(input);
        return { ok: true, skipped: true, reason: "disabled" };
      },
    },
    queue: {},
    sessionStore: {},
    accountId: "weixin:main",
  });
  poller.running = true;
  const result = await poller.tick();

  assert.equal(result.reason, "waiting");
  assert.equal(result.mailRuntime.reason, "disabled");
  assert.deepEqual(calls, [{ snapshot }]);
});

test("Stardew poller passes the current event batch to the default-off surprise runtime", async () => {
  const snapshot = { target: { baseUrl: "http://localhost:7842", worldReady: true } };
  const events = [{ seq: 12, type: "day_started" }];
  const calls = [];
  const poller = new StardewCompanionPoller({
    config: { stardewCompanionEnabled: true },
    service: {
      async collectWakeCandidate() {
        return { shouldWake: false, reason: "waiting", snapshot, events };
      },
    },
    surpriseRuntime: {
      async reconcile(input) {
        calls.push(input);
        return { ok: true, skipped: true, delivered: false, reason: "disabled" };
      },
    },
    queue: {},
    sessionStore: {},
    accountId: "weixin:main",
  });
  poller.running = true;
  const result = await poller.tick();

  assert.equal(result.reason, "waiting");
  assert.equal(result.surpriseRuntime.reason, "disabled");
  assert.deepEqual(calls, [{ snapshot, events }]);
});

test("Stardew tools expose state, in-game speech, and farmhand emotes", async () => {
  const calls = [];
  const host = new ProjectToolHost({
    services: {
      stardewCompanion: {
        async getSnapshot() { return { connected: true, target: { player: { name: "苏苏" } } }; },
        getSchedule() { return { nextWakeAt: "later" }; },
        async say(args) { calls.push(["say", args]); return { port: 7842, ...args }; },
        async emote(args) { calls.push(["emote", args]); return { port: 7843, emoteId: args.id }; },
        async sleep() { calls.push(["sleep", {}]); return { port: 7843 }; },
        async getCompanionMenu() {
          calls.push(["menu_state", {}]);
          return { port: 7843, open: true, type: "DialogueBox", fingerprint: "fp-1" };
        },
        async chooseCompanionMenu(args) {
          calls.push(["menu_choose", args]);
          return { port: 7843, ok: true, advanced: true };
        },
        async resolveCompanionItemGrab(args) {
          calls.push(["item_grab", args]);
          return { port: 7843, ok: true, took: { name: "竹鱼竿" } };
        },
        async findHouseholdItem(args) {
          calls.push(["find_item", args]);
          return { port: 7842, total: 12, chestCount: 2 };
        },
        async listHouseholdChests() {
          calls.push(["chests", {}]);
          return { port: 7842, count: 4 };
        },
        async labelHouseholdChest(args) {
          calls.push(["chest_label", args]);
          return { port: 7842, ...args };
        },
        async registerHouseholdBoard(args) {
          calls.push(["chest_board", args]);
          return { port: 7842, ...args };
        },
        async organizeHouseholdInventory() {
          calls.push(["household_organize", {}]);
          return { port: 7842, movedItems: 24, movedStacks: 6, remainingStacks: 0 };
        },
        async withdrawHouseholdItem(args) {
          calls.push(["household_withdraw", args]);
          return { port: 7842, query: args.query, requested: args.count, moved: args.count, remaining: 0 };
        },
        async setCompanionWork(args) {
          calls.push(["work", args]);
          return { port: 7843, task: args.task, work: { active: args.task } };
        },
      },
      stardewMarriageSurpriseRuntime: {
        async reconcile(input) {
          calls.push(["marriage_surprise", input]);
          return { ok: true, delivered: true, id: "first-married-mailbox-letter" };
        },
      },
      stardewMarriageMailRuntime: {
        async reconcile(input) {
          calls.push(["marriage_mail", input]);
          return { ok: true, skipped: false, reason: "reconciled" };
        },
      },
    },
    runtimeContextStore: { resolveActiveContext() { return null; } },
  });
  const names = host.listTools().map((tool) => tool.name);
  assert.equal(names.includes("cyberboss_stardew_state"), true);
  assert.equal(names.includes("cyberboss_stardew_say"), true);
  assert.equal(names.includes("cyberboss_stardew_emote"), true);
  assert.equal(names.includes("cyberboss_stardew_sleep"), true);
  assert.equal(names.includes("cyberboss_stardew_work"), true);
  assert.equal(names.includes("cyberboss_stardew_menu_state"), true);
  assert.equal(names.includes("cyberboss_stardew_menu_choose"), true);
  assert.equal(names.includes("cyberboss_stardew_item_grab_resolve"), true);
  assert.equal(names.includes("cyberboss_stardew_find_item"), true);
  assert.equal(names.includes("cyberboss_stardew_chests"), true);
  assert.equal(names.includes("cyberboss_stardew_chest_label"), true);
  assert.equal(names.includes("cyberboss_stardew_chest_board"), true);
  assert.equal(names.includes("cyberboss_stardew_household_organize"), true);
  assert.equal(names.includes("cyberboss_stardew_household_withdraw"), true);
  assert.equal(names.includes("cyberboss_stardew_marriage_mail_reconcile"), true);

  const state = await host.invokeTool("cyberboss_stardew_state", {});
  assert.equal(state.data.target.player.name, "苏苏");
  await host.invokeTool("cyberboss_stardew_say", { message: "我在呢" });
  await host.invokeTool("cyberboss_stardew_emote", { id: 20 });
  await host.invokeTool("cyberboss_stardew_sleep", {});
  await host.invokeTool("cyberboss_stardew_work", { task: "chop" });
  await host.invokeTool("cyberboss_stardew_menu_state", {});
  await host.invokeTool("cyberboss_stardew_menu_choose", { option: 1, expectedFingerprint: "fp-1" });
  await host.invokeTool("cyberboss_stardew_item_grab_resolve", {
    takeIndex: 0, discardSlot: 3, disposition: "ship", expectedFingerprint: "bag-fp-1",
  });
  await host.invokeTool("cyberboss_stardew_find_item", { query: "Hardwood" });
  await host.invokeTool("cyberboss_stardew_chests", {});
  await host.invokeTool("cyberboss_stardew_chest_label", { location: "Farm", x: 10, y: 20, label: "木材" });
  await host.invokeTool("cyberboss_stardew_chest_board", { location: "Farm", x: 11, y: 20, title: "家里有什么" });
  await host.invokeTool("cyberboss_stardew_household_organize", {});
  await host.invokeTool("cyberboss_stardew_household_withdraw", { query: "硬木", count: 50 });
  const marriageMail = await host.invokeTool("cyberboss_stardew_marriage_mail_reconcile", {});
  assert.equal(marriageMail.data.surprise.id, "first-married-mailbox-letter");
  assert.deepEqual(calls, [
    ["say", { message: "我在呢" }],
    ["emote", { id: 20 }],
    ["sleep", {}],
    ["work", { task: "chop" }],
    ["menu_state", {}],
    ["menu_choose", { option: 1, expectedFingerprint: "fp-1" }],
    ["item_grab", { takeIndex: 0, discardSlot: 3, disposition: "ship", expectedFingerprint: "bag-fp-1" }],
    ["find_item", { query: "Hardwood" }],
    ["chests", {}],
    ["chest_label", { location: "Farm", x: 10, y: 20, label: "木材" }],
    ["chest_board", { location: "Farm", x: 11, y: 20, title: "家里有什么" }],
    ["household_organize", {}],
    ["household_withdraw", { query: "硬木", count: 50 }],
    ["marriage_surprise", { snapshot: { connected: true, target: { player: { name: "苏苏" } } }, events: [] }],
    ["marriage_mail", { snapshot: { connected: true, target: { player: { name: "苏苏" } } } }],
  ]);
});

test("household services route host inventory work to Susu and organization to the farmhand", async () => {
  const calls = [];
  const service = createStardewCompanionService({
    stardewCompanionEnabled: true,
    stardewPorts: [7842, 7843],
  }, {
    requestJson: async (url, options = {}) => {
      calls.push({ url, options });
      if (url === "http://localhost:7842/companion/state") {
        return { ok: true, worldReady: true, player: { id: 1, name: "苏苏", isMainPlayer: true } };
      }
      if (url === "http://localhost:7843/companion/state") {
        return { ok: true, worldReady: true, player: { id: 2, name: "卫见衡", isMainPlayer: false } };
      }
      if (url.includes("/companion/items?q=")) return { ok: true, total: 9, chestCount: 1, matches: [] };
      if (url.endsWith("/companion/chests")) return { ok: true, count: 3, chests: [] };
      if (url.endsWith("/companion/chests/label")) return { ok: true, ...options.body };
      if (url.endsWith("/companion/chests/board")) return { ok: true, ...options.body };
      if (url.endsWith("/companion/household/organize")) {
        return { ok: true, movedItems: 12, movedStacks: 4, remainingStacks: 1 };
      }
      if (url.endsWith("/companion/household/withdraw")) {
        return { ok: true, query: options.body.query, requested: options.body.count, moved: options.body.count, remaining: 0 };
      }
      if (url.endsWith("/companion/work")) {
        return { ok: true, task: options.body.task, work: { active: options.body.task } };
      }
      throw new Error(`unexpected request ${url}`);
    },
  });

  const found = await service.findHouseholdItem({ query: "Battery Pack" });
  assert.equal(found.total, 9);
  const listed = await service.listHouseholdChests();
  assert.equal(listed.count, 3);
  const labeled = await service.labelHouseholdChest({ location: "Farm", x: 2, y: 3, label: "项目材料" });
  assert.equal(labeled.label, "项目材料");
  assert.equal(calls.some((call) => call.url.endsWith("/companion/items?q=Battery%20Pack")), true);
  assert.equal(calls.some((call) => call.url.endsWith("/companion/chests/label")
    && call.options.body.label === "项目材料"), true);
  const board = await service.registerHouseholdBoard({ location: "Farm", x: 4, y: 5, title: "家庭目录" });
  assert.equal(board.title, "家庭目录");
  const organized = await service.organizeHouseholdInventory();
  assert.equal(organized.movedItems, 12);
  const withdrawn = await service.withdrawHouseholdItem({ query: "硬木", count: 50 });
  assert.equal(withdrawn.moved, 50);
  const work = await service.setCompanionWork({ task: "mine" });
  assert.equal(work.work.active, "mine");
  assert.equal(calls.some((call) => call.url.endsWith("/companion/household/organize")
    && call.url.startsWith("http://localhost:7843/")
    && call.options.method === "POST"), true);
  assert.equal(calls.some((call) => call.url.endsWith("/companion/household/withdraw")
    && call.url.startsWith("http://localhost:7842/")
    && call.options.body.query === "硬木" && call.options.body.count === 50), true);
  assert.equal(calls.some((call) => call.url.endsWith("/companion/work")
    && call.url.startsWith("http://localhost:7843/")
    && call.options.body.task === "mine"), true);
});

test("farmhand choice events wake once with transcript, options, and menu fingerprint", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-choice-"));
  const now = Date.parse("2026-11-28T06:00:00.000Z");
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842, 7843],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 60_000,
      stardewMaxWakeMs: 60_000,
    }, {
      now: () => now,
      requestJson: async (url, options = {}) => {
        if (url === "http://localhost:7842/companion/state") {
          return {
            ok: true, worldReady: true,
            companionMode: { cyberbossChatRelay: true },
            player: { id: 1, name: "苏苏", isMainPlayer: true, location: "Town", x: 1, y: 2 },
            time: { season: "summer", dayOfMonth: 12, timeOfDay: 900, weather: "sunny" },
          };
        }
        if (url === "http://localhost:7843/companion/state") {
          return {
            ok: true, worldReady: true,
            companionMode: { cyberbossChatRelay: true },
            player: { id: 2, name: "卫见衡", isMainPlayer: false, location: "Town", x: 1, y: 3 },
          };
        }
        if (url === "http://localhost:7842/companion/events?after=0") {
          return { ok: true, latestSeq: 0, events: [] };
        }
        if (url === "http://localhost:7843/companion/events?after=0") {
          return {
            ok: true,
            latestSeq: 7,
            events: [{
              seq: 7,
              type: "companion_choice_required",
              actorId: 2,
              actorName: "卫见衡",
              data: {
                fingerprint: "ABC123",
                transcript: ["你愿意帮忙吗？"],
                responses: [
                  { index: 0, key: "Yes", text: "愿意" },
                  { index: 1, key: "No", text: "下次吧" },
                ],
              },
            }],
          };
        }
        if (url === "http://localhost:7843/menu") {
          return {
            ok: true,
            open: true,
            type: "DialogueBox",
            fingerprint: "ABC123",
            responses: [{ index: 0, text: "愿意" }, { index: 1, text: "下次吧" }],
          };
        }
        if (url === "http://localhost:7843/menu/click") {
          assert.deepEqual(options.body, { option: 0, expectedFingerprint: "ABC123" });
          return { ok: true, advanced: true };
        }
        throw new Error(`unexpected request ${url}`);
      },
    });
    const candidate = await service.collectWakeCandidate();
    assert.equal(candidate.shouldWake, true);
    assert.equal(candidate.reason, "companion_choice");
    assert.match(candidate.text, /卫见衡遇到需要决定的选项/);
    assert.match(candidate.text, /0:愿意/);
    assert.match(candidate.text, /ABC123/);
    const chosen = await service.chooseCompanionMenu({ option: 0, expectedFingerprint: "ABC123" });
    assert.equal(chosen.advanced, true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("full farmhand backpacks wake once with pending items and resolve through the companion", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-inventory-"));
  const now = Date.parse("2026-11-28T06:00:00.000Z");
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842, 7843],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 60_000,
      stardewMaxWakeMs: 60_000,
    }, {
      now: () => now,
      requestJson: async (url, options = {}) => {
        if (url.endsWith(":7842/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 1, name: "苏苏", isMainPlayer: true }, time: {} };
        }
        if (url.endsWith(":7843/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 2, name: "卫见衡", isMainPlayer: false } };
        }
        if (url.includes(":7842/companion/events")) return { ok: true, latestSeq: 0, events: [] };
        if (url.includes(":7843/companion/events")) {
          return {
            ok: true,
            latestSeq: 12,
            events: [{
              seq: 12,
              type: "companion_inventory_required",
              actorId: 2,
              actorName: "卫见衡",
              data: {
                fingerprint: "BAG123",
                pending: [{ index: 0, name: "竹鱼竿", count: 1 }],
                inventory: [{ index: 3, name: "树液", count: 3, canShip: true, salePrice: 6 }],
              },
            }],
          };
        }
        if (url.endsWith(":7843/menu")) {
          return {
            ok: true,
            open: true,
            type: "ItemGrabMenu",
            fingerprint: "BAG123",
            itemGrab: { pending: [{ index: 0, name: "竹鱼竿", count: 1 }] },
          };
        }
        if (url.endsWith(":7843/menu/item-grab/resolve")) {
          assert.deepEqual(options.body, {
            takeIndex: 0,
            discardSlot: 3,
            disposition: "ship",
            expectedFingerprint: "BAG123",
          });
          return { ok: true, took: { name: "竹鱼竿" }, discarded: { name: "树液" }, disposition: "ship" };
        }
        throw new Error(`unexpected request ${url}`);
      },
    });

    const candidate = await service.collectWakeCandidate();
    assert.equal(candidate.shouldWake, true);
    assert.equal(candidate.reason, "companion_inventory");
    assert.match(candidate.text, /背包已满/);
    assert.match(candidate.text, /竹鱼竿/);
    assert.match(candidate.text, /3:树液×3/);
    const resolved = await service.resolveCompanionItemGrab({
      takeIndex: 0,
      discardSlot: 3,
      disposition: "ship",
      expectedFingerprint: "BAG123",
    });
    assert.equal(resolved.took.name, "竹鱼竿");
    assert.equal(resolved.discarded.name, "树液");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("resolved farmhand choices are removed before a delayed wake", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-stale-choice-"));
  const now = Date.parse("2026-11-28T06:00:00.000Z");
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842, 7843],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 60_000,
      stardewMaxWakeMs: 60_000,
    }, {
      now: () => now,
      requestJson: async (url) => {
        if (url.endsWith(":7842/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 1, name: "苏苏", isMainPlayer: true }, time: {} };
        }
        if (url.endsWith(":7843/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 2, name: "卫见衡", isMainPlayer: false } };
        }
        if (url.includes(":7842/companion/events")) return { ok: true, latestSeq: 0, events: [] };
        if (url.includes(":7843/companion/events")) {
          return {
            ok: true,
            latestSeq: 9,
            events: [{
              seq: 9,
              type: "companion_choice_required",
              actorId: 2,
              actorName: "卫见衡",
              data: { fingerprint: "OLD", transcript: ["旧问题"], responses: [{ index: 0, text: "是" }] },
            }],
          };
        }
        if (url.endsWith(":7843/menu")) return { ok: true, open: false };
        throw new Error(`unexpected request ${url}`);
      },
    });
    const candidate = await service.collectWakeCandidate();
    assert.equal(candidate.shouldWake, false);
    assert.equal(candidate.reason, "waiting");
    assert.equal(candidate.events.some((event) => event.type === "companion_choice_required"), false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("menu choices verify asynchronous dialogue advancement before returning", async () => {
  let menuReads = 0;
  const service = createStardewCompanionService({
    stardewCompanionEnabled: true,
    stardewPorts: [7842, 7843],
  }, {
    wait: async () => {},
    requestJson: async (url, options = {}) => {
      if (url.endsWith(":7842/companion/state")) {
        return { ok: true, worldReady: true, player: { id: 1, name: "苏苏", isMainPlayer: true } };
      }
      if (url.endsWith(":7843/companion/state")) {
        return { ok: true, worldReady: true, player: { id: 2, name: "卫见衡", isMainPlayer: false } };
      }
      if (url.endsWith(":7843/menu/click")) {
        assert.deepEqual(options.body, { option: 0, expectedFingerprint: "FP1" });
        return { ok: true, clicked: "response", advanced: false, verificationPending: true, fingerprint: "FP1" };
      }
      if (url.endsWith(":7843/menu")) {
        menuReads += 1;
        return menuReads === 1
          ? { ok: true, open: true, type: "DialogueBox", fingerprint: "FP1", responses: [{ index: 0, text: "好" }] }
          : { ok: true, open: true, type: "DialogueBox", fingerprint: "FP2", responses: null };
      }
      throw new Error(`unexpected request ${url}`);
    },
  });
  const chosen = await service.chooseCompanionMenu({ option: 0, expectedFingerprint: "FP1" });
  assert.equal(chosen.ok, true);
  assert.equal(chosen.advanced, true);
  assert.equal(chosen.verificationPending, false);
  assert.equal(chosen.verifiedFingerprint, "FP2");
});

test("completed farmhand transcripts wait for the next ambient wake", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-transcript-"));
  let now = Date.parse("2026-11-28T06:00:00.000Z");
  try {
    const service = createStardewCompanionService({
      stardewCompanionEnabled: true,
      stardewPorts: [7842, 7843],
      stardewCompanionStateFile: path.join(tempDir, "state.json"),
      stardewMinWakeMs: 30_000,
      stardewMaxWakeMs: 30_000,
    }, {
      now: () => now,
      random: () => 0,
      requestJson: async (url) => {
        if (url.endsWith(":7842/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 1, name: "苏苏", isMainPlayer: true, location: "Farm" }, time: {} };
        }
        if (url.endsWith(":7843/companion/state")) {
          return { ok: true, worldReady: true, companionMode: { cyberbossChatRelay: true }, player: { id: 2, name: "卫见衡", isMainPlayer: false, location: "Farm" } };
        }
        if (url.includes(":7842/companion/events")) return { ok: true, latestSeq: 0, events: [] };
        if (url.includes(":7843/companion/events")) {
          return { ok: true, latestSeq: 3, events: [{ seq: 3, type: "companion_event_transcript", actorName: "卫见衡", data: { transcript: ["第一句", "第二句"] } }] };
        }
        throw new Error(`unexpected request ${url}`);
      },
    });
    const waiting = await service.collectWakeCandidate();
    assert.equal(waiting.shouldWake, false);
    now += 30_000;
    const ambient = await service.collectWakeCandidate();
    assert.equal(ambient.shouldWake, true);
    assert.equal(ambient.reason, "ambient");
    assert.match(ambient.text, /第一句 \/ 第二句/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
