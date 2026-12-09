const assert = require("node:assert/strict");
const test = require("node:test");

const { StardewCompanionGateway } = require("../src/services/stardew-companion-gateway");

test("Stardew companion gateway discovers target and companion by role", async () => {
  const calls = [];
  const gateway = new StardewCompanionGateway({
    stardewPorts: [7842, 7843],
    stardewRequestTimeoutMs: 800,
  }, {
    requestJson: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith(":7842/companion/state")) {
        return { ok: true, worldReady: true, player: { id: 1, name: "苏苏", isMainPlayer: true } };
      }
      if (url.endsWith(":7843/companion/state")) {
        return { ok: true, worldReady: true, player: { id: 2, name: "卫见衡", isMainPlayer: false } };
      }
      if (url.endsWith(":7843/companion/work")) {
        return { ok: true, work: { active: options.body.task } };
      }
      throw new Error(`unexpected request ${url}`);
    },
  });

  const snapshot = await gateway.getSnapshot();
  assert.equal(snapshot.target.player.name, "苏苏");
  assert.equal(snapshot.companions[0].player.name, "卫见衡");

  const delivery = await gateway.request("companion", "/companion/work", {
    method: "POST",
    body: { task: "fish" },
  });
  assert.equal(delivery.instance.port, 7843);
  assert.equal(delivery.result.work.active, "fish");
  assert.equal(calls.some((call) => call.url.endsWith(":7843/companion/work")), true);
});

test("Stardew companion gateway keeps a verified cached role during transient state failures", async () => {
  let stateAvailable = true;
  const gateway = new StardewCompanionGateway({
    stardewPorts: [7842, 7843],
  }, {
    requestJson: async (url) => {
      if (url.endsWith("/companion/state")) {
        if (!stateAvailable) throw new Error("temporary state failure");
        if (url.includes(":7842/")) {
          return { ok: true, worldReady: true, player: { id: 1, isMainPlayer: true } };
        }
        return { ok: true, worldReady: true, player: { id: 2, isMainPlayer: false } };
      }
      if (url.endsWith("/status")) return { ok: true, worldReady: true };
      throw new Error(`unexpected request ${url}`);
    },
  });

  await gateway.getSnapshot();
  stateAvailable = false;
  const companion = await gateway.resolveLiveInstance("companion");
  assert.equal(companion.port, 7843);
  assert.equal(companion.player.id, 2);
  await assert.rejects(gateway.resolveLiveInstance("unknown"), /target or companion/);
});

