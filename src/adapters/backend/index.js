// Register enabled providers here. The command layer only consumes the map.
function createBackendAdapters(config, { toolHost } = {}) {
  const adapters = new Map();
  if (config.handoffCodexEnabled) {
    const { CodexHandoffAdapter } = require("./codex");
    const { createCodexBackendConfigs } = require("./codex-profiles");
    for (const [id, profile] of createCodexBackendConfigs(config)) {
      adapters.set(id, new CodexHandoffAdapter(profile, { id }));
    }
  }
  if (config.handoffGptEnabled) {
    const { GptBackend } = require("./gpt");
    adapters.set("gpt", new GptBackend(config, { toolHost }));
  }
  return adapters;
}

module.exports = { createBackendAdapters };
