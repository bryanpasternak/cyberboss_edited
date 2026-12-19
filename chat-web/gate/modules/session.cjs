'use strict';
const { createHash } = require('node:crypto');
const defaults = Object.freeze({
  pairs: 25,
  effort: 'medium',
  legacy: true,
  shared: true,
  archive: true,
  carry: false,
  note: '',
});
function validate(settings) {
  if (
    !settings ||
    Object.keys(settings).sort().join(',') !== Object.keys(defaults).sort().join(',') ||
    !Number.isSafeInteger(settings.pairs) ||
    settings.pairs < 0 ||
    !['low', 'medium', 'high', 'xhigh'].includes(settings.effort) ||
    ['legacy', 'shared', 'archive', 'carry'].some((k) => typeof settings[k] !== 'boolean') ||
    typeof settings.note !== 'string' ||
    settings.note.length > 600
  )
    throw Error('Invalid session settings');
  return { ...settings };
}

// No model instructions, summary, operational metadata or injected blocks enter this projection.
function convert(turn, conversationId, source = 'web') {
  if (
    !['web', 'cli', 'activity', 'antigravity'].includes(source) ||
    !turn.id ||
    !conversationId ||
    !Number.isSafeInteger(turn.sent) ||
    !Number.isSafeInteger(turn.finished)
  )
    throw Error('Invalid conversation identity or time');
  return ['user', 'assistant'].map((role, index) => {
    const content = index ? turn.answer : turn.prompt;
    if (
      typeof content !== 'string' ||
      !content.trim() ||
      /^\s*(?:<memory_context>|<!-- stmem-rule:|CYBERBOSS_HANDOFF_CONTEXT\r?\n)/.test(content)
    )
      throw Error('Excluded content');
    return {
      externalId: source + ':' + conversationId + ':' + turn.id + ':' + role,
      conversationId,
      timestamp: new Date(index ? turn.finished : turn.sent).toISOString(),
      role,
      content,
      metadata: { source },
    };
  });
}
function compose(profile, block) {
  const memories = profile.shared ? block.selected.map(({ date, text }) => ({ date, text })) : [];
  const summaries = profile.carry && profile.note.trim() ? [{ text: profile.note.trim() }] : [];
  return { legacy: profile.legacy, effort: profile.effort, pairs: profile.pairs, memories, summaries };
}
function createSession({ db, scopeId, stone, automatic = true, backfill = false, initial = defaults }) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS sm_outbox(seq INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, batch TEXT, archived INTEGER);',
  );
  const load = (k) => db.prepare('SELECT value FROM settings WHERE name=?').get(k)?.value;
  const write = (k, v) => db.prepare('INSERT OR REPLACE INTO settings(name,value) VALUES (?,?)').run(k, v);
  const policy = () => validate(JSON.parse(load('moduleProfile') || JSON.stringify(initial)));
  const save = (next) => write('moduleProfile', JSON.stringify(validate(next)));
  const enroll = db.prepare('INSERT OR IGNORE INTO sm_outbox(seq,enabled) VALUES (?,?)');
  const initialSync = () => {
    if (load('moduleEnrollment')) {
      if (backfill && load('moduleEnrollment') === 'existing-and-new')
        db.exec(
          'INSERT OR IGNORE INTO sm_outbox(seq,enabled) SELECT seq,1 FROM turns WHERE answer IS NOT NULL AND problem IS NULL',
        );
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!load('moduleEnrollment')) {
        db.prepare(
          'INSERT OR IGNORE INTO sm_outbox(seq,enabled) SELECT seq,? FROM turns WHERE answer IS NOT NULL AND problem IS NULL',
        ).run(backfill ? 1 : 0);
        write('moduleEnrollment', backfill ? 'existing-and-new' : 'new-only');
        if (!load('moduleProfile')) save(initial);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  initialSync();
  const pending =
    ' FROM sm_outbox o JOIN turns t ON o.seq=t.seq WHERE o.enabled=1 AND o.batch IS NULL AND t.answer IS NOT NULL AND t.problem IS NULL';
  const count = () => db.prepare('SELECT count(*) n' + pending).get().n;
  const next = db.prepare(
    'SELECT t.seq,t.id,t.sent,t.finished,t.prompt,t.answer' + pending + ' ORDER BY t.seq LIMIT 40',
  );
  const mark = db.prepare(
    'UPDATE sm_outbox SET batch=?, archived=? WHERE seq=? AND batch IS NULL AND enabled=1',
  );
  const source = createHash('sha256')
    .update('web:' + scopeId)
    .digest('hex')
    .slice(0, 24);
  let block = { selected: [], total: 0 },
    syncing = null,
    closed = false,
    warning = false,
    timer = null,
    lastRead = 0,
    lastTry = 0;
  function status() {
    const info = db
      .prepare('SELECT COUNT(*) n, MAX(archived) last FROM sm_outbox WHERE batch IS NOT NULL')
      .get();
    return {
      profile: policy(),
      pending: count(),
      archived: info.n,
      latest: info.last,
      available: !!stone,
      syncing: !!syncing,
      warning,
      selected: block.selected.length,
      total: block.total,
    };
  }
  async function tick() {
    lastTry = Date.now();
    const id = stone.target();
    if (load('moduleTarget') && load('moduleTarget') !== id) throw Error('SM target changed');
    if (!load('moduleTarget')) write('moduleTarget', id);
    while (!closed) {
      const rows = next.all();
      if (!rows.length) break;
      const records = rows.flatMap((row) => convert(row, source));
      const result = await stone.ingest(records);
      if (!result.batch || result.count !== records.length) throw Error('Incomplete SM batch');
      if (closed) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) mark.run(result.batch, Date.now(), row.seq);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
    if (!closed) {
      block = await stone.readBlock();
      warning = false;
      lastRead = Date.now();
    }
  }
  function sync() {
    if (closed || !stone) return Promise.resolve();
    if (!syncing)
      syncing = tick()
        .catch(() => {
          warning = true;
        })
        .finally(() => {
          syncing = null;
        });
    return syncing;
  }
  function schedule() {
    if (!automatic || closed || !stone || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void sync();
    }, 900);
    timer.unref();
  }
  const loop =
    automatic && stone
      ? setInterval(() => {
          if (count() || Date.now() - lastRead > 900000) void sync();
        }, 60000).unref()
      : null;
  if (automatic && stone) void sync();
  return {
    policy,
    save,
    status,
    sync,
    schedule,
    record(seq, profile) {
      enroll.run(seq, profile.archive ? 1 : 0);
    },
    async assemble(profile) {
      if (profile.shared && stone && !lastRead && (syncing || Date.now() - lastTry > 60000)) await sync();
      return compose(profile, block);
    },
    close() {
      closed = true;
      clearInterval(loop);
      clearTimeout(timer);
    },
  };
}
module.exports = { defaults, validate, convert, compose, createSession };
