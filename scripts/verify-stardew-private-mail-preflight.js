const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { StardewMarriageMailRuntime } = require("../src/services/stardew-marriage-mail-runtime");
const { StardewMarriageSurpriseRuntime } = require("../src/services/stardew-marriage-surprise-runtime");

async function main() {
  const sourceDir = path.resolve(process.argv[2] || "");
  const definitionsFile = path.join(sourceDir, "surprises.json");
  if (!sourceDir || !fs.existsSync(definitionsFile)) {
    throw new Error("Usage: node scripts/verify-stardew-private-mail-preflight.js <private-dir>");
  }

  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), "stardew-private-mail-preflight-"));
  fs.copyFileSync(definitionsFile, path.join(temporaryDir, "surprises.json"));

  const pendingMailIds = new Set();
  const registeredMailIds = new Set();
  const queued = [];
  const registered = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    response.setHeader("Content-Type", "application/json");

    if (request.method === "POST" && request.url === "/companion/mail") {
      pendingMailIds.add(body.mailId);
      registeredMailIds.add(body.mailId);
      queued.push(body);
      response.end(JSON.stringify({
        ok: true,
        mailId: body.mailId,
        deliveryKey: body.deliveryKey,
        queuedForTomorrow: true,
      }));
      return;
    }
    if (request.method === "GET" && request.url === "/companion/mail/status") {
      response.end(JSON.stringify({
        ok: true,
        worldReady: true,
        pendingMailIds: [...pendingMailIds],
        registeredMailIds: [...registeredMailIds],
      }));
      return;
    }
    if (request.method === "POST" && request.url === "/companion/mail/register") {
      registeredMailIds.add(body.mailId);
      registered.push(body);
      response.end(JSON.stringify({ ok: true, mailId: body.mailId }));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ ok: false, error: "not found" }));
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const snapshot = {
      target: {
        baseUrl,
        port: address.port,
        worldReady: true,
        player: { id: 7, location: "FarmHouse", isMainPlayer: true },
        time: {
          year: 3,
          season: "summer",
          dayOfMonth: 17,
          totalDays: 324,
          timeOfDay: 610,
          weather: "sunny",
        },
        playerRelationship: { marriedToPlayer: true },
      },
      companions: [{ player: { id: 8 } }],
    };

    const surpriseRuntime = new StardewMarriageSurpriseRuntime({
      stardewMarriagePrivateDir: temporaryDir,
      stardewMarriageSurpriseRuntimeEnabled: true,
      stardewMarriageSurpriseTargetRole: "target",
      stardewMarriageSurpriseIntervalMs: 1,
    });
    const delivered = await surpriseRuntime.reconcile({ snapshot, events: [] });
    assert.equal(delivered.delivered, true);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].kind, "stardew_marriage_mail");

    const stateText = fs.readFileSync(path.join(temporaryDir, "surprise-state.json"), "utf8");
    assert.equal(stateText.includes(queued[0].text), false);

    registeredMailIds.clear();
    const mailRuntime = new StardewMarriageMailRuntime({
      stardewMarriagePrivateDir: temporaryDir,
      stardewMarriageMailRuntimeEnabled: true,
      stardewMarriageMailTargetRole: "target",
      stardewMarriageMailIntervalMs: 1,
    });
    const rehydrated = await mailRuntime.reconcile({ snapshot });
    assert.equal(rehydrated.ok, true);
    assert.equal(rehydrated.skipped, false);
    assert.deepEqual(rehydrated.result.restoredMailIds, [queued[0].mailId]);
    assert.equal(registered.length, 1);
    assert.equal(registered[0].queue, false);

    process.stdout.write(`${JSON.stringify({
      ok: true,
      definitionCount: JSON.parse(fs.readFileSync(definitionsFile, "utf8")).surprises.length,
      deliveredId: delivered.id,
      mailId: queued[0].mailId,
      queuedForTomorrow: true,
      privateBodyCopiedToLedger: false,
      rehydratedAfterBridgeRestart: true,
    })}\n`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temporaryDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message || String(error)}\n`);
  process.exitCode = 1;
});
