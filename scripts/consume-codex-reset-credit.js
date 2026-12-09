const fs = require("fs");
const path = require("path");

const { CodexRpcClient } = require("../src/adapters/runtime/codex/rpc-client");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const creditId = requireArg(args, "credit-id");
  const idempotencyKey = requireArg(args, "idempotency-key");
  const logFile = normalizeText(args["log-file"]);
  const endpoint = normalizeText(args.endpoint);
  const codexCommand = normalizeText(args["codex-command"]);
  const dryRun = args["dry-run"] === true;
  const log = createLogger(logFile);
  let client = null;

  try {
    log(`starting target=${creditId} dryRun=${dryRun}`);
    client = await connectClient({ endpoint, codexCommand, log });
    const before = await readRateLimits(client);
    const summary = before.rateLimitResetCredits;
    const credits = Array.isArray(summary?.credits) ? summary.credits : null;
    if (!credits) throw new Error("Reset-credit details are unavailable; refusing to redeem by guess.");

    const available = credits.filter((credit) => credit?.status === "available");
    const target = available.find((credit) => credit.id === creditId);
    if (!target) {
      log("target credit is no longer available; no other credit will be consumed");
      return;
    }
    const earliest = [...available].sort(compareCreditsByExpiry)[0] || null;
    if (!earliest || earliest.id !== target.id) {
      throw new Error("Target is no longer the earliest-expiring available reset credit; refusing to consume a different card.");
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Number.isFinite(target.expiresAt) && target.expiresAt <= nowSeconds) {
      log("target credit has expired; no other credit will be consumed");
      return;
    }
    log(`verified earliest-expiring credit expiresAt=${formatUnixSeconds(target.expiresAt)} availableCount=${summary.availableCount}`);
    if (dryRun) {
      log("dry run complete; reset credit was not consumed");
      return;
    }

    const response = await client.sendRequest("account/rateLimitResetCredit/consume", {
      creditId,
      idempotencyKey,
    });
    const outcome = unwrapResult(response)?.outcome;
    log(`consume outcome=${outcome || "unknown"}`);
    if (outcome !== "reset" && outcome !== "alreadyRedeemed") {
      process.exitCode = 2;
      return;
    }

    const after = await readRateLimits(client);
    const remaining = after.rateLimitResetCredits?.availableCount;
    log(`verification complete availableCount=${remaining ?? "unknown"}`);
  } finally {
    if (client) await client.close();
  }
}

async function connectClient({ endpoint, codexCommand, log }) {
  if (endpoint) {
    const remote = new CodexRpcClient({ endpoint, codexCommand });
    try {
      await remote.connect();
      await remote.initialize();
      log(`connected to existing app-server ${endpoint}`);
      return remote;
    } catch (error) {
      await remote.close();
      log(`existing app-server unavailable (${error.message}); starting a private app-server`);
    }
  }
  const spawned = new CodexRpcClient({ codexCommand });
  await spawned.connect();
  await spawned.initialize();
  log("connected to private app-server");
  return spawned;
}

async function readRateLimits(client) {
  const response = await client.sendRequest("account/rateLimits/read", {});
  return unwrapResult(response);
}

function unwrapResult(response) {
  return response && typeof response === "object" && response.result
    ? response.result
    : response;
}

function compareCreditsByExpiry(left, right) {
  const leftExpiry = Number.isFinite(left?.expiresAt) ? left.expiresAt : Number.POSITIVE_INFINITY;
  const rightExpiry = Number.isFinite(right?.expiresAt) ? right.expiresAt : Number.POSITIVE_INFINITY;
  if (leftExpiry !== rightExpiry) return leftExpiry - rightExpiry;
  return Number(left?.grantedAt || 0) - Number(right?.grantedAt || 0);
}

function formatUnixSeconds(value) {
  return Number.isFinite(value) ? new Date(value * 1000).toISOString() : "none";
}

function createLogger(logFile) {
  if (logFile) fs.mkdirSync(path.dirname(logFile), { recursive: true });
  return (message) => {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    if (logFile) fs.appendFileSync(logFile, `${line}\n`, "utf8");
  };
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index] || "");
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || String(next).startsWith("--")) {
      parsed[key] = true;
      continue;
    }
    parsed[key] = String(next);
    index += 1;
  }
  return parsed;
}

function requireArg(args, name) {
  const value = normalizeText(args[name]);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

main().catch((error) => {
  console.error(`[${new Date().toISOString()}] failed: ${error.message}`);
  process.exitCode = 1;
});
