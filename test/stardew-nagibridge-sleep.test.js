const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const source = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);

test("companion bedtime follows a confirmed host sleep after observing the host awake", () => {
  assert.match(source, /private bool _companionObservedHostAwakeThisDay;/);
  assert.match(source, /if \(!hostIsInBed\)\s*\{\s*_companionObservedHostAwakeThisDay = true;/);
  assert.match(source, /Game1\.netReady\.GetNumberReady\("sleep"\)/);
  assert.match(source, /if \(!IsHostSleepConfirmed\(\)\)\s*return;/);
  assert.match(source, /if \(!_companionObservedHostAwakeThisDay && Game1\.timeOfDay < earliestTime\)/);
  assert.doesNotMatch(source, /Game1\.timeOfDay < earliestTime\s*\|\|\s*!Game1\.MasterPlayer\.isInBed\.Value/);
});

test("companion sleep uses Stardew multiplayer readiness instead of replaying Sleep_Yes", () => {
  assert.match(source, /Game1\.netReady\.SetLocalReady\("sleep", true\);/);
  assert.doesNotMatch(source, /answerDialogueAction\("Sleep_Yes"/);
});

test("companion state exposes both host and local in-bed flags for live validation", () => {
  assert.match(source, /isInBed = local\.isInBed\.Value/);
  assert.match(source, /hostIsInBed = master\?\.isInBed\.Value/);
  assert.match(source, /sleepReadyCount = GetSleepReadyCount\(\)/);
  assert.match(source, /observedHostAwakeThisDay = _companionObservedHostAwakeThisDay/);
});

test("married farmhands sleep and wake in the online player spouse farmhouse", () => {
  assert.match(source, /ResolveCompanionSleepTarget\(Farmer farmer\)/);
  assert.match(source, /GetOnlinePlayerSpouse\(farmer\)/);
  assert.match(source, /spouseFarmHouse\.GetPlayerBedSpot\(\)/);
  assert.match(source, /sharedWithSpouse = target\.SharedWithSpouse/);
  assert.match(source, /ScheduleMarriedCompanionMorningHome\(0\)/);
  assert.match(source, /ScheduleMarriedCompanionMorningHome\(attempt \+ 1\)/);
  assert.match(source, /companion_moved_home/);
});

test("sleep readiness waits for the requested location to become stable", () => {
  assert.match(source, /ScheduleCompanionSleepReady\(GameLocation expectedHome, Point bedSpot/);
  assert.match(source, /!ReferenceEquals\(local\.currentLocation, expectedHome\)/);
  assert.match(source, /reason = "warp_not_stable"/);
  assert.match(source, /Game1\.netReady\.SetLocalReady\("sleep", true\)/);
  assert.match(source, /companion_sleep_ready/);
});
