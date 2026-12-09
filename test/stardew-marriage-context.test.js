const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildStardewMarriageSurpriseContext,
  deriveTotalDays,
} = require("../src/services/stardew-marriage-context");

test("Stardew observations become a deterministic surprise context", () => {
  const context = buildStardewMarriageSurpriseContext({
    snapshot: {
      target: {
        player: { id: 10, location: "FarmHouse" },
        time: {
          year: 2,
          season: "Fall",
          dayOfMonth: 7,
          timeOfDay: 930,
          weather: "Rain",
        },
        playerRelationship: { marriedToPlayer: true },
      },
      companions: [{ player: { id: 20, name: "阿星" } }],
    },
    events: [{ seq: 44, type: "day_started" }],
    anniversaryDay: 99,
  });

  assert.deepEqual(context, {
    year: 2,
    season: "fall",
    dayOfMonth: 7,
    totalDays: 174,
    weather: "rain",
    location: "FarmHouse",
    eventType: "day_started",
    anniversaryDay: 99,
    married: true,
    companionOnline: true,
    occurrenceKey: "10:day_started:44",
  });
});

test("unknown relationship and companion evidence stay unknown instead of becoming false", () => {
  const context = buildStardewMarriageSurpriseContext({
    snapshot: {
      target: {
        player: { location: "Farm" },
        time: { season: "spring", dayOfMonth: 1 },
      },
    },
  });

  assert.equal(context.married, null);
  assert.equal(context.companionOnline, null);
  assert.equal(context.totalDays, null);
});

test("an explicit relationship override wins over the observed player relationship", () => {
  const context = buildStardewMarriageSurpriseContext({
    snapshot: {
      target: {
        player: {},
        time: {},
        playerRelationship: { marriedToPlayer: true },
      },
      companions: [],
    },
    relationship: { married: false },
  });
  assert.equal(context.married, false);
});

test("an explicitly empty companion list is known offline", () => {
  const context = buildStardewMarriageSurpriseContext({
    snapshot: {
      target: { player: {}, time: {} },
      companions: [],
    },
    relationship: { married: false },
  });
  assert.equal(context.companionOnline, false);
  assert.equal(context.married, false);
});

test("total day derivation covers all seasons and rejects incomplete dates", () => {
  assert.equal(deriveTotalDays({ year: 1, season: "spring", dayOfMonth: 1 }), 0);
  assert.equal(deriveTotalDays({ year: 1, season: "winter", dayOfMonth: 28 }), 111);
  assert.equal(deriveTotalDays({ year: 2, season: "spring", dayOfMonth: 1 }), 112);
  assert.equal(deriveTotalDays({ year: 1, season: "monsoon", dayOfMonth: 1 }), null);
  assert.equal(deriveTotalDays({ year: 1, season: "spring", dayOfMonth: 29 }), null);
});
