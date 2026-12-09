const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const DEFAULT_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const DEFAULT_RETENTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_MAX_FILES = 500;
const MIME_EXTENSIONS = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

async function persistIncomingIbAttachments({
  attachments,
  stateDir,
  receivedAt = "",
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  retentionMaxAgeMs = positiveInt(process.env.CYBERBOSS_IB_MEDIA_MAX_AGE_MS, DEFAULT_RETENTION_MAX_AGE_MS),
  retentionMaxFiles = positiveInt(process.env.CYBERBOSS_IB_MEDIA_MAX_FILES, DEFAULT_RETENTION_MAX_FILES),
}) {
  const saved = [];
  const failed = [];
  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    try {
      saved.push(await persistOne({ attachment, stateDir, receivedAt, maxImageBytes }));
    } catch (error) {
      failed.push({
        kind: attachment?.kind || "image",
        sourceFileName: attachment?.fileName || "",
        reason: error instanceof Error ? error.message : String(error || "unknown IB attachment error"),
      });
    }
  }
  await pruneIncomingIbAttachments({ stateDir, maxAgeMs: retentionMaxAgeMs, maxFiles: retentionMaxFiles });
  return { saved, failed };
}

async function pruneIncomingIbAttachments({
  stateDir,
  maxAgeMs = DEFAULT_RETENTION_MAX_AGE_MS,
  maxFiles = DEFAULT_RETENTION_MAX_FILES,
  now = () => Date.now(),
}) {
  const inboxDir = path.join(stateDir, "ib-inbox");
  let dayEntries;
  try {
    dayEntries = await fs.readdir(inboxDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return { removed: [], remaining: 0 };
    throw error;
  }
  const files = [];
  for (const dayEntry of dayEntries) {
    if (!dayEntry.isDirectory()) continue;
    const dayDir = path.join(inboxDir, dayEntry.name);
    const names = await fs.readdir(dayDir);
    for (const name of names) {
      const file = path.join(dayDir, name);
      const stat = await fs.stat(file).catch((error) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      if (stat?.isFile()) files.push({ file, mtimeMs: stat.mtimeMs });
    }
  }
  files.sort((left, right) => left.mtimeMs - right.mtimeMs);
  const cutoff = now() - positiveInt(maxAgeMs, DEFAULT_RETENTION_MAX_AGE_MS);
  const expired = files.filter((file) => file.mtimeMs < cutoff);
  const survivors = files.filter((file) => file.mtimeMs >= cutoff);
  const overflow = survivors.slice(0, Math.max(0, survivors.length - positiveInt(maxFiles, DEFAULT_RETENTION_MAX_FILES)));
  const removed = [];
  for (const item of [...expired, ...overflow]) {
    await fs.rm(item.file, { force: true });
    removed.push(item.file);
  }
  return { removed, remaining: files.length - removed.length };
}

async function persistOne({ attachment, stateDir, receivedAt, maxImageBytes }) {
  const dataUrl = typeof attachment?.dataUrl === "string" ? attachment.dataUrl.trim() : "";
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([a-z0-9+/=\r\n]+)$/i);
  if (!match) {
    throw new Error("IB image must be a base64 PNG, JPEG, WebP, or GIF data URL");
  }
  const contentType = match[1].toLowerCase();
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  const limit = Number.isFinite(Number(maxImageBytes)) && Number(maxImageBytes) > 0
    ? Number(maxImageBytes)
    : DEFAULT_MAX_IMAGE_BYTES;
  if (!bytes.length) throw new Error("IB image is empty");
  if (bytes.length > limit) throw new Error(`IB image exceeds ${limit} bytes`);

  const day = normalizeDateFolder(receivedAt);
  const targetDir = path.join(stateDir, "ib-inbox", day);
  await fs.mkdir(targetDir, { recursive: true });
  const fileName = `ib-frame-${Date.now()}-${crypto.randomUUID()}${MIME_EXTENSIONS[contentType]}`;
  const absolutePath = path.join(targetDir, fileName);
  await fs.writeFile(absolutePath, bytes, { flag: "wx" });

  return {
    kind: "image",
    contentType,
    isImage: true,
    sourceFileName: attachment?.fileName || "",
    fileName,
    absolutePath,
    relativePath: path.relative(stateDir, absolutePath).replace(/\\/g, "/"),
    sizeBytes: bytes.length,
  };
}

function normalizeDateFolder(receivedAt) {
  const date = receivedAt ? new Date(receivedAt) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString().slice(0, 10) : date.toISOString().slice(0, 10);
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

module.exports = { persistIncomingIbAttachments, pruneIncomingIbAttachments };
