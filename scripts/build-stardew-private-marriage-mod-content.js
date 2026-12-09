#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");

const privateDir = path.resolve(process.argv[2] || "");
const outputFile = path.resolve(process.argv[3] || "");
if (!process.argv[2] || !process.argv[3]) {
  throw new Error("Usage: node scripts/build-stardew-private-marriage-mod-content.js <private-dir> <output-file>");
}

const definitionsPath = path.join(privateDir, "surprises.json");
const migrationPath = path.join(privateDir, "mod-migration.json");
const definitions = JSON.parse(fs.readFileSync(definitionsPath, "utf8"));
const migration = fs.existsSync(migrationPath)
  ? JSON.parse(fs.readFileSync(migrationPath, "utf8"))
  : { version: 1, spouseName: "卫见衡", mails: {} };

if (definitions.version !== 1 || !Array.isArray(definitions.surprises)) {
  throw new Error("Private Stardew surprise definitions must use version 1 and a surprises array");
}
if (migration.version !== 1 || typeof migration.mails !== "object" || migration.mails === null) {
  throw new Error("Private Stardew Mod migration must use version 1 and a mails object");
}

const surprises = definitions.surprises
  .filter((item) => item?.enabled !== false && item?.delivery?.kind === "mail")
  .map((item) => {
    const migrationEntry = migration.mails[item.id] || {};
    return {
      id: item.id,
      enabled: true,
      priority: Number.isInteger(item.priority) ? item.priority : 0,
      when: { ...(item.when || {}) },
      policy: { once: item?.policy?.once === true },
      delivery: {
        kind: "mail",
        payload: {
          sender: item.delivery.payload?.sender || "卫见衡",
          title: item.delivery.payload?.title || "",
          text: item.delivery.payload?.text || "",
        },
      },
      legacyMailIds: Array.isArray(migrationEntry.legacyMailIds) ? migrationEntry.legacyMailIds : [],
      legacyOpenedMailIds: Array.isArray(migrationEntry.legacyOpenedMailIds)
        ? migrationEntry.legacyOpenedMailIds
        : [],
    };
  });

if (surprises.length === 0 || surprises.some((item) => !item.id || !item.delivery.payload.text)) {
  throw new Error("Private Stardew Mod content must contain at least one complete mail definition");
}

fs.mkdirSync(path.dirname(outputFile), { recursive: true });
const temporaryFile = `${outputFile}.${process.pid}.tmp`;
fs.writeFileSync(temporaryFile, JSON.stringify({
  version: 1,
  spouseName: migration.spouseName || "卫见衡",
  surprises,
}, null, 2), "utf8");
fs.renameSync(temporaryFile, outputFile);

process.stdout.write(`${JSON.stringify({
  ok: true,
  outputFile,
  mailCount: surprises.length,
  legacyAliasCount: surprises.reduce((sum, item) => sum + item.legacyMailIds.length, 0),
  openedMigrationCount: surprises.reduce((sum, item) => sum + item.legacyOpenedMailIds.length, 0),
})}\n`);
