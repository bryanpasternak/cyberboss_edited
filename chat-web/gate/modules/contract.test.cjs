const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  http = require('node:http');
const { randomUUID } = require('node:crypto');
const { createChat } = require('../chat.cjs');
const { createServer } = require('../server.cjs');
const { createModel } = require('../model.cjs');

test('paired API v1: session composition and archive controls are independent', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-contract-'));
  const calls = [],
    records = [];
  const stone = {
    target: () => 'main',
    ingest: async (rows) => {
      records.push(...rows);
      return { batch: 'ok', count: rows.length };
    },
    readBlock: async () => ({
      selected: [{ id: '1', date: '2026-12-19', text: 'LOCAL-SM-EXAMPLE' }],
      total: 1,
    }),
  };
  const model = createModel({
    stateDir: dir,
    scopeId: 'test',
    fixtureKey: 'fixture',
    opening: { text: 'LOCAL-LEGACY-EXAMPLE', bytes: 24, personaOnly: 'base' },
    fetcher: async (url, init) => {
      calls.push(JSON.parse(init.body));
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'answer ' + calls.length }],
          },
        ],
      });
    },
  });
  const chat = createChat({ stateDir: dir, stone, model });
  const host = 'test.example.ts.net';
  const server = createServer({ host, store: { valid: (v) => v === 'ok' }, chat, files: new Map() });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    chat.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  function api(url, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = body && JSON.stringify(body);
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path: url,
          method: data ? 'POST' : 'GET',
          headers: {
            host,
            origin: 'https://' + host,
            cookie: '__Host-CyberbossPreview=ok',
            'x-cyberboss-web': '1',
            'content-type': 'application/json',
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (x) => (text += x));
          res.on('end', () => resolve({ status: res.statusCode, text }));
        },
      );
      req.on('error', reject);
      req.end(data);
    });
  }
  const route = '/api/session',
    send = (text) => api('/api/chat', { text, id: randomUUID() });
  await chat.session.sync();
  const first = JSON.parse((await api(route)).text);
  assert.equal(first.selected, 1);
  assert.equal(first.available, true);
  assert.ok(!JSON.stringify(first).includes('LOCAL-SM'));
  assert.equal((await api(route, null, { cookie: '' })).status, 401);
  assert.equal((await api(route, first.profile, { origin: 'https://other.example' })).status, 403);
  assert.equal((await api(route, { ...first.profile, target: 'outside' })).status, 400);
  assert.equal((await api(route, { ...first.profile, note: 'x'.repeat(601) })).status, 400);
  for (const pairs of [7, 18, 37, 0]) {
    assert.equal((await api(route, { ...first.profile, pairs })).status, 200);
    assert.equal(JSON.parse((await api(route)).text).profile.pairs, pairs);
  }
  for (const pairs of [-1, 0.2, '37'])
    assert.equal((await api(route, { ...first.profile, pairs })).status, 400);
  await api(route, first.profile);
  assert.equal(calls.length, 0);
  await send('question1');
  await chat.session.sync();
  assert.ok(
    JSON.stringify(calls[0]).includes('LOCAL-LEGACY-EXAMPLE') &&
      JSON.stringify(calls[0]).includes('LOCAL-SM-EXAMPLE'),
  );
  const profile = {
    pairs: 0,
    effort: 'high',
    legacy: false,
    shared: false,
    archive: false,
    note: 'NOT-AN-ARCHIVE',
    carry: true,
  };
  assert.equal((await api(route, profile)).status, 200);
  await send('question2');
  assert.equal(calls[1].reasoning.effort, 'high');
  assert.ok(JSON.stringify(calls[1]).includes(profile.note));
  assert.doesNotMatch(JSON.stringify(calls[1]), /question1|LOCAL-LEGACY|LOCAL-SM/);
  await api(route, { ...first.profile, carry: true, note: profile.note });
  await send('question3');
  await chat.session.sync();
  assert.deepEqual(
    records.map((x) => x.content),
    ['question1', 'answer 1', 'question3', 'answer 3'],
  );
  assert.equal(JSON.parse((await api(route)).text).archived, 2);
  assert.equal(JSON.parse((await api('/api/history')).text).items.length, 6);
});
