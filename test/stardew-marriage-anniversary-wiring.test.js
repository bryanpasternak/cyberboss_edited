const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { readConfig } = require("../src/core/config");
const { createProjectTooling } = require("../src/tools/create-project-tooling");

test("project tooling wires an explicit life-calendar anniversary id into the surprise runtime", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-anniversary-wiring-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const calendarDir = path.join(stateDir, "life-calendar");
  fs.mkdirSync(calendarDir, { recursive: true });
  fs.writeFileSync(path.join(calendarDir, "anniversaries.json"), JSON.stringify({
    schemaVersion: 1,
    items: [{
      id: "relationship-start",
      name: "fixture relationship day",
      startDate: "2000-01-01",
      calendar: "gregorian",
      countingRule: "inclusive",
      repeat: "none",
      createdAt: "2000-01-01T00:00:00.000Z",
      updatedAt: "2000-01-01T00:00:00.000Z",
    }],
  }, null, 2));

  const previousStateDir = process.env.CYBERBOSS_STATE_DIR;
  const previousAnniversaryId = process.env.CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID;
  process.env.CYBERBOSS_STATE_DIR = stateDir;
  process.env.CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID = "relationship-start";
  const config = readConfig();
  restoreEnv("CYBERBOSS_STATE_DIR", previousStateDir);
  restoreEnv("CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID", previousAnniversaryId);

  const channel = {
    describe() { return { id: "weixin" }; },
    async sendText() {},
  };
  const { services } = createProjectTooling(config, {
    channels: new Map([["weixin", channel]]),
    channelAdapter: channel,
    stardewCompanionService: {},
    stardewMarriageMailRuntime: {},
  });

  assert.equal(config.stardewMarriageAnniversaryId, "relationship-start");
  assert.equal(typeof services.stardewMarriageSurpriseRuntime.anniversaryDayProvider, "function");
  assert.ok(await services.stardewMarriageSurpriseRuntime.anniversaryDayProvider() > 0);
});

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
