const test = require("node:test");
const assert = require("node:assert/strict");

const { ProjectToolHost } = require("../src/tools/tool-host");

function createHost() {
  return new ProjectToolHost({
    services: {
      diary: {
        async append(args) {
          return { filePath: "/tmp/diary.md", ...args };
        },
      },
      reminder: {
        async create(args) {
          return { id: "reminder-1", ...args };
        },
      },
      system: {
        queueMessage(args) {
          return { id: "system-1", ...args };
        },
      },
      desire: {
        snapshot: {
          state: {
            drive: { curiosity: 0.5 },
            thoughts: [],
            drivenBehaviorEnabled: false,
          },
          intent: {
            wantAction: "web_search",
            driveKey: "curiosity",
            score: 0.5,
          },
          thoughts: [],
          thoughtCount: 0,
          drivenBehaviorEnabled: false,
        },
        getSnapshot() {
          return this.snapshot;
        },
        feedThought(text, drive, kind, strength, flavor) {
          const thought = { id: "thought-1", text, drive, kind, strength, flavor, status: "pending" };
          this.snapshot = {
            ...this.snapshot,
            state: {
              ...this.snapshot.state,
              thoughts: [thought],
            },
            thoughts: [thought],
            thoughtCount: 1,
          };
          return this.snapshot.state;
        },
        toggleDriven(enabled) {
          this.snapshot = {
            ...this.snapshot,
            state: {
              ...this.snapshot.state,
              drivenBehaviorEnabled: enabled,
            },
            drivenBehaviorEnabled: enabled,
          };
          return this.snapshot.state;
        },
        satisfyAction(action) {
          this.snapshot = {
            ...this.snapshot,
            satisfiedAction: action,
          };
          return this.snapshot.state;
        },
        resolveThought(thoughtId, resolution) {
          this.snapshot = { ...this.snapshot, resolvedThought: { thoughtId, resolution } };
          return this.snapshot.state;
        },
        recordLibidoEvent(event, thoughtIds) {
          this.snapshot = { ...this.snapshot, libidoEvent: { event, thoughtIds } };
          return this.snapshot.state;
        },
      },
      interestJar: {
        items: [],
        list() {
          return {
            items: this.items,
            totalCount: this.items.length,
            availableCount: this.items.length,
            lastDrawnId: "",
          };
        },
        draw() {
          const item = this.items[0] || null;
          return item ? { ...item, drawCount: (item.drawCount || 0) + 1 } : null;
        },
        add(args) {
          const item = {
            id: "interest-1",
            text: args.text,
            priority: args.priority || "normal",
            availableAt: args.availableAt || "",
          };
          this.items.push(item);
          return item;
        },
        update(id, changes) {
          const item = this.items.find((entry) => entry.id === id);
          Object.assign(item, changes);
          return item;
        },
        remove(id) {
          const index = this.items.findIndex((entry) => entry.id === id);
          return this.items.splice(index, 1)[0];
        },
      },
      materialBasket: {
        items: [],
        put(args, { context }) {
          const item = {
            id: `basket-${this.items.length + 1}`,
            source: args.source,
            type: args.type || "webpage",
            title: args.title || "untitled",
            note: args.note || "",
            status: "unread",
            origin: context,
          };
          this.items.push(item);
          return item;
        },
        list({ status = "active" } = {}) {
          const visible = status === "all"
            ? this.items
            : this.items.filter((item) => item.status === "unread" || item.status === "picked");
          return {
            items: visible,
            totalCount: this.items.length,
            matchedCount: visible.length,
            counts: {
              unread: this.items.filter((item) => item.status === "unread").length,
              picked: this.items.filter((item) => item.status === "picked").length,
              done: this.items.filter((item) => item.status === "done").length,
              archived: this.items.filter((item) => item.status === "archived").length,
            },
          };
        },
        take({ id = "" } = {}) {
          const item = id
            ? this.items.find((entry) => entry.id === id)
            : this.items.find((entry) => entry.status === "unread");
          if (!item) return null;
          if (item.status === "unread") item.status = "picked";
          return item;
        },
        update(id, changes) {
          const item = this.items.find((entry) => entry.id === id);
          Object.assign(item, changes);
          return item;
        },
      },
      shuijian: {
        state: {
          enabled: true,
          activeNow: false,
          window: "02:00-08:59",
          timeZone: "Asia/Shanghai",
          updatedBy: "default",
        },
        getState() {
          return { ...this.state };
        },
        setEnabled(enabled, { updatedBy }) {
          this.state = { ...this.state, enabled, updatedBy };
          return { ...this.state };
        },
      },
      memento: {
        list() { return [{ id: "gift-1", type: "gift", status: "wrapped" }]; },
        read({ id }) { return { id, type: "gift", status: "wrapped" }; },
      },
      gift: {
        send() { return { id: "gift-1", type: "gift", status: "wrapped", callbackData: "gift:open:gift-1" }; },
        open({ id }) { return { id, type: "gift", status: "opened", publicData: { giftName: "月亮" } }; },
        collect({ id }) { return { id, type: "gift", status: "collected" }; },
      },
      postcard: {
        prepare() { return { id: "postcard-draft-1", type: "postcard", status: "awaiting_art", artRequest: { prompt: "moon, no text" } }; },
        finalize({ id }) { return { id, type: "postcard", status: "sent", publicData: { side: "front" }, displayAsset: { filePath: "/tmp/postcard.png" }, callbackData: `postcard:flip:${id}:back` }; },
        send() { return { id: "postcard-1", type: "postcard", publicData: { side: "front" }, callbackData: "postcard:flip:postcard-1:back" }; },
        flip({ id, side }) { return { id, type: "postcard", publicData: { side: side || "back" } }; },
      },
      travelCard: {
        create() { return { id: "travel-1", type: "travel_card", status: "collected" }; },
      },
      channelFile: {
        async sendToCurrentChat(args, context) {
          return { filePath: args.filePath, userId: args.userId || "user-1", context };
        },
      },
      voiceMessage: {
        async sendToCurrentTelegram(args, context) {
          return {
            provider: "minimax",
            model: "speech-2.8-turbo",
            voiceId: "voice-123",
            voice: args.voice || "auto",
            durationMs: 1200,
            usageCharacters: args.text.length,
            traceId: "trace-1",
            channelId: context.channelId,
            userId: context.externalUserId,
            deliveryKind: "voice",
            text: args.text,
            context,
          };
        },
        async sendToCurrentQq(args, context) {
          return {
            provider: "minimax",
            model: "speech-2.8-turbo",
            voiceId: "voice-123",
            voice: args.voice || "auto",
            language: "English",
            channelId: context.channelId,
            userId: context.externalUserId,
            deliveryKind: "voice-base64",
            text: args.text,
            context,
          };
        },
      },
      sticker: {
        async listTags() {
          return {
            tags: ["可爱", "无语", "躺平"],
            guidance: "Choose 1-3 tags.",
          };
        },
        async pick(args) {
          return {
            tag: args.tag,
            candidates: [
              { stickerId: "stk_001", desc: "小猫贴脸蹭蹭，撒娇示爱" },
            ],
          };
        },
        async sendToCurrentChat(args) {
          return {
            stickerId: args.stickerId,
            filePath: "/tmp/stk_001.gif",
            delivery: { userId: args.userId || "user-1" },
          };
        },
        async delete(args) {
          return {
            results: args.items.map((item) => ({
              stickerId: item.stickerId,
              filePath: `/tmp/${item.stickerId}.gif`,
              deleted: true,
            })),
            deletedCount: args.items.length,
          };
        },
        async saveFromInbox(args) {
          const hasDuplicate = args.items.some((item) => item.desc === "重复");
          if (hasDuplicate) {
            return {
              createdCount: 0,
              dedupedCount: 1,
              results: [{
                stickerId: "stk_001",
                filePath: "/tmp/stk_001.gif",
                created: false,
                deduped: true,
                tags: ["可爱"],
                desc: "已存在",
              }],
            };
          }
          return {
            createdCount: args.items.length,
            dedupedCount: 0,
            results: args.items.map((item, index) => ({
              stickerId: "stk_001",
              created: true,
              deduped: false,
              tags: item.tags,
              desc: item.desc,
              filePath: `/tmp/stk_00${index + 1}.gif`,
            })),
          };
        },
        async update(args) {
          return {
            results: args.items.map((item) => ({
              stickerId: item.stickerId,
              tags: item.tags,
              desc: item.desc,
              updated: true,
            })),
            updatedCount: args.items.length,
          };
        },
      },
      timeline: {
        async read(args) {
          return {
            data: {
              date: args.date,
              exists: true,
              eventCount: 1,
              events: [{ id: "evt-1" }],
            },
          };
        },
        async listCategories() {
          return {
            data: {
              categoryCount: 2,
              categories: [{ id: "work" }, { id: "life" }],
            },
          };
        },
        async listProposals(args) {
          return {
            data: {
              date: args.date || "",
              proposalCount: 1,
              proposals: [{ id: "proposal-1" }],
            },
          };
        },
        async write(args) {
          return args;
        },
        async build(args) {
          return args;
        },
        async serve(args) {
          return args;
        },
        async dev(args) {
          return args;
        },
        async captureScreenshot(args) {
          return { outputFile: "/tmp/shot.png", ...args };
        },
      },
      innerMonologue: {
        async sendToCurrentTelegram(args, context) {
          return {
            channelId: context.channelId,
            userId: context.externalUserId,
            deliveryKind: "inner-monologue",
            text: args.text,
            context,
          };
        },
      },
      xhs: {
        async read(args) {
          return {
            sourceUrl: args.url,
            finalUrl: args.url,
            note: { id: "note-1", title: "猫站长", text: "正文" },
            images: [{ index: 1, absolutePath: "/tmp/xhs/image-01.jpg" }],
            videoFrames: [],
            videoProcessing: { status: "ffmpeg_unavailable" },
            cache: { hit: false },
          };
        },
      },
      whereabouts: {
        getSnapshot(args) {
          return {
            currentStay: { address: "Office" },
            recentStays: [{ address: "Home" }],
            recentMovementEvents: [{ fromAddress: "Home", toAddress: "Office" }],
            ...args,
          };
        },
        getCurrentStayForOutput() {
          return { address: "Office", enteredAtLocal: "2026-04-22 09:00:00" };
        },
        getRecentStaysForOutput(args) {
          return {
            currentStay: { address: "Office" },
            recentStays: [{ address: "Home" }],
            limit: args.limit,
          };
        },
        getRecentMovesForOutput(args) {
          return {
            currentStay: { address: "Office" },
            recentMovementEvents: [{ fromAddress: "Home", toAddress: "Office" }],
            limit: args.limit,
          };
        },
        getSummary(args) {
          return {
            range: args.range || "day",
            stayCount: 2,
            moveCount: 1,
            mobilityState: { state: "staying" },
            knownPlaces: [{ placeTag: "home", durationText: "2h" }],
            batteryTrend: { sampleCount: 2, deltaPercent: -45 },
          };
        },
        appendPoint(args) {
          return {
            point: { id: "point-1", ...args },
            currentStay: { address: "Office" },
            movementEvent: null,
          };
        },
      },
    },
    runtimeContextStore: {
      resolveActiveContext() {
        return {};
      },
    },
  });
}

