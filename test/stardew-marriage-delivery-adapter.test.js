const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createNagiBridgeDialogueAdapter } = require("../src/services/stardew-marriage-delivery-adapter");
const {
  StardewMarriageSurpriseCoordinator,
  StardewMarriageSurpriseService,
  StardewMarriageSurpriseStore,
} = require("../src/services/stardew-marriage-surprise-service");

async function startFakeNagiBridge(t, { failFirst = false } = {}) {
  const seen = new Set();
  const messages = [];
  let requestCount = 0;
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/chat/push") {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: false, error: "not found" }));
      return;
    }
    requestCount += 1;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (failFirst && requestCount === 1) {
      response.writeHead(503, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: false, error: "temporary fake bridge outage" }));
      return;
    }
    const duplicate = seen.has(body.deliveryKey);
    if (!duplicate) {
      seen.add(body.deliveryKey);
      messages.push(body);
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true, deliveryKey: body.deliveryKey, duplicate }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let closed = false;
  async function close() {
    if (closed) return;
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    closed = true;
  }
  t.after(close);
  const address = server.address();
  assert.equal(typeof address, "object");
  assert.notEqual(address.port, 7842);
  assert.notEqual(address.port, 7843);
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    messages,
    requestCount: () => requestCount,
    close,
  };
}

function createSurpriseFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-marriage-http-"));
  const definitionsFile = path.join(directory, "surprises.json");
  const stateFile = path.join(directory, "state.json");
  fs.writeFileSync(definitionsFile, JSON.stringify({
    version: 1,
    surprises: [{
      id: "first-private-line",
      priority: 10,
      when: { eventType: "day_started" },
      policy: { once: true },
      delivery: {
        kind: "dialogue",
        payload: { sender: "阿星", text: "fictional isolated test line" },
      },
    }],
  }, null, 2));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new StardewMarriageSurpriseStore({ definitionsFile, stateFile });
  return {
    service: new StardewMarriageSurpriseService({ store }),
    definitionsFile,
    stateFile,
  };
}

function context() {
  return {
    year: 1,
    season: "spring",
    dayOfMonth: 8,
    totalDays: 7,
    eventType: "day_started",
    occurrenceKey: "host:day_started:8",
  };
}

test("fake NagiBridge outage retries with the same key and commits only after HTTP confirmation", async (t) => {
  const fake = await startFakeNagiBridge(t, { failFirst: true });
  const { service, stateFile } = createSurpriseFixture(t);
  const adapter = createNagiBridgeDialogueAdapter({ baseUrl: fake.baseUrl });
  const coordinator = new StardewMarriageSurpriseCoordinator({
    service,
    deliveryAdapters: { dialogue: adapter },
  });

  const failed = await coordinator.deliverNext(context());
  assert.equal(failed.delivered, false);
  assert.equal(failed.reason, "delivery_failed");
  assert.equal(fs.existsSync(stateFile), false);

  const delivered = await coordinator.deliverNext(context());
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.deliveryKey, "first-private-line:host:day_started:8");
  assert.equal(fake.requestCount(), 2);
  assert.equal(fake.messages.length, 1);
  assert.deepEqual(fake.messages[0], {
    sender: "阿星",
    message: "fictional isolated test line",
    deliveryKey: "first-private-line:host:day_started:8",
    kind: "stardew_marriage_dialogue",
  });
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).deliveries["first-private-line"].count, 1);
});

test("fake NagiBridge deduplicates a repeated delivery key", async (t) => {
  const fake = await startFakeNagiBridge(t);
  const adapter = createNagiBridgeDialogueAdapter({ baseUrl: fake.baseUrl });
  const input = {
    deliveryKey: "same-key",
    delivery: {
      kind: "dialogue",
      payload: { sender: "阿星", text: "one visible line" },
    },
  };

  const first = await adapter(input);
  const second = await adapter(input);
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(fake.messages.length, 1);
});

test("same-process retry recovers after external success and local commit failure without another visible line", async (t) => {
  const fake = await startFakeNagiBridge(t);
  const { service, stateFile } = createSurpriseFixture(t);
  const originalCommit = service.commitDelivery.bind(service);
  let failCommit = true;
  service.commitDelivery = (...args) => {
    if (failCommit) throw new Error("simulated state replacement failure");
    return originalCommit(...args);
  };
  const coordinator = new StardewMarriageSurpriseCoordinator({
    service,
    deliveryAdapters: {
      dialogue: createNagiBridgeDialogueAdapter({ baseUrl: fake.baseUrl }),
    },
  });

  const ambiguous = await coordinator.deliverNext(context());
  assert.equal(ambiguous.reason, "commit_failed_after_delivery");
  assert.equal(ambiguous.externalDeliveryConfirmed, true);
  assert.equal(fake.messages.length, 1);
  assert.equal(fs.existsSync(stateFile), false);

  failCommit = false;
  const recovered = await coordinator.deliverNext(context());
  assert.equal(recovered.delivered, true);
  assert.equal(recovered.result.duplicate, true);
  assert.equal(fake.messages.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).deliveries["first-private-line"].count, 1);
});

test("restarting both sides after external success and local commit failure exposes the duplicate window", async (t) => {
  const firstBridge = await startFakeNagiBridge(t);
  const fixture = createSurpriseFixture(t);
  const firstService = fixture.service;
  firstService.commitDelivery = () => {
    throw new Error("simulated crash before local commit");
  };
  const firstCoordinator = new StardewMarriageSurpriseCoordinator({
    service: firstService,
    deliveryAdapters: {
      dialogue: createNagiBridgeDialogueAdapter({ baseUrl: firstBridge.baseUrl }),
    },
  });

  const ambiguous = await firstCoordinator.deliverNext(context());
  assert.equal(ambiguous.reason, "commit_failed_after_delivery");
  assert.equal(firstBridge.messages.length, 1);
  assert.equal(fs.existsSync(fixture.stateFile), false);
  await firstBridge.close();

  const restartedBridge = await startFakeNagiBridge(t);
  const restartedService = new StardewMarriageSurpriseService({
    store: new StardewMarriageSurpriseStore({
      definitionsFile: fixture.definitionsFile,
      stateFile: fixture.stateFile,
    }),
  });
  const restartedCoordinator = new StardewMarriageSurpriseCoordinator({
    service: restartedService,
    deliveryAdapters: {
      dialogue: createNagiBridgeDialogueAdapter({ baseUrl: restartedBridge.baseUrl }),
    },
  });

  const retried = await restartedCoordinator.deliverNext(context());
  assert.equal(retried.delivered, true);
  assert.equal(retried.result.duplicate, false);
  assert.equal(restartedBridge.messages.length, 1);
  assert.equal(firstBridge.messages.length + restartedBridge.messages.length, 2);
});

test("dialogue adapter validates kind, text, URL, and response keys", async () => {
  assert.throws(() => createNagiBridgeDialogueAdapter({ baseUrl: "file:///tmp/nope" }), /HTTP URL/);
  const adapter = createNagiBridgeDialogueAdapter({
    baseUrl: "http://localhost:9999",
    async requestJson() { return { ok: true, deliveryKey: "wrong" }; },
  });
  await assert.rejects(() => adapter({
    deliveryKey: "expected",
    delivery: { kind: "mail", payload: { text: "x" } },
  }), /only accepts dialogue/);
  await assert.rejects(() => adapter({
    deliveryKey: "expected",
    delivery: { kind: "dialogue", payload: {} },
  }), /Dialogue text/);
  await assert.rejects(() => adapter({
    deliveryKey: "expected",
    delivery: { kind: "dialogue", payload: { text: "hello" } },
  }), /key mismatch/);
});
