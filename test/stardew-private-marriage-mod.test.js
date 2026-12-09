const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");

test("private marriage Mod content builder preserves private mail and per-save migration metadata", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-private-marriage-mod-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "surprises.json"), JSON.stringify({
    version: 1,
    surprises: [{
      id: "rain-letter",
      enabled: true,
      priority: 50,
      when: { weather: "rain", location: "farmhouse", married: true },
      policy: { once: true },
      delivery: { kind: "mail", payload: { sender: "卫见衡", title: "雨", text: "只给测试妻子的正文" } },
    }],
  }), "utf8");
  fs.writeFileSync(path.join(directory, "mod-migration.json"), JSON.stringify({
    version: 1,
    spouseName: "卫见衡",
    mails: {
      "rain-letter": {
        legacyMailIds: ["repair_rain"],
        legacyOpenedMailIds: ["old_rain"],
      },
    },
  }), "utf8");
  const output = path.join(directory, "private-marriage-mails.json");
  const result = childProcess.spawnSync(process.execPath, [
    path.join(root, "scripts", "build-stardew-private-marriage-mod-content.js"),
    directory,
    output,
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    ok: true,
    outputFile: output,
    mailCount: 1,
    legacyAliasCount: 1,
    openedMigrationCount: 1,
  });
  const built = JSON.parse(fs.readFileSync(output, "utf8"));
  assert.equal(built.spouseName, "卫见衡");
  assert.equal(built.surprises[0].delivery.payload.text, "只给测试妻子的正文");
  assert.deepEqual(built.surprises[0].legacyMailIds, ["repair_rain"]);
  assert.deepEqual(built.surprises[0].legacyOpenedMailIds, ["old_rain"]);
});

test("NagiBridge loads private marriage mail on SaveLoaded and owns game-side trigger state", () => {
  const source = fs.readFileSync(path.join(root, "NagiBridge-main", "ModEntry.cs"), "utf8");
  const config = fs.readFileSync(path.join(root, "NagiBridge-main", "ModConfig.cs"), "utf8");
  const catalog = fs.readFileSync(path.join(root, "NagiBridge-main", "PrivateMarriageMailCatalog.cs"), "utf8");

  assert.match(config, /PrivateMarriageMailEnabled/);
  assert.match(config, /PrivateMarriageMailContentFile/);
  assert.match(source, /Events\.GameLoop\.SaveLoaded \+= OnSaveLoaded/);
  assert.match(source, /LoadPrivateMarriageMailCatalog\(\)/);
  assert.match(source, /EvaluatePrivateMarriageMailTriggers\("day_started"\)/);
  assert.match(source, /EvaluatePrivateMarriageMailTriggers\("player_warped"\)/);
  assert.match(source, /PrivateMarriageMailStatePrefix/);
  assert.match(source, /Game1\.MasterPlayer\.modData/);
  assert.match(source, /Game1\.addMailForTomorrow\(entry\.MailId, false, false\)/);
  assert.match(source, /IsMarriedToPrivateMarriageSpouse/);
  assert.match(catalog, /MailIdPrefix = "nagi_private_marriage_"/);
  assert.match(catalog, /LegacyOpenedMailIds/);
});

test("mailbox guard refuses blank private mail and records real LetterViewer opens", () => {
  const source = fs.readFileSync(path.join(root, "NagiBridge-main", "ModEntry.cs"), "utf8");
  assert.match(source, /nameof\(GameLocation\.mailbox\)/);
  assert.match(source, /PrivateMarriageMailboxPrefix/);
  assert.match(source, /PrivateMarriageMailboxPostfix/);
  assert.match(source, /邮箱没有消耗它/);
  assert.match(source, /Game1\.activeClickableMenu is LetterViewerMenu/);
  assert.match(source, /SetPrivateMarriageMailState\(entry\.Id, "opened"\)/);
  assert.match(source, /Game1\.player\.mailReceived\.Remove\(mailId\)/);
  assert.match(source, /Game1\.player\.mailbox\.Insert\(0, mailId\)/);
});
