'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  http = require('node:http');
const { access, TTL, LIFE, ATTEMPTS } = require('./access.cjs');
const { createServer } = require('./server.cjs');
const host = 'phone.test.ts.net';
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-gate-test-'));
  return dir;
}
test('expiry, attempts, cancel, rotation, replay and restart', (t) => {
  const root = fixture();
  let now = Date.now();
  const store = access(root, () => now);
  const local = access(root, () => now);
  t.after(() => {
    store.close();
    local.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  let a = local.issue();
  for (let i = 0; i < ATTEMPTS; i++) assert.ok(!store.claim(a.code === '12345678' ? '00000000' : '12345678'));
  assert.ok(!store.claim(a.code));
  a = local.issue();
  now += TTL;
  assert.ok(!store.claim(a.code));
  a = local.issue();
  local.cancel(a.salt);
  assert.ok(!store.claim(a.code));
  a = local.issue();
  const b = local.issue();
  assert.equal(local.state(a.salt), 0);
  const token = store.claim(b.code);
  assert.ok(token && store.valid(token));
  assert.ok(!local.claim(b.code));
  const restarted = access(root, () => now);
  assert.ok(restarted.valid(token));
  restarted.close();
  now += LIFE * 1000;
  assert.ok(!store.valid(token));
  const newToken = store.claim(local.issue().code);
  local.revoke();
  assert.ok(!store.valid(newToken));
});
test('default deny, request policy, single claim and logout', async (t) => {
  const root = fixture();
  const store = access(root);
  const server = createServer({ host, store, files: new Map() });
  t.after(() => {
    server.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const request = (url, form, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path: url,
          method: form == null ? 'GET' : 'POST',
          headers: {
            Host: host,
            ...(form == null
              ? {}
              : {
                  Origin: 'https://' + host,
                  'Content-Type': 'application/x-www-form-urlencoded',
                  'Content-Length': Buffer.byteLength(form),
                }),
            ...headers,
          },
        },
        (res) => {
          let body = '';
          res.on('data', (b) => (body += b));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        },
      );
      req.on('error', reject);
      req.end(form);
    });
  const login = await request('/');
  assert.equal(login.status, 200);
  assert.ok(login.body.includes('配对这台设备') && !login.body.includes('/assets/'));
  assert.equal(login.headers['cache-control'], 'no-store');
  for (const url of [
    '/index.html',
    '/art/panorama.webp',
    '/auth/status',
    '/api/chat',
    '/../.env',
    '/access.sqlite',
  ])
    assert.equal((await request(url)).status, 401);
  assert.equal((await request('/', null, { Host: 'localhost' })).status, 421);
  const code = 'code=' + store.issue().code;
  assert.equal((await request('/auth/pair', code, { Origin: 'https://other.test' })).status, 403);
  assert.equal((await request('/auth/pair', code, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await request('/auth/pair', 'x'.repeat(130))).status, 413);
  assert.equal((await request('/auth/pair?x=x', code)).status, 404);
  const results = await Promise.all([request('/auth/pair', code), request('/auth/pair', code)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 403]);
  const result = results.find((r) => r.status === 303);
  const full = result.headers['set-cookie'][0];
  assert.ok(full.includes('Secure; HttpOnly; SameSite=Lax; Max-Age=2592000') && full.startsWith('__Host-'));
  const auth = { Cookie: full.split(';')[0] };
  assert.equal((await request('/auth/status', null, auth)).status, 204);
  assert.equal((await request('/.env', null, auth)).status, 404);
  assert.equal((await request('/auth/logout', '', auth)).status, 303);
  assert.equal((await request('/auth/status', null, auth)).status, 401);
});
