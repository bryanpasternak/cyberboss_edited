'use strict';
const path = require('node:path'),
  fs = require('node:fs'),
  { DatabaseSync } = require('node:sqlite');
const { home, localStone, privateRoot } = require('./local.cjs');
const { createSession, convert } = require('./session.cjs');
const { createHash } = require('node:crypto');
async function main() {
  const [action, value] = process.argv.slice(2);
  const stone = localStone();
  if (action === 'init') {
    const id = await stone.init();
    if (!id) throw Error();
    console.log('Initialized isolated SM:', await stone.stats());
    return;
  }
  if (action === 'mine') {
    const date = String(value || '');
    const batches = await stone.batches();
    if (!batches.some((b) => b.status === 'applied' && b.sourceDates.includes(date)))
      throw Error('missing date');
    const block = await stone.readBlock();
    if (block.selected.some((row) => row.date === date))
      throw Object.assign(Error(), { code: 'EXISTING_DAY_PROTECTED' });
    console.log(await stone.mine(date));
    console.log(await stone.stats());
    return;
  }
  if (action === 'import-cli') {
    const file = path.join(privateRoot(), 'memory-gateway', 'command-chat.json');
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 4 * 1024 * 1024) throw Error();
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data) || !data.length || data.length > 500) throw Error();
    const identity = new Set();
    const rows = data.flatMap((item) => {
      const { sent, finished, prompt, answer } = item;
      if (
        typeof sent !== 'string' ||
        typeof finished !== 'string' ||
        ![sent, finished].every((s) => /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(s))
      )
        throw Error();
      const id = createHash('sha256')
        .update(JSON.stringify([sent, finished, prompt, answer]))
        .digest('hex')
        .slice(0, 24);
      if (identity.has(id)) throw Error();
      identity.add(id);
      return convert(
        { id, sent: Date.parse(sent), finished: Date.parse(finished), prompt, answer },
        'command-trial',
        'cli',
      );
    });
    if (value !== '--apply') {
      console.log('Preview only, messages:', rows.length);
      return;
    }
    console.log('Inserted:', (await stone.ingest(rows)).inserted);
    return;
  }
  if (!['status', 'backfill', 'sync'].includes(action)) throw Error();
  const file = path.join(home(), 'web-chat.sqlite');
  if (!fs.existsSync(file)) throw Error();
  const db = new DatabaseSync(file, { readOnly: action === 'status' });
  let session;
  try {
    const scopeId = db.prepare("SELECT value FROM settings WHERE name='scope'").get()?.value;
    if (!scopeId) throw Error();
    if (action !== 'status') {
      const enabled = db.prepare("SELECT value FROM settings WHERE name='moduleEnrollment'").get();
      if (!enabled && action !== 'backfill') throw Error('initial enrollment required');
      session = createSession({ db, scopeId, stone, automatic: false, backfill: action === 'backfill' });
      await session.sync();
      const { warning, pending, archived, selected } = session.status();
      console.log({ warning, pending, archived, selected });
      if (warning || pending) throw Object.assign(Error(), { code: 'CHECK_SYNC' });
    }
    const rows = db
      .prepare('SELECT count(*) n, count(answer) completed, count(problem) errors FROM turns')
      .get();
    const batches = (await stone.batches()).filter((b) => b.status === 'applied');
    console.log({
      ...rows,
      batches: batches.length,
      dates: [...new Set(batches.flatMap((b) => b.sourceDates))],
      ...(await stone.stats()),
    });
  } finally {
    session?.close();
    db.close();
  }
}
main().catch((e) => {
  console.error('Action failed:', /^[\w-]+$/.test(e.code) ? e.code : 'check input or setup');
  process.exitCode = 1;
});
