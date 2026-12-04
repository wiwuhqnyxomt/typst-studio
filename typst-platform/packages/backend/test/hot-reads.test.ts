// The reads nearly every request makes — a session by its token, a user by id — are kept in memory
// for as long as nothing writes their tables (auth/sessions.ts, auth/users.ts). These are the ways
// that could go wrong, each shown not to. Writes are made as the server makes them: statements of
// the same connection, which is what keeps the counts the caches trust.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { db, inTransaction, getSessionsVersion, getMirrorVersion } from '../dist/auth/db.js';
import { sessionFromToken } from '../dist/auth/sessions.js';
import { findById } from '../dist/auth/users.js';
import { sha256 } from '../dist/auth/crypto.js';

const uid = 'hot-reads-user';
const now = Date.now();
const insertUser = (name = 'Before') =>
  db.prepare("INSERT INTO users (id, name, password_hash, password_salt, created, modified) VALUES (?, ?, 'h', 's', ?, ?)").run(uid, name, now, now);
const insertSession = (id: string, token: string, fields: { expires?: number; lastSeen?: number } = {}) =>
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, created, last_seen, expires, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, uid, sha256(token), now, fields.lastSeen ?? now, fields.expires ?? now + 3_600_000, 'test', null);
const storedSessions = (id: string) =>
  (db.prepare('SELECT expires, last_seen FROM sessions WHERE id = ?').get(id) ?? null) as { expires: number; last_seen: number } | null;

// a session belongs to a user: the user is there before the first session is
beforeAll(() => {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  insertUser();
});
afterAll(() => {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM users WHERE id = ?').run(uid);
});

describe('the session behind a token', () => {
  test('a token that is nobody’s is answered so again, and is a session’s once it is made', () => {
    expect(sessionFromToken('hot-reads-never')).toBeNull();
    expect(sessionFromToken('hot-reads-never')).toBeNull();
    insertSession('hot-reads-made', 'hot-reads-made');
    expect(sessionFromToken('hot-reads-made')?.user_id).toBe(uid);
    db.prepare('DELETE FROM sessions WHERE id = ?').run('hot-reads-made');
    expect(sessionFromToken('hot-reads-made')).toBeNull();
  });

  test('what a caller is given is a copy: changing it changes nothing the next caller sees', () => {
    insertSession('hot-reads-copy', 'hot-reads-copy');
    const first = sessionFromToken('hot-reads-copy')!;
    first.user_id = 'someone-else';
    expect(sessionFromToken('hot-reads-copy')?.user_id).toBe(uid);
  });

  test('a session that has run out is ended by the lookup that finds it so, from memory as from disk', () => {
    insertSession('hot-reads-old', 'hot-reads-old', { expires: now - 1 });
    expect(sessionFromToken('hot-reads-old')).toBeNull();
    expect(storedSessions('hot-reads-old')).toBeNull();
    // the same, for a session that was current when it was kept and runs out afterwards
    insertSession('hot-reads-later', 'hot-reads-later');
    expect(sessionFromToken('hot-reads-later')).not.toBeNull();
    db.prepare('UPDATE sessions SET expires = ? WHERE id = ?').run(now - 1, 'hot-reads-later');
    expect(sessionFromToken('hot-reads-later')).toBeNull();
    expect(storedSessions('hot-reads-later')).toBeNull();
  });

  test('ending a session elsewhere is seen at once', () => {
    insertSession('hot-reads-ended', 'hot-reads-ended');
    expect(sessionFromToken('hot-reads-ended')).not.toBeNull();
    db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run('hot-reads-ended', uid);
    expect(sessionFromToken('hot-reads-ended')).toBeNull();
  });

  test('a touch of last_seen is kept up by the reader and moves nothing: no session is read again for it', () => {
    insertSession('hot-reads-touch', 'hot-reads-touch', { lastSeen: now - 3 * 60_000 });
    const before = getSessionsVersion();
    const row = sessionFromToken('hot-reads-touch')!;
    expect(row.last_seen).toBeGreaterThanOrEqual(now);
    expect(storedSessions('hot-reads-touch')?.last_seen).toBe(row.last_seen);
    expect(getSessionsVersion()).toBe(before);
    // and the row as it is kept knows it: a second lookup within the minute does not write again
    const seen = storedSessions('hot-reads-touch')!.last_seen;
    expect(sessionFromToken('hot-reads-touch')?.last_seen).toBe(seen);
    expect(storedSessions('hot-reads-touch')?.last_seen).toBe(seen);
  });

  test('inside a transaction a session is read, not kept', () => {
    insertSession('hot-reads-in-txn', 'hot-reads-in-txn');
    db.exec('BEGIN');
    try {
      expect(inTransaction()).toBe(true);
      db.prepare('DELETE FROM sessions WHERE id = ?').run('hot-reads-in-txn');
      expect(sessionFromToken('hot-reads-in-txn')).toBeNull();
    } finally {
      db.exec('ROLLBACK');
    }
    expect(sessionFromToken('hot-reads-in-txn')).not.toBeNull();
  });
});

describe('the row of a user', () => {
  test('a copy, as fresh as a row read would be, and current after every write to it', () => {
    db.prepare('UPDATE users SET name = ?, disabled = 0 WHERE id = ?').run('Before', uid);
    const first = findById(uid)!;
    expect(first.name).toBe('Before');
    first.name = 'changed by the caller';
    expect(findById(uid)?.name).toBe('Before');
    db.prepare('UPDATE users SET name = ?, modified = ? WHERE id = ?').run('After', now, uid);
    expect(findById(uid)?.name).toBe('After');
    db.prepare('UPDATE users SET disabled = ?, modified = ? WHERE id = ?').run(1, now, uid);
    expect(findById(uid)?.disabled).toBe(1);
    db.prepare('UPDATE users SET disabled = ?, modified = ? WHERE id = ?').run(0, now, uid);
    expect(Number(findById(uid)?.disabled)).toBe(0);
  });

  test('a write to any account or team table ends what was kept of every user', () => {
    const before = getMirrorVersion();
    db.prepare("UPDATE users SET name = ? WHERE id = 'nobody-at-all'").run('x');
    expect(getMirrorVersion()).toBe(before + 1);
    expect(findById(uid)?.name).toBe('After');
  });

  test('inside a transaction the row is read, not kept: a rollback leaves nothing of it behind', () => {
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run('In a transaction', uid);
      expect(findById(uid)?.name).toBe('In a transaction');
    } finally {
      db.exec('ROLLBACK');
    }
    expect(findById(uid)?.name).toBe('After');
  });

  test('a user who is gone is nobody, and somebody again if made again', () => {
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    expect(findById(uid)).toBeNull();
    insertUser('Again');
    expect(findById(uid)?.name).toBe('Again');
  });
});
