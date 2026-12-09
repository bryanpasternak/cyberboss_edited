const crypto = require("crypto");
const http = require("http");
const { createIbInboundMessage } = require("./message-utils");

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const DEFAULT_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

function createIbChannelAdapter(config, { createServer = http.createServer } = {}) {
  const queue = [];
  const waiters = [];
  const pendingResponses = new Map();
  let server = null;
  let startPromise = null;
  let resolvedPort = Number(config.ibPort) || DEFAULT_PORT;

  const account = {
    accountId: normalizeText(config.ibAccountId) || "ib:local",
  };

  function describe() {
    return {
      id: "ib",
      kind: "channel",
      stateDir: config.stateDir,
      baseUrl: `http://${normalizeText(config.ibHost) || DEFAULT_HOST}:${resolvedPort}`,
      capabilities: {
        channelId: "ib",
        showThinking: false,
        deferTurnResponse: true,
        supportsTyping: false,
        supportsAttachments: true,
        supportsChunkConfig: false,
      },
    };
  }

  async function start() {
    if (server?.listening) return describe();
    if (startPromise) return startPromise;
    const apiToken = normalizeText(config.ibApiToken);
    if (!apiToken) {
      throw new Error("CYBERBOSS_IB_API_TOKEN is required when the IB channel is enabled");
    }
    const host = normalizeText(config.ibHost) || DEFAULT_HOST;
    const port = Number.isInteger(Number(config.ibPort)) ? Number(config.ibPort) : DEFAULT_PORT;
    server = createServer((request, response) => {
      void handleHttpRequest(request, response).catch((error) => {
        if (!response.headersSent) {
          const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
          writeJson(response, statusCode, errorPayload(error), allowedOriginForRequest(request));
        } else if (!response.writableEnded) {
          response.end();
        }
      });
    });
    server.requestTimeout = Math.max(resolveRequestTimeoutMs(), 300_000);
    startPromise = new Promise((resolve, reject) => {
      const onError = (error) => {
        startPromise = null;
        reject(error);
      };
      server.once("error", onError);
      server.listen(port, host, () => {
        server.off("error", onError);
        const address = server.address();
        if (address && typeof address === "object") resolvedPort = address.port;
        resolve(describe());
      });
    });
    return startPromise;
  }

  async function handleHttpRequest(request, response) {
    const origin = allowedOriginForRequest(request);
    if (origin === false) {
      writeJson(response, 403, { error: { message: "origin is not allowed" } }, "");
      return;
    }
    if (request.method === "OPTIONS") {
      writeCorsHeaders(response, origin);
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url || "/", "http://localhost");
    if (request.method === "GET" && url.pathname === "/healthz") {
      writeJson(response, 200, { ok: true, channel: "ib" }, origin);
      return;
    }
    if (!isAuthorized(request, config.ibApiToken)) {
      writeJson(response, 401, { error: { message: "invalid IB API token" } }, origin);
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/models") {
      const model = normalizeText(config.ibModel) || "cyberboss-ib";
      writeJson(response, 200, { object: "list", data: [{ id: model, object: "model", owned_by: "cyberboss" }] }, origin);
      return;
    }
    if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") {
      writeJson(response, 404, { error: { message: "not found" } }, origin);
      return;
    }

    const body = await readJsonBody(request, positiveInt(config.ibMaxBodyBytes, DEFAULT_BODY_LIMIT_BYTES));
    if (body.stream !== false) {
      writeJson(response, 400, {
        error: {
          message: "IB Quick Tunnel mode requires streaming to be disabled for this API configuration",
        },
      }, origin);
      return;
    }
    if (!Array.isArray(body.messages) || !body.messages.length) {
      writeJson(response, 400, { error: { message: "messages must be a non-empty array" } }, origin);
      return;
    }

    const requestId = crypto.randomUUID();
    const pending = {
      response,
      origin,
      model: normalizeText(body.model) || normalizeText(config.ibModel) || "cyberboss-ib",
      messages: [],
      timer: null,
    };
    pending.timer = setTimeout(() => {
      if (!pendingResponses.delete(requestId)) return;
      if (!response.writableEnded) {
        writeJson(response, 504, { error: { message: "Cyberboss did not finish this IB turn in time" } }, origin);
      }
    }, resolveRequestTimeoutMs());
    pending.timer.unref?.();
    pendingResponses.set(requestId, pending);
    response.on("close", () => {
      if (response.writableEnded) return;
      const active = pendingResponses.get(requestId);
      if (!active) return;
      clearTimeout(active.timer);
      pendingResponses.delete(requestId);
    });

    enqueue({ requestId, body, receivedAt: new Date().toISOString() });
  }

  function resolveRequestTimeoutMs() {
    return positiveInt(config.ibRequestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  }

  function enqueue(event) {
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ret: 0, msgs: [event], get_updates_buf: "" });
      return;
    }
    queue.push(event);
  }

  async function getUpdates({ timeoutMs = 30_000 } = {}) {
    await start();
    if (queue.length) {
      return { ret: 0, msgs: queue.splice(0), get_updates_buf: "" };
    }
    return new Promise((resolve) => {
      const waiter = { resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        resolve({ ret: 0, msgs: [], get_updates_buf: "" });
      }, Math.max(10, Number(timeoutMs) || 30_000));
      waiter.timer.unref?.();
      waiters.push(waiter);
    });
  }

  async function sendText({ text, contextToken = "", deferResponse = false }) {
    const requestId = parseContextToken(contextToken);
    const pending = pendingResponses.get(requestId);
    if (!pending) return false;
    const content = String(text || "");
    if (deferResponse) {
      pending.messages.push(content);
      return true;
    }
    return completePendingResponse(requestId, pending, content);
  }

  async function finalizeTurnResponse({ contextToken = "" }) {
    const requestId = parseContextToken(contextToken);
    const pending = pendingResponses.get(requestId);
    if (!pending) return false;
    console.log(`[ib] finalized turn reply parts=${pending.messages.length}`);
    return completePendingResponse(requestId, pending, pending.messages.join("\n\n"));
  }

  function completePendingResponse(requestId, pending, content) {
    pendingResponses.delete(requestId);
    clearTimeout(pending.timer);
    if (pending.response.writableEnded) return false;
    writeJson(pending.response, 200, {
      id: `chatcmpl-${requestId}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: pending.model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    }, pending.origin);
    return true;
  }

  async function close() {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ret: 0, msgs: [], get_updates_buf: "" });
    }
    for (const [requestId, pending] of pendingResponses.entries()) {
      clearTimeout(pending.timer);
      if (!pending.response.writableEnded) {
        writeJson(pending.response, 503, { error: { message: "IB bridge is stopping" } }, pending.origin);
      }
      pendingResponses.delete(requestId);
    }
    if (!server?.listening) return;
    await new Promise((resolve) => server.close(resolve));
    server = null;
    startPromise = null;
  }

  function allowedOriginForRequest(request) {
    const origin = normalizeText(request.headers.origin);
    if (!origin) return "";
    const allowed = Array.isArray(config.ibAllowedOrigins) ? config.ibAllowedOrigins.map(normalizeText).filter(Boolean) : [];
    if (allowed.includes(origin)) return origin;
    if (config.ibAllowLocalOrigins !== false && isLocalOrigin(origin)) return origin;
    if (config.ibAllowFileOrigin !== false && origin === "null") return origin;
    return false;
  }

  return {
    describe,
    start,
    async login() {
      await start();
      console.log(`IB bridge ready at ${describe().baseUrl}`);
    },
    printAccounts() {
      console.log(`- ${account.accountId}`);
      console.log(`  endpoint: ${describe().baseUrl}/v1/chat/completions`);
    },
    resolveAccount() {
      return { ...account };
    },
    getKnownContextTokens() {
      return {};
    },
    rememberContextToken() {
      return "";
    },
    loadSyncBuffer() {
      return "";
    },
    saveSyncBuffer() {},
    getUpdates,
    normalizeIncomingMessage(event) {
      return createIbInboundMessage(event, config, account);
    },
    sendText,
    finalizeTurnResponse,
    async sendTyping() {},
    close,
  };
}

function isAuthorized(request, expectedToken) {
  const expected = Buffer.from(normalizeText(expectedToken));
  const header = normalizeText(request.headers.authorization);
  const actual = Buffer.from(header.replace(/^Bearer\s+/i, ""));
  return expected.length > 0 && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function parseContextToken(contextToken) {
  const value = normalizeText(contextToken);
  return value.startsWith("ib:") ? value.slice(3) : value;
}

function isLocalOrigin(origin) {
  try {
    const url = new URL(origin);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

function writeCorsHeaders(response, origin) {
  if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  response.setHeader("Access-Control-Max-Age", "600");
}

function writeJson(response, statusCode, payload, origin) {
  writeCorsHeaders(response, origin);
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error(`request body exceeds ${maxBytes} bytes`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    const error = new Error("request body is not valid JSON");
    error.statusCode = 400;
    throw error;
  }
}

function errorPayload(error) {
  return { error: { message: error instanceof Error ? error.message : String(error || "IB bridge error") } };
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = { createIbChannelAdapter };
