'use strict';
const { chromium } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
const { access } = require('./access.cjs'),
  { createServer } = require('./server.cjs');
const { createChat } = require('./chat.cjs');
async function run() {
  const host = 'phone.test.ts.net',
    url = 'https://' + host + '/';
  const gitSSL = path.join(process.env.ProgramFiles || '', 'Git', 'usr');
  const useGit = process.platform === 'win32' && fs.existsSync(path.join(gitSSL, 'bin', 'openssl.exe'));
  const pem = execFileSync(
    useGit ? path.join(gitSSL, 'bin', 'openssl.exe') : 'openssl',
    [
      'req',
      ...(useGit ? ['-config', path.join(gitSSL, 'ssl', 'openssl.cnf')] : []),
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + host,
      '-keyout',
      '-',
      '-out',
      '-',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-gate-ui-'));
  const store = access(dir);
  let calls = 0;
  const chat = createChat({
    stateDir: dir,
    model: {
      model: 'test',
      usage: () => '本地测试用量 ' + calls,
      async reply({ history, emit, text }) {
        ++calls;
        if (calls === 2) assert.equal(history[1].text, '测试流式段落。');
        emit('测试流式');
        await new Promise((r) => setTimeout(r, 1400));
        return text === '讲个故事' ? '测试流式段落。' : '刷新后收到。';
      },
    },
  });
  const server = require('node:https').createServer(
    { key: pem, cert: pem },
    createServer({ host, store, chat }).listeners('request')[0],
  );
  let browser;
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    browser = await chromium.launch({
      channel: process.env.CHAT_TEST_BROWSER || 'msedge',
      headless: true,
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP ' + host + ':443 127.0.0.1:' + server.address().port,
      ],
    });
    const open = async () => {
      const p = await browser.newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        locale: 'zh-CN',
      });
      p.setDefaultTimeout(7000);
      await p.goto(url);
      await p.getByRole('heading', { name: '配对这台设备' }).waitFor();
      return p;
    };
    const send = async (p, code) => {
      await p.getByLabel('配对码').fill(code);
      await p.getByRole('button', { name: '进入聊天' }).tap();
    };
    const a = await open(),
      b = await open();

    await send(a, '00000000');
    await a.getByRole('alert').waitFor();
    await send(a, store.issue().code);
    await a.getByLabel('消息', { exact: true }).waitFor();
    await a.reload();
    await a.getByText(/发消息开始聊天/).waitFor();

    const cs = await a.context().cookies();
    assert.ok(cs.length === 1 && cs[0].secure && cs[0].httpOnly);
    await a.getByRole('textbox').fill('讲个故事');
    await a.getByRole('button', { name: '发送' }).tap();
    await a.locator('.streaming').waitFor();
    await a.getByText('测试流式段落。').waitFor();
    await a.getByRole('textbox').fill('刷新前');
    await a.getByRole('button', { name: '发送' }).tap();
    await a.locator('.streaming').waitFor();
    await a.reload();
    await a.getByText('刷新后收到。').waitFor();
    assert.equal(calls, 2);

    await send(b, store.issue().code);
    await b.getByText('测试流式段落。').waitFor();
    await a.reload();
    await a.getByLabel('配对码').waitFor();
    await b.getByLabel('打开菜单').tap();
    const drawer = b.getByRole('dialog', { name: '侧边栏', exact: true });
    await drawer.getByRole('button', { name: '生活', exact: true }).tap();
    await b.getByRole('main', { name: '生活' }).getByText('今天的家').waitFor();
    await b.getByLabel('打开菜单').tap();
    await drawer.getByRole('button', { name: '设置', exact: true }).tap();
    await b.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '用量与设备' }).tap();
    await b.getByText('本地测试用量 2').waitFor();
    await b.getByRole('button', { name: '退出这台设备' }).tap();
    await b.getByLabel('配对码').waitFor();
    console.log(
      'PASS HTTPS mobile: login, wrong code, streaming, reload during reply without POST replay, history, usage, browser replacement, logout',
    );
  } finally {
    await browser?.close();
    server.close();
    store.close();
    chat.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