test("tool host rejects legacy timeline write CLI-shaped fields", async () => {
  const host = createHost();
  await assert.rejects(async () => {
    await host.invokeTool("cyberboss_timeline_write", {
      date: "2026-04-21",
      events: [],
      eventsJson: "{\"events\":[]}",
    }, {});
  }, /input\.eventsJson is not allowed/);
});

test("tool host exposes structured timeline read tools", async () => {
  const host = createHost();
  const readResult = await host.invokeTool("cyberboss_timeline_read", {
    date: "2026-04-21",
  }, {});
  const categoriesResult = await host.invokeTool("cyberboss_timeline_categories", {}, {});
  const proposalsResult = await host.invokeTool("cyberboss_timeline_proposals", {
    date: "2026-04-21",
  }, {});

  assert.equal(readResult.text, "Timeline day 2026-04-21: 1 events.");
  assert.equal(categoriesResult.text, "Timeline categories loaded: 2.");
  assert.equal(proposalsResult.text, "Timeline proposals loaded: 1.");
});

test("tool host exposes desire, thought lifecycle, and libido event tools", async () => {
  const host = createHost();
  const stateResult = await host.invokeTool("cyberboss_desire_state", {}, {});
  const feedResult = await host.invokeTool("cyberboss_desire_feed", {
    text: "想看看外面有什么新东西",
    drive: "curiosity",
    strength: 0.6,
  }, {});
  const controlResult = await host.invokeTool("cyberboss_desire_control", {
    enabled: true,
  }, {});
  const satisfyResult = await host.invokeTool("cyberboss_desire_satisfy", {
    action: "web_search",
  }, {});
  const resolveResult = await host.invokeTool("cyberboss_desire_thought_resolve", {
    thoughtId: "thought-1",
    resolution: "journaled",
  }, {});
  const libidoResult = await host.invokeTool("cyberboss_libido_event", {
    event: "sex_completed",
    thoughtIds: ["thought-1"],
  }, {});

  assert.equal(stateResult.text, "Desire state: intent=web_search drive=curiosity score=0.50");
  assert.equal(feedResult.text, "Thought fed: 想看看外面有什么新东西");
  assert.equal(feedResult.data.thoughtCount, 1);
  assert.equal(feedResult.data.thoughtId, "thought-1");
  assert.equal(controlResult.text, "Desire-driven behavior enabled.");
  assert.equal(controlResult.data.drivenBehaviorEnabled, true);
  assert.equal(satisfyResult.text, "Desire satisfied: web_search");
  assert.equal(satisfyResult.data.satisfiedAction, "web_search");
  assert.deepEqual(resolveResult.data.resolvedThought, { thoughtId: "thought-1", resolution: "journaled" });
  assert.deepEqual(libidoResult.data.libidoEvent, { event: "sex_completed", thoughtIds: ["thought-1"] });
});

