const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { createStableMailId } = require("../src/services/stardew-marriage-delivery-adapter");
const {
  buildDeliveredMailCatalog,
  createNagiBridgeMailRehydrator,
} = require("../src/services/stardew-marriage-mail-rehydrator");

function fixture() {
  return {
    definitions: {
      version: 1,
      surprises: [
        {
          id: "delivered-mail",
          delivery: { kind: "mail", payload: { sender: "阿星", title: "fixture", text: "private fixture body" } },
        },
        {
          id: "not-delivered-mail",
          delivery: { kind: "mail", payload: { text: "not delivered" } },
        },
        {
          id: "delivered-dialogue",
          delivery: { kind: "dialogue", payload: { text: "not mail" } },
        },
      ],
    },
    state: {
      version: 1,
      deliveries: {
        "delivered-mail": { count: 1, lastOccurrenceKey: "host:day_started:8" },
        "not-delivered-mail": { count: 0, lastOccurrenceKey: "" },
        "delivered-dialogue": { count: 1, lastOccurrenceKey: "host:day_started:8" },
      },
    },
  };
}

async function startFakeBridge(t, { pendingMailIds = [], registeredMailIds = [] } = {}) {
  const pending = new Set(pendingMailIds);
  const registered = new Set(registeredMailIds);
  const registrations = [];
  const server = http.createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/companion/mail/status") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        worldReady: true,
        pendingMailIds: [...pending],
        registeredMailIds: [...registered],
      }));
      return;
    }
    if (request.method === "POST" && request.url === "/companion/mail/register") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      registrations.push(body);
      registered.add(body.mailId);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true, mailId: body.mailId }));
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: false, error: "not found" }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    registrations,
  };
}

test("delivered mail catalog is recovered from definitions and the public delivery state", () => {
  const input = fixture();
  const catalog = buildDeliveredMailCatalog(input);
  const deliveryKey = "delivered-mail:host:day_started:8";

  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].surpriseId, "delivered-mail");
  assert.equal(catalog[0].deliveryKey, deliveryKey);
  assert.equal(catalog[0].mailId, createStableMailId(deliveryKey));
  assert.equal(catalog[0].text, "private fixture body");
  assert.equal(JSON.stringify(input.state).includes("private fixture body"), false);
});

test("rehydrator registers only owned pending mail whose in-memory body is missing", async (t) => {
  const input = fixture();
  const ownedId = createStableMailId("delivered-mail:host:day_started:8");
  const bridge = await startFakeBridge(t, {
    pendingMailIds: [ownedId, "unrelated_mail"],
  });
  const rehydrate = createNagiBridgeMailRehydrator({ baseUrl: bridge.baseUrl });

  const first = await rehydrate(input);
  assert.deepEqual(first.restoredMailIds, [ownedId]);
  assert.equal(first.foreignPendingCount, 1);
  assert.equal(bridge.registrations.length, 1);
  assert.equal(bridge.registrations[0].text, "private fixture body");
  assert.equal(bridge.registrations[0].queue, false);
  assert.equal(bridge.registrations[0].kind, "stardew_marriage_mail_registration");

  const second = await rehydrate(input);
  assert.deepEqual(second.restoredMailIds, []);
  assert.deepEqual(second.alreadyRegisteredMailIds, [ownedId]);
  assert.equal(bridge.registrations.length, 1);
});

test("rehydrator fails closed on malformed bridge status and mismatched registration IDs", async () => {
  const input = fixture();
  const rehydrateMalformed = createNagiBridgeMailRehydrator({
    baseUrl: "http://localhost:9999",
    async requestJson() {
      return { ok: true, worldReady: true, pendingMailIds: "not-an-array", registeredMailIds: [] };
    },
  });
  await assert.rejects(() => rehydrateMalformed(input), /pendingMailIds must be an array/);

  let calls = 0;
  const ownedId = createStableMailId("delivered-mail:host:day_started:8");
  const rehydrateMismatch = createNagiBridgeMailRehydrator({
    baseUrl: "http://localhost:9999",
    async requestJson(_url, options) {
      calls += 1;
      if (options.method === "GET") {
        return { ok: true, worldReady: true, pendingMailIds: [ownedId], registeredMailIds: [] };
      }
      return { ok: true, mailId: "wrong_mail_id" };
    },
  });
  await assert.rejects(() => rehydrateMismatch(input), /registration ID mismatch/);
  assert.equal(calls, 2);
});

test("rehydrator waits for an active world before restoring private content", async () => {
  const rehydrate = createNagiBridgeMailRehydrator({
    baseUrl: "http://localhost:9999",
    async requestJson() {
      return { ok: true, worldReady: false, pendingMailIds: [], registeredMailIds: [] };
    },
  });
  await assert.rejects(() => rehydrate(fixture()), /world is not ready/);
});
