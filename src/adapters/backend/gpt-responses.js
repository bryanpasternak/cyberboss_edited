const path = require("node:path");
const { JsonCollectionStore } = require("../../services/life-calendar/json-store");
const { readEncryptedKey } = require("./credential-file");

const MODEL = "gpt-5.6-sol";
const ENDPOINT = "https://api.openai.com/v1/responses";

function stateFile(stateDir, scopeId, name) {
  return new JsonCollectionStore({ filePath: path.join(stateDir, "backend-handoff", "gpt", scopeId, name + ".json") });
}

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}

// Standard GPT-5.6 Sol prices in USD per million tokens. Writes are separate
// from reads and ordinary inputs. Reasoning is already part of output_tokens.
function measure(usage) {
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  const details = usage.input_tokens_details || {};
  const cached = details.cached_tokens || 0;
  const written = details.cache_write_tokens || 0;
  const breakdown = details.cache_write_tokens_details;
  const long = breakdown?.ttl_12h_tokens ?? (breakdown?.ttl_30m_tokens === written ? 0 : null);
  const unknown = written > 0 && long == null;
  const inputCost = (input - cached - written) * 5 + cached * 0.5
    + (written - (long || 0)) * 6.25 + (long || 0) * 12.5;
  const usd = unknown ? null : (inputCost * (input > 272000 ? 2 : 1)
    + output * (input > 272000 ? 45 : 30)) / 1e6;
  return { input, output, cached, written, usd };
}

function outputText(output) {
  return output.filter(item => item.type === "message" && item.role === "assistant" && item.phase !== "commentary")
    .flatMap(item => item.content).map(part => part.type === "output_text" ? part.text : part.refusal || "")
    .join("\n").trim();
}

class GptResponses {
  #key;
  constructor(config, fetchImpl = globalThis.fetch) {
    this.stateDir = config.stateDir;
    this.fetch = fetchImpl;
    this.#key = config.handoffGptApiKey;
    this.keyFile = config.handoffGptKeyFile || path.join(config.stateDir, "backend-secrets", "gpt.dpapi");
  }

  prepare() {
    this.#key ||= readEncryptedKey(this.keyFile, "GPT");
    if (!this.#key?.trim()) throw new Error("GPT API Key 尚未配置，请在运行机本地设置专用密钥后重启。");
  }

  usage(scopeId) {
    return stateFile(this.stateDir, scopeId, "usage-" + today());
  }

  usageText(scopeId) {
    const rows = this.usage(scopeId).read();
    const total = key => rows.reduce((sum, row) => sum + row[key], 0);
    const cost = rows.some(row => row.usd == null) ? "部分用量未知" : "$" + total("usd").toFixed(4);
    return `今日 GPT 请求 ${rows.length} 次，输入 ${total("input")}，缓存读取 ${total("cached")}，写入 ${total("written")}，输出 ${total("output")} tokens，估算 ${cost}`;
  }

  async request({ scopeId, signal, purpose, body, maxBytes }) {
    this.prepare();
    signal?.throwIfAborted();
    const data = JSON.stringify({ ...body, model: MODEL, store: false, stream: false });
    if (Buffer.byteLength(data) > maxBytes) throw new Error("本轮 GPT 请求超过配置的字节上限，未发送。请缩短消息或调整上下文。");
    let response, result;
    try {
      response = await this.fetch(ENDPOINT, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.#key },
        body: data,
      });
      if (response.ok) result = await response.json();
    } catch {
      signal?.throwIfAborted();
      throw new Error("GPT API 连接或响应异常，未自动重试。");
    }
    if (!response.ok) {
      const hint = { 401: "请检查专用密钥", 403: "请检查模型权限", 429: "请检查限流和余额" };
      const error = new Error(`GPT API HTTP ${response.status}，${hint[response.status] || "请求未成功"}。`);
      error.status = response.status;
      throw error;
    }
    const usage = this.usage(scopeId);
    const counts = result?.usage ? measure(result.usage) : { input: 0, output: 0, cached: 0, written: 0, usd: null };
    usage.write([...usage.read(), { time: new Date().toISOString(), purpose, ...counts }]);
    signal?.throwIfAborted();
    if (result?.status !== "completed" || !Array.isArray(result.output)) {
      throw new Error("GPT 回复不完整，未执行本次响应里的工具。");
    }
    return result.output;
  }
}

module.exports = { GptResponses, MODEL, stateFile, measure, outputText };