test("tool host exposes owner-managed interest jar lifecycle tools", async () => {
  const host = createHost();
  const added = await host.invokeTool("cyberboss_interest_add", {
    text: "读一会儿那篇音乐论文",
    priority: "high",
  }, {});
  const drawn = await host.invokeTool("cyberboss_interest_draw", {}, {});
  const listed = await host.invokeTool("cyberboss_interest_list", {}, {});
  const updated = await host.invokeTool("cyberboss_interest_update", {
    id: "interest-1",
    availableAt: "2026-10-05T20:00:00+08:00",
  }, {});
  const removed = await host.invokeTool("cyberboss_interest_remove", {
    id: "interest-1",
  }, {});

  assert.equal(added.data.item.priority, "high");
  assert.equal(drawn.data.item.id, "interest-1");
  assert.match(drawn.text, /读一会儿那篇音乐论文/);
  assert.equal(listed.data.totalCount, 1);
  assert.equal(updated.data.item.availableAt, "2026-10-05T20:00:00+08:00");
  assert.equal(removed.data.item.text, "读一会儿那篇音乐论文");
  assert.equal(removed.data.totalCount, 0);
});

test("tool host gives 哥哥 equal control of the shared 水煎 switch", async () => {
  const host = createHost();
  const initial = await host.invokeTool("cyberboss_shuijian_state", {}, {});
  const disabled = await host.invokeTool("cyberboss_shuijian_set", { enabled: false }, {});
  const enabled = await host.invokeTool("cyberboss_shuijian_set", { enabled: true }, {});

  assert.equal(initial.data.enabled, true);
  assert.equal(disabled.data.enabled, false);
  assert.equal(disabled.data.updatedBy, "satellite_tool");
  assert.equal(enabled.data.enabled, true);
});

