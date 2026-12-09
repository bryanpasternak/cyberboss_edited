const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  StardewMarriageSurpriseCoordinator,
  StardewMarriageSurpriseService,
  StardewMarriageSurpriseStore,
} = require("../src/services/stardew-marriage-surprise-service");

function fixture(t, definitions = []) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-marriage-surprises-"));
  const definitionsFile = path.join(directory, "surprises.json");
  const stateFile = path.join(directory, "surprise-state.json");
  fs.writeFileSync(definitionsFile, JSON.stringify({ version: 1, surprises: definitions }, null, 2));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new StardewMarriageSurpriseStore({ definitionsFile, stateFile });
  return {
    directory,
    definitionsFile,
    stateFile,
    store,
    service: new StardewMarriageSurpriseService({ store }),
  };
}

function context(overrides = {}) {
  return {
    year: 1,
    season: "spring",
    dayOfMonth: 8,
    totalDays: 7,
    weather: "rain",
    location: "FarmHouse",
    eventType: "day_started",
    anniversaryDay: 99,
    married: true,
    companionOnline: true,
    ...overrides,
  };
}

test("private definitions match date, weather, location, relationship, and anniversary context", (t) => {
  const { service } = fixture(t, [{
    id: "day-99-rain",
    priority: 20,
    when: {
      season: "spring",
      dayOfMonth: 8,
      weather: "rain",
      location: "farmhouse",
      eventType: "day_started",
      anniversaryDay: 99,
      married: true,
      companionOnline: true,
    },
    policy: { once: true },
    delivery: { kind: "mail", payload: { text: "private surprise body" } },
  }]);

  const eligible = service.collectEligible(context());
  assert.equal(eligible.eligibleCount, 1);
  assert.equal(eligible.surprises[0].id, "day-99-rain");
  assert.equal(eligible.surprises[0].delivery.payload.text, "private surprise body");
  assert.equal(service.collectEligible(context({ weather: "sunny" })).eligibleCount, 0);
  assert.equal(service.collectEligible(context({ married: false })).eligibleCount, 0);
});

test("collecting never consumes a surprise; only a successful commit does", (t) => {
  const { service } = fixture(t, [{
    id: "first-letter",
    when: { eventType: "day_started" },
    policy: { once: true },
    delivery: { kind: "mail", payload: { text: "only once" } },
  }]);

  assert.equal(service.collectEligible(context()).eligibleCount, 1);
  assert.equal(service.collectEligible(context()).eligibleCount, 1);
  const committed = service.commitDelivery("first-letter", context(), Date.parse("2026-10-29T09:00:00+08:00"));
  assert.equal(committed.count, 1);
  assert.equal(service.collectEligible(context({ occurrenceKey: "next-day", totalDays: 8 })).eligibleCount, 0);
});

test("the same occurrence cannot deliver twice even when the surprise is reusable", (t) => {
  const { service } = fixture(t, [{
    id: "rainy-home",
    when: { weather: "rain", location: "farmhouse" },
    policy: {},
    delivery: { kind: "dialogue", payload: { text: "welcome home" } },
  }]);

  service.commitDelivery("rainy-home", context(), 1000);
  assert.equal(service.collectEligible(context()).eligibleCount, 0);
  assert.equal(service.collectEligible(context({ occurrenceKey: "spring:9:rain", totalDays: 8 })).eligibleCount, 1);
});

test("one completed occurrence suppresses lower-priority surprises after a service restart", (t) => {
  const { store, service } = fixture(t, [
    {
      id: "first-choice",
      priority: 20,
      when: { weather: "rain" },
      policy: {},
      delivery: { kind: "dialogue", payload: { text: "first" } },
    },
    {
      id: "second-choice",
      priority: 10,
      when: { weather: "rain" },
      policy: {},
      delivery: { kind: "dialogue", payload: { text: "second" } },
    },
  ]);

  service.commitDelivery("first-choice", context(), 1000);
  const restarted = new StardewMarriageSurpriseService({ store });
  const sameOccurrence = restarted.collectEligible(context());
  assert.equal(sameOccurrence.eligibleCount, 0);
  assert.equal(sameOccurrence.completedOccurrence.surpriseId, "first-choice");
  assert.throws(
    () => restarted.commitDelivery("second-choice", context(), 2000),
    /occurrence already completed by first-choice/,
  );

  const nextOccurrence = restarted.collectEligible(context({ occurrenceKey: "next-rain", totalDays: 8 }));
  assert.deepEqual(nextOccurrence.surprises.map((item) => item.id), ["first-choice", "second-choice"]);
});

