const crypto = require("crypto");

const { resolvePreferredSenderId, resolvePreferredWorkspaceRoot } = require("../core/default-targets");

class StardewCompanionPoller {
  constructor({
    config,
    service,
    mailRuntime,
    surpriseRuntime,
    queue,
    sessionStore,
    accountId,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {}) {
    this.config = config || {};
    this.service = service;
    this.mailRuntime = mailRuntime || null;
    this.surpriseRuntime = surpriseRuntime || null;
    this.queue = queue;
    this.sessionStore = sessionStore;
    this.accountId = normalizeText(accountId);
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.intervalMs = positiveInt(this.config.stardewPollIntervalMs, 1_000);
    this.timer = null;
    this.running = false;
    this.tickPromise = null;
  }

  start() {
    if (this.running || !this.config.stardewCompanionEnabled) return false;
    this.running = true;
    this.schedule(this.intervalMs);
    return true;
  }

  stop() {
    this.running = false;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  schedule(delayMs) {
    if (!this.running) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.tickPromise = this.tick()
        .catch((error) => {
          console.warn(`[stardew] companion poll failed: ${error.message}`);
        })
        .finally(() => {
          this.tickPromise = null;
          this.schedule(this.intervalMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }

  async tick() {
    if (!this.running || !this.service || !this.queue || !this.sessionStore || !this.accountId) {
      return { queued: false, reason: "not_ready" };
    }
    const candidate = await this.service.collectWakeCandidate();
    const mailRuntime = await this.reconcileMail(candidate?.snapshot);
    const surpriseRuntime = await this.reconcileSurprises(candidate?.snapshot, candidate?.events);
    if (!candidate?.shouldWake) {
      return { queued: false, reason: candidate?.reason || "no_wake", mailRuntime, surpriseRuntime };
    }

    const target = resolveTarget({
      config: this.config,
      accountId: this.accountId,
      sessionStore: this.sessionStore,
    });
    if (!target.senderId || !target.workspaceRoot) {
      return { queued: false, reason: "main_thread_target_missing", mailRuntime, surpriseRuntime };
    }
    if (this.queue.hasPendingForAccount(this.accountId)) {
      return { queued: false, reason: "system_queue_busy", mailRuntime, surpriseRuntime };
    }

    const queued = this.queue.enqueue({
      id: crypto.randomUUID(),
      accountId: this.accountId,
      senderId: target.senderId,
      workspaceRoot: target.workspaceRoot,
      text: candidate.text,
      createdAt: new Date().toISOString(),
      kind: "stardew_companion",
    });
    const schedule = this.service.commitWake(candidate.reason);
    console.log(`[stardew] companion wake queued id=${queued.id} reason=${candidate.reason} next=${schedule.nextWakeAt}`);
    return { queued: true, message: queued, candidate, schedule, mailRuntime, surpriseRuntime };
  }

  async reconcileMail(snapshot) {
    if (!this.mailRuntime || typeof this.mailRuntime.reconcile !== "function") {
      return { ok: true, skipped: true, reason: "not_configured" };
    }
    try {
      return await this.mailRuntime.reconcile({ snapshot });
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        reason: "runtime_failed",
        error: normalizeText(error?.message) || String(error),
      };
    }
  }

  async reconcileSurprises(snapshot, events) {
    if (!this.surpriseRuntime || typeof this.surpriseRuntime.reconcile !== "function") {
      return { ok: true, skipped: true, delivered: false, reason: "not_configured" };
    }
    try {
      return await this.surpriseRuntime.reconcile({ snapshot, events });
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        delivered: false,
        reason: "runtime_failed",
        error: normalizeText(error?.message) || String(error),
      };
    }
  }
}

function resolveTarget({ config, accountId, sessionStore }) {
  const senderId = resolvePreferredSenderId({
    config,
    accountId,
    explicitUser: normalizeText(config.stardewSenderId),
    sessionStore,
  });
  const workspaceRoot = resolvePreferredWorkspaceRoot({
    config,
    accountId,
    senderId,
    explicitWorkspace: normalizeText(config.stardewWorkspaceRoot),
    sessionStore,
  });
  return { senderId, workspaceRoot };
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = { StardewCompanionPoller, resolveTarget };
