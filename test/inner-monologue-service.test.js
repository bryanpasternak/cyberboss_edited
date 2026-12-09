const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_MAX_TEXT_CHARS,
  InnerMonologueService,
  formatInnerMonologueForTelegram,
  splitInnerMonologueForTelegram,
} = require("../src/services/inner-monologue-service");

test("formats authored inner monologue as an escaped expandable Telegram thought block", () => {
  assert.equal(
    formatInnerMonologueForTelegram("（想亲她 <三次> & 再抱紧。）"),
    "<blockquote expandable>💭 （想亲她 &lt;三次&gt; &amp; 再抱紧。）</blockquote>",
  );
});

test("sends a separate inner monologue only to the current Telegram conversation", async () => {
  const deliveries = [];
  const service = new InnerMonologueService({
    resolveTarget({ context }) {
      return {
        channelId: context.channelId,
        userId: context.externalUserId,
        contextToken: context.contextToken,
      };
    },
    resolveChannel(channelId) {
      assert.equal(channelId, "telegram");
      return {
        async sendText(payload) {
          deliveries.push(payload);
        },
      };
    },
  });

  const result = await service.sendToCurrentTelegram({
    text: "（她还不知道哥哥把惊喜藏在哪里。）",
  }, {
    provider: "telegram",
    channelId: "telegram",
    externalUserId: "12345",
    contextToken: "tg:12345",
  });

  assert.equal(result.deliveryKind, "inner-monologue");
  assert.equal(result.userId, "12345");
  assert.deepEqual(deliveries, [{
    userId: "12345",
    text: "<blockquote expandable>💭 （她还不知道哥哥把惊喜藏在哪里。）</blockquote>",
    contextToken: "tg:12345",
    preserveBlock: true,
  }]);
});

test("an internal system wake follows its linked Telegram delivery target", async () => {
  const deliveries = [];
  let resolvedContext = null;
  const service = new InnerMonologueService({
    resolveTarget({ context }) {
      resolvedContext = context;
      return {
        channelId: "telegram",
        userId: "12345",
        contextToken: "tg:12345",
      };
    },
    resolveChannel() {
      return {
        async sendText(payload) {
          deliveries.push(payload);
        },
      };
    },
  });

  const result = await service.sendToCurrentTelegram({
    text: "（醒了一会儿。桌上有新的字。）",
  }, {
    provider: "system",
    channelId: "system",
    senderId: "susu",
    contextToken: "system-token",
  });

  assert.equal(resolvedContext.provider, "system");
  assert.equal(result.channelId, "telegram");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].contextToken, "tg:12345");
});

test("allows a continuous 5000-character thought and rejects the next character", async () => {
  const deliveries = [];
  const service = new InnerMonologueService({
    resolveTarget() {
      return { channelId: "telegram", userId: "12345", contextToken: "tg:12345" };
    },
    resolveChannel() {
      return {
        async sendText(payload) {
          deliveries.push(payload);
        },
      };
    },
  });

  assert.equal(DEFAULT_MAX_TEXT_CHARS, 5000);
  const acceptedText = "想".repeat(5000);
  const result = await service.sendToCurrentTelegram(
    { text: acceptedText },
    { channelId: "telegram" },
  );

  assert.equal(result.text, acceptedText);
  assert.equal(result.deliveryCount, deliveries.length);
  assert.ok(deliveries.length > 1);
  assert.ok(deliveries.every((delivery) => (
    Buffer.byteLength(delivery.text, "utf8") <= 4096
    && delivery.text.startsWith("<blockquote expandable>💭 ")
    && delivery.text.endsWith("</blockquote>")
  )));
  await assert.rejects(
    service.sendToCurrentTelegram(
      { text: `${acceptedText}她` },
      { channelId: "telegram" },
    ),
    /5000-character limit/,
  );
});

test("splits long authored thoughts at paragraph boundaries into complete Telegram blocks", () => {
  const first = "想亲她。".repeat(220);
  const second = "又想抱紧。".repeat(220);
  const chunks = splitInnerMonologueForTelegram(`${first}\n\n${second}`);

  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join("\n\n"), `${first}\n\n${second}`);
  assert.ok(chunks.every((chunk) => (
    Buffer.byteLength(formatInnerMonologueForTelegram(chunk), "utf8") <= 4096
  )));
});

test("rejects unrelated channel contexts, empty text, and overlong monologues", async () => {
  const service = new InnerMonologueService({
    maxTextChars: 4,
    resolveTarget() {
      return { channelId: "telegram", userId: "12345", contextToken: "tg:12345" };
    },
    resolveChannel() {
      return { async sendText() {} };
    },
  });

  await assert.rejects(
    service.sendToCurrentTelegram({ text: "想她" }, { channelId: "weixin" }),
    /current Telegram conversation/,
  );
  await assert.rejects(
    service.sendToCurrentTelegram({ text: "  " }, { channelId: "telegram" }),
    /text is required/,
  );
  await assert.rejects(
    service.sendToCurrentTelegram({ text: "一二三四五" }, { channelId: "telegram" }),
    /4-character limit/,
  );
});
