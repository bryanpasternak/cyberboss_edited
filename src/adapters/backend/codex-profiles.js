const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readEncryptedKey } = require("./credential-file");

// These are launch profiles, not changes to the user's desktop/global config.
// Each process owns its authentication environment and Codex home. Shared files
// and Cyberboss's conversation ledger deliberately remain outside those homes.
function createCodexBackendConfigs(config, env = process.env) {
  const codexHome = path.resolve(config.handoffCodexHome || env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  const dsHome = path.resolve(config.handoffDsHome || path.join(config.stateDir, "backend-runtimes", "ds"));
  const canonical = value => {
    // Resolve existing ancestors as well, so a symlink/junction cannot alias homes.
    const tail = [];
    while (!fs.existsSync(value)) {
      const parent = path.dirname(value);
      if (parent === value) throw new Error("后台目录所在磁盘不存在。");
      tail.unshift(path.basename(value)); value = parent;
    }
    const resolved = path.join(fs.realpathSync(value), ...tail);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const a = canonical(codexHome), b = canonical(dsHome);
  if (a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep)) {
    throw new Error("Codex 与 DS 的 CODEX_HOME 必须是彼此独立、互不包含的目录。");
  }
  const commonEnv = { ...env };
  for (const key of Object.keys(commonEnv)) {
    if (/^(OPENAI_API_KEY|OPENAI_BASE_URL|OPENAI_ORG_ID|OPENAI_ORGANIZATION|OPENAI_PROJECT_ID|DEEPSEEK_API_KEY|CYBERBOSS_HANDOFF_(DS|GPT)_API_KEY|CYBERBOSS_DS_API_KEY|CODEX_API_KEY|CODEX_HOME|CODEX_PROFILE|CODEX_INTERNAL_ORIGINATOR_OVERRIDE|CODEX_WINDOWS_REGISTERED_CORE)$/i.test(key)) delete commonEnv[key];
  }
  const toml = value => value && typeof value === "object" && !Array.isArray(value)
    ? `{${Object.entries(value).map(([key, entry]) => `${key}=${toml(entry)}`).join(",")}}`
    : JSON.stringify(value);
  const overrides = values => Object.entries(values).flatMap(([key, value]) => ["-c", `${key}=${toml(value)}`]);
  const keyName = "CYBERBOSS_HANDOFF_DS_API_KEY";
  const dsKey = config.handoffDsApiKey || env[keyName] || env.DEEPSEEK_API_KEY || "";
  const model = config.handoffDsModel || "deepseek-flash";
  const catalog = config.handoffDsModelCatalog || path.join(dsHome, "cyberboss-models.json");
  const { handoffDsApiKey: _privateDsKey, handoffGptApiKey: _privateGptKey, ...sharedConfig } = config;
  const base = {
    ...sharedConfig,
    codexCommand: resolveIsolatedCommand(config.codexCommand, env),
    // Both registered backends own their processes. Never inherit the old
    // runtime's shared endpoint, whose account/configuration cannot be isolated.
    codexEndpoint: "",
    handoffProjectTools: true,
  };
  return new Map([
    ["codex", {
      ...base, codexModelProvider: "openai",
      codexModel: config.handoffCodexModel || config.codexModel || "",
      codexReasoningEffort: config.handoffCodexReasoningEffort || config.codexReasoningEffort || "",
      codexEnv: { ...commonEnv, CODEX_HOME: codexHome },
      codexConfigArgs: overrides({ model_provider: "openai", forced_login_method: "chatgpt" }),
      handoffAuthType: "chatgpt", handoffHome: codexHome,
    }],
    ["ds", {
      ...base, codexModelProvider: "deepseek", codexModel: model,
      codexReasoningEffort: config.handoffDsReasoningEffort || "high",
      codexEnv: { ...commonEnv, CODEX_HOME: dsHome, [keyName]: dsKey },
      codexConfigArgs: overrides({
        model, model_provider: "deepseek", forced_login_method: "api",
        model_catalog_json: catalog,
        "model_providers.deepseek": {
          name: "DeepSeek", base_url: config.handoffDsBaseUrl || "https://api.deepseek.com",
          wire_api: "responses", env_key: keyName, requires_openai_auth: false,
        },
      }),
      handoffHome: dsHome, handoffApiKeyEnv: keyName,
      handoffCredentialFile: config.handoffDsKeyFile || path.join(config.stateDir, "backend-secrets", "deepseek.dpapi"),
      handoffModelCatalog: catalog, handoffGenerateCatalog: !config.handoffDsModelCatalog,
    }],
  ]);
}

function resolveIsolatedCommand(command, env) {
  if (process.platform !== "win32") return command || "codex";
  if (command && /\.exe$/i.test(command)) return command;
  // Avoid cmd/bat re-parsing TOML quotes. Use the native CLI on PATH even when
  // the user's shell resolves an npm .ps1/.cmd shim first.
  if (!command || /^codex(?:\.cmd|\.ps1)?$/i.test(command)) {
    const searchPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] || "";
    for (const directory of searchPath.split(path.delimiter)) {
      const candidate = path.join(directory.replace(/^"|"$/g, ""), "codex.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return command || "codex";
}

function prepareCodexBackend(config) {
  if (config.handoffApiKeyEnv && !config.codexEnv?.[config.handoffApiKeyEnv]) {
    const saved = readEncryptedKey(config.handoffCredentialFile);
    if (saved) config.codexEnv[config.handoffApiKeyEnv] = saved;
  }
  if (config.handoffApiKeyEnv && !config.codexEnv?.[config.handoffApiKeyEnv]) {
    throw new Error(`DS Key 尚未配置，请在本机设置 ${config.handoffApiKeyEnv} 或 DEEPSEEK_API_KEY 后重启桥接。`);
  }
  if (config.handoffHome && process.platform === "win32" && !/\.exe$/i.test(config.codexCommand || "")) {
    throw new Error("Windows 后台隔离需要原生 codex.exe，请将 CYBERBOSS_CODEX_COMMAND 设为其绝对路径（避免 cmd 包装器损坏配置引号）。");
  }
  if (config.handoffHome) fs.mkdirSync(config.handoffHome, { recursive: true });
  if (config.handoffGenerateCatalog) {
    // A small model catalog; no provider credentials or conversation data.
    const model = {
      slug: config.codexModel, display_name: config.codexModel,
      description: "DeepSeek through Codex", visibility: "list", priority: 1,
      supported_in_api: true, default_reasoning_level: "high",
      supported_reasoning_levels: ["low", "high", "max"].map(effort => ({ effort, description: effort })),
      shell_type: "shell_command", apply_patch_tool_type: "freeform",
      supports_parallel_tool_calls: true, supports_reasoning_summaries: true,
      support_verbosity: true, default_verbosity: "low", prefer_websockets: false,
      context_window: 1048576, max_context_window: 1048576,
      effective_context_window_percent: 95,
      truncation_policy: { mode: "tokens", limit: 10000 },
      input_modalities: ["text"], experimental_supported_tools: [],
      base_instructions: "You are a coding and conversation assistant running in Codex. Follow the provided developer and user instructions and use the available tools when needed.",
    };
    fs.writeFileSync(config.handoffModelCatalog, JSON.stringify({ models: [model] }, null, 2), { mode: 0o600 });
  } else if (config.handoffModelCatalog && !fs.existsSync(config.handoffModelCatalog)) {
    throw new Error("DS 模型目录文件不存在，请检查 CYBERBOSS_HANDOFF_DS_MODEL_CATALOG。");
  }
}

module.exports = { createCodexBackendConfigs, prepareCodexBackend };
