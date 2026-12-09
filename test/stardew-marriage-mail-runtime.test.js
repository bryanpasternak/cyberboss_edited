const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createStardewMarriageMailRuntime,
  isLoopbackHttpUrl,
  resolveSnapshotInstance,
} = require("../src/services/stardew-marriage-mail-runtime");

function deliveredMailInput() {
  return {
    definitions: {
      version: 1,
      surprises: [{
        id: "mail-one",
        delivery: { kind: "mail", payload: { text: "private fixture" } },
      }],
    },
    state: {
      version: 1,
      deliveries: {
        "mail-one": { count: 1, lastOccurrenceKey: "host:day:8" },
      },
    },
  };
}

function targetSnapshot(overrides = {}) {
  return {
    target: {
      baseUrl: "http://localhost:7842",
      port: 7842,
      worldReady: true,
      player: { id: 1, isMainPlayer: true },
      ...overrides,
    },
    companions: [],
  };
}

test("mail runtime stays disabled and requires an explicit target role", async () => {
  let loads = 0;
  const disabled = createStardewMarriageMailRuntime({
    stardewMarriagePrivateDir: "C:\\private",
    stardewMarriageMailTargetRole: "target",
  }, {
    loadPrivateState() { loads += 1; return deliveredMailInput(); },
  });
  assert.equal((await disabled.reconcile({ snapshot: targetSnapshot() })).reason, "disabled");

  const missingRole = createStardewMarriageMailRuntime({
    stardewMarriageMailRuntimeEnabled: true,
    stardewMarriagePrivateDir: "C:\\private",
  }, {
    loadPrivateState() { loads += 1; return deliveredMailInput(); },
  });
  assert.equal((await missingRole.reconcile({ snapshot: targetSnapshot() })).reason, "target_role_missing");
  assert.equal(loads, 0);
});

test("mail runtime rehydrates one explicit localhost target and throttles repeated ticks", async () => {
  let now = Date.parse("2026-11-03T00:00:00.000Z");
  const factories = [];
  const inputs = [];
  const runtime = createStardewMarriageMailRuntime({
    stardewMarriageMailRuntimeEnabled: true,
    stardewMarriageMailTargetRole: "target",
    stardewMarriagePrivateDir: "C:\\private",
    stardewMarriageMailIntervalMs: 60_000,
    stardewRequestTimeoutMs: 1_234,
  }, {
    now: () => now,
    loadPrivateState: deliveredMailInput,
    createRehydrator(options) {
      factories.push(options);
      return async (input) => {
        inputs.push(input);
        return { restoredMailIds: ["opaque_mail_id"] };
      };
    },
  });

  const first = await runtime.reconcile({ snapshot: targetSnapshot() });
  assert.equal(first.ok, true);
  assert.equal(first.reason, "reconciled");
  assert.equal(first.targetRole, "target");
  assert.equal(first.port, 7842);
  assert.deepEqual(first.result.restoredMailIds, ["opaque_mail_id"]);
  assert.deepEqual(factories, [{ baseUrl: "http://localhost:7842", timeoutMs: 1_234 }]);
  assert.equal(inputs.length, 1);

  const throttled = await runtime.reconcile({ snapshot: targetSnapshot() });
  assert.equal(throttled.reason, "throttled");
  assert.equal(inputs.length, 1);

  now += 60_000;
  assert.equal((await runtime.reconcile({ snapshot: targetSnapshot() })).reason, "reconciled");
  assert.equal(inputs.length, 2);
});

test("mail runtime fails closed for ambiguous, offline, unready, and non-loopback instances", async () => {
  const baseConfig = {
    stardewMarriageMailRuntimeEnabled: true,
    stardewMarriagePrivateDir: "C:\\private",
    stardewMarriageMailIntervalMs: 1,
  };
  let now = 1_000;
  const runtime = (role) => createStardewMarriageMailRuntime({
    ...baseConfig,
    stardewMarriageMailTargetRole: role,
  }, {
    now: () => now++,
    loadPrivateState() { throw new Error("must not load private content"); },
  });

  assert.equal((await runtime("target").reconcile({ snapshot: { target: null } })).reason, "target_offline");
  assert.equal((await runtime("target").reconcile({ snapshot: targetSnapshot({ worldReady: false }) })).reason, "world_not_ready");
  assert.equal((await runtime("target").reconcile({ snapshot: targetSnapshot({ baseUrl: "https://example.com" }) })).reason, "non_loopback_instance");
  assert.equal((await runtime("companion").reconcile({ snapshot: { companions: [] } })).reason, "companion_offline");
  assert.equal((await runtime("companion").reconcile({
    snapshot: { companions: [targetSnapshot().target, { ...targetSnapshot().target, port: 7843 }] },
  })).reason, "companion_ambiguous");
});

test("mail runtime skips bridge calls when no delivered mail exists and reports private read failures", async () => {
  let factories = 0;
  const empty = createStardewMarriageMailRuntime({
    stardewMarriageMailRuntimeEnabled: true,
    stardewMarriageMailTargetRole: "target",
    stardewMarriagePrivateDir: "C:\\private",
  }, {
    loadPrivateState() { return { definitions: { surprises: [] }, state: { deliveries: {} } }; },
    createRehydrator() { factories += 1; return async () => ({}); },
  });
  assert.equal((await empty.reconcile({ snapshot: targetSnapshot() })).reason, "no_delivered_mail");
  assert.equal(factories, 0);

  const broken = createStardewMarriageMailRuntime({
    stardewMarriageMailRuntimeEnabled: true,
    stardewMarriageMailTargetRole: "target",
    stardewMarriagePrivateDir: "C:\\private",
  }, {
    loadPrivateState() { throw new Error("private fixture is corrupt"); },
  });
  const failure = await broken.reconcile({ snapshot: targetSnapshot() });
  assert.equal(failure.ok, false);
  assert.equal(failure.reason, "reconciliation_failed");
  assert.match(failure.error, /private fixture is corrupt/);
});

test("snapshot role resolution and loopback URL checks stay explicit", () => {
  const target = targetSnapshot().target;
  assert.equal(resolveSnapshotInstance({ target }, "target").instance, target);
  assert.equal(resolveSnapshotInstance({ companions: [target] }, "companion").instance, target);
  assert.equal(isLoopbackHttpUrl("http://localhost:7842"), true);
  assert.equal(isLoopbackHttpUrl("http://127.0.0.1:7842"), true);
  assert.equal(isLoopbackHttpUrl("https://localhost:7842"), false);
  assert.equal(isLoopbackHttpUrl("http://example.com:7842"), false);
});