test("completed occurrence history is bounded and keeps the newest 256 entries", (t) => {
  const { service } = fixture(t, [{
    id: "daily-note",
    when: {},
    policy: {},
    delivery: { kind: "dialogue", payload: {} },
  }]);

  for (let index = 0; index < 257; index += 1) {
    service.commitDelivery(
      "daily-note",
      context({ occurrenceKey: `event-${index}`, totalDays: index }),
      1000 + index,
    );
  }

  const ledger = service.getLedger();
  assert.equal(Object.keys(ledger.occurrences).length, 256);
  assert.equal(ledger.occurrences["event-0"], undefined);
  assert.equal(ledger.occurrences["event-256"].surpriseId, "daily-note");
});

test("cooldowns and maximum delivery counts are enforced with stable priority order", (t) => {
  const { service } = fixture(t, [
    {
      id: "low-priority",
      priority: 1,
      when: { weather: "rain" },
      policy: {},
      delivery: { kind: "dialogue", payload: {} },
    },
    {
      id: "high-priority",
      priority: 10,
      when: { weather: "rain" },
      policy: { cooldownDays: 3, maxDeliveries: 2 },
      delivery: { kind: "gift", payload: { item: "shell" } },
    },
  ]);

  assert.deepEqual(service.collectEligible(context()).surprises.map((item) => item.id), [
    "high-priority",
    "low-priority",
  ]);
  service.commitDelivery("high-priority", context(), 1000);
  assert.equal(service.collectEligible(context({ occurrenceKey: "day-8", totalDays: 8 })).surprises.some((item) => item.id === "high-priority"), false);
  assert.equal(service.collectEligible(context({ occurrenceKey: "day-10", totalDays: 10 })).surprises.some((item) => item.id === "high-priority"), true);
  service.commitDelivery("high-priority", context({ occurrenceKey: "day-10", totalDays: 10 }), 2000);
  assert.equal(service.collectEligible(context({ occurrenceKey: "day-14", totalDays: 14 })).surprises.some((item) => item.id === "high-priority"), false);
});

test("the public ledger never copies private surprise payloads and keeps a backup", (t) => {
  const secret = "a private line only Su苏 should encounter in game";
  const { service, stateFile } = fixture(t, [{
    id: "private-letter",
    when: {},
    policy: { maxDeliveries: 2 },
    delivery: { kind: "mail", payload: { text: secret } },
  }]);

  service.commitDelivery("private-letter", context({ occurrenceKey: "one" }), 1000);
  service.commitDelivery("private-letter", context({ occurrenceKey: "two", totalDays: 8 }), 2000);

  const stateText = fs.readFileSync(stateFile, "utf8");
  const backupText = fs.readFileSync(`${stateFile}.bak`, "utf8");
  assert.equal(stateText.includes(secret), false);
  assert.equal(backupText.includes(secret), false);
  assert.equal(Object.values(JSON.parse(stateText).occurrences).some((entry) => JSON.stringify(entry).includes(secret)), false);
  assert.equal(JSON.parse(stateText).deliveries["private-letter"].count, 2);
  assert.equal(JSON.parse(backupText).deliveries["private-letter"].count, 1);
});

test("corrupt private definitions fail loudly without replacing the source file", (t) => {
  const { definitionsFile, service } = fixture(t);
  fs.writeFileSync(definitionsFile, "{ broken private file", "utf8");
  assert.throws(() => service.collectEligible(context()), /could not be read/);
  assert.equal(fs.readFileSync(definitionsFile, "utf8"), "{ broken private file");
});

test("disabled surprises stay hidden and cooldowns fail closed without total day evidence", (t) => {
  const { service } = fixture(t, [
    {
      id: "disabled-letter",
      enabled: false,
      when: {},
      policy: {},
      delivery: { kind: "mail", payload: {} },
    },
    {
      id: "cooldown-letter",
      when: {},
      policy: { cooldownDays: 3 },
      delivery: { kind: "mail", payload: {} },
    },
  ]);

  assert.deepEqual(service.collectEligible(context()).surprises.map((item) => item.id), ["cooldown-letter"]);
  service.commitDelivery("cooldown-letter", context(), 1000);
  assert.equal(service.collectEligible(context({ occurrenceKey: "unknown-day", totalDays: null })).eligibleCount, 0);
  assert.throws(() => service.commitDelivery("disabled-letter", context(), 2000), /disabled/);
});

