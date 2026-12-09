const fs = require("fs");
const path = require("path");

const DEFAULT_TTL_MS = 90_000;
const MAX_TTL_MS = 24 * 60 * 60_000;

class CheckinPauseLeaseStore {
  constructor({ filePath, now = () => Date.now() }) {
    this.filePath = filePath;
    this.now = now;
    this.ensureParentDirectory();
  }

  ensureParentDirectory() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  acquire({ owner, reason = "", ttlMs = DEFAULT_TTL_MS } = {}) {
    const normalizedOwner = normalizeText(owner);
    if (!normalizedOwner) throw new Error("check-in pause lease owner is required");
    const nowMs = this.now();
    const state = this.load(nowMs);
    const lease = {
      owner: normalizedOwner,
      reason: normalizeText(reason),
      updated_at_ms: nowMs,
      expires_at_ms: nowMs + boundedTtl(ttlMs),
    };
    state.leases[normalizedOwner] = lease;
    this.save(state);
    return { ...lease };
  }

  release(owner) {
    const normalizedOwner = normalizeText(owner);
    if (!normalizedOwner) return false;
    const state = this.load(this.now());
    if (!state.leases[normalizedOwner]) return false;
    delete state.leases[normalizedOwner];
    this.save(state);
    return true;
  }

  activeLeases(nowMs = this.now()) {
    return Object.values(this.load(nowMs).leases)
      .filter((lease) => lease.expires_at_ms > nowMs)
      .sort((left, right) => left.expires_at_ms - right.expires_at_ms)
      .map((lease) => ({ ...lease }));
  }

  activeLease(owner = "", nowMs = this.now()) {
    const normalizedOwner = normalizeText(owner);
    const leases = this.activeLeases(nowMs);
    return normalizedOwner
      ? leases.find((lease) => lease.owner === normalizedOwner) || null
      : leases[0] || null;
  }

  isPaused(nowMs = this.now()) {
    return this.activeLease("", nowMs) !== null;
  }

  load(nowMs = this.now()) {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch {
      parsed = null;
    }
    const leases = {};
    for (const value of Object.values(parsed?.leases || {})) {
      const lease = normalizeLease(value);
      if (lease && lease.expires_at_ms > nowMs) leases[lease.owner] = lease;
    }
    return { version: 1, leases };
  }

  save(state) {
    fs.writeFileSync(this.filePath, JSON.stringify({
      version: 1,
      leases: state.leases || {},
    }, null, 2));
  }
}

function normalizeLease(value) {
  const owner = normalizeText(value?.owner);
  const expiresAtMs = Number(value?.expires_at_ms);
  const updatedAtMs = Number(value?.updated_at_ms);
  if (!owner || !Number.isFinite(expiresAtMs) || !Number.isFinite(updatedAtMs)) return null;
  return {
    owner,
    reason: normalizeText(value?.reason),
    updated_at_ms: Math.round(updatedAtMs),
    expires_at_ms: Math.round(expiresAtMs),
  };
}

function boundedTtl(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TTL_MS;
  return Math.min(parsed, MAX_TTL_MS);
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = {
  CheckinPauseLeaseStore,
  DEFAULT_TTL_MS,
};
