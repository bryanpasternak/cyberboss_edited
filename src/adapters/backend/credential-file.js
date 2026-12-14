const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

function readEncryptedKey(filePath, provider = "DS") {
  if (!filePath || !fs.existsSync(filePath)) return "";
  if (process.platform !== "win32") throw new Error("DPAPI Key 文件只能由保存它的 Windows 用户读取；其他平台请使用环境变量。");
  try {
    const record = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (record.format !== "dpapi-current-user-v1" || typeof record.data !== "string") throw new Error("format");
    // The command line contains no credential. Capture plaintext in memory only.
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Add-Type -AssemblyName System.Security; $r = Get-Content -LiteralPath $env:CYBERBOSS_CREDENTIAL_FILE -Raw | ConvertFrom-Json; $b = [Convert]::FromBase64String($r.data); $p = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Write([System.Text.Encoding]::UTF8.GetString($p)); [Array]::Clear($p, 0, $p.Length)"],
    { env: { ...process.env, CYBERBOSS_CREDENTIAL_FILE: filePath }, encoding: "utf8", windowsHide: true, timeout: 10000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    throw new Error(`无法解密 ${provider} Key，请使用运行 Cyberboss 的同一 Windows 用户重新执行 set-deepseek-key.ps1${provider === "GPT" ? " -Provider GPT" : ""}。`);
  }
}

module.exports = { readEncryptedKey };
