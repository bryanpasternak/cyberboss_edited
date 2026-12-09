const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const test = require("node:test");
const { createIbChannelAdapter } = require("../src/adapters/channel/ib");
const { createIbInboundMessage } = require("../src/adapters/channel/ib/message-utils");
const {
  persistIncomingIbAttachments,
  pruneIncomingIbAttachments,
} = require("../src/adapters/channel/ib/media-receive");
const { isCommandSupportedOnChannel } = require("../src/core/command-registry");

test("IB OpenAI request becomes one isolated Cyberboss inbound turn", () => {
  const normalized = createIbInboundMessage({
    requestId: "req-1",
    receivedAt: "2026-10-04T12:00:00.000Z",
    body: {
      messages: [
        { role: "system", content: "【欢迎来到InternalBeyond的世界】\n【用户资料】不应重复注入。" },
        { role: "assistant", content: "前一轮回复不应被重复发送。" },
        {
          role: "user",
          content: [
            { type: "text", text: "你觉得这一幕怎么了？\n\n【观影室】进度 00:12:03\n[播放点之前最近的字幕]\n刚才的台词" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
          ],
        },
      ],
    },
  }, {
    ibWorkspaceId: "ib",
    ibSenderId: "ib:susu",
  }, {
    accountId: "ib:local",
  });

  assert.equal(normalized.provider, "ib");
  assert.equal(normalized.workspaceId, "ib");
  assert.equal(normalized.senderId, "ib:susu");
  assert.equal(normalized.contextToken, "ib:req-1");
  assert.doesNotMatch(normalized.text, /欢迎来到InternalBeyond/);
  assert.doesNotMatch(normalized.text, /用户资料/);
  assert.match(normalized.text, /你觉得这一幕怎么了/);
  assert.match(normalized.text, /【观影室】进度 00:12:03/);
  assert.doesNotMatch(normalized.text, /前一轮回复不应被重复发送/);
  assert.equal(normalized.attachments.length, 1);
  assert.match(normalized.commandText, /^你觉得这一幕怎么了/);
});

test("IB one-shot auxiliary calls keep their short task system", () => {
  const normalized = createIbInboundMessage({
    requestId: "req-task",
    body: {
      messages: [
        { role: "system", content: "把用户提供的字幕压成 100 字以内的前情梗概。" },
        { role: "user", content: "第一幕的字幕内容" },
      ],
    },
  }, {}, { accountId: "ib:local" });

  assert.match(normalized.text, /【IB 单次任务说明】/);
  assert.match(normalized.text, /前情梗概/);
  assert.match(normalized.text, /第一幕的字幕内容/);
});

test("IB slash commands keep the raw command and discard conversation system text", () => {
  const normalized = createIbInboundMessage({
    requestId: "req-command",
    body: {
      messages: [
        { role: "system", content: "【欢迎来到InternalBeyond的世界】\n【用户资料】..." },
        {
          role: "user",
          content: "[系统参考资料] 后台资料，不是用户现在说的话。\n\n当前时间：2026年10月4日。\n\n【用户当前消息】\n/status",
        },
      ],
    },
  }, {}, { accountId: "ib:local" });

  assert.equal(normalized.commandText, "/status");
  assert.equal(normalized.text, "/status");
  assert.equal(isCommandSupportedOnChannel("status", "ib"), true);
  assert.equal(isCommandSupportedOnChannel("new", "ib"), false);
});

test("IB current-message envelope is stripped while cinema tail remains", () => {
  const normalized = createIbInboundMessage({
    requestId: "req-cinema-envelope",
    body: {
      messages: [{
        role: "user",
        content: "[系统参考资料] 当前时间等后台数据。\n\n【用户当前消息】\n这里好压抑。\n\n【观影室】《测试片》· 进度 00:31:20\n[播放点之前最近的字幕]\n别回头。",
      }],
    },
  }, {}, { accountId: "ib:local" });

  assert.doesNotMatch(normalized.text, /系统参考资料|当前时间/);
  assert.match(normalized.text, /^这里好压抑。/);
  assert.match(normalized.text, /【观影室】《测试片》/);
  assert.match(normalized.text, /别回头。/);
});

test("IB base64 frame is persisted as a native image attachment", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-ib-media-"));
  try {
    const result = await persistIncomingIbAttachments({
      attachments: [{ kind: "image", fileName: "frame", dataUrl: "data:image/png;base64,AQID" }],
      stateDir: tempDir,
      receivedAt: "2026-10-04T12:00:00.000Z",
    });
    assert.equal(result.failed.length, 0);
    assert.equal(result.saved.length, 1);
    assert.equal(result.saved[0].isImage, true);
    assert.equal(result.saved[0].contentType, "image/png");
    assert.deepEqual(await fs.readFile(result.saved[0].absolutePath), Buffer.from([1, 2, 3]));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("IB media retention removes expired and overflow images", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-ib-retention-"));
  const dayDir = path.join(tempDir, "ib-inbox", "2026-10-25");
  await fs.mkdir(dayDir, { recursive: true });
  try {
    const oldFile = path.join(dayDir, "old.jpg");
    const first = path.join(dayDir, "first.jpg");
    const second = path.join(dayDir, "second.jpg");
    await fs.writeFile(oldFile, "old");
    await fs.writeFile(first, "first");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fs.writeFile(second, "second");
    await fs.utimes(oldFile, new Date(1000), new Date(1000));
    const result = await pruneIncomingIbAttachments({
      stateDir: tempDir,
      maxAgeMs: 1000,
      maxFiles: 1,
      now: () => Date.now(),
    });
    assert.equal(result.removed.length, 2);
    assert.deepEqual(await fs.readdir(dayDir), ["second.jpg"]);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("IB channel serves an authenticated non-streaming OpenAI-compatible turn", async () => {
  const adapter = createIbChannelAdapter({
    stateDir: os.tmpdir(),
    ibHost: "127.0.0.1",
    ibPort: 0,
    ibApiToken: "test-secret-token",
    ibAllowedOrigins: ["https://ib.example"],
    ibAllowLocalOrigins: false,
    ibAllowFileOrigin: false,
    ibModel: "cyberboss-ib",
    ibRequestTimeoutMs: 5_000,
  });
  try {
    const started = await adapter.start();
    const requestPromise = fetch(`${started.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-secret-token",
        "Content-Type": "application/json",
        Origin: "https://ib.example",
      },
      body: JSON.stringify({
        model: "cyberboss-ib",
        stream: false,
        messages: [{ role: "user", content: "哥哥，看到这里了吗？" }],
      }),
    });

    const updates = await adapter.getUpdates({ timeoutMs: 2_000 });
    assert.equal(updates.msgs.length, 1);
    const normalized = adapter.normalizeIncomingMessage(updates.msgs[0]);
    assert.equal(normalized.text, "哥哥，看到这里了吗？");
    await adapter.sendText({ contextToken: normalized.contextToken, text: "看到了。" });

    const response = await requestPromise;
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://ib.example");
    const body = await response.json();
    assert.equal(body.choices[0].message.content, "看到了。");
    assert.equal(body.model, "cyberboss-ib");
  } finally {
    await adapter.close();
  }
});

test("IB channel buffers multiple runtime messages until the turn is finalized", async () => {
  const adapter = createIbChannelAdapter({
    stateDir: os.tmpdir(),
    ibHost: "127.0.0.1",
    ibPort: 0,
    ibApiToken: "test-secret-token",
    ibAllowedOrigins: ["https://ib.example"],
    ibAllowLocalOrigins: false,
    ibAllowFileOrigin: false,
    ibModel: "cyberboss-ib",
    ibRequestTimeoutMs: 5_000,
  });
  try {
    const started = await adapter.start();
    let responseSettled = false;
    const requestPromise = fetch(`${started.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-secret-token",
        "Content-Type": "application/json",
        Origin: "https://ib.example",
      },
      body: JSON.stringify({
        model: "cyberboss-ib",
        stream: false,
        messages: [{ role: "user", content: "一次回两段" }],
      }),
    }).then((response) => {
      responseSettled = true;
      return response;
    });

    const updates = await adapter.getUpdates({ timeoutMs: 2_000 });
    const normalized = adapter.normalizeIncomingMessage(updates.msgs[0]);
    await adapter.sendText({ contextToken: normalized.contextToken, text: "第一段", deferResponse: true });
    await adapter.sendText({ contextToken: normalized.contextToken, text: "第二段", deferResponse: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(responseSettled, false);

    await adapter.finalizeTurnResponse({ contextToken: normalized.contextToken });
    const response = await requestPromise;
    const body = await response.json();
    assert.equal(body.choices[0].message.content, "第一段\n\n第二段");
  } finally {
    await adapter.close();
  }
});
