const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const gamePath = "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Stardew Valley";
const probePath = path.join(__dirname, "..", "scripts", "inspect-stardew-marriage-metadata.ps1");
const skipReason = process.platform !== "win32"
  ? "local Stardew metadata probe is Windows-only"
  : !fs.existsSync(path.join(gamePath, "Stardew Valley.dll"))
    ? "local Stardew installation is unavailable"
    : false;

test("local Stardew build exposes native player marriage without touching a save", {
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
  assert.equal(payload.facts.nativePlayerMarriageModel, true);
  assert.equal(payload.facts.offlineSpousePresenceVerified, false);
  assert.equal(payload.facts.realSaveTouched, false);
  assert.equal(payload.checks.farmerTeamGetSpouse, true);
  assert.equal(payload.checks.farmerTeamSendProposal, true);
  assert.equal(payload.checks.acceptanceWritesWeddingState, true);
  assert.equal(payload.checks.weddingEventReadsPlayerSpouse, true);
  assert.equal(payload.checks.playerWeddingDocumented, true);
});

