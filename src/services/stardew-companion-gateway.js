const { requestStardewJson } = require("./stardew-bridge-client");

class StardewCompanionGateway {
  constructor(config = {}, options = {}) {
    this.ports = normalizePorts(config.stardewPorts);
    this.targetPort = positiveInt(config.stardewTargetPort, this.ports[0] || 7842);
    this.companionPort = positiveInt(config.stardewCompanionPort, this.ports[1] || 7843);
    this.requestTimeoutMs = positiveInt(config.stardewRequestTimeoutMs, 3_000);
    this.requestJson = typeof options.requestJson === "function"
      ? options.requestJson
      : requestStardewJson;
    this.cachedTarget = null;
    this.cachedCompanions = [];
  }

  async getSnapshot() {
    const probes = await Promise.all(this.ports.map(async (port) => {
      // NagiBridge's HttpListener registers localhost, not 127.0.0.1.
      const baseUrl = `http://localhost:${port}`;
      try {
        const state = await this.requestJson(`${baseUrl}/companion/state`, {
          timeoutMs: this.requestTimeoutMs,
        });
        if (!state?.ok || !state?.worldReady || !state?.player?.id) return null;
        return { ...state, port, baseUrl };
      } catch {
        return null;
      }
    }));
    const instances = probes.filter(Boolean);
    const target = instances.find((item) => item.player?.isMainPlayer) || null;
    const companions = instances.filter((item) => !item.player?.isMainPlayer);
    if (target) this.cachedTarget = target;
    if (companions.length) this.cachedCompanions = companions;
    return {
      ok: true,
      connected: Boolean(target),
      target,
      companions,
      instances,
    };
  }

  async resolveLiveInstance(role) {
    const normalizedRole = normalizeRole(role);
    const snapshot = await this.getSnapshot();
    const current = normalizedRole === "target" ? snapshot.target : snapshot.companions[0];
    if (current) return current;

    const cached = normalizedRole === "target" ? this.cachedTarget : this.cachedCompanions[0];
    const fallbackPort = normalizedRole === "target" ? this.targetPort : this.companionPort;
    const fallback = cached || {
      baseUrl: `http://localhost:${fallbackPort}`,
      port: fallbackPort,
      player: null,
      fallback: true,
    };
    try {
      const status = await this.requestJson(`${fallback.baseUrl}/status`, {
        timeoutMs: Math.min(this.requestTimeoutMs, 1_500),
      });
      return status?.ok && status?.worldReady ? fallback : null;
    } catch {
      return null;
    }
  }

  async request(role, endpoint, options = {}) {
    const normalizedRole = normalizeRole(role);
    const instance = await this.resolveLiveInstance(normalizedRole);
    if (!instance) throw new Error(`Stardew ${normalizedRole} player is not online`);
    const path = normalizeEndpoint(endpoint);
    const result = await this.requestJson(`${instance.baseUrl}${path}`, options);
    return { instance, result };
  }
}

function normalizePorts(value) {
  const ports = Array.isArray(value) ? value : [];
  const normalized = [...new Set(ports
    .map((port) => Number.parseInt(port, 10))
    .filter((port) => Number.isInteger(port) && port > 0 && port <= 65_535))];
  return normalized.length ? normalized : [7842, 7843, 7844, 7845, 7846, 7847, 7848, 7849];
}

function normalizeRole(value) {
  const role = String(value || "").trim().toLowerCase();
  if (role !== "target" && role !== "companion") {
    throw new Error("Stardew role must be target or companion");
  }
  return role;
}

function normalizeEndpoint(value) {
  const endpoint = String(value || "").trim();
  if (!endpoint) throw new Error("Stardew endpoint is required");
  return endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

module.exports = {
  StardewCompanionGateway,
  normalizePorts,
};