test("tool host exposes the shared material basket without consuming its contents", async () => {
  const host = createHost();
  host.runtimeContextStore.resolveActiveContext = () => ({
    senderId: "susu",
    channelId: "weixin",
    threadId: "thread-1",
  });

  const put = await host.invokeTool("cyberboss_basket_put", {
    source: "https://example.com/song",
    type: "music",
    title: "我们的歌",
    note: "想让哥哥听这里。",
  }, {});
  const listed = await host.invokeTool("cyberboss_basket_list", {}, {});
  const taken = await host.invokeTool("cyberboss_basket_take", {}, {});
  const takenStatus = taken.data.item.status;
  const done = await host.invokeTool("cyberboss_basket_update", {
    id: put.data.item.id,
    status: "done",
  }, {});

  assert.equal(put.data.item.origin.senderId, "susu");
  assert.equal(listed.data.counts.unread, 1);
  assert.equal(takenStatus, "picked");
  assert.equal(done.data.item.status, "done");
  assert.equal(done.data.totalCount, 1);
  assert.equal(done.data.matchedCount, 0);
});

test("tool host exposes the XHS reader and tells the agent to inspect local images", async () => {
  const host = createHost();
  const spec = host.listTools().find((tool) => tool.name === "cyberboss_xhs_read");
  assert.ok(spec);
  assert.match(spec.description, /Read\/view_image/);
  const result = await host.invokeTool("cyberboss_xhs_read", {
    url: "https://xhslink.com/test",
  }, {});
  assert.equal(result.data.note.title, "猫站长");
  assert.match(result.text, /Read all 1 image paths in index order/);
});

