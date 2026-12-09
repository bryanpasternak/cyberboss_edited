const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  createNagiBridgeMailAdapter,
  createStableMailId,
} = require("../src/services/stardew-marriage-delivery-adapter");
const {
  StardewMarriageSurpriseCoordinator,
  StardewMarriageSurpriseService,
  StardewMarriageSurpriseStore,
} = require("../src/services/stardew-marriage-surprise-service");

async function startFakeMailBridge(t, { persistentMailIds = new Set() } = {}) {
  const visibleMail = [];
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/companion/mail") {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: false, error: "not found" }));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const duplicate = persistentMailIds.has(body.mailId);
    if (!duplicate) {
      persistentMailIds.add(body.mailId);
      visibleMail.push(body);
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      ok: true,
      mailId: body.mailId,
      deliveryKey: body.deliveryKey,
      duplicate,
    }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let closed = false;
  async function close() {
    if (closed) return;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    closed = true;
  }
  t.after(close);
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    visibleMail,
    persistentMailIds,
    close,
  };
}

function createMailFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-marriage-mail-"));
  const definitionsFile = path.join(directory, "surprises.json");
  const stateFile = path.join(directory, "state.json");
  fs.writeFileSync(definitionsFile, JSON.stringify({
    version: 1,
    surprises: [{
      id: "first-private-mail",
      priority: 10,
      when: { eventType: "day_started" },
      policy: { once: true },
      delivery: {
        kind: "mail",
        payload: {
          sender: "阿星",
          title: "isolated fixture",
          text: "fictional isolated mail body",
        },
      },
    }],
  }, null, 2));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, definitionsFile, stateFile };
}

function createService({ definitionsFile, stateFile }) {
  return new StardewMarriageSurpriseService({
    store: new StardewMarriageSurpriseStore({ definitionsFile, stateFile }),
  });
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

test("mail adapter derives a stable opaque mail ID and validates echoed identifiers", async () => {
  const key = "first-private-mail:host:day_started:8";
  const expectedMailId = createStableMailId(key);
  assert.equal(expectedMailId, createStableMailId(key));
  assert.match(expectedMailId, /^cyberboss_marriage_[a-f0-9]{32}$/);

  let sentBody = null;
  const adapter = createNagiBridgeMailAdapter({
    baseUrl: "http://localhost:9999",
    async requestJson(_url, { body }) {
      sentBody = body;
      return { ok: true, mailId: body.mailId, deliveryKey: body.deliveryKey };
    },
  });
  const result = await adapter({
    deliveryKey: key,
    delivery: { kind: "mail", payload: { text: "fixture", title: "title" } },
  });

  assert.equal(result.ok, true);
  assert.equal(result.mailId, expectedMailId);
  assert.equal(sentBody.mailId, expectedMailId);
  assert.equal(sentBody.kind, "stardew_marriage_mail");
  assert.equal(sentBody.text, "fixture");
});

test("a persistent game mail ID prevents a second visible mail after both bridge and Cyberboss restart", async (t) => {
  const persistentMailIds = new Set();
  const fixture = createMailFixture(t);
  const firstBridge = await startFakeMailBridge(t, { persistentMailIds });
  const firstService = createService(fixture);
  firstService.commitDelivery = () => {
    throw new Error("simulated crash before local commit");
  };
  const firstCoordinator = new StardewMarriageSurpriseCoordinator({
    service: firstService,
    deliveryAdapters: {
      mail: createNagiBridgeMailAdapter({ baseUrl: firstBridge.baseUrl }),
    },
  });

  const ambiguous = await firstCoordinator.deliverNext(context());
  assert.equal(ambiguous.reason, "commit_failed_after_delivery");
  assert.equal(firstBridge.visibleMail.length, 1);
  assert.equal(fs.existsSync(fixture.stateFile), false);
  const firstMailId = ambiguous.result.mailId;
  await firstBridge.close();

  const restartedBridge = await startFakeMailBridge(t, { persistentMailIds });
  const restartedCoordinator = new StardewMarriageSurpriseCoordinator({
    service: createService(fixture),
    deliveryAdapters: {
      mail: createNagiBridgeMailAdapter({ baseUrl: restartedBridge.baseUrl }),
    },
  });
  const recovered = await restartedCoordinator.deliverNext(context());

  assert.equal(recovered.delivered, true);
  assert.equal(recovered.result.duplicate, true);
  assert.equal(recovered.result.mailId, firstMailId);
  assert.equal(restartedBridge.visibleMail.length, 0);
  assert.equal(persistentMailIds.size, 1);
  assert.equal(JSON.parse(fs.readFileSync(fixture.stateFile, "utf8")).deliveries["first-private-mail"].count, 1);
});

test("mail adapter rejects wrong kinds, invalid explicit IDs, and mismatched responses", async () => {
  assert.throws(() => createNagiBridgeMailAdapter({ baseUrl: "file:///tmp/nope" }), /HTTP URL/);
  const adapter = createNagiBridgeMailAdapter({
    baseUrl: "http://localhost:9999",
    async requestJson(_url, { body }) {
      return { ok: true, mailId: `${body.mailId}-wrong`, deliveryKey: body.deliveryKey };
    },
  });
  await assert.rejects(() => adapter({
    deliveryKey: "key",
    delivery: { kind: "dialogue", payload: { text: "x" } },
  }), /only accepts mail/);
  await assert.rejects(() => adapter({
    deliveryKey: "key",
    delivery: { kind: "mail", payload: { text: "x", mailId: "bad id" } },
  }), /Mail ID may contain/);
  await assert.rejects(() => adapter({
    deliveryKey: "key",
    delivery: { kind: "mail", payload: { text: "x" } },
  }), /mail ID mismatch/);
});
