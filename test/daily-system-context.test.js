const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CyberbossApp } = require("../src/core/app");
const { createLifeCalendarServices } = require("../src/services/life-calendar");

function fixture(t, now) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-daily-context-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const create = () => createLifeCalendarServices({
    projectRoot: path.resolve(__dirname, ".."),
    stateDir,
    now,
  });
  return { stateDir, create };
}

test("first system turn gets daily context and a restart does not repeat it", (t) => {
  let instant = "2026-10-05T01:00:00.000Z";
  const now = () => new Date(instant);
  const { create } = fixture(t, now);
  const services = create();
  services.anniversaries.create({ id: "ours", name: "我们的纪念日", startDate: "2026-07-30" });

  const claim = services.dailySystemContext.preview({
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
  });
  assert.equal(claim.date, "2026-10-05");
  assert.match(claim.text, /2026-10-05 星期一/);
  assert.match(claim.text, /国庆节假期，放假/);
  assert.match(claim.text, /我们的纪念日第 68 天/);

  assert.equal(services.dailySystemContext.commit(claim), true);
  const restarted = create();
  assert.equal(restarted.dailySystemContext.preview({
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
  }), null);

  instant = "2026-10-06T01:00:00.000Z";
  assert.equal(restarted.dailySystemContext.preview({
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
  }).date, "2026-10-06");
});

test("tomorrow preview names real festivals without treating each holiday continuation as a new festival", (t) => {
  const midAutumnEve = fixture(t, () => new Date("2026-09-24T04:00:00.000Z")).create();
  const festivalClaim = midAutumnEve.dailySystemContext.preview({
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
  });
  assert.match(festivalClaim.text, /明天的节日：中秋节/);

  const nationalHolidayContinuation = fixture(t, () => new Date("2026-10-05T04:00:00.000Z")).create();
  const continuationClaim = nationalHolidayContinuation.dailySystemContext.preview({
    accountId: "account-1",
    senderId: "susu",
    workspaceRoot: "C:\\workspace",
  });
  assert.match(continuationClaim.text, /2026-10-06 星期二; 国庆节假期，放假/);
  assert.doesNotMatch(continuationClaim.text, /明天的节日：/);
});

test("system dispatch commits the daily marker only after the runtime accepts the turn", async () => {
  const commits = [];
  const dispatchedTexts = [];
  let accepted = false;
  const claim = { date: "2026-10-05", target: {}, text: "DAILY CONTEXT" };
  const appLike = {
    resolveChannelForSender() { return null; },
    channelAdapter: { getKnownContextTokens() { return {}; } },
    systemMessageDispatcher: {
      buildPreparedMessage() {
        return {
          workspaceId: "default",
          accountId: "account-1",
          senderId: "susu",
          workspaceRoot: "C:\\workspace",
          text: "SYSTEM ACTION MODE",
        };
      },
    },
    runtimeAdapter: {
      getSessionStore() {
        return { buildBindingKey() { return "binding-1"; } };
      },
    },
    isTurnDispatchBlocked() { return false; },
    projectServices: {
      lifeCalendar: {
        dailySystemContext: {
          preview() { return claim; },
          commit(value) { commits.push(value); },
        },
      },
    },
    async dispatchPreparedTurn({ prepared }) {
      dispatchedTexts.push(prepared.text);
      return accepted;
    },
  };

  assert.equal(await CyberbossApp.prototype.dispatchSystemMessage.call(appLike, { senderId: "susu" }), false);
  assert.match(dispatchedTexts[0], /SYSTEM ACTION MODE[\s\S]*DAILY CONTEXT/);
  assert.equal(commits.length, 0);

  accepted = true;
  assert.equal(await CyberbossApp.prototype.dispatchSystemMessage.call(appLike, { senderId: "susu" }), true);
  assert.equal(commits.length, 1);
  assert.equal(commits[0], claim);
});
