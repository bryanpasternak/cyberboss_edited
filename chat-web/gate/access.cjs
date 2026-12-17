'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const TTL = 10 * 60 * 1000;
const LIFE = 30 * 24 * 3600;
const ATTEMPTS = 5;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

function access(directory = path.join(process.env.LOCALAPPDATA, 'Cyberboss', 'ChatWeb'), now = Date.now) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(directory, 'access.sqlite'));
  db.exec('PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS pairing (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT, digest TEXT, expires INTEGER, remaining INTEGER);' +
      'CREATE TABLE IF NOT EXISTS browser (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT, expires INTEGER);',
  );
  const getCode = db.prepare('SELECT * FROM pairing WHERE id=1');
  const getBrowser = db.prepare('SELECT * FROM browser WHERE id=1');
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return {
    issue() {
      const code = String(crypto.randomInt(100000000)).padStart(8, '0');
      const salt = crypto.randomBytes(16).toString('hex');
      const expires = now() + TTL;
      db.prepare('INSERT OR REPLACE INTO pairing VALUES(1,?,?,?,?)').run(
        salt,
        hash(salt + code),
        expires,
        ATTEMPTS,
      );
      return { code, salt, expires };
    },
    state(salt) {
      const row = getCode.get();
      if (!row || row.salt !== salt || row.expires <= now()) return 0;
      return row.remaining;
    },
    cancel(salt) {
      db.prepare('DELETE FROM pairing WHERE salt=?').run(salt);
    },
    claim(code) {
      if (!/^[0-9]{8}$/.test(code)) return null;
      const check = getCode.get();
      if (!check || check.expires <= now() || check.remaining < 1) return null;
      return atomic(() => {
        const row = getCode.get();
        if (!row || row.expires <= now() || row.remaining < 1 || row.salt !== check.salt) return null;
        if (!crypto.timingSafeEqual(Buffer.from(hash(row.salt + code)), Buffer.from(row.digest))) {
          db.exec('UPDATE pairing SET remaining=remaining-1; DELETE FROM pairing WHERE remaining<=0;');
          return null;
        }
        const token = crypto.randomBytes(32).toString('base64url');
        db.exec('DELETE FROM pairing');
        db.prepare('INSERT OR REPLACE INTO browser VALUES(1,?,?)').run(hash(token), now() + LIFE * 1000);
        return token;
      });
    },
    valid(token) {
      if (!token || !/^[\w-]{43}$/.test(token)) return false;
      const row = getBrowser.get();
      return (
        !!row &&
        row.expires > now() &&
        crypto.timingSafeEqual(Buffer.from(hash(token)), Buffer.from(row.digest))
      );
    },
    logout(token) {
      if (token) db.prepare('DELETE FROM browser WHERE digest=?').run(hash(token));
    },
    revoke() {
      atomic(() => db.exec('DELETE FROM pairing; DELETE FROM browser;'));
    },
    close() {
      db.close();
    },
  };
}
module.exports = { access, LIFE, TTL, ATTEMPTS };