test("unknown relationship evidence does not match either married or unmarried triggers", (t) => {
  const { service } = fixture(t, [
    {
      id: "married-only",
      when: { married: true },
      policy: {},
      delivery: { kind: "mail", payload: {} },
    },
    {
      id: "unmarried-only",
      when: { married: false },
      policy: {},
      delivery: { kind: "mail", payload: {} },
    },
  ]);
  const unknown = context();
  delete unknown.married;
  assert.equal(service.collectEligible(unknown).eligibleCount, 0);
});

test("coordinator commits only after confirmed delivery and retries a failed adapter", async (t) => {
  const { service } = fixture(t, [{
    id: "letter",
    priority: 5,
    when: {},
    policy: { once: true },
    delivery: { kind: "mail", payload: { text: "private" } },
  }]);
  const calls = [];
  let shouldFail = true;
  const coordinator = new StardewMarriageSurpriseCoordinator({
    service,
    deliveryAdapters: {
      async mail(input) {
        calls.push(input);
        if (shouldFail) throw new Error("game offline");
        return { ok: true, messageId: "mail-1" };
      },
    },
  });

  const failed = await coordinator.deliverNext(context());
  assert.equal(failed.delivered, false);
  assert.equal(failed.reason, "delivery_failed");
  assert.equal(service.getLedger().deliveries.letter, undefined);

  shouldFail = false;
  const delivered = await coordinator.deliverNext(context());
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.deliveryKey, "letter:1:spring:8:day_started");
  assert.equal(service.getLedger().deliveries.letter.count, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].deliveryKey, calls[1].deliveryKey);
});

test("coordinator exposes the external-success local-commit failure window without claiming completion", async (t) => {
  const { service } = fixture(t, [{
    id: "visible-before-commit",
    when: {},
    policy: { once: true },
    delivery: { kind: "dialogue", payload: { text: "fictional" } },
  }]);
  service.commitDelivery = () => {
    throw new Error("simulated local ledger write failure");
  };
  const coordinator = new StardewMarriageSurpriseCoordinator({
    service,
    deliveryAdapters: {
      async dialogue() {
        return { ok: true, duplicate: false };
      },
    },
  });

  const result = await coordinator.deliverNext(context());
  assert.equal(result.delivered, false);
  assert.equal(result.externalDeliveryConfirmed, true);
  assert.equal(result.reason, "commit_failed_after_delivery");
  assert.equal(result.deliveryKey, "visible-before-commit:1:spring:8:day_started");
  assert.match(result.error, /simulated local ledger write failure/);
  assert.deepEqual(service.getLedger().deliveries, {});
});

test("coordinator leaves unsupported and unconfirmed deliveries uncommitted", async (t) => {
  const { service } = fixture(t, [
    {
      id: "unsupported",
      priority: 10,
      when: { eventType: "manual" },
      policy: {},
      delivery: { kind: "scene", payload: {} },
    },
    {
      id: "unconfirmed",
      priority: 5,
      when: { eventType: "day_started" },
      policy: {},
      delivery: { kind: "mail", payload: {} },
    },
  ]);
  const coordinator = new StardewMarriageSurpriseCoordinator({
    service,
    deliveryAdapters: {
      async mail() { return { ok: false }; },
    },
  });

  const unsupported = await coordinator.deliverNext(context({ eventType: "manual" }));
  assert.equal(unsupported.reason, "unsupported_delivery_kind");
  const unconfirmed = await coordinator.deliverNext(context());
  assert.equal(unconfirmed.reason, "delivery_not_confirmed");
  assert.deepEqual(service.getLedger().deliveries, {});
});

test("missing private definitions are an empty jar, not an invented surprise", (t) => {
  const { directory, definitionsFile } = fixture(t);
  fs.unlinkSync(definitionsFile);
  const service = new StardewMarriageSurpriseService({
    store: new StardewMarriageSurpriseStore({
      definitionsFile,
      stateFile: path.join(directory, "empty-state.json"),
    }),
  });
  assert.equal(service.collectEligible(context()).eligibleCount, 0);
});
