const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const contractPath = path.join(root, "NagiBridge-main", "companion-api-contract.json");
const modEntryPath = path.join(root, "NagiBridge-main", "ModEntry.cs");
const routerPath = path.join(root, "NagiBridge-main", "CompanionApiRouter.cs");

test("companion API contract has unique routes wired by NagiBridge", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8"));
  const source = fs.readFileSync(routerPath, "utf8");
  const entry = fs.readFileSync(modEntryPath, "utf8");

  assert.equal(contract.format, "nagibridge-companion-api");
  assert.equal(contract.version, 1);
  assert.ok(Array.isArray(contract.endpoints));
  assert.ok(contract.endpoints.length > 0);

  const identities = new Set();
  for (const endpoint of contract.endpoints) {
    assert.match(endpoint.method, /^(GET|POST)$/);
    assert.match(endpoint.path, /^\/companion\/[a-z/]+$/);
    assert.match(endpoint.role, /^(any|target|companion)$/);
    assert.ok(endpoint.purpose.trim().length > 0);

    const identity = `${endpoint.method} ${endpoint.path}`;
    assert.equal(identities.has(identity), false, `duplicate endpoint ${identity}`);
    identities.add(identity);
    assert.match(source, new RegExp(`\\["${endpoint.path.replaceAll("/", "\\/")}"\\]\\s*=`));
  }

  assert.match(entry, /new CompanionApiRouter\(/);
  assert.match(entry, /_companionApiRouter\?\.TryHandle\(path, ctx, out var companionResult\)/);
  assert.doesNotMatch(entry, /"\/companion\/state"\s*=>/);
});