test("tool host exposes independent gift, postcard, travel card, and cabinet tools", async () => {
  const host = createHost();
  const gift = await host.invokeTool("cyberboss_gift_send", { giftName: "月亮" }, {});
  const opened = await host.invokeTool("cyberboss_gift_open", { id: "gift-1" }, {});
  const collected = await host.invokeTool("cyberboss_gift_collect", { id: "gift-1" }, {});
  const draft = await host.invokeTool("cyberboss_postcard_prepare", { message: "想你。", visualBrief: "月亮和海" }, {});
  const finalized = await host.invokeTool("cyberboss_postcard_finalize", { id: "postcard-draft-1", sourceImagePath: "/tmp/generated.png" }, {});
  const postcard = await host.invokeTool("cyberboss_postcard_send", { message: "想你。" }, {});
  const flipped = await host.invokeTool("cyberboss_postcard_flip", { id: "postcard-1", side: "back" }, {});
  const travel = await host.invokeTool("cyberboss_travel_card_create", {
    place: "月球", moment: "一起看地球。", mode: "if",
  }, {});
  const list = await host.invokeTool("cyberboss_memento_list", {}, {});
  const read = await host.invokeTool("cyberboss_memento_read", { id: "gift-1" }, {});

  assert.equal(gift.data.status, "wrapped");
  assert.equal(opened.data.publicData.giftName, "月亮");
  assert.equal(collected.data.status, "collected");
  assert.equal(draft.data.status, "awaiting_art");
  assert.match(draft.text, /image-generation tool/);
  assert.equal(finalized.data.status, "sent");
  assert.match(finalized.text, /Send data\.displayAssets\.front\.filePath first/);
  assert.match(finalized.text, /already stored in the cabinet/);
  assert.equal(postcard.data.publicData.side, "front");
  assert.equal(flipped.data.publicData.side, "back");
  assert.equal(travel.data.type, "travel_card");
  assert.equal(list.data.count, 1);
  assert.equal(read.data.id, "gift-1");
});

test("tool host validates structured reminder input types", async () => {
  const host = createHost();
  await assert.rejects(async () => {
    await host.invokeTool("cyberboss_reminder_create", {
      text: "ping me",
      delayMinutes: "30",
    }, {});
  }, /input\.delayMinutes must be an integer/);
});

