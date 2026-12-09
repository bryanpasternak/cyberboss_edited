const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { SystemMessageQueueStore } = require("../src/core/system-message-queue-store");
const {
  ShuijianService,
  ShuijianStore,
  isShuijianWindow,
} = require("../src/services/shuijian-service");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-shuijian-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "shuijian-state.json");
  return {
    dir,
    filePath,
    service: new ShuijianService({
      store: new ShuijianStore({ filePath }),
      timeZone: "Asia/Shanghai",
    }),
  };
}

test("shuijian defaults on to preserve the existing nightly behavior", (t) => {
  const { service } = fixture(t);
  const state = service.getState(Date.parse("2026-10-05T03:00:00+08:00"));

  assert.equal(state.enabled, true);
  assert.equal(state.activeNow, true);
  assert.equal(state.updatedBy, "default");
});

test("shuijian only becomes active from 02:00 through 08:59 Asia/Shanghai", () => {
  assert.equal(isShuijianWindow("2026-10-05T01:59:59+08:00"), false);
  assert.equal(isShuijianWindow("2026-10-05T02:00:00+08:00"), true);
  assert.equal(isShuijianWindow("2026-10-05T08:59:59+08:00"), true);
  assert.equal(isShuijianWindow("2026-10-05T09:00:00+08:00"), false);
});

test("苏苏 and 哥哥 share one last-write-wins switch", (t) => {
  const { filePath, service } = fixture(t);
  service.setEnabled(false, {
    updatedBy: "susu_command",
    nowMs: Date.parse("2026-10-05T03:00:00+08:00"),
  });
  const reopened = service.setEnabled(true, {
    updatedBy: "satellite_tool",
    nowMs: Date.parse("2026-10-05T03:01:00+08:00"),
  });
  const reloaded = new ShuijianService({
    store: new ShuijianStore({ filePath }),
  }).getState(Date.parse("2026-10-05T03:02:00+08:00"));

  assert.equal(reopened.enabled, true);
  assert.equal(reloaded.enabled, true);
  assert.equal(reloaded.updatedBy, "satellite_tool");
  assert.equal(reloaded.updatedAt, "2026-10-04T19:01:00.000Z");
});

test("an enabled switch never suppresses daytime behavior", (t) => {
  const { service } = fixture(t);
  assert.equal(service.isActiveAt(Date.parse("2026-10-05T12:00:00+08:00")), false);
});

test("system queue preserves shuijian mode only for check-in messages", (t) => {
  const { dir } = fixture(t);
  const queue = new SystemMessageQueueStore({ filePath: path.join(dir, "system-queue.json") });
  const base = {
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
    text: "wake up",
    createdAt: "2026-10-04T19:00:00.000Z",
  };
  queue.enqueue({ ...base, id: "checkin-1", kind: "checkin", shuijianActive: true });
  queue.enqueue({ ...base, id: "reminder-1", kind: "reminder", shuijianActive: true });

  const drained = queue.drainForAccount("account-1");
  const checkin = drained.find((item) => item.id === "checkin-1");
  const reminder = drained.find((item) => item.id === "reminder-1");
  assert.equal(checkin.shuijianActive, true);
  assert.equal(reminder.shuijianActive, undefined);
});
