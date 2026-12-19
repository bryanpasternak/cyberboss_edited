'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { defaults, validate, convert, compose, createSession } = require('./session.cjs');
const { makeStone } = require('./stone.cjs');
function init(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-modules-'));
  const db = new DatabaseSync(path.join(dir, 'f.sqlite'));
  db.exec(
    'CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT);CREATE TABLE turns(seq INTEGER PRIMARY KEY,id TEXT,prompt TEXT,sent INTEGER,answer TEXT,finished INTEGER,problem TEXT)',
  );
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const turn = (i, err = false) =>
    db
      .prepare('INSERT INTO turns VALUES(?,?,?,?,?,?,?)')
      .run(
        i,
        randomUUID(),
        'question' + i,
        1700000000000 + i,
        err ? null : 'answer' + i,
        1700000010000 + i,
        err ? 'failed' : null,
      );
  return { dir, db, turn };
}
test('independent projection excludes handoff, tool and injected content', () => {
  const f = {
    id: 'q',
    sent: 1,
    finished: 2,
    prompt: 'one',
    answer: 'two',
    developer: 'excluded',
    summary: 'excluded',
    tools: 'excluded',
  };
  assert.ok(!JSON.stringify(convert(f, 'c')).includes('excluded'));
  assert.throws(() => convert({ ...f, answer: '<memory_context>abc' }, 'c'));
  assert.throws(() => validate({ ...defaults, cmd: 'secret' }));
  assert.deepEqual(
    compose({ ...defaults, shared: false, note: 'off' }, { selected: [{ text: 'test' }] }).memories,
    [],
  );
  assert.deepEqual(compose({ ...defaults, carry: true, note: 'plan' }, { selected: [] }).summaries, [
    { text: 'plan' },
  ]);
});
test('failed flush, restart, per-turn opt-out, two sources, stable original IDs', async (t) => {
  const { dir, db, turn } = init(t);
  turn(1);
  turn(2, true);
  const received = [],
    stone = {
      target: () => 'fixture',
      readBlock: async () => ({ selected: [{ text: 'fixture' }], total: 1 }),
      async ingest(rows) {
        if (!received.length) {
          received.push(rows);
          throw Error('uncertain');
        }
        received.push(rows);
        return { batch: 'done', count: rows.length };
      },
    };
  const settings = { db, stone, backfill: true, scopeId: 'self', automatic: false };
  let session = createSession(settings);
  session.save({ ...defaults, carry: true, note: 'not for SM', archive: false });
  await session.sync();
  assert.equal(session.status().pending, 1);
  assert.equal(session.status().warning, true);
  turn(3);
  session.record(3, session.policy());
  session.close();
  session = createSession(settings);
  await session.sync();
  assert.deepEqual(received[0], received[1]);
  assert.equal(received[1].length, 2);
  assert.equal(session.status().selected, 1);
  assert.equal(session.status().archived, 1);
  assert.equal(JSON.stringify(received).includes('not for SM'), false);
  session.save(defaults);
  turn(4);
  session.record(4, defaults);
  await session.sync();
  await session.sync();
  assert.equal(received.length, 3);
  assert.equal(received[2][0].content, 'question4');
  assert.equal(session.status().archived, 2);
  session.close();
});
test(
  'real SM CLI: separate profile, replay after crash, no writes to prior store',
  { skip: !process.env.CYBERBOSS_SM_ROOT },
  async (t) => {
    const { dir, db, turn } = init(t);
    turn(1);
    turn(2, true);
    const store = makeStone(dir, require('./local.cjs').repo());
    await store.init();
    const id = store.target();
    assert.ok(id);
    const profile = { db, stone: store, backfill: true, scopeId: 'test', automatic: false };
    let s = createSession(profile);
    await s.sync();
    assert.equal(s.status().warning, false);
    assert.equal((await store.stats()).messages, 2);
    db.exec('UPDATE sm_outbox SET batch=NULL,archived=NULL');
    s.close();
    s = createSession(profile);
    await s.sync();
    assert.equal((await store.batches()).length, 1);
    assert.equal((await store.stats()).messages, 2);
    assert.equal(s.status().archived, 1);
    assert.equal((await store.readBlock()).selected.length, 0);
    s.close();
  },
);
test('custom history: 0, 7, 18, 37 and large values; never include a partial pair', (t) => {
  const { dir, db, turn } = init(t);
  for (let i = 1; i <= 42; i++) turn(i);
  turn(43, true);
  const { historyFor } = require('./history.cjs');
  const make = () => createSession({ db, scopeId: 'fixture', automatic: false });
  for (const pairs of [0, 7, 18, 37, Number.MAX_SAFE_INTEGER]) {
    const s = make();
    s.save({ ...defaults, pairs });
    s.close();
    const reopened = make();
    assert.equal(reopened.policy().pairs, pairs);
    const history = historyFor(db, pairs, 64000);
    assert.equal(history.length, 2 * Math.min(42, pairs));
    if (pairs) assert.equal(history[0].text, 'question' + (43 - Math.min(42, pairs)));
    reopened.close();
  }
  for (const pairs of [-1, 1.5, '7', NaN, Number.MAX_SAFE_INTEGER + 1, null])
    assert.throws(() => validate({ ...defaults, pairs }));
  assert.equal(historyFor(db, 37, 1).length, 0);
  assert.equal(historyFor(db, 37, 18).length, 2);
});
