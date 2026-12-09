const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  StardewMarriageSurpriseRuntime,
  createLifeCalendarAnniversaryDayProvider,
} = require("../src/services/stardew-marriage-surprise-runtime");

function createPrivateFixture(t, surprises) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-surprise-runtime-"));
  fs.writeFileSync(
    path.join(directory, "surprises.json"),
    JSON.stringify({ version: 1, surprises }, null, 2),
    "utf8",
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function createFakeBridge(t, handler) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push({ method: request.method, url: request.url, body });
    const result = await handler({ request, body, requests });
    response.statusCode = result.statusCode || 200;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(result.body || {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
  };
}

function snapshot(baseUrl, port, overrides = {}) {
  return {
    target: {
      baseUrl,
      port,
      worldReady: true,
      player: { id: 7, location: "FarmHouse", isMainPlayer: true },
      time: { year: 1, season: "spring", dayOfMonth: 8, timeOfDay: 610, weather: "sunny" },
      playerRelationship: { marriedToPlayer: true },
      ...overrides,
    },
    companions: [],
  };
}

test("surprise runtime is default-off and does not inspect private definitions", async () => {
  const runtime = new StardewMarriageSurpriseRuntime({}, {
    anniversaryDayProvider() {
      throw new Error("disabled runtime must not inspect the calendar");
    },
    createService() {
      throw new Error("disabled runtime must stay lazy");
    },
  });
  const result = await runtime.reconcile({});
  assert.deepEqual(result, {
    ok: true,
    skipped: true,
    delivered: false,
    reason: "disabled",
  });
});

test("surprise runtime injects an explicitly configured life-calendar anniversary day", async (t) => {
  const secret = "a fictional anniversary line";
  const privateDir = createPrivateFixture(t, [{
    id: "anniversary-ninety-nine",
    when: { eventType: "day_started", anniversaryDay: 99 },
    policy: { once: true },
    delivery: { kind: "dialogue", payload: { sender: "哥哥", text: secret } },
  }]);
  const bridge = await createFakeBridge(t, ({ body }) => ({
    body: { ok: true, deliveryKey: body.deliveryKey },
  }));
  const requestedIds = [];
  const anniversaryDayProvider = createLifeCalendarAnniversaryDayProvider({
    anniversaryId: "relationship-start",
    anniversaries: {
      getCount(id) {
        requestedIds.push(id);
        return { daysSince: 99 };
      },
    },
  });
  const runtime = new StardewMarriageSurpriseRuntime({
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriageSurpriseTargetRole: "target",
    stardewMarriagePrivateDir: privateDir,
  }, { anniversaryDayProvider });

  const delivered = await runtime.reconcile({
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 99, type: "day_started" }],
  });

  assert.equal(delivered.delivered, true);
  assert.equal(delivered.anniversaryDay, 99);
  assert.deepEqual(requestedIds, ["relationship-start"]);
  assert.equal(bridge.requests.length, 1);
  assert.equal(bridge.requests[0].body.message, secret);

  const duplicate = await runtime.reconcile({
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 99, type: "day_started" }],
  });
  assert.equal(duplicate.reason, "occurrence_processed");
  assert.deepEqual(requestedIds, ["relationship-start"]);
});

test("configured anniversary source fails closed before private surprise selection", async (t) => {
  const privateDir = createPrivateFixture(t, [{
    id: "must-not-deliver",
    when: { eventType: "day_started" },
    delivery: { kind: "dialogue", payload: { text: "must stay private" } },
  }]);
  const bridge = await createFakeBridge(t, () => ({ body: { ok: true } }));
  let serviceLoads = 0;
  const runtime = new StardewMarriageSurpriseRuntime({
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriageSurpriseTargetRole: "target",
    stardewMarriagePrivateDir: privateDir,
  }, {
    anniversaryDayProvider() {
      throw new Error("anniversary id missing from fixture");
    },
    createService() {
      serviceLoads += 1;
      throw new Error("private definitions must stay lazy");
    },
  });

  const result = await runtime.reconcile({
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 1, type: "day_started" }],
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "anniversary_source_failed");
  assert.match(result.error, /anniversary id missing/);
  assert.equal(serviceLoads, 0);
  assert.equal(bridge.requests.length, 0);
});

test("anniversary provider remains absent until an explicit id is configured", () => {
  assert.equal(createLifeCalendarAnniversaryDayProvider({
    anniversaries: { getCount() { throw new Error("must stay unused"); } },
    anniversaryId: "",
  }), null);
});

test("surprise runtime delivers one event through a fake bridge and keeps private text out of state", async (t) => {
  const secret = "a fictional private line for the fake bridge";
  const privateDir = createPrivateFixture(t, [{
    id: "spring-eight",
    priority: 10,
    when: { eventType: "day_started", married: true },
    policy: { once: true },
    delivery: { kind: "dialogue", payload: { sender: "哥哥", text: secret } },
  }]);
  const bridge = await createFakeBridge(t, ({ body }) => ({
    body: { ok: true, deliveryKey: body.deliveryKey },
  }));
  const runtime = new StardewMarriageSurpriseRuntime({
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriageSurpriseTargetRole: "target",
    stardewMarriagePrivateDir: privateDir,
    stardewMarriageSurpriseIntervalMs: 60_000,
  });
  const input = {
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 41, type: "day_started" }],
  };

  const delivered = await runtime.reconcile(input);
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.reason, "delivered");
  assert.equal(delivered.deliveryKey, "spring-eight:7:day_started:41");
  assert.equal(bridge.requests.length, 1);
  assert.equal(bridge.requests[0].url, "/chat/push");
  assert.equal(bridge.requests[0].body.message, secret);

  const duplicate = await runtime.reconcile(input);
  assert.equal(duplicate.reason, "occurrence_processed");
  assert.equal(bridge.requests.length, 1);

  const stateText = fs.readFileSync(path.join(privateDir, "surprise-state.json"), "utf8");
  assert.equal(stateText.includes(secret), false);
  assert.equal(JSON.parse(stateText).deliveries["spring-eight"].count, 1);
});

