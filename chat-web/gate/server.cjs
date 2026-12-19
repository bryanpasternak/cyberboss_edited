'use strict';
const http = require('node:http'),
  fs = require('node:fs'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { access, LIFE } = require('./access.cjs');
const root = path.join(__dirname, '..');
const login = fs.readFileSync(path.join(__dirname, 'pair.html'), 'utf8');
const cookie = '__Host-CyberbossPreview';
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp',
};

function filesFromBuild() {
  const files = new Map();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'dist-paired', 'paired-files.json'), 'utf8').replace(/^\uFEFF/, ''),
  );
  if (manifest.length !== 6) throw Error('wrong file count');
  for (const { name, hash } of manifest) {
    if (
      !/^(index\.html|moon\.svg|art\/(illustrations|panorama)\.webp|assets\/index-[\w-]+\.(js|css))$/.test(
        name,
      )
    )
      throw Error('unexpected file');
    const data = fs.readFileSync(path.join(root, 'dist-paired', name));
    if (createHash('sha256').update(data).digest('hex') !== hash.toLowerCase())
      throw Error('preview content mismatch');
    files.set('/' + name, { data, type: mime[path.extname(name)] });
  }
  files.set('/', files.get('/index.html'));
  return files;
}

function createServer({ host, store, chat, files = filesFromBuild() }) {
  if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host)) throw Error('Invalid Tailscale DNS name');
  const origin = 'https://' + host;
  const server = http.createServer(
    { requestTimeout: 10000, headersTimeout: 8000, maxHeaderSize: 16384 },
    (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    },
  );
  server.setTimeout(15000, (s) => s.destroy());

  async function handle(req, res) {
    const end = (status) => res.writeHead(status).end();
    if (![host, host + ':443'].includes(req.headers.host)) return end(421);
    const url = req.url.split('?')[0];
    const token = (req.headers.cookie || '')
      .split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
    const redirect = (value) => {
      res.setHeader(
        'Set-Cookie',
        cookie + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + (value ? LIFE : 0),
      );
      res.writeHead(303, { Location: '/' }).end();
    };
    const gate = (failed) => {
      const page = failed
        ? login.replace('<!-- error -->', '<p role="alert">配对码不正确或已失效，请查看电脑。</p>')
        : login;
      res.writeHead(failed ? 403 : 200, { 'Content-Type': mime['.html'] }).end(page);
    };
    if (url.startsWith('/api/') && chat) return chat.route(req, res, origin, () => store.valid(token));
    if (req.method === 'POST') {
      if (!['/auth/pair', '/auth/logout'].includes(req.url)) return end(404);
      if (
        req.headers.origin !== origin ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
      )
        return end(403);
      if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return end(415);
      if (
        req.headers['transfer-encoding'] ||
        !req.headers['content-length'] ||
        +req.headers['content-length'] > 128
      )
        return end(413);
      let form = '';
      for await (const chunk of req) form += chunk.toString('utf8');
      if (url === '/auth/logout') {
        store.logout(token);
        return redirect('');
      }
      if (!/^code=[0-9]{8}$/.test(form)) return gate(true);
      const issued = store.claim(form.slice(5));
      return issued ? redirect(issued) : gate(true);
    }
    if (!['GET', 'HEAD'].includes(req.method)) return end(405);
    if (!store.valid(token)) return url === '/' ? gate(false) : end(401);
    if (url === '/auth/status') return end(204);
    const file = files.get(url);
    if (!file) return end(404);
    res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.data.length });
    res.end(req.method === 'GET' ? file.data : undefined);
  }
  return server;
}
function start({ opening } = {}) {
  const { execFileSync } = require('node:child_process');
  const ts = path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe');
  const status = JSON.parse(
    execFileSync(ts, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }),
  );
  if (status.BackendState !== 'Running') throw Error('Tailscale not connected');
  const host = status.Self.DNSName.replace(/\.$/, '');
  const store = access();
  const stone = process.env.CYBERBOSS_SM_ROOT ? require('./modules/local.cjs').localStone() : undefined;
  if (stone) stone.target();
  const chat = require('./chat.cjs').createChat({ stone, opening });
  const server = createServer({ host, store, chat });
  server.listen(45871, '127.0.0.1', () => console.log('Paired chat ready'));
}
if (require.main === module) start();
module.exports = { createServer, start };
