const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("NagiBridge delivery ledger is bounded, retryable, and stores no message body", () => {
  const script = path.join(__dirname, "..", "scripts", "test-nagibridge-delivery-ledger.ps1");
  const result = childProcess.spawnSync("pwsh", ["-NoProfile", "-File", script], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout.trim());
  assert.deepEqual(payload, {
    ok: true,
    deliveredCount: 20,
    oldestEvicted: true,
    newestRetained: true,
  });
});

test("chat push integrates optional delivery keys without changing legacy message fields", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"), "utf8");
  assert.match(source, /GetParamOr\(p, "deliveryKey", ""\)/);
  assert.match(source, /_companionDeliveryLedger\.TryBegin\(deliveryKey\)/);
  assert.match(source, /_companionDeliveryLedger\.Commit\(deliveryKey\)/);
  assert.match(source, /_companionDeliveryLedger\.Abort\(deliveryKey\)/);
  assert.match(source, /duplicate = true/);
  assert.match(source, /sender,/);
  assert.match(source, /message/);
});

test("companion state exposes player marriage facts without inferring from online presence", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"), "utf8");
  assert.match(source, /local\.team\.GetSpouse\(local\.UniqueMultiplayerID\)/);
  assert.match(source, /engagedWithPlayer = local\.team\.IsEngaged/);
  assert.match(source, /marriedToPlayer = local\.team\.IsMarried/);
  assert.match(source, /spousePlayerOnline/);
  assert.match(source, /totalDays = Game1\.Date\.TotalDays/);
});
