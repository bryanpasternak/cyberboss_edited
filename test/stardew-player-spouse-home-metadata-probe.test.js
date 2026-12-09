const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const gamePath = "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Stardew Valley";
const probePath = path.join(__dirname, "..", "scripts", "inspect-stardew-player-spouse-home-metadata.ps1");
const skipReason = process.platform !== "win32"
  ? "local Stardew spouse-home metadata probe is Windows-only"
  : !fs.existsSync(path.join(gamePath, "Stardew Valley.dll"))
    ? "local Stardew installation is unavailable"
    : false;

test("local Stardew keeps offline farmhand data but routes spouse-room presentation through NPC data", {
  skip: skipReason,
}, () => {
  const result = childProcess.spawnSync("pwsh", [
    "-NoProfile",
    "-File",
    probePath,
    "-GamePath",
    gamePath,
  ], {
    encoding: "utf8",
    windowsHide: true,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(payload.facts.nativePlayerMarriageRelationshipModel, true);
  assert.equal(payload.facts.offlineFarmhandDataResolvable, true);
  assert.equal(payload.facts.spouseRoomPathUsesNpcData, true);
  assert.equal(payload.facts.playerSpouseRoomPathFound, false);
  assert.equal(payload.facts.offlineSpouseWorldPresenceVerified, false);
  assert.equal(payload.facts.realSaveTouched, false);
  assert.equal(payload.checks.spouseRoomUsesNpcGate, true);
  assert.equal(payload.checks.spouseRoomDoesNotReadPlayerTeamSpouse, true);
  assert.equal(payload.checks.offlineEnumeratorFiltersInactiveFarmers, true);
});
