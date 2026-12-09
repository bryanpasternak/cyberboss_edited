const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { CheckinPauseLeaseStore } = require("../src/core/checkin-pause-lease-store");
const { SystemMessageInboxStore } = require("../src/core/system-message-inbox-store");
const { SystemMessageDispatcher } = require("../src/core/system-message-dispatcher");

function withTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-checkin-pause-"));
  return Promise.resolve(run(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test("Cowatch pause lease refreshes, expires, and releases without changing check-in configuration", async () => {
  await withTempDir((dir) => {
    let now = 1_000;
    const filePath = path.join(dir, "checkin-pause-leases.json");
    const store = new CheckinPauseLeaseStore({ filePath, now: () => now });

    const first = store.acquire({ owner: "cowatch", reason: "watching", ttlMs: 30_000 });
    assert.equal(first.expires_at_ms, 31_000);
    assert.equal(store.isPaused(), true);

    now = 10_000;
    const refreshed = store.acquire({ owner: "cowatch", reason: "paused", ttlMs: 30_000 });
    assert.equal(refreshed.expires_at_ms, 40_000);
    assert.equal(store.activeLease("cowatch").reason, "paused");

    now = 40_001;
    assert.equal(store.isPaused(), false);

    store.acquire({ owner: "cowatch", ttlMs: 30_000 });
    assert.equal(store.release("cowatch"), true);
    assert.equal(store.isPaused(), false);
  });
});

test("system dispatcher drops only random check-ins while a Cowatch lease is active", async () => {
  await withTempDir((dir) => {
    const leaseFile = path.join(dir, "checkin-pause-leases.json");
    new CheckinPauseLeaseStore({ filePath: leaseFile }).acquire({
      owner: "cowatch",
      reason: "watching",
      ttlMs: 30_000,
    });
    const messages = [
      { id: "checkin", kind: "random_checkin" },
      { id: "current-checkin", kind: "checkin" },
      { id: "cowatch", kind: "cowatch_observation" },
      { id: "reminder", kind: "reminder" },
    ];
    const dispatcher = new SystemMessageDispatcher({
      queueStore: { drainForAccount: () => messages, hasPendingForAccount: () => true },
      config: {
        workspaceId: "default",
        workspaceRoot: dir,
        checkinPauseLeaseFile: leaseFile,
      },
      accountId: "account-1",
    });

    assert.deepEqual(dispatcher.drainPending().map((message) => message.id), ["cowatch", "reminder"]);
  });
});

test("external Cowatch events use a per-message inbox and are drained once by the main process", async () => {
  await withTempDir((dir) => {
    const inboxDir = path.join(dir, "system-message-inbox");
    const inbox = new SystemMessageInboxStore({ dirPath: inboxDir });
    const event = {
      id: "cowatch:observation-1",
      kind: "cowatch_observation",
      accountId: "account-1",
      senderId: "user-1",
      workspaceRoot: dir,
      text: "这是电影画面：门口掠过一道影子。",
      createdAt: "2026-10-31T12:00:00.000Z",
    };
    inbox.enqueue(event);
    inbox.enqueue(event);

    const dispatcher = new SystemMessageDispatcher({
      queueStore: { drainForAccount: () => [], hasPendingForAccount: () => false },
      config: {
        workspaceId: "default",
        workspaceRoot: dir,
        systemMessageInboxDir: inboxDir,
      },
      accountId: "account-1",
    });
    assert.equal(dispatcher.hasPending(), true);
    assert.deepEqual(dispatcher.drainPending().map((message) => message.id), ["cowatch:observation-1"]);
    assert.equal(dispatcher.hasPending(), false);
  });
});
