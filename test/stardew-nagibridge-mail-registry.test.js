const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const router = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "CompanionApiRouter.cs"),
  "utf8",
);

test("NagiBridge mail registry is in-memory, idempotent, and rejects conflicting content", () => {
  const script = path.join(__dirname, "..", "scripts", "test-nagibridge-mail-registry.ps1");
  const result = childProcess.spawnSync("pwsh", ["-NoProfile", "-File", script], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout.trim());
  assert.deepEqual(payload, {
    ok: true,
    duplicate: true,
    rendered: "第一行^第二行^^-阿星[#]早安",
    mismatchRejected: true,
    invalidIdRejected: true,
    cleared: true,
    projected: 1,
    projectedAgain: 1,
    projectedAfterClear: 0,
    unrelatedMailPreserved: true,
    staleAssetRequiresReload: true,
  });
});

test("NagiBridge wires read-only mail status and queue-free body registration", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"), "utf8");
  assert.match(source, /Events\.Content\.AssetRequested \+= OnAssetRequested/);
  assert.match(source, /NameWithoutLocale\.IsEquivalentTo\("Data\/Mail"\)/);
  assert.match(source, /AsDictionary<string, string>\(\)\.Data/);
  assert.match(source, /_companionMailRegistry\.ProjectInto\(mail\)/);
  assert.match(router, /\["\/companion\/mail\/status"\] = mailStatus/);
  assert.match(router, /\["\/companion\/mail\/register"\] = mailRegister/);
  assert.match(source, /Game1\.player\.mailForTomorrow\s*\.Concat\(Game1\.player\.mailbox\)/);
  assert.match(source, /GetParamOr\(p, "queue", false\)/);
  assert.match(source, /Mail registration requires queue=false/);
  assert.match(source, /kind\.Equals\("stardew_marriage_mail_registration"/);
  assert.match(source, /GameContent\.InvalidateCache\("Data\/Mail"\)/);
  assert.match(source, /_companionMailRegistry\.Clear\(\)/);
});

test("NagiBridge queues new private mail only for the current local player and preserves native idempotency", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"), "utf8");
  assert.match(router, /\["\/companion\/mail"\] = mail/);
  assert.match(source, /Mail delivery requires POST/);
  assert.match(source, /kind\.Equals\("stardew_marriage_mail"/);
  assert.match(source, /_companionMailRegistry\.Register\(mailId, sender, title, text, deliveryKey\)/);
  assert.match(source, /Game1\.player\.hasOrWillReceiveMail\(registration\.Entry\.MailId\)/);
  assert.match(source, /Game1\.addMailForTomorrow\(registration\.Entry\.MailId, false, false\)/);
  assert.match(source, /queuedForTomorrow = !duplicate/);
});