test("surprise runtime keeps one selected surprise per occurrence across a Cyberboss restart", async (t) => {
  const privateDir = createPrivateFixture(t, [
    {
      id: "high-priority",
      priority: 20,
      when: { eventType: "day_started" },
      policy: {},
      delivery: { kind: "dialogue", payload: { text: "high" } },
    },
    {
      id: "low-priority",
      priority: 10,
      when: { eventType: "day_started" },
      policy: {},
      delivery: { kind: "dialogue", payload: { text: "low" } },
    },
  ]);
  const bridge = await createFakeBridge(t, ({ body }) => ({
    body: { ok: true, deliveryKey: body.deliveryKey },
  }));
  const config = {
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriageSurpriseTargetRole: "target",
    stardewMarriagePrivateDir: privateDir,
  };
  const input = {
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 51, type: "day_started" }],
  };

  const firstRuntime = new StardewMarriageSurpriseRuntime(config);
  assert.equal((await firstRuntime.reconcile(input)).id, "high-priority");
  assert.equal(bridge.requests.length, 1);

  const restartedRuntime = new StardewMarriageSurpriseRuntime(config);
  const restartedResult = await restartedRuntime.reconcile(input);
  assert.equal(restartedResult.ok, true);
  assert.equal(restartedResult.skipped, true);
  assert.equal(restartedResult.reason, "occurrence_already_completed");
  assert.equal(bridge.requests.length, 1);

  const nextOccurrence = await restartedRuntime.reconcile({
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 52, type: "day_started" }],
  });
  assert.equal(nextOccurrence.id, "high-priority");
  assert.equal(bridge.requests.length, 2);
});

test("surprise runtime fails closed before creating an adapter when the target is unclear", async () => {
  const calls = [];
  const createDialogueAdapter = () => {
    calls.push("adapter");
    throw new Error("should not create adapter");
  };
  const baseConfig = {
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriagePrivateDir: "C:\\private",
  };

  const missingRole = new StardewMarriageSurpriseRuntime(baseConfig, { createDialogueAdapter });
  assert.equal((await missingRole.reconcile({})).reason, "target_role_missing");

  const notReady = new StardewMarriageSurpriseRuntime({
    ...baseConfig,
    stardewMarriageSurpriseTargetRole: "target",
  }, { createDialogueAdapter });
  assert.equal((await notReady.reconcile({
    snapshot: snapshot("http://localhost:7842", 7842, { worldReady: false }),
  })).reason, "world_not_ready");

  const remote = new StardewMarriageSurpriseRuntime({
    ...baseConfig,
    stardewMarriageSurpriseTargetRole: "target",
  }, { createDialogueAdapter });
  assert.equal((await remote.reconcile({
    snapshot: snapshot("https://example.com", 443),
  })).reason, "non_loopback_instance");
  assert.deepEqual(calls, []);
});

test("failed event delivery is throttled and then retried with the same key", async (t) => {
  const privateDir = createPrivateFixture(t, [{
    id: "retry-letter",
    when: { eventType: "day_started" },
    policy: { once: true },
    delivery: { kind: "mail", payload: { text: "fictional retry body" } },
  }]);
  let fail = true;
  const bridge = await createFakeBridge(t, ({ body }) => fail
    ? { statusCode: 503, body: { error: "fake game offline" } }
    : { body: { ok: true, deliveryKey: body.deliveryKey, mailId: body.mailId } });
  let now = 1_000;
  const runtime = new StardewMarriageSurpriseRuntime({
    stardewMarriageSurpriseRuntimeEnabled: true,
    stardewMarriageSurpriseTargetRole: "target",
    stardewMarriagePrivateDir: privateDir,
    stardewMarriageSurpriseIntervalMs: 1_000,
  }, { now: () => now });
  const input = {
    snapshot: snapshot(bridge.baseUrl, bridge.port),
    events: [{ seq: 3, type: "day_started" }],
  };

  const failed = await runtime.reconcile(input);
  assert.equal(failed.delivered, false);
  assert.equal(failed.reason, "delivery_failed");
  assert.equal(bridge.requests.length, 1);

  now = 1_500;
  assert.equal((await runtime.reconcile(input)).reason, "throttled");
  assert.equal(bridge.requests.length, 1);

  fail = false;
  now = 2_001;
  const retried = await runtime.reconcile(input);
  assert.equal(retried.delivered, true);
  assert.equal(bridge.requests.length, 2);
  assert.equal(bridge.requests[0].body.deliveryKey, bridge.requests[1].body.deliveryKey);
});
