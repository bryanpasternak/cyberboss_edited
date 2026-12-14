const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createCodexBackendConfigs, prepareCodexBackend } = require("../src/adapters/backend/codex-profiles");
const { CodexHandoffAdapter } = require("../src/adapters/backend/codex");
const { RuntimeContextStore } = require("../src/tools/runtime-context-store");
const { ProjectToolHost } = require("../src/tools/tool-host");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "backend-profiles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { stateDir: root, codexCommand: "fixture-codex.exe", handoffCodexHome: path.join(root, "openai-home"), handoffDsHome: path.join(root, "ds-home") };
}

test("profiles isolate credentials, homes, model settings and endpoints without mutating parent or login", t => {
  const config = { ...fixture(t), codexEndpoint: "ws://localhost:8765", codexModel: "openai-fixture", codexReasoningEffort: "xhigh" };
  fs.mkdirSync(config.handoffCodexHome);
  const auth = path.join(config.handoffCodexHome, "auth.json");
  fs.writeFileSync(auth, "fixture login unchanged");
  const env = { PATH: "fixture-path", OPENAI_API_KEY: "other-account", DEEPSEEK_API_KEY: "fixture-ds-key", CODEX_HOME: "old-home", CODEX_WINDOWS_REGISTERED_CORE: "desktop-only" };
  env.CYBERBOSS_HANDOFF_GPT_API_KEY = config.handoffGptApiKey = "fixture-gpt-key";
  const before = JSON.stringify(env);
  const profiles = createCodexBackendConfigs(config, env);
  const a = profiles.get("codex"), b = profiles.get("ds");
  for (const profile of [a, b]) {
    assert.equal(profile.codexEnv.CYBERBOSS_HANDOFF_GPT_API_KEY, undefined);
    assert.equal(profile.handoffGptApiKey, undefined);
  }
  assert.equal(a.codexEnv.CODEX_HOME, config.handoffCodexHome);
  assert.equal(b.codexEnv.CODEX_HOME, config.handoffDsHome);
  assert.equal(a.codexEnv.DEEPSEEK_API_KEY, undefined);
  assert.equal(a.codexEnv.CYBERBOSS_HANDOFF_DS_API_KEY, undefined);
  assert.equal(b.codexEnv.OPENAI_API_KEY, undefined);
  assert.equal(b.codexEnv.CYBERBOSS_HANDOFF_DS_API_KEY, "fixture-ds-key");
  assert.equal(b.codexEnv.CODEX_WINDOWS_REGISTERED_CORE, undefined);
  assert.equal(a.codexEndpoint, "");
  assert.equal(b.codexEndpoint, "");
  assert.equal(a.codexModelProvider, "openai");
  assert.equal(b.codexModelProvider, "deepseek");
  assert.equal(b.codexReasoningEffort, "high");
  assert.equal(b.codexEnv.PATH, "fixture-path");
  assert.ok(!b.codexConfigArgs.join(" ").includes("fixture-ds-key"));
  assert.match(b.codexConfigArgs.join(" "), /wire_api="responses"/);
  prepareCodexBackend(b);
  assert.ok(!fs.existsSync(path.join(b.handoffHome, "auth.json")));
  assert.equal(fs.readFileSync(auth, "utf8"), "fixture login unchanged");
  assert.equal(JSON.stringify(env), before);
  assert.ok(!fs.readFileSync(b.handoffModelCatalog, "utf8").includes("fixture-ds-key"));
  assert.equal(JSON.parse(fs.readFileSync(b.handoffModelCatalog, "utf8")).models[0].slug, "deepseek-flash");
});

test("missing DS key fails only DS preparation and leaves OpenAI usable", t => {
  const profiles = createCodexBackendConfigs(fixture(t), {});
  assert.doesNotThrow(() => prepareCodexBackend(profiles.get("codex")));
  assert.throws(() => prepareCodexBackend(profiles.get("ds")), /DS Key 尚未配置/);
  assert.equal(fs.existsSync(profiles.get("ds").handoffHome), false);
});

test("equal, nested and junction-aliased homes are rejected", t => {
  const config = fixture(t);
  assert.throws(() => createCodexBackendConfigs({ ...config, handoffDsHome: config.handoffCodexHome }, {}), /互不包含/);
  assert.throws(() => createCodexBackendConfigs({ ...config, handoffDsHome: path.join(config.handoffCodexHome, "ds") }, {}), /互不包含/);
  fs.mkdirSync(config.handoffCodexHome);
  fs.symlinkSync(config.handoffCodexHome, config.handoffDsHome, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => createCodexBackendConfigs(config, {}), /互不包含/);
});

test("MCP context paths are isolated by backend and logical chat; host refreshes persisted context", t => {
  const config = { ...fixture(t), handoffProjectTools: true };
  const a = new CodexHandoffAdapter(config, { id: "codex" });
  const b = new CodexHandoffAdapter(config, { id: "ds" });
  const envFor = (adapter, scope) => adapter.toolParams(scope).config["mcp_servers.cyberboss_tools"].env;
  const paths = [envFor(a, "chat-1"), envFor(a, "chat-2"), envFor(b, "chat-1")].map(env => env.CYBERBOSS_PROJECT_TOOL_CONTEXT_FILE);
  assert.equal(new Set(paths).size, 3);
  assert.equal(envFor(a, "chat-1").CYBERBOSS_STATE_DIR, config.stateDir);
  assert.equal(a.toolParams("chat-1", config.stateDir).config["mcp_servers.cyberboss_tools"].env.CYBERBOSS_WORKSPACE_ROOT, config.stateDir);
  const reader = new RuntimeContextStore({ filePath: paths[0] });
  const writer = new RuntimeContextStore({ filePath: paths[0] });
  const host = new ProjectToolHost({ services: {}, runtimeContextStore: reader });
  writer.setActiveContext({ workspaceRoot: config.stateDir, threadId: "a", channelId: "telegram", contextToken: "tg:chat-1" });
  assert.equal(host.resolveContext().threadId, "a");
  writer.setActiveContext({ workspaceRoot: config.stateDir, threadId: "a-new", channelId: "telegram", contextToken: "tg:chat-1" });
  assert.equal(host.resolveContext().threadId, "a-new");
  assert.equal(host.resolveContext().contextToken, "tg:chat-1");
});