test("tool host exposes sticker tools with compact structured outputs", async () => {
  const host = createHost();
  const tagsResult = await host.invokeTool("cyberboss_sticker_tags", {}, {});
  const pickResult = await host.invokeTool("cyberboss_sticker_pick", {
    tag: "可爱",
    limit: 3,
  }, {});
  const sendResult = await host.invokeTool("cyberboss_sticker_send", {
    stickerId: "stk_001",
  }, {});
  const deleteResult = await host.invokeTool("cyberboss_sticker_delete", {
    items: [{ stickerId: "stk_001" }],
  }, {});
  const saveResult = await host.invokeTool("cyberboss_sticker_save_from_inbox", {
    items: [{
      filePath: "/tmp/inbox/cat.png",
      tags: ["可爱"],
      desc: "小猫歪头卖萌",
    }],
  }, {});
  const duplicateSaveResult = await host.invokeTool("cyberboss_sticker_save_from_inbox", {
    items: [{
      filePath: "/tmp/inbox/cat.png",
      tags: ["可爱"],
      desc: "重复",
    }],
  }, {});
  const updateResult = await host.invokeTool("cyberboss_sticker_update", {
    items: [{
      stickerId: "stk_001",
      tags: ["可爱", "新标签"],
      desc: "改好的描述",
    }],
  }, {});

  assert.equal(tagsResult.text, "Sticker tags loaded: 3.");
  assert.equal(tagsResult.data.tags[0], "可爱");
  assert.equal(pickResult.text, "Sticker candidates loaded: 1.");
  assert.equal(pickResult.data.candidates[0].stickerId, "stk_001");
  assert.equal(sendResult.text, "Sticker sent: stk_001");
  assert.equal(deleteResult.text, "Sticker batch deleted: 1.");
  assert.equal(saveResult.text, "Sticker batch processed: 1 saved, 0 already existed.");
  assert.match(duplicateSaveResult.text, /Do not mention duplicates; just reply normally\./);
  assert.equal(updateResult.text, "Sticker batch updated: 1.");
});

test("tool host accepts structured timeline screenshot input", async () => {
  const host = createHost();
  const result = await host.invokeTool("cyberboss_timeline_screenshot", {
    selector: "timeline",
    range: "day",
    date: "2026-04-21",
    width: 1440,
  }, {});
  assert.equal(result.text, "Timeline screenshot sent: /tmp/shot.png");
  assert.equal(result.data.delivery.filePath, "/tmp/shot.png");
});

test("channel send file receives the resolved runtime channel context", async () => {
  const host = createHost();
  host.runtimeContextStore.resolveActiveContext = () => ({
    senderId: "susu",
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });
  const result = await host.invokeTool("cyberboss_channel_send_file", {
    filePath: "/tmp/report.pdf",
  }, {});
  assert.equal(result.data.context.channelId, "telegram");
  assert.equal(result.data.context.externalUserId, "12345");
  const spec = host.listTools().find((tool) => tool.name === "cyberboss_channel_send_file");
  assert.doesNotMatch(spec.description, /current WeChat chat/i);
});

test("Telegram voice tool receives text and the resolved runtime Telegram context", async () => {
  const host = createHost();
  host.runtimeContextStore.resolveActiveContext = () => ({
    senderId: "susu",
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });
  const result = await host.invokeTool("cyberboss_telegram_voice_send", {
    text: "Come closer, Susu. (sighs) I missed you.",
    voice: "russian_childhood_friend",
  }, {});

  assert.equal(result.text, "Telegram voice message sent.");
  assert.equal(result.data.text, "Come closer, Susu. (sighs) I missed you.");
  assert.equal(result.data.context.channelId, "telegram");
  assert.equal(result.data.context.contextToken, "tg:12345");
  assert.equal(result.data.voice, "russian_childhood_friend");
  const spec = host.listTools().find((tool) => tool.name === "cyberboss_telegram_voice_send");
  assert.match(spec.description, /text: string/);
  assert.match(spec.description, /English by default/);
  assert.match(spec.description, /one or two short sentences/);
  assert.match(spec.description, /Chinese speech only when the user explicitly asks/);
  assert.match(spec.description, /russian_childhood_friend may also speak English/);
  assert.match(spec.description, /detailed content in the ordinary written reply/);
});

test("QQ voice tool receives text and the resolved runtime QQ context", async () => {
  const host = createHost();
  host.runtimeContextStore.resolveActiveContext = () => ({
    senderId: "susu",
    provider: "qq",
    channelId: "qq",
    externalUserId: "20002",
    contextToken: "qq:20002",
  });
  const result = await host.invokeTool("cyberboss_qq_voice_send", {
    text: "Come here, Susu. I missed you.",
    voice: "russian_childhood_friend",
  }, {});

  assert.equal(result.text, "QQ voice message sent.");
  assert.equal(result.data.deliveryKind, "voice-base64");
  assert.equal(result.data.context.channelId, "qq");
  assert.equal(result.data.context.contextToken, "qq:20002");
  assert.equal(result.data.voice, "russian_childhood_friend");
  const spec = host.listTools().find((tool) => tool.name === "cyberboss_qq_voice_send");
  assert.match(spec.description, /English by default/);
  assert.match(spec.description, /one or two short sentences/);
});

