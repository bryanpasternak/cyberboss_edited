const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { compareSystemMessages, normalizeSystemMessage } = require("./system-message-queue-store");

class SystemMessageInboxStore {
  constructor({ dirPath }) {
    this.dirPath = dirPath;
    fs.mkdirSync(this.dirPath, { recursive: true });
  }

  enqueue(message) {
    const normalized = normalizeSystemMessage(message);
    if (!normalized) throw new Error("invalid system inbox message");
    const target = this.pathForId(normalized.id);
    const serialized = `${JSON.stringify(normalized, null, 2)}\n`;
    const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, serialized, { flag: "wx" });
    try {
      fs.linkSync(temporary, target);
      safeUnlink(temporary);
    } catch (error) {
      safeUnlink(temporary);
      if (error?.code !== "EEXIST") throw error;
      const existing = this.readFile(target);
      if (!existing || JSON.stringify(existing) !== JSON.stringify(normalized)) {
        throw new Error(`system inbox id conflict: ${normalized.id}`);
      }
    }
    return normalized;
  }

  hasPendingForAccount(accountId) {
    const normalizedAccountId = normalizeText(accountId);
    return this.listFiles().some((filePath) => this.readFile(filePath)?.accountId === normalizedAccountId);
  }

  drainForAccount(accountId) {
    const normalizedAccountId = normalizeText(accountId);
    const drained = [];
    for (const filePath of this.listFiles()) {
      const message = this.readFile(filePath);
      if (!message || message.accountId !== normalizedAccountId) continue;
      try {
        fs.unlinkSync(filePath);
        drained.push(message);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    return drained.sort(compareSystemMessages);
  }

  listFiles() {
    try {
      return fs.readdirSync(this.dirPath, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => path.join(this.dirPath, entry.name))
        .sort();
    } catch {
      return [];
    }
  }

  readFile(filePath) {
    try {
      return normalizeSystemMessage(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch {
      return null;
    }
  }

  pathForId(id) {
    const digest = crypto.createHash("sha256").update(id).digest("hex");
    return path.join(this.dirPath, `${digest}.json`);
  }
}

function safeUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Best effort cleanup of a losing temporary writer.
  }
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = { SystemMessageInboxStore };
