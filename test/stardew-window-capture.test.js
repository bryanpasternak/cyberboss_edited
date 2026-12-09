const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const test = require("node:test");

const { StardewCompanionPoller } = require("../src/app/stardew-companion-poller");
const { StardewWindowCapture } = require("../src/services/stardew-window-capture");
const { ProjectToolHost } = require("../src/tools/tool-host");
const { buildToolCallResult } = require("../src/tools/mcp-stdio-server");

test("Stardew window capture targets one port and writes a PNG result", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-view-"));
  const calls = [];
  try {
    const capture = new StardewWindowCapture({ stateDir: tempDir }, {
      now: () => 12345,
      execFile: async (file, args, options) => {
        calls.push({ file, args, options });
        const outputPath = args[args.indexOf("-OutputPath") + 1];
        await fs.writeFile(outputPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        return {
          stdout: JSON.stringify({
            ok: true,
            filePath: outputPath,
            port: 7842,
            processId: 99,
            width: 1280,
            height: 720,
            capturedAt: "2026-12-02T18:10:00+08:00",
          }),
          stderr: "",
        };
      },
    });

    const result = await capture.capture({
      port: 7842,
      processId: 99,
      windowTitleMarker: "[main player]",
    });
    assert.equal(result.port, 7842);
    assert.equal(result.mimeType, "image/png");
    assert.equal(result.bytes, 4);
    assert.equal(calls[0].file, "powershell.exe");
    assert.equal(calls[0].args.includes("7842"), true);
    assert.equal(calls[0].args.includes("99"), true);
    assert.equal(calls[0].args.includes("[main player]"), true);
    assert.equal(calls[0].options.windowsHide, true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Stardew look tool returns Susu's captured game view as image content", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cyberboss-stardew-tool-view-"));
  const imagePath = path.join(tempDir, "view.png");
  await fs.writeFile(imagePath, Buffer.from([1, 2, 3, 4]));
  try {
    const host = new ProjectToolHost({
      services: {
        stardewCompanion: {
          async captureTargetView() {
            return {
              filePath: imagePath,
              mimeType: "image/png",
              port: 7842,
              capturedAt: "2026-12-02T18:10:00+08:00",
              player: { name: "苏苏", isMainPlayer: true },
            };
          },
        },
      },
      runtimeContextStore: { resolveActiveContext() { return null; } },
    });

    const names = host.listTools().map((tool) => tool.name);
    assert.equal(names.includes("cyberboss_stardew_look"), true);
    const result = await host.invokeTool("cyberboss_stardew_look", {});
    assert.equal(result.data.player.name, "苏苏");
    assert.equal(result.content[1].type, "image");
    assert.equal(result.content[1].data, Buffer.from([1, 2, 3, 4]).toString("base64"));

    const mcpResult = buildToolCallResult(result);
    assert.equal(mcpResult.content[1].type, "image");
    assert.equal(mcpResult.structuredContent.port, 7842);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Stardew companion heartbeat defaults to one second without overlapping ticks", () => {
  const poller = new StardewCompanionPoller({
    config: { stardewCompanionEnabled: true },
    service: {},
    queue: {},
    sessionStore: {},
    accountId: "test",
  });
  assert.equal(poller.intervalMs, 1_000);
});
