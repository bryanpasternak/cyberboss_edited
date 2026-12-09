const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

class StardewWindowCapture {
  constructor(config = {}, options = {}) {
    this.outputDir = path.resolve(
      options.outputDir || path.join(config.stateDir || process.cwd(), "stardew-vision"),
    );
    this.scriptPath = path.resolve(
      options.scriptPath || path.join(__dirname, "..", "..", "scripts", "capture-stardew-window.ps1"),
    );
    this.keep = positiveInt(options.keep, 12);
    this.execFile = typeof options.execFile === "function" ? options.execFile : execFileAsync;
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
  }

  async capture({ port, processId, windowTitleMarker = "" }) {
    const normalizedPort = positiveInt(port, 0);
    const normalizedProcessId = positiveInt(processId, 0);
    if (!normalizedProcessId) throw new Error("Stardew window capture requires the target process id");

    await fs.promises.mkdir(this.outputDir, { recursive: true });
    const outputFile = path.join(this.outputDir, `stardew-${this.now()}.png`);
    const { stdout = "", stderr = "" } = await this.execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", this.scriptPath,
        "-ProcessId", String(normalizedProcessId),
        "-Port", String(normalizedPort),
        "-WindowTitleMarker", String(windowTitleMarker || ""),
        "-OutputPath", outputFile,
      ],
      { windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024 },
    );
    const result = parseCaptureResult(stdout);
    if (!result?.ok) {
      throw new Error(result?.error || String(stderr || "Stardew screenshot failed").trim());
    }
    const stat = await fs.promises.stat(result.filePath);
    if (!stat.isFile() || stat.size <= 0) throw new Error("Stardew screenshot is empty");
    await this.prune();
    return { ...result, bytes: stat.size, mimeType: "image/png" };
  }

  async prune() {
    const entries = await fs.promises.readdir(this.outputDir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^stardew-\d+\.png$/i.test(entry.name)) continue;
      const filePath = path.join(this.outputDir, entry.name);
      const stat = await fs.promises.stat(filePath);
      files.push({ filePath, mtimeMs: stat.mtimeMs });
    }
    files.sort((left, right) => right.mtimeMs - left.mtimeMs);
    await Promise.all(files.slice(this.keep).map((item) => fs.promises.rm(item.filePath, { force: true })));
  }
}

function parseCaptureResult(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(lines[index]);
    } catch {
      // PowerShell can emit harmless host output before the JSON result.
    }
  }
  throw new Error("Stardew screenshot returned no JSON result");
}

function positiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

module.exports = { StardewWindowCapture, parseCaptureResult };
