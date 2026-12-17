'use strict';
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Explorer launches often have no HTTP(S)_PROXY even when Windows uses
// a local HTTP proxy. Only import an enabled loopback proxy, never a PAC,
// remote endpoint, credentials or executable text from the registry.
function proxyFromWindows() {
  if (process.platform !== 'win32') return '';
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script =
    "$p=Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop; if ($p.ProxyEnable -eq 1) { [Console]::Write($p.ProxyServer) }";
  const raw = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: 6000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return localProxy(raw);
}

function localProxy(raw) {
  const entries = raw.split(';').map((s) => s.trim());
  const target =
    entries.find((s) => /^https=/i.test(s))?.slice(6) ?? entries.find((s) => !s.includes('=') && s) ?? '';
  const match = /^(?:http:\/\/)?(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/?$/i.exec(target);
  return match && +match[2] > 0 && +match[2] <= 65535 ? 'http://' + match[1] + ':' + match[2] : '';
}

function configureNetwork() {
  let route = '直连';
  if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY) {
    route = '环境变量代理';
  } else {
    let proxy;
    try {
      proxy = proxyFromWindows();
    } catch {
      throw Error('读取 Windows 代理失败，请检查系统代理后重新打开试聊。');
    }
    if (proxy) {
      process.env.HTTPS_PROXY = proxy;
      process.env.HTTP_PROXY = proxy;
      route = 'Windows 本机代理';
    }
  }
  // Node 24 can refresh the built-in fetch dispatcher after process startup.
  if (route !== '直连') {
    if (typeof http.setGlobalProxyFromEnv !== 'function') throw Error('Proxy support requires Node 24.14+.');
    http.setGlobalProxyFromEnv();
  }
  return route;
}

module.exports = { configureNetwork, localProxy };
