const assert = require("node:assert/strict");
const test = require("node:test");

const { requestStardewJson } = require("../src/services/stardew-bridge-client");

test("Stardew bridge client owns JSON transport without swallowing caller semantics", async () => {
  const calls = [];
  const result = await requestStardewJson("http://localhost:7843/companion/work", {
    method: "POST",
    body: { task: "fish" },
    timeoutMs: 500,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, work: { active: "fish" } }),
      };
    },
  });

  assert.deepEqual(result, { ok: true, work: { active: "fish" } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://localhost:7843/companion/work");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(calls[0].options.headers, { "Content-Type": "application/json" });
  assert.equal(calls[0].options.body, JSON.stringify({ task: "fish" }));
  assert.ok(calls[0].options.signal instanceof AbortSignal);
});

test("Stardew bridge client preserves bridge errors and labels empty failures", async () => {
  await assert.rejects(
    requestStardewJson("http://localhost:7842/companion/state", {
      errorPrefix: "NagiBridge state HTTP",
      fetchImpl: async () => ({
        ok: false,
        status: 409,
        text: async () => JSON.stringify({ error: "world not ready" }),
      }),
    }),
    /world not ready/,
  );

  await assert.rejects(
    requestStardewJson("http://localhost:7842/companion/state", {
      errorPrefix: "NagiBridge state HTTP",
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => "" }),
    }),
    /NagiBridge state HTTP 503/,
  );
});

