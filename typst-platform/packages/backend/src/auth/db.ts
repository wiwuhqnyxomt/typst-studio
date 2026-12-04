/**
 * SQLite persistence, through Bun's own binding (`bun:sqlite`): no dependency, no
 * compatibility layer. One connection, one writer (editor/store.ts and auth/* share it).
 *
 * A row that is not there is `null` from `get()`. Rows are tested by truthiness, `?.`, `??`
 * or `== null` — nowhere by a comparison with `undefined`, which is what Node's driver returned.
 */
import { Database, type Statement } from 'bun:sqlite';
import { config } from './config.js';

export const db: Database = new Database(config.dbFile);

// ---- change tracking for the editor's in-memory mirror -------------------------------
// The editor mirrors the account/team tables in memory and only re-reads them when
// something changed. Every write to one of these tables bumps `mirrorVersion`.
const MIRRORED_TABLES = new Set(['users', 'emails', 'teams', 'team_members', 'team_projects', 'connections']);
const WRITE_RE = /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const WRITE_TARGET_RE = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["'`[]?(\w+)/i;
let mirrorVersion = 0;
// The sessions table is read on every request of a signed-in user too (the session behind a
// token), and written only when one is made, ended or touched. The first two change what a
// reader must know; the touch (its last_seen) is bookkeeping a reader keeps up with itself
// (auth/sessions.ts). So sessions have a version of their own, moved by every write to the
// table but that one.
let sessionsVersion = 0;
const SESSION_TOUCH_RE = /^\s*UPDATE\s+sessions\s+SET\s+last_seen\s*=\s*\?\s+WHERE\s+id\s*=\s*\?\s*$/i;

// the same pattern, global: matchAll needs one to find every statement's target in a text
const WRITE_TARGETS_RE = new RegExp(WRITE_TARGET_RE.source, 'gi');

/** Every table a text writes to. */
function writtenTables(sql: string): string[] {
  const tables: string[] = [];
  for (const match of sql.matchAll(WRITE_TARGETS_RE)) tables.push(match[1].toLowerCase());
  return tables;
}

/** True when `sql` changes a mirrored table (a write of unknown shape counts as one). */
function touchesMirror(sql: string): boolean {
  if (!WRITE_RE.test(sql)) return false;
  const tables = writtenTables(sql);
  // every statement of the text counts: exec() may carry several
  return !tables.length || tables.some((table) => MIRRORED_TABLES.has(table));
}

function touchesSessions(sql: string): boolean {
  if (!WRITE_RE.test(sql) || SESSION_TOUCH_RE.test(sql)) return false;
  return writtenTables(sql).includes('sessions');
}

const MULTI_WORKER = Number(process.env.TYPST_WORKERS || process.env.WORKERS || 1) > 1;
let dataVersionStmt: Statement | null = null;
let lastDataVersion = -1;
let lastDataCheckAt = 0;

function syncRemoteWrites(): void {
  if (!MULTI_WORKER) return;
  const now = Date.now();
  if (now - lastDataCheckAt < 25) return;
  lastDataCheckAt = now;
  try {
    dataVersionStmt ??= prepareUncached('PRAGMA data_version');
    const row = dataVersionStmt.get() as { data_version?: number } | null;
    const v = Number(row?.data_version ?? 0);
    if (lastDataVersion !== -1 && v !== lastDataVersion) {
      mirrorVersion++;
      sessionsVersion++;
    }
    lastDataVersion = v;
  } catch {
    /* ignore before db ready */
  }
}

/** Bumped by every write to the account/team tables (and remote worker commits when TYPST_WORKERS > 1). */
export const getMirrorVersion = (): number => {
  syncRemoteWrites();
  return mirrorVersion;
};
/** Bumped by every write to the sessions table but a last_seen touch (and remote worker commits). */
export const getSessionsVersion = (): number => {
  syncRemoteWrites();
  return sessionsVersion;
};

// ---- prepared statements -----------------------------------------------------------------
// Each distinct SQL string is compiled exactly once: a Statement resets itself
// after run/get/all and nothing iterates one while re-running it, so reuse is safe.
// This spares the 300-odd `db.prepare(...)` call sites SQLite's parse/plan step.
const stmtCache = new Map<string, Statement>();
const prepareUncached = db.prepare.bind(db);
const execUncached = db.exec.bind(db);

function trackWrites(stmt: Statement, sql: string): Statement {
  const mirror = touchesMirror(sql);
  const sessions = touchesSessions(sql);
  if (!mirror && !sessions) return stmt;
  for (const method of ['run', 'get', 'all'] as const) {
    const execute = (stmt as any)[method].bind(stmt);
    (stmt as any)[method] = (...args: unknown[]) => {
      // before the write, as before: a write that fails has still made every reader look again
      if (mirror) mirrorVersion++;
      if (sessions) sessionsVersion++;
      return execute(...args);
    };
  }
  return stmt;
}

export function getCachedStatement(sql: string): Statement {
  let stmt = stmtCache.get(sql);
  if (!stmt) {
    if (stmtCache.size >= 512) stmtCache.clear(); // SQL assembled at runtime cannot grow this without bound
    stmt = trackWrites(prepareUncached(sql), sql);
    stmtCache.set(sql, stmt);
  }
  return stmt;
}
db.prepare = getCachedStatement as typeof db.prepare;

// Transactions are opened through exec('BEGIN…') only, so counting them here tells
// code that writes several statements whether it must own its transaction or is
// already inside one.
let openTransactions = 0;
export const inTransaction = (): boolean => openTransactions > 0;
db.exec = ((sql: string) => {
  if (touchesMirror(sql)) mirrorVersion++;
  if (touchesSessions(sql)) sessionsVersion++;
  execUncached(sql);
  const head = /^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase();
  if (head === 'BEGIN') openTransactions++;
  else if (head === 'COMMIT' || head === 'ROLLBACK' || head === 'END') openTransactions = Math.max(0, openTransactions - 1);
}) as typeof db.exec;

const BUSY_TIMEOUT_MS = 5_000;
const RETRY_MS = 5;

/** Blocks the thread for `ms` milliseconds; this module initialises synchronously. */
const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Switches the database to WAL. The switch needs an exclusive lock that the busy timeout does
 * not cover, so it fails at once with "database is locked" whenever another process holds it —
 * one that is switching the database right now, or one that already has. Nor does this
 * connection see that the database has been switched until its first WAL frame is written.
 * Both clear within moments, so the loser of the race pauses and looks again.
 */
function enableWal(): void {
  for (let waited = 0; ; waited += RETRY_MS) {
    const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    if (mode === 'wal') return;
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (e) {
      if (waited >= BUSY_TIMEOUT_MS || !/locked|busy/i.test(String((e as Error).message))) throw e;
      sleep(RETRY_MS);
    }
  }
}

// Database configuration. The busy timeout comes first: everything below may have to wait for
// another process that is opening the same database at this very moment.
db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
enableWal();
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA temp_store = MEMORY');
db.exec('PRAGMA cache_size = -64000'); // 64 MB memory page cache
db.exec('PRAGMA mmap_size = 268435456'); // 256 MB memory-mapped I/O

/**
 * Every write to a table the editor mirrors in memory bumps the version of the entities it
 * concerns — a user, a team — so that a request learns from one indexed read whether the
 * mirror it is about to use is still current (profile.service.ts). Triggers do the bumping:
 * the writes come from every quarter, and none of them should have to remember it.
 */
function identityVersionTriggers(): string {
  const bump = (entity: string): string => `
    INSERT OR IGNORE INTO identity_versions (entity, version) VALUES (${entity}, 0);
    UPDATE identity_versions SET version = version + 1 WHERE entity = ${entity};`;
  const triggers = (table: string, entities: Array<[prefix: string, column: string]>): string =>
    ['INSERT', 'UPDATE', 'DELETE'].map((event) => {
      const row = event === 'DELETE' ? 'OLD' : 'NEW';
      return `
  CREATE TRIGGER IF NOT EXISTS identity_${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN${entities.map(([prefix, column]) => bump(`'${prefix}:' || ${row}.${column}`)).join('')}
  END;`;
    }).join('');
  return [
    triggers('users', [['u', 'id']]),
    triggers('emails', [['u', 'user_id']]),
    triggers('connections', [['u', 'user_id']]),
    triggers('teams', [['t', 'id']]),
    triggers('team_members', [['t', 'team_id'], ['u', 'user_id']]),
    triggers('team_projects', [['t', 'team_id']]),
  ].join('');
}

const MIGRATIONS = [
  // v1 - initial schema
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    avatar        TEXT,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    mfa_secret    TEXT,
    mfa_enabled   INTEGER NOT NULL DEFAULT 0,
    mfa_backup    TEXT,
    status        TEXT NOT NULL DEFAULT 'active',
    created       INTEGER NOT NULL,
    modified      INTEGER NOT NULL
  );

  CREATE TABLE emails (
    id       TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    verified INTEGER NOT NULL DEFAULT 0,
    primary_ INTEGER NOT NULL DEFAULT 0,
    created  INTEGER NOT NULL
  );
  CREATE INDEX emails_user ON emails(user_id);

  CREATE TABLE sessions (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created    INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL,
    expires    INTEGER NOT NULL,
    user_agent TEXT,
    ip         TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_token ON sessions(token_hash);

  CREATE TABLE tokens (
    id        TEXT PRIMARY KEY,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix    TEXT NOT NULL,
    created   INTEGER NOT NULL,
    last_used INTEGER,
    expires   INTEGER
  );
  CREATE INDEX tokens_user ON tokens(user_id);

  CREATE TABLE connections (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider         TEXT NOT NULL,
    provider_user_id TEXT,
    username         TEXT,
    access_token     TEXT,
    refresh_token    TEXT,
    created          INTEGER NOT NULL,
    UNIQUE(user_id, provider)
  );

  CREATE TABLE verification_tokens (
    id        TEXT PRIMARY KEY,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose   TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    email     TEXT,
    expires   INTEGER NOT NULL,
    used      INTEGER NOT NULL DEFAULT 0,
    created   INTEGER NOT NULL
  );
  CREATE INDEX vt_token ON verification_tokens(token_hash);

  CREATE TABLE oauth_states (
    state      TEXT PRIMARY KEY,
    user_id    TEXT,
    provider   TEXT NOT NULL,
    redirect   TEXT,
    created    INTEGER NOT NULL
  );

  CREATE TABLE login_attempts (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    email   TEXT NOT NULL COLLATE NOCASE,
    ip      TEXT,
    ok      INTEGER NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE INDEX attempts_email ON login_attempts(email, created);

  CREATE TABLE audit_log (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    action  TEXT NOT NULL,
    detail  TEXT,
    ip      TEXT,
    created INTEGER NOT NULL
  );
  CREATE INDEX audit_user ON audit_log(user_id, created);
  `,

  // v2 - private packages + per-project sharing (mirrors Project.sharedPackages)
  `
  CREATE TABLE packages (
    id        TEXT PRIMARY KEY,
    owner_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    version   TEXT NOT NULL,
    entrypoint TEXT,
    manifest  TEXT,
    created   INTEGER NOT NULL,
    UNIQUE(owner_id, name, version)
  );
  CREATE INDEX packages_owner ON packages(owner_id, name);

  CREATE TABLE project_packages (
    project_id   TEXT NOT NULL,
    package_name TEXT NOT NULL,
    shared       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, package_name)
  );
  `,

  // v3 - administration
  `
  ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX users_admin ON users(is_admin);
  `,

  // v4 - settings and mail outbox
  `
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE mail_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient TEXT NOT NULL,
    subject   TEXT NOT NULL,
    body      TEXT NOT NULL,
    link      TEXT,
    status    TEXT NOT NULL,
    error     TEXT,
    transport TEXT NOT NULL,
    created   INTEGER NOT NULL
  );
  CREATE INDEX mail_created ON mail_log(created);
  `,

  // v5 - teams, team members and team projects
  `
  CREATE TABLE teams (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    avatar      TEXT,
    created     INTEGER NOT NULL,
    modified    INTEGER NOT NULL
  );

  CREATE TABLE team_members (
    team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin    INTEGER NOT NULL DEFAULT 0,
    created     INTEGER NOT NULL,
    PRIMARY KEY (team_id, user_id)
  );
  CREATE INDEX tm_user ON team_members(user_id);

  CREATE TABLE team_projects (
    team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    project_id  TEXT NOT NULL,
    created     INTEGER NOT NULL,
    PRIMARY KEY (team_id, project_id)
  );
  CREATE INDEX tp_proj ON team_projects(project_id);
  `,

  // v6 - subscription tiers and quotas
  `
  CREATE TABLE tiers (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    total_storage_mb    INTEGER NOT NULL DEFAULT 1024,
    max_file_size_mb    INTEGER NOT NULL DEFAULT 25,
    max_active_projects INTEGER NOT NULL DEFAULT 20,
    version_retention_days INTEGER NOT NULL DEFAULT -1,
    max_concurrent_editors INTEGER NOT NULL DEFAULT 5,
    rate_limit_rpm      INTEGER NOT NULL DEFAULT 120,
    created             INTEGER NOT NULL
  );

  INSERT OR REPLACE INTO tiers (id, name, total_storage_mb, max_file_size_mb, max_active_projects, version_retention_days, max_concurrent_editors, rate_limit_rpm, created) VALUES
    ('standard', 'Standard Employee', 1024, 25, 20, -1, 5, 120, 1794614400000),
    ('power', 'Power User / Researcher', 10240, 100, 100, -1, 15, 300, 1794614400000),
    ('enterprise', 'Team Lead / Enterprise', 51200, 500, -1, -1, 50, 1000, 1794614400000);

  ALTER TABLE users ADD COLUMN tier_id TEXT DEFAULT 'standard';
  ALTER TABLE users ADD COLUMN custom_storage_mb INTEGER;
  ALTER TABLE users ADD COLUMN custom_max_file_mb INTEGER;
  ALTER TABLE users ADD COLUMN custom_max_projects INTEGER;
  ALTER TABLE users ADD COLUMN custom_max_editors INTEGER;
  ALTER TABLE users ADD COLUMN custom_rate_limit INTEGER;
  `,

  // v7 - team quotas and policy inheritance
  `
  ALTER TABLE teams ADD COLUMN owner_id TEXT;
  ALTER TABLE teams ADD COLUMN tier_id TEXT DEFAULT 'team';
  ALTER TABLE teams ADD COLUMN quota_mode TEXT DEFAULT 'policy';
  ALTER TABLE teams ADD COLUMN custom_storage_mb INTEGER;
  ALTER TABLE teams ADD COLUMN custom_max_file_mb INTEGER;
  ALTER TABLE teams ADD COLUMN custom_max_projects INTEGER;
  ALTER TABLE teams ADD COLUMN custom_max_editors INTEGER;
  ALTER TABLE teams ADD COLUMN custom_rate_limit INTEGER;

  INSERT OR REPLACE INTO tiers (id, name, total_storage_mb, max_file_size_mb, max_active_projects, version_retention_days, max_concurrent_editors, rate_limit_rpm, created) VALUES
    ('team', 'Organization Team Policy', 10240, 100, 50, -1, 20, 300, 1794614400000);
  `,

  // v8 - use organization terminology for the built-in team policy tier
  `
  UPDATE tiers SET name = 'Organization Team Policy'
    WHERE id = 'team' AND name = 'Company Team Policy';
  `,

  // v9 - keep existing installations' migration numbering stable
  `SELECT 1;`,

  // v10 - per-connection provider host (used by self-hosted GitLab)
  `
  ALTER TABLE connections ADD COLUMN host TEXT;
  UPDATE connections SET host = refresh_token, refresh_token = NULL
    WHERE provider = 'gitlab' AND refresh_token LIKE 'http%';
  `,

  // v11 - project version history (docs/VERSIONING.md)
  `
  CREATE TABLE IF NOT EXISTS versions (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    label      TEXT,
    author_id  TEXT,
    auto       INTEGER NOT NULL DEFAULT 0,
    created    INTEGER NOT NULL,
    snapshots  TEXT NOT NULL,
    files      TEXT NOT NULL,
    comments   TEXT
  );
  CREATE INDEX IF NOT EXISTS versions_project ON versions(project_id, created);
  `,

  // v12 - who-edited-what (docs/VERSIONING.md §11): per-character authorship.
  `
  CREATE TABLE IF NOT EXISTS doc_clients (
    project_id TEXT NOT NULL,
    client     INTEGER NOT NULL,
    author     TEXT NOT NULL,
    last_seen  INTEGER NOT NULL,
    PRIMARY KEY (project_id, client)
  );
  ALTER TABLE versions ADD COLUMN contributors TEXT;
  `,

  // v13 - the editor's own state: projects (as documents), invitations and the
  // per-user / per-team settings the editor owns. It used to live in a single
  // project.json that was rewritten in full on every change (see editor/store.ts).
  `
  CREATE TABLE IF NOT EXISTS projects (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT,
    folder_id  TEXT,
    name       TEXT NOT NULL,
    created    INTEGER NOT NULL,
    modified   INTEGER NOT NULL,
    data       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);

  CREATE TABLE IF NOT EXISTS project_invitations (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    email      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending',
    data       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_invitations_project ON project_invitations(project_id, status);

  CREATE TABLE IF NOT EXISTS team_invitations (
    id       TEXT PRIMARY KEY,
    team_id  TEXT NOT NULL,
    email    TEXT NOT NULL,
    status   TEXT NOT NULL DEFAULT 'pending',
    data     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS team_invitations_team ON team_invitations(team_id, status);

  CREATE TABLE IF NOT EXISTS user_prefs (
    user_id TEXT PRIMARY KEY,
    data    TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS team_prefs (
    team_id TEXT PRIMARY KEY,
    data    TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS editor_kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  // v14 - a version per user and per team for the rows the editor mirrors in memory, and the
  // order of the project list as a column (it used to be one key holding every project id)
  `
  ALTER TABLE projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS identity_versions (
    entity  TEXT PRIMARY KEY,
    version INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO identity_versions (entity, version) SELECT 'u:' || id, 0 FROM users;
  INSERT OR IGNORE INTO identity_versions (entity, version) SELECT 't:' || id, 0 FROM teams;
  ${identityVersionTriggers()}
  UPDATE projects
     SET position = COALESCE((
       SELECT CAST(j.key AS INTEGER) FROM json_each((SELECT value FROM editor_kv WHERE key = 'project_order')) AS j
        WHERE j.value = projects.id), position)
   WHERE EXISTS (SELECT 1 FROM editor_kv WHERE key = 'project_order');
  DELETE FROM editor_kv WHERE key = 'project_order';
  `,

  // v15 - what has to be known about a project without reading its document: its listing
  // (owner, access, thumbnail, packages, folder), its size and whether it is deleted; and
  // where its share tokens, file ids and external members are. With these, a project's
  // document is only read when the project is actually used.
  `
  ALTER TABLE projects ADD COLUMN owner_json TEXT NOT NULL DEFAULT '';
  ALTER TABLE projects ADD COLUMN summary   TEXT NOT NULL DEFAULT '';
  ALTER TABLE projects ADD COLUMN size      INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE projects ADD COLUMN deleted   INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS project_keys (
    key        TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind        TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_keys_project ON project_keys(project_id);
  CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL,
    key        TEXT NOT NULL,
    PRIMARY KEY (project_id, key)
  );
  CREATE INDEX IF NOT EXISTS project_members_key ON project_members(key);
  CREATE TRIGGER IF NOT EXISTS projects_gone_side_rows AFTER DELETE ON projects BEGIN
    DELETE FROM project_keys WHERE project_id = old.id;
    DELETE FROM project_members WHERE project_id = old.id;
  END;
  UPDATE projects SET
    owner_json = COALESCE(json_extract(data, '$.owner'), ''),
    summary    = json_object(
      'access', json_extract(data, '$.access'), 'thumbnail', json_extract(data, '$.thumbnail'),
      'packages', json_extract(data, '$.packages'), 'folder', json_extract(data, '$.folder')),
    size       = COALESCE((SELECT SUM(CAST(json_extract(f.value, '$.size') AS INTEGER)) FROM json_each(projects.data, '$.files') f), 0),
    deleted    = CASE WHEN json_extract(data, '$.deleted') THEN 1 ELSE 0 END;
  INSERT OR IGNORE INTO project_keys SELECT id, id, 'id' FROM projects;
  INSERT OR IGNORE INTO project_keys SELECT json_extract(data, '$.shareLinkReadOnly'),  id, 'read'   FROM projects WHERE json_extract(data, '$.shareLinkReadOnly')  IS NOT NULL AND json_extract(data, '$.shareLinkReadOnly')  <> '';
  INSERT OR IGNORE INTO project_keys SELECT json_extract(data, '$.shareLinkReviewOnly'), id, 'review' FROM projects WHERE json_extract(data, '$.shareLinkReviewOnly') IS NOT NULL AND json_extract(data, '$.shareLinkReviewOnly') <> '';
  INSERT OR IGNORE INTO project_keys SELECT json_extract(data, '$.shareLinkReadWrite'),  id, 'write'  FROM projects WHERE json_extract(data, '$.shareLinkReadWrite')  IS NOT NULL AND json_extract(data, '$.shareLinkReadWrite')  <> '';
  INSERT OR IGNORE INTO project_keys SELECT json_extract(f.value, '$.id'), p.id, 'file'
    FROM projects p, json_each(p.data, '$.files') f
    WHERE json_extract(f.value, '$.id') IS NOT NULL AND json_extract(f.value, '$.id') <> '';
  WITH member AS (
    SELECT p.id AS project_id,
           json_extract(m.value, '$.user.id') AS user_id,
           json_extract(m.value, '$.id')      AS member_id,
           -- the member's address as emailAddressOf reads it: user.email, a text or an object with an address
           CASE json_type(m.value, '$.user.email')
             WHEN 'text' THEN json_extract(m.value, '$.user.email')
             ELSE json_extract(m.value, '$.user.email.address')
           END AS email
    FROM projects p, json_each(p.data, '$.externalMembers') m
  )
  INSERT OR IGNORE INTO project_members
    SELECT project_id, 'id:' || user_id   FROM member WHERE user_id   IS NOT NULL AND user_id   <> ''
    UNION ALL
    SELECT project_id, 'id:' || member_id FROM member WHERE member_id IS NOT NULL AND member_id <> '' AND (user_id IS NULL OR member_id <> user_id)
    UNION ALL
    SELECT project_id, 'mail:' || lower(email) FROM member WHERE email IS NOT NULL AND email <> '';
  INSERT OR REPLACE INTO editor_kv (key, value)
    SELECT 'project_document_keys', json_group_array(k) FROM (SELECT DISTINCT j.key AS k FROM projects p, json_each(p.data) j);
  `,

  // v16 - the store reads the project list ordered by its `position` column on every boot
  // (v14). Without an index that read is a temporary B-tree sort over every row — a couple of
  // seconds on a world of millions — where an index on the column turns it into a straight
  // scan (the rowid is each entry's tie-breaker, so `ORDER BY position, rowid` is covered).
  `
  CREATE INDEX IF NOT EXISTS projects_position ON projects(position);
  `,
];

/**
 * Applies the pending schema steps, one transaction each. Every step takes the write lock
 * (`BEGIN IMMEDIATE`) before reading the version: a second process starting on the same
 * database waits for the step in flight and then finds the version already advanced, instead
 * of applying its outdated plan again and failing on the first statement that is not idempotent.
 */
function migrate(): void {
  for (;;) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | null;
      const version = Number(row?.user_version ?? 0);
      if (version >= MIGRATIONS.length) {
        db.exec('COMMIT');
        return;
      }
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
migrate();

export function audit(userId: unknown, action: string, detail: unknown, ip: string | null): void {
  db.prepare('INSERT INTO audit_log (user_id, action, detail, ip, created) VALUES (?,?,?,?,?)')
    .run(userId != null ? String(userId) : null, action, detail ? JSON.stringify(detail) : null, ip ?? null, Date.now());
}