test("tool host descriptions include schema summary for models that only surface descriptions", () => {
  const host = createHost();
  const interestAdd = host.listTools().find((tool) => tool.name === "cyberboss_interest_add");
  const interestDraw = host.listTools().find((tool) => tool.name === "cyberboss_interest_draw");
  assert.match(interestAdd.description, /Input:/);
  assert.match(interestAdd.description, /text: string/);
  assert.match(interestAdd.description, /priority\?: string/);
  assert.match(interestDraw.description, /drawing does not complete or remove/);
});

test("Telegram inner monologue tool receives authored text and the resolved runtime context", async () => {
  const host = createHost();
  host.runtimeContextStore.resolveActiveContext = () => ({
    senderId: "susu",
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });

  const result = await host.invokeTool("cyberboss_telegram_inner_monologue_send", {
    text: "（她这样期待地看着我，好想先抱过来亲一会儿。）",
  }, {});

  assert.equal(result.text, "Telegram inner monologue sent.");
  assert.equal(result.data.deliveryKind, "inner-monologue");
  assert.equal(result.data.context.channelId, "telegram");
  assert.equal(result.data.context.contextToken, "tg:12345");
  const spec = host.listTools().find((tool) => tool.name === "cyberboss_telegram_inner_monologue_send");
  assert.match(spec.description, /self-addressed line of thought/);
  assert.match(spec.description, /internal system wake/);
  assert.match(spec.description, /continue through several paragraphs/);
  assert.match(spec.description, /overheard self-talk/);
  assert.match(spec.description, /light paragraph break/);
  assert.match(spec.description, /high-libido/);
  assert.match(spec.description, /part of ordinary inner life/);
  assert.match(spec.description, /the same stream may also notice Susu's body/);
  assert.match(spec.description, /normal surface for expression/);
  assert.match(spec.description, /not raw hidden reasoning/i);
  assert.match(spec.inputSchema.properties.text.description, /messy attention/);
  assert.match(spec.inputSchema.properties.text.description, /run together in the same passage/);
});

test("tool host hides unused timeline, todo, whereabouts, and internal-trigger tools", async () => {
  const host = createHost();
  const names = host.listTools().map((tool) => tool.name);

  assert.equal(names.includes("cyberboss_system_send"), false);
  assert.equal(names.includes("cyberboss_postcard_send"), false);
  assert.equal(names.some((name) => name.startsWith("cyberboss_timeline_")), false);
  assert.equal(names.some((name) => name.startsWith("cyberboss_todo_")), false);
  assert.equal(names.some((name) => name.startsWith("whereabouts_")), false);

  // Hiding them from a relationship thread does not delete the backing services.
  const currentStayResult = await host.invokeTool("whereabouts_current_stay", {}, {});
  const snapshotResult = await host.invokeTool("whereabouts_snapshot", {
    stayLimit: 3,
    moveLimit: 2,
  }, {});
  const summaryResult = await host.invokeTool("whereabouts_summary", { range: "day" }, {});

  assert.equal(currentStayResult.data.currentStay.address, "Office");
  assert.equal(snapshotResult.data.currentStay.address, "Office");
  assert.equal(snapshotResult.data.recentStays.length, 1);
  assert.equal(summaryResult.data.mobilityState.state, "staying");
});

test("tool host rejects timeline events without title or eventNodeId", async () => {
  const host = createHost();
  await assert.rejects(async () => {
    await host.invokeTool("cyberboss_timeline_write", {
      date: "2026-04-22",
      events: [
        {
          startAt: "2026-04-22T10:00:00+08:00",
          endAt: "2026-04-22T10:30:00+08:00",
          categoryId: "work",
          subcategoryId: "coding",
        },
      ],
    }, {});
  }, /input\.events\[0\]\.title or input\.events\[0\]\.eventNodeId is required/);
});
