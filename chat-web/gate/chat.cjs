'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { createModel } = require('./model.cjs');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reason(e) {
  if (e.status === 429) return 'API 限流或余额不足，未自动重发。';
  if (e.status === 401 || e.status === 403) return '请在电脑上检查 API 密钥和模型权限。';
  if (e.name === 'TimeoutError') return '等待 API 超时，未自动重发。';
  if (e.status) return 'API 暂时无法回复（HTTP ' + e.status + '），未自动重发。';
  return '没有收到完整回复，请检查电脑网络。未自动重发。';
}
const { createSession, defaults } = require('./modules/session.cjs');
function createChat({
  stateDir = path.join(process.env.LOCALAPPDATA, 'Cyberboss', 'ChatWeb'),
  model,
  stone,
  backfill = false,
} = {}) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(stateDir, 'web-chat.sqlite'));
  db.exec(
    'PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS turns(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, sent INTEGER NOT NULL, prompt TEXT NOT NULL, answer TEXT, finished INTEGER, problem TEXT); CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL)',
  );
  db.prepare("INSERT OR IGNORE INTO settings VALUES('scope',?)").run(randomUUID());
  const scopeId = db.prepare("SELECT value FROM settings WHERE name='scope'").get().value;
  try {
    model ??= createModel({ stateDir, scopeId });
  } catch (e) {
    db.close();
    throw e;
  }
  const session = createSession({
    db,
    scopeId,
    stone,
    backfill,
    initial: { ...defaults, shared: !!stone, archive: !!stone },
  });
  const lookup = db.prepare('SELECT * FROM turns WHERE id=?');
  let current = null,
    started = [];
  const assistant = (row) => ({
    role: 'assistant',
    id: 'reply-' + row.id,
    time: row.finished,
    text: row.answer,
  });
  function result(row) {
    if (!row) return { type: 'missing' };
    if (row.answer) return { type: 'complete', message: assistant(row) };
    if (row.problem) return { type: 'error', detail: row.problem };
    if (current === row.id) return { type: 'accepted' };
    return { type: 'error', detail: '服务重启，回复未确认。未自动重发。' };
  }
  function history(before) {
    const rows = db
      .prepare('SELECT * FROM turns WHERE seq<? ORDER BY seq DESC LIMIT 21')
      .all(before || Number.MAX_SAFE_INTEGER);
    const more = rows.length > 20;
    const page = rows.slice(0, 20).reverse();
    const items = [];
    for (const row of page) {
      const r = result(row);
      const user = { role: 'user', id: row.id, time: row.sent, text: row.prompt };
      if (r.type === 'error') Object.assign(user, { status: 'interrupted', detail: r.detail });
      if (r.type === 'accepted') user.status = 'pending';
      items.push(user);
      if (r.type === 'complete') items.push(r.message);
    }
    return { items, before: more ? String(page[0].seq) : null };
  }
  async function send(id, text, emit, valid) {
    const prior = lookup.get(id);
    if (prior) {
      if (prior.prompt !== text) return emit({ type: 'error', detail: '这条消息的编号已经使用。' });
      return emit(result(prior));
    }
    if (current) return emit({ type: 'rejected', detail: '还有一条正在回复，稍后再试' });
    started = started.filter((n) => n > Date.now() - 60000);
    if (started.length >= 12) return emit({ type: 'rejected', detail: '消息太快了，请稍后再试' });
    const profile = session.policy();
    const context = require('./modules/history.cjs').historyFor(
      db,
      profile.pairs,
      model.maxHistoryBytes ?? 64000,
    );
    if (!valid()) return;
    const sent = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('INSERT INTO turns(id,sent,prompt) VALUES (?,?,?)').run(id, sent, text);
      session.record(row.lastInsertRowid, profile);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    started.push(sent);
    current = id;
    try {
      emit({ type: 'accepted' });
      const answer = await model.reply({
        modules: await session.assemble(profile),
        text,
        history: context,
        createdAt: new Date(sent).toISOString(),
        emit: (delta) => emit({ type: 'delta', text: delta }),
      });
      if (!answer?.trim()) throw Error('empty response');
      db.prepare('UPDATE turns SET answer=?,finished=? WHERE id=?').run(answer, Date.now(), id);
      session.schedule();
    } catch (e) {
      db.prepare('UPDATE turns SET problem=? WHERE id=? AND answer IS NULL').run(reason(e), id);
    } finally {
      current = null;
    }
    emit(result(lookup.get(id)));
  }
  async function route(req, res, origin, valid) {
    const end = (status) => res.writeHead(status).end();
    const json = (data) =>
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
    if (!valid()) return end(401);
    if (
      req.headers['x-cyberboss-web'] !== '1' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    )
      return end(403);
    if (req.method === 'GET') {
      if (req.url === '/api/session') return json(session.status());
      const page = req.url.match(/^\/api\/history(?:\?before=([1-9]\d{0,14}))?$/);
      if (page) return json(history(Number(page[1])));
      if (req.url === '/api/usage') return json({ model: model.model, usage: model.usage() });
      const id = req.url.slice('/api/turn/'.length);
      if (req.url.startsWith('/api/turn/') && uuid.test(id)) return json(result(lookup.get(id)));
      return end(404);
    }
    if (req.method !== 'POST' || !['/api/chat', '/api/session'].includes(req.url)) return end(404);
    if (req.headers.origin !== origin) return end(403);
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return end(415);
    if (
      req.headers['transfer-encoding'] ||
      !req.headers['content-length'] ||
      Number(req.headers['content-length']) > 16384
    )
      return end(413);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let data;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return end(400);
    }
    if (req.url === '/api/session') {
      if (!valid()) return end(401);
      if (!stone && (data?.archive || data?.shared)) return end(409);
      try {
        session.save(data);
      } catch {
        return end(400);
      }
      return json(session.status());
    }
    if (
      !data ||
      typeof data.id !== 'string' ||
      !uuid.test(data.id) ||
      typeof data.text !== 'string' ||
      !data.text.trim() ||
      Object.keys(data).length !== 2 ||
      Buffer.byteLength(JSON.stringify(data.text)) > 12288
    )
      return end(400);
    if (!valid()) return end(401);
    res.setTimeout(180000);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
    function emit(event) {
      if (res.destroyed || res.writableEnded) return;
      if (!valid()) {
        res.end();
        return;
      }
      res.write(JSON.stringify(event) + '\n');
    }
    const beat = setInterval(() => {
      try {
        emit({ type: 'keepalive' });
      } catch {
        res.destroy();
      }
    }, 8000);
    try {
      await send(data.id, data.text.trim(), emit, valid);
    } finally {
      clearInterval(beat);
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  }
  return {
    route,
    close: () => {
      session.close();
      db.close();
    },
    history,
    send,
    session,
  };
}
module.exports = { createChat };
