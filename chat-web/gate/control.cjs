'use strict';
const { access } = require('./access.cjs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline/promises');

async function main() {
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw Error('请双击电脑上的配对工具。');
  const store = access();
  if (process.argv[2] === 'revoke') {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('要让已配对的浏览器退出，并取消所有配对码吗？输入 YES 确认：');
    rl.close();
    if (answer.trim() === 'YES') {
      store.revoke();
      console.log('已撤销配对。');
    }
    store.close();
    return;
  }
  const ts = path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe');
  const status = JSON.parse(
    execFileSync(ts, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }),
  );
  if (status.BackendState !== 'Running') throw Error('请先连接 Tailscale。');
  const host = status.Self.DNSName.replace(/\.$/, '');
  const req = require('node:http').get({
    hostname: '127.0.0.1',
    port: 45871,
    path: '/',
    headers: { Host: host },
    timeout: 3000,
  });
  const [res] = await require('node:events').once(req, 'response');
  let body = '';
  for await (const part of res) body += part;
  if (res.statusCode !== 200 || !body.includes('action="/auth/pair"')) throw Error('配对服务还没启动。');
  const issued = store.issue();
  process.stdout.write('\x1b]0;CyberBoss - 手机配对\x07');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let timer;
  function finish(message) {
    clearInterval(timer);
    store.cancel(issued.salt);
    store.close();
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write('\x1b[2J\x1b[3J\x1b[H\n  ' + message + '\n');
    setTimeout(() => process.exit(0), 2200);
  }
  function refresh() {
    const tries = store.state(issued.salt);
    if (!tries) {
      finish('配对码已关闭。请以手机页面为准。');
      return;
    }
    const seconds = Math.max(0, Math.ceil((issued.expires - Date.now()) / 1000));
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    process.stdout.write(
      '\x1b[H' +
        [
          '',
          '  CyberBoss  /  手机配对',
          '',
          '  用手机浏览器打开 https://' + host + '/',
          '',
          '  在手机上输入：  \x1b[1;96m' + issued.code.slice(0, 4) + '  ' + issued.code.slice(4) + '\x1b[0m',
          '',
          '  剩余 ' + time + '    可尝试 ' + tries + ' 次      ',
          '',
          '  配对码只用一次，请保密。新配对成功后旧浏览器退出。',
          '  按 Esc 取消。再次打开此工具会生成新码。',
          '',
        ].join('\n'),
    );
  }
  process.stdout.write('\x1b[2J');
  process.stdin.on('data', (b) => {
    if (b.includes(27) || b.includes(3)) finish('配对码已取消。');
  });
  timer = setInterval(refresh, 1000);
  refresh();
}
main().catch(() => {
  console.error('无法打开配对工具，请检查电脑上的 Tailscale 和预览服务。');
  process.exit(1);
});
