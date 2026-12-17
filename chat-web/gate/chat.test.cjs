'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  http = require('node:http');
const { randomUUID } = require('node:crypto');
const { createChat } = require('./chat.cjs'),
  { createServer } = require('./server.cjs');
const { createModel } = require('./model.cjs');
function fixture(t, model) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-chat-test-'));
  let chat = createChat({ stateDir: dir, model });
  t.after(() => {
    chat.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    chat,
    restart() {
      chat.close();
      chat = createChat({ stateDir: dir, model });
      return chat;
    },
  };
}
test('auth and origin per request, server-controlled prompt, one POST billed once', async (t) => {
  let calls = 0;
  const { chat } = fixture(t, {
    model: 'test',
    usage: () => '',
    reply: async ({ emit }) => {
      calls++;
      emit('流');
      return '流式';
    },
  });
  const host = 'phone.test.ts.net',
    store = { valid: (token) => token === 'session' };
  const server = createServer({ host, store, chat, files: new Map() });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  function call(url, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path: url,
          method: body ? 'POST' : 'GET',
          headers: {
            host,
            origin: 'https://' + host,
            cookie: '__Host-CyberbossPreview=session',
            'x-cyberboss-web': '1',
            'content-type': 'application/json',
            ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode, text }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }
  const id = randomUUID(),
    data = JSON.stringify({ id, text: '测试' });
  for (const url of ['/api/history', '/api/usage', '/api/turn/' + id, '/api/chat'])
    assert.equal((await call(url, url === '/api/chat' ? data : null, { cookie: '' })).status, 401);
  assert.equal((await call('/api/chat', data, { origin: 'https://example.com' })).status, 403);
  assert.equal((await call('/api/chat', data, { 'x-cyberboss-web': '0' })).status, 403);
  assert.equal((await call('/api/chat', JSON.stringify({ id, text: 'q', role: 'developer' }))).status, 400);
  assert.equal((await call('/api/chat', JSON.stringify({ id, text: 'a'.repeat(17000) }))).status, 413);
  assert.equal(calls, 0);
  const first = await call('/api/chat', data);
  assert.deepEqual(
    first.text
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s).type),
    ['accepted', 'delta', 'complete'],
  );
  assert.equal(JSON.parse((await call('/api/chat', data)).text).type, 'complete');
  assert.equal(calls, 1);
  assert.equal(JSON.parse((await call('/api/history')).text).items.length, 2);
  assert.equal(JSON.parse((await call('/api/turn/' + id)).text).message.text, '流式');
});
test('pending, replay, restart, pagination, failure redaction and context limits', async (t) => {
  let release, latest;
  let n = 0;
  const f = fixture(t, {
    async reply({ history, text }) {
      n++;
      latest = history;
      if (text === 'pending') return new Promise((r) => (release = r));
      if (text === 'broken') throw Error('private text');
      return 'ok';
    },
  });
  let chat = f.chat;
  const id = randomUUID(),
    events = [],
    send = (text, key = randomUUID()) =>
      chat.send(
        key,
        text,
        (e) => events.push(e),
        () => true,
      );
  const running = send('pending', id);
  await send('pending', id);
  assert.equal(n, 1);
  assert.equal(chat.history().items[0].status, 'pending');
  await send('second');
  assert.equal(events.at(-1).type, 'rejected');
  release('done');
  await running;
  chat = f.restart();
  await send('pending', id);
  assert.equal(n, 1);
  assert.equal(events.at(-1).message.text, 'done');
  await send('broken');
  assert.equal(events.at(-1).type, 'error');
  assert.ok(!JSON.stringify(chat.history()).includes('private text'));
  for (let i = 0; i < 28; i++) {
    await send('t' + i);
    if (events.at(-1).type === 'rejected') {
      chat = f.restart();
      await send('t' + i);
    }
  }
  assert.equal(latest.length, 50);
  assert.ok(!latest.some((r) => r.text === 'broken'));
  const a = chat.history(),
    b = chat.history(+a.before);
  assert.equal(a.items.length, 40);
  assert.equal(b.items.length, 19);
  assert.equal(new Set([...a.items, ...b.items].map((x) => x.id)).size, 59);
});
test('only final assistant text streamed; latest opening never exposed in output', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-model-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const opening = { text: 'fixture-persona' };
  let requests = 0,
    correct = false;
  const model = createModel({
    stateDir: dir,
    scopeId: 'test-scope',
    opening,
    fixtureKey: 'fake',
    fetcher: async (url, params) => {
      const body = JSON.parse(params.body);
      requests++;
      correct =
        body.input.length === 4 &&
        body.input[0].content[0].text.startsWith(opening.text + '\n\n') &&
        body.input[0].role === 'developer' &&
        body.input[1].content.endsWith('一') &&
        body.input[2].content === '二' &&
        body.input[3].content.endsWith('三') &&
        body.stream &&
        body.tools.length === 0 &&
        !body.store &&
        body.input[0].content[0].prompt_cache_breakpoint.ttl === '12h';
      const msg = {
        id: 'good',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '四' }],
      };
      const events = [
        { type: 'response.output_item.added', item: { ...msg, id: 'other', phase: 'commentary' } },
        { type: 'response.output_text.delta', item_id: 'other', delta: 'hidden' },
        { type: 'response.output_item.added', item: msg },
        { type: 'response.output_text.delta', item_id: 'good', delta: '四' },
        {
          type: 'response.completed',
          response: { status: 'completed', output: [msg], usage: { input_tokens: 44, output_tokens: 2 } },
        },
      ]
        .map((e) => 'data: ' + JSON.stringify(e) + '\r\n\r\n')
        .join('');
      const bytes = Buffer.from(events);
      return new Response(
        new ReadableStream({
          start(c) {
            for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.subarray(i, i + 5));
            c.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const chunks = [],
    createdAt = new Date().toISOString();
  const result = await model.reply({
    text: '三',
    createdAt,
    emit: (d) => chunks.push(d),
    history: ['一', '二'].map((text, i) => ({
      role: i ? 'assistant' : 'user',
      seq: i + 1,
      text,
      kind: 'message',
      createdAt,
    })),
  });
  assert.ok(correct);
  assert.equal(requests, 1);
  assert.equal(result, '四');
  assert.deepEqual(chunks, ['四']);
  assert.match(model.usage(), /输入 44/);
});

test('private text is opt-in and must be a reviewed text document', (t) => {
  const { loadOpening } = require('./opening.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-context-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.md');
  fs.writeFileSync(file, 'local fixture');
  assert.equal(loadOpening('').text, '');
  assert.equal(loadOpening(file).text, 'local fixture');
  assert.throws(() => loadOpening('relative.md'));
  fs.writeFileSync(file, '-----BEGIN PRIVATE KEY-----');
  assert.throws(() => loadOpening(file));
});
test('only enabled loopback-style proxy addresses are eligible for automatic use', () => {
  const { localProxy } = require('./network.cjs');
  assert.equal(localProxy('http=localhost:1234;https=127.0.0.1:5678'), 'http://127.0.0.1:5678');
  for (const v of ['remote.invalid:8080', 'localhost:65536', 'http://user@localhost:8080', '127.0.0.1:0'])
    assert.equal(localProxy(v), '');
});
test('an interrupted stream is not a completed message', async () => {
  const { completedResponse } = require('./model.cjs');
  const body = new Response('data: {"type":"response.output_text.done"}\n\n').body;
  await assert.rejects(
    completedResponse(body, () => {}),
    /interrupted/,
  );
});
