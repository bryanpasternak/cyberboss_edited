const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const entry = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);
const follower = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "CompanionFollower.cs"),
  "utf8",
);

test("host festival ready checks invite the farmhand through the same native warp", () => {
  assert.match(entry, /CompanionFestivalJoinMessage/);
  assert.match(entry, /menu is not ReadyCheckDialog ready/);
  assert.match(entry, /ready\.checkName, "festivalStart"/);
  assert.match(entry, /GetField\("onConfirm"/);
  assert.match(entry, /GetField\("locationRequest"/);
  assert.match(entry, /GetField\("tileX"/);
  assert.match(entry, /GetField\("tileY"/);
  assert.match(entry, /"CompanionFestivalJoin"/);
  assert.match(entry, /Game1\.warpFarmer\(message\.location, message\.x, message\.y, false\)/);
});

test("festival joining and active festivals suppress companion auto-sleep", () => {
  assert.match(entry, /IsFestivalJoinOrActive\(\)/);
  assert.match(entry, /\|\| IsFestivalJoinOrActive\(\)/);
  assert.match(entry, /if \(_companionFestivalJoinPending\)/);
  assert.match(entry, /if \(Game1\.isFestival\(\)\)/);
  assert.match(entry, /ready\.checkName is "festivalStart" or "festivalEnd"/);
  assert.match(entry, /festivalJoinPending = _companionFestivalJoinPending/);
  assert.match(entry, /_companionFollower\?\.ResumeAutomatic\(\)/);
  assert.match(follower, /festivalFreeMovement = Game1\.eventUp && Game1\.isFestival\(\)[\s\S]*local\.canMove && target\.canMove/);
  assert.match(follower, /Game1\.eventUp && !festivalFreeMovement/);
});
