/**
 * SQLite persistence for the editor's own state — and the cold tier of its project list.
 *
 * The editor works on one in-memory object graph (`state` in engine.ts). This module is the
 * durable copy of exactly the parts of it that nothing else can re-create:
 *
 *   projects        one row per project. The document as JSON text, without the constant
 *                   feature list; `owner_json` and `summary` are its listing (project-shape.ts),
 *                   `size` and `deleted` what a quota asks of it, `position` the list's order
 *   project_keys    where a project is found: its id, its share tokens, the ids of its files
 *   project_members who a project is shared with, as `id:<user id>` / `mail:<address>`
 *   project_invitations
 *   team_invitations
 *   user_prefs      per-user settings the editor owns (folders, settings, feed, ...)
 *   team_prefs      per-team settings the editor owns (folders, idps, domains, ...)
 *   editor_kv       small scalars: the legacy default user/project, logout bookkeeping
 *
 * Accounts, teams, memberships and connections are deliberately not stored here: they have
 * their own tables and are only mirrored in memory (profile.service.ts).
 *
 * The store is also the cold tier. A project's document is in memory only while the project is
 * in use (projects.ts); the rest of the time the row is the project. So `load` hands out rows
 * rather than documents, `documentOf` reads one document, and a save of a project whose
 * document is not in memory patches the listing inside the stored text without reading it.
 *
 * A save writes what was reported as changed (changeset.ts), in one transaction, and nothing
 * else: its cost is that of the change, not of the world. `reconcile` is the safety net behind
 * the marks: it compares the documents that are in memory with their rows, the number of rows
 * with the list, and the settings with theirs, and writes what the marks missed.
 */
import type { Statement } from 'bun:sqlite';
import { inTransaction } from '../auth/db.js';
import { hasDocument, isCold, isLoaded } from './projects.js';
import { createChangeSet, sizeOf, type ChangeSet } from './changeset.js';
import { byteSizeOf, listingOf, lookupKeysOf, memberKeysOf, serializeDocument } from './project-shape.js';

export interface StoreDb {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}

/** A project as the store knows it without its document. */
export interface ProjectRow {
  id: string;
  name: string;
  created: number;
  modified: number;
  /** The owner as the document has it, JSON text; '' when there is none. */
  owner: string;
  /** `access`, `thumbnail`, `packages` and `folder` as the document has them, JSON text. */
  summary: string;
  /** Bytes in the project's files; `deleted` is 1 for a project that does not count as active. */
  size: number;
  deleted: number;
}

/** What a listing or a quota asks of a project, as the store knows it without its document. */
export interface ProjectStats {
  /** Bytes in the project's files. */
  size: number;
  /** How many files the project has. */
  files: number;
  /** False for a project that does not count towards a project quota. */
  active: boolean;
}

/** Handed back by `load()`; the engine turns it into its legacy top-level `state`. */
export interface StoredState {
  /** In list order. */
  projects: ProjectRow[];
  /** The document keys met so far beyond the listing (projects.ts learns them before the first read). */
  documentKeys: string[];
  invitations: any[];
  teamInvitations: any[];
  /** user id -> `{ id, ...editor-owned profile fields }`. */
  profiles: Record<string, any>;
  /** `{ id, ...editor-owned team fields }` for every team that has any. */
  teams: any[];
  kv: Record<string, any>;
}

export interface StoreContext {
  /** `EDITOR_AUDIT`: the reconcile also compares every listing with its row. Slow; for tests. */
  audit?: boolean;
  /**
   * The reconcile compares the number of rows with the list on every pass, and reads every id
   * once every `scanEvery` passes whatever the numbers: a removal and an addition that both went
   * unmarked leave the numbers as they were. Default 20 — every ten minutes at a pass a half minute.
   */
  scanEvery?: number;
  /**
   * Makes sure a project's document is in memory (projects.ts). The store calls it before it
   * writes a project whole — a project of the list that holds a key of its own but was never
   * read must not be written from that key alone. A no-op for a plain object.
   */
  load?: (project: any) => void;
  /** Projects currently holding their document in memory (used by lazyProjects mode). */
  inMemoryProjects?: () => Iterable<any>;
}

type Row = Record<string, any>;

/** Profile fields that are re-read from the database or re-derived on use. */
const PROFILE_DERIVED = new Set([
  'name', 'avatar', 'email', 'emails', 'is_admin', 'role', 'teams', 'subscriptions',
  'teamInvitations', 'projectInvitations', 'vcsConnections', 'zotero', 'mendeley',
  'features', '__typename',
]);
/** Team fields that are re-read from the database or re-derived on use. */
const TEAM_DERIVED = new Set(['name', 'avatar', 'members', 'projects', 'teamInvitations', 'workspaceAccessError', '__typename']);

function without(obj: any, derived: Set<string>, ...drop: string[]): Record<string, any> {
  return Object.fromEntries(Object.entries(obj ?? {}).filter(([k]) => !derived.has(k) && !drop.includes(k)));
}

/** The editor-owned part of a user profile. */
export const userPrefsOf = (profile: any): Record<string, any> => without(profile, PROFILE_DERIVED, 'id');
/** The editor-owned part of a team. */
export const teamPrefsOf = (team: any): Record<string, any> => without(team, TEAM_DERIVED, 'id');

/** Keys of `editor_kv` the store owns: no save syncs them, nothing but the store writes them. */
const INITIALIZED = 'store_initialized';
const DOCUMENT_KEYS = 'project_document_keys';

/** How many projects one stretch of the reconcile's comparison looks at before yielding. */
const RECONCILE_SLICE = 4000;
/** How many project ids one stretch of the reconcile's full scan reads before yielding. */
const SCAN_SLICE = 5000;
/** How many projects one repair write of the reconcile writes before yielding. */
const RECONCILE_WRITE = 200;

/** The top-level keys under which two serialised documents differ. */
function changedKeys(before: string | undefined, after: string): string[] {
  const a: Record<string, any> = before ? JSON.parse(before) : {};
  const b: Record<string, any> = JSON.parse(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}

/** The listing columns as one text, the same way from a row and from a project. */
type Listing = ReturnType<typeof listingOf>;
const listingText = (l: {
  ownerId: unknown; folderId: unknown; name: unknown; created: unknown; modified: unknown; owner: unknown; summary: unknown;
}): string => `${l.ownerId}\u0000${l.folderId}\u0000${l.name}\u0000${l.created}\u0000${l.modified}\u0000${l.owner}\u0000${l.summary}`;
const rowListing = (row: Row): string =>
  listingText({ ownerId: row.owner_id, folderId: row.folder_id, name: row.name, created: row.created, modified: row.modified, owner: row.owner_json, summary: row.summary });

const breathe = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

export function createEditorStore(db: StoreDb, log: (msg: string) => void, context: StoreContext = {}) {
  const audit = context.audit === true;
  const scanEvery = context.scanEvery && context.scanEvery > 0 ? context.scanEvery : 20;
  const statement = (sql: string) => db.prepare(sql);
  const rows = (sql: string): Row[] => statement(sql).all() as unknown as Row[];
  /** The reconcile's passes with a list to compare, for the cadence of the full scan. */
  let pass = 0;
  let lazyMode = false;

  /** What this process last read or wrote, per table: id -> serialised row. */
  const written = {
    projectInvitations: new Map<string, string>(),
    teamInvitations: new Map<string, string>(),
    userPrefs: new Map<string, string>(),
    teamPrefs: new Map<string, string>(),
    kv: new Map<string, string>(),
  };
  /**
   * The stored document text of every project whose document is in memory, as it was last
   * read or written. What a save and the reconcile compare a document against — and only
   * those: a project that is not in memory has nothing to compare.
   */
  const stored = new Map<string, string>();
  /**
   * Where a key leads while its project is in memory, from the project's document as it is
   * now: to the project — or nowhere, once the document dropped the key, until the save has
   * written the table and the key is released.
   */
  const byKey = new Map<string, { projectId: string; kind: string | null }>();
  /** The keys each project in memory is filed under, so that it can be taken out again. */
  const filed = new Map<string, Set<string>>();
  /** The external-member keys of the projects not in memory, as the table holds them. */
  const members = new Map<string, string[]>();
  /**
   * What `membersOf` says of a project without external members. One list for all of them —
   * the index keeps it as a project's keys, read-only — where a new one per project was a cell
   * per project in a world of millions, for the sake of projects that have none.
   */
  const NO_MEMBERS: string[] = Object.freeze([]) as unknown as string[];
  /** The document keys the store has seen beyond the listing. */
  let documentKeys: string[] = [];
  /** Where the next new project goes in the list. */
  let nextPosition = 0;

  const kvSet = statement(
    'INSERT INTO editor_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  const kvDel = statement('DELETE FROM editor_kv WHERE key = ?');
  /** Written once, by the import, outside the synced key set below so no save can drop it. */
  const markInitialized = statement("INSERT OR IGNORE INTO editor_kv (key, value) VALUES ('store_initialized', ?)");
  const documentKeysSet = statement(
    "INSERT OR REPLACE INTO editor_kv (key, value) VALUES ('project_document_keys', ?)",
  );

  const projectUpsert = statement(`
    INSERT INTO projects (id, owner_id, folder_id, name, created, modified, position, data, owner_json, summary, size, deleted)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner_id = excluded.owner_id, folder_id = excluded.folder_id, name = excluded.name,
      created = excluded.created, modified = excluded.modified, data = excluded.data,
      owner_json = excluded.owner_json, summary = excluded.summary, size = excluded.size, deleted = excluded.deleted
  `);
  /**
   * The listing changed and the document is not in memory — nor does it need to be: the
   * stored text is patched where the listing lives in it, and never enters JavaScript.
   * `json_extract` of the summary yields JSON, which `json_set` embeds as JSON; the dates are
   * cast so that they stay integers in the text.
   */
  const projectRelist = statement(`
    UPDATE projects SET
      owner_id = ?, folder_id = ?, name = ?, created = ?, modified = ?, owner_json = ?, summary = ?,
      data = json_set(data,
        '$.name', ?, '$.created', CAST(? AS INTEGER), '$.modified', CAST(? AS INTEGER), '$.owner', json(?),
        '$.access', json_extract(?, '$.access'), '$.thumbnail', json_extract(?, '$.thumbnail'),
        '$.packages', json_extract(?, '$.packages'), '$.folder', json_extract(?, '$.folder'))
    WHERE id = ?
  `);
  // the side tables follow the project: a trigger in the schema removes their rows with it
  const projectDelete = statement('DELETE FROM projects WHERE id = ?');
  const rowByIdSelect = statement('SELECT id, name, created, modified, owner_json, summary, size, deleted FROM projects WHERE id = ?');
  const rowsByOwnerSelect = statement('SELECT id, name, created, modified, owner_json, summary, size, deleted FROM projects WHERE owner_id = ? ORDER BY position, rowid');
  const maxPosSelect = statement('SELECT COALESCE(MAX(position), -1) AS p FROM projects');
  const allIdsSelect = statement('SELECT id FROM projects ORDER BY position, rowid');
  const toProjectRow = (row: Row): ProjectRow => ({
    id: row.id,
    name: row.name,
    created: Number(row.created),
    modified: Number(row.modified),
    owner: row.owner_json,
    summary: row.summary,
    size: Number(row.size),
    deleted: Number(row.deleted),
  });
  const projectKeysClear = statement('DELETE FROM project_keys WHERE project_id = ?');
  const projectKeysPut = statement(
    "INSERT OR REPLACE INTO project_keys (key, project_id, kind) SELECT json_extract(j.value, '$[0]'), ?, json_extract(j.value, '$[1]') FROM json_each(?) j",
  );
  const projectMembersClear = statement('DELETE FROM project_members WHERE project_id = ?');
  const projectMembersPut = statement(
    'INSERT OR REPLACE INTO project_members (project_id, key) SELECT ?, value FROM json_each(?)',
  );

  const documentSelect = statement('SELECT data FROM projects WHERE id = ?');
  const projectKeysSelect = statement('SELECT key, kind FROM project_keys WHERE project_id = ?');
  const keyLookup = statement('SELECT project_id AS projectId, kind FROM project_keys WHERE key = ?');
  const membersSelect = statement('SELECT key FROM project_members WHERE project_id = ? ORDER BY key');
  const projectCount = statement('SELECT COUNT(*) AS n FROM projects');
  const listingSelect = statement(
    'SELECT id, owner_id, folder_id, name, created, modified, owner_json, summary FROM projects',
  );
  /** What a listing or a quota asks of a few projects at once, from their rows and file keys. */
  const statsSelect = statement(`
    SELECT p.id, p.size, p.deleted, COUNT(k.key) AS files
    FROM projects p LEFT JOIN project_keys k ON k.project_id = p.id AND k.kind = 'file'
    WHERE p.id IN (SELECT value FROM json_each(?))
    GROUP BY p.id
  `);

  const projectInvitationUpsert = statement(`
    INSERT INTO project_invitations (id, project_id, email, status, data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      project_id = excluded.project_id, email = excluded.email, status = excluded.status, data = excluded.data
  `);
  const projectInvitationDelete = statement('DELETE FROM project_invitations WHERE id = ?');
  const teamInvitationUpsert = statement(`
    INSERT INTO team_invitations (id, team_id, email, status, data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET team_id = excluded.team_id, email = excluded.email, status = excluded.status, data = excluded.data
  `);
  const teamInvitationDelete = statement('DELETE FROM team_invitations WHERE id = ?');
  const userPrefsUpsert = statement(
    'INSERT INTO user_prefs (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data',
  );
  const userPrefsDelete = statement('DELETE FROM user_prefs WHERE user_id = ?');
  const teamPrefsUpsert = statement(
    'INSERT INTO team_prefs (team_id, data) VALUES (?, ?) ON CONFLICT(team_id) DO UPDATE SET data = excluded.data',
  );
  const teamPrefsDelete = statement('DELETE FROM team_prefs WHERE team_id = ?');

  // ---- projects -------------------------------------------------------------------------------

  /** The side rows of a project's document, from the document itself. */
  function fileSideRows(project: any): string[] {
    const keys = memberKeysOf(project);
    projectKeysClear.run(project.id);
    projectKeysPut.run(project.id, JSON.stringify(lookupKeysOf(project)));
    projectMembersClear.run(project.id);
    projectMembersPut.run(project.id, JSON.stringify(keys));
    return keys;
  }

  /** A project whose document is in memory: the row, the side rows, and the keys it is filed under. */
  function writeDocument(project: any, text: string): void {
    const listing: Listing = listingOf(project);
    // A new row gets the next place in the list; the place of an existing one never moves.
    projectUpsert.run(
      project.id, listing.ownerId, listing.folderId, listing.name, listing.created, listing.modified,
      stored.has(project.id) ? -1 : nextPosition++,
      text, listing.owner, listing.summary, byteSizeOf(project), project.deleted ? 1 : 0,
    );
    members.set(project.id, fileSideRows(project));
    keysChanged(project);
  }

  /** A project whose document is not in memory: only its listing can have changed. */
  function relist(project: any): void {
    const l = listingOf(project);
    projectRelist.run(
      l.ownerId, l.folderId, l.name, l.created, l.modified, l.owner, l.summary,
      l.name, l.created, l.modified, l.owner || null, l.summary, l.summary, l.summary, l.summary,
      project.id,
    );
  }

  /** Takes a project's keys out of the in-memory lookup: the table answers for it again. */
  function unfile(id: string): void {
    for (const key of filed.get(id) ?? []) if (byKey.get(key)?.projectId === id) byKey.delete(key);
    filed.delete(id);
  }

  /**
   * The project's row and its side rows were written: the keys its document dropped lead
   * nowhere in the table now, so they need no marker in memory.
   */
  function release(id: string): void {
    const keys = filed.get(id);
    if (!keys) return;
    for (const key of keys) if (byKey.get(key)?.projectId === id && byKey.get(key)?.kind === null) byKey.delete(key);
    filed.set(id, new Set([...keys].filter((key) => byKey.has(key))));
  }

  /**
   * Statements that make a table match `rows`: writes only ids whose serialised row
   * differs from what was last written, deletes ids that vanished. The returned
   * callback records the new contents and must run once the transaction commits.
   */
  function sync(
    cache: Map<string, string>,
    table: Map<string, string>,
    upsert: (id: string, json: string) => void,
    remove: (id: string) => void,
  ): () => void {
    const remember: Array<[string, string]> = [];
    const forget: string[] = [];
    for (const [id, json] of table) {
      if (cache.get(id) === json) continue;
      upsert(id, json);
      remember.push([id, json]);
    }
    for (const id of cache.keys()) {
      if (table.has(id)) continue;
      remove(id);
      forget.push(id);
    }
    return () => {
      for (const id of forget) cache.delete(id);
      for (const [id, json] of remember) cache.set(id, json);
    };
  }

  /**
   * The same for just the entries a change mark named. `current` gives what the id holds
   * now — `null` for one that is gone.
   */
  function syncMarked(
    cache: Map<string, string>,
    marked: Map<string, any | null>,
    current: (id: string, marked: any | null) => any,
    json: (value: any) => string,
    upsert: (id: string, value: any, json: string) => void,
    remove: (id: string) => void,
  ): () => void {
    const remember: Array<[string, string]> = [];
    const forget: string[] = [];
    for (const [id, entry] of marked) {
      const value = current(id, entry);
      if (value == null) {
        if (cache.has(id)) {
          remove(id);
          forget.push(id);
        }
        continue;
      }
      const text = json(value);
      if (cache.get(id) === text) continue;
      upsert(id, value, text);
      remember.push([id, text]);
    }
    return () => {
      for (const id of forget) cache.delete(id);
      for (const [id, text] of remember) cache.set(id, text);
    };
  }

  /** The projects a change set names: written whole, re-listed, or deleted. */
  function writeProjects(marked: Map<string, any | null>): () => void {
    const remember: Array<[string, string]> = [];
    for (const [id, project] of marked) {
      if (project == null) {
        projectDelete.run(id);
        forget(id);
        continue;
      }
      if (isCold(project)) {
        relist(project);
        continue;
      }
      context.load?.(project);
      const text = serializeDocument(project);
      if (!changedSinceStored(id, text)) continue;
      writeDocument(project, text);
      remember.push([id, text]);
    }
    return () => {
      for (const [id, text] of remember) {
        stored.set(id, text);
        release(id);
      }
    };
  }

  /**
   * Every project: the documents that are in memory, the listings of those that are not,
   * against their rows — and the rows of projects the list no longer holds. Whole-graph only:
   * it reads every row's listing. Returns what to record once the transaction commits.
   *
   * Without a list there is no telling which rows the list no longer holds, so there is no
   * writing at all: an error here rolls the save back, where going on would empty the table.
   */
  function writeEveryProject(state: any): () => void {
    if (lazyMode) {
      const remember: Array<[string, string]> = [];
      const seen = new Set<string>();
      const writeOne = (p: any) => {
        if (!p?.id || seen.has(p.id)) return;
        seen.add(p.id);
        if (isCold(p)) {
          relist(p);
          return;
        }
        context.load?.(p);
        const text = serializeDocument(p);
        if (!changedSinceStored(p.id, text)) return;
        writeDocument(p, text);
        remember.push([p.id, text]);
      };
      if (context.inMemoryProjects) for (const p of context.inMemoryProjects()) writeOne(p);
      if (Array.isArray(state.projects)) for (const p of state.projects) writeOne(p);
      return () => {
        for (const [id, text] of remember) {
          stored.set(id, text);
          release(id);
        }
      };
    }
    if (!Array.isArray(state.projects)) throw new Error('state.projects is not a list: nothing is written');
    const known = new Map<string, string>();
    for (const row of listingSelect.all() as unknown as Row[]) known.set(row.id, rowListing(row));
    const remember: Array<[string, string]> = [];
    for (const p of state.projects) {
      if (!p?.id) continue;
      const rowText = known.get(p.id);
      known.delete(p.id);
      if (isCold(p)) {
        if (rowText !== undefined && listingText(listingOf(p)) !== rowText) relist(p);
        continue;
      }
      context.load?.(p);
      const text = serializeDocument(p);
      if (!changedSinceStored(p.id, text)) continue;
      writeDocument(p, text);
      remember.push([p.id, text]);
    }
    for (const id of known.keys()) {
      projectDelete.run(id);
      forget(id);
    }
    return () => {
      for (const [id, text] of remember) {
        stored.set(id, text);
        release(id);
      }
    };
  }

  // ---- `state` as the store sees it: every collection serialised and indexed by id -------------

  interface Rest {
    projectInvitations: { byId: Map<string, any>; json: Map<string, string> };
    teamInvitations: { byId: Map<string, any>; json: Map<string, string> };
    userPrefs: Map<string, string>;
    teamPrefs: Map<string, string>;
    kv: Map<string, string>;
  }

  /** The records of a list that have an id, by id, with their serialised form. */
  function indexed(list: any[]): { byId: Map<string, any>; json: Map<string, string> } {
    const byId = new Map<string, any>();
    const json = new Map<string, string>();
    for (const item of list ?? []) {
      if (!item?.id) continue;
      byId.set(item.id, item);
      json.set(item.id, JSON.stringify(item));
    }
    return { byId, json };
  }

  function invitationsOf(state: any): Pick<Rest, 'projectInvitations' | 'teamInvitations'> {
    return { projectInvitations: indexed(state.invitations), teamInvitations: indexed(state.teamInvitations) };
  }

  function prefsOf(state: any): Pick<Rest, 'userPrefs' | 'teamPrefs'> {
    const userPrefs = new Map<string, string>();
    for (const [uid, profile] of Object.entries(state.profiles ?? {})) {
      if (uid && profile) userPrefs.set(uid, JSON.stringify(userPrefsOf(profile)));
    }
    const teamPrefs = new Map<string, string>();
    for (const team of state.teams ?? []) if (team?.id) teamPrefs.set(team.id, JSON.stringify(teamPrefsOf(team)));
    return { userPrefs, teamPrefs };
  }

  function kvOf(state: any): Map<string, string> {
    const kv = new Map<string, string>();
    const scalars: Record<string, unknown> = {
      legacy_user_id: state.user?.id ?? null,
      legacy_project_id: state.project?.id ?? null,
      last_logout: state.lastLogout ?? null,
      account_deleted: state.accountDeleted ?? null,
      feedback: state.feedback ?? null,
      sessions: state.sessions ?? null,
    };
    for (const [key, value] of Object.entries(scalars)) {
      if (value !== null && value !== undefined) kv.set(key, JSON.stringify(value));
    }
    return kv;
  }

  function writeInvitations(invitations: Pick<Rest, 'projectInvitations' | 'teamInvitations'>): Array<() => void> {
    const after: Array<() => void> = [];
    const { projectInvitations, teamInvitations } = invitations;
    after.push(sync(written.projectInvitations, projectInvitations.json, (id, json) => {
      const inv = projectInvitations.byId.get(id);
      projectInvitationUpsert.run(id, String(inv.projectId ?? ''), String(inv.email ?? ''), String(inv.status ?? 'pending'), json);
    }, (id) => projectInvitationDelete.run(id)));
    after.push(sync(written.teamInvitations, teamInvitations.json, (id, json) => {
      const inv = teamInvitations.byId.get(id);
      teamInvitationUpsert.run(id, String(inv.teamId ?? ''), String(inv.email ?? ''), String(inv.status ?? 'pending'), json);
    }, (id) => teamInvitationDelete.run(id)));
    return after;
  }

  function writeKv(kv: Map<string, string>): () => void {
    return sync(written.kv, kv, (key, json) => kvSet.run(key, json), (key) => kvDel.run(key));
  }

  function writeSettings(rest: Pick<Rest, 'userPrefs' | 'teamPrefs'>): Array<() => void> {
    return [
      sync(written.userPrefs, rest.userPrefs, (uid, json) => userPrefsUpsert.run(uid, json), (uid) => userPrefsDelete.run(uid)),
      sync(written.teamPrefs, rest.teamPrefs, (id, json) => teamPrefsUpsert.run(id, json), (id) => teamPrefsDelete.run(id)),
    ];
  }

  /** A save that trusts the change marks: only what they name is looked at. */
  function writeMarked(state: any, changes: ChangeSet): () => void {
    const after: Array<() => void> = [];
    after.push(writeProjects(changes.projects));
    // A profile is taken from `state` as it is now, not as it was when marked.
    after.push(syncMarked(written.userPrefs, changes.profiles, (uid) => state.profiles?.[uid] ?? null, (profile) => JSON.stringify(userPrefsOf(profile)),
      (uid, _profile, json) => userPrefsUpsert.run(uid, json), (uid) => userPrefsDelete.run(uid)));
    after.push(syncMarked(written.teamPrefs, changes.teams, (_id, marked) => marked, (team) => JSON.stringify(teamPrefsOf(team)),
      (id, _team, json) => teamPrefsUpsert.run(id, json), (id) => teamPrefsDelete.run(id)));
    if (changes.invitations) after.push(...writeInvitations(invitationsOf(state)));
    after.push(writeKv(kvOf(state)));
    return () => {
      for (const commit of after) commit();
      changes.clear();
    };
  }

  /** Every statement for `state`; no transaction handling of its own. */
  function write(state: any, changes?: ChangeSet): () => void {
    if (changes && !changes.all) return writeMarked(state, changes);
    const after = [
      writeEveryProject(state),
      ...writeInvitations(invitationsOf(state)),
      ...writeSettings(prefsOf(state)),
      writeKv(kvOf(state)),
    ];
    return () => {
      for (const commit of after) commit();
      changes?.clear();
    };
  }

  /**
   * Runs `fn` in a transaction this module owns. Inside someone else's transaction
   * the statements simply join it: they commit or roll back with it, and since this
   * process cannot see which, nothing is recorded as written.
   */
  function inOwnTransaction(fn: () => () => void): void {
    if (inTransaction()) {
      log('editor store: save joined an open transaction');
      fn();
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    let committed: (() => void) | undefined;
    try {
      committed = fn();
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    committed?.();
  }

  // ---- reading ---------------------------------------------------------------------------------

  /**
   * False only for a store that never received its first import. A store that holds
   * rows without the marker (an interrupted first import, say) counts as initialised:
   * it must never be seeded over.
   */
  function isInitialized(): boolean {
    return Boolean(
      statement("SELECT 1 AS ok FROM editor_kv WHERE key = 'store_initialized' UNION ALL SELECT 1 FROM projects LIMIT 1").get(),
    );
  }

  /** Reads every listing, in the order it was saved, and primes the change detection. */
  function load(options?: { lazyProjects?: boolean }): StoredState {
    lazyMode = options?.lazyProjects === true;
    const out: StoredState = { projects: [], documentKeys: [], invitations: [], teamInvitations: [], profiles: {}, teams: [], kv: {} };
    stored.clear();
    filed.clear();
    byKey.clear();
    members.clear();

    for (const row of rows('SELECT key, value FROM editor_kv')) {
      if (row.key === INITIALIZED) continue;
      if (row.key === DOCUMENT_KEYS) {
        try {
          out.documentKeys = JSON.parse(row.value);
        } catch {
          out.documentKeys = [];
        }
        continue;
      }
      written.kv.set(row.key, row.value);
      out.kv[row.key] = JSON.parse(row.value);
    }
    documentKeys = out.documentKeys;

    if (lazyMode) {
      nextPosition = Number((maxPosSelect.get() as Row | null)?.p ?? -1) + 1;
    } else {
      let lastPosition = -1;
      for (const row of rows('SELECT id, name, created, modified, owner_json, summary, size, deleted, position FROM projects ORDER BY position, rowid')) {
        out.projects.push(toProjectRow(row));
        lastPosition = Math.max(lastPosition, Number(row.position));
      }
      nextPosition = lastPosition + 1;

      for (const row of rows('SELECT project_id, key FROM project_members ORDER BY project_id, key')) {
        if (!members.has(row.project_id)) members.set(row.project_id, []);
        members.get(row.project_id)!.push(row.key);
      }
    }
    for (const row of rows('SELECT id, data FROM project_invitations ORDER BY rowid')) {
      written.projectInvitations.set(row.id, row.data);
      out.invitations.push(JSON.parse(row.data));
    }
    for (const row of rows('SELECT id, data FROM team_invitations ORDER BY rowid')) {
      written.teamInvitations.set(row.id, row.data);
      out.teamInvitations.push(JSON.parse(row.data));
    }
    for (const row of rows('SELECT user_id, data FROM user_prefs')) {
      written.userPrefs.set(row.user_id, row.data);
      out.profiles[row.user_id] = { id: row.user_id, ...JSON.parse(row.data) };
    }
    for (const row of rows('SELECT team_id, data FROM team_prefs')) {
      written.teamPrefs.set(row.team_id, row.data);
      out.teams.push({ id: row.team_id, ...JSON.parse(row.data) });
    }
    return out;
  }

  /** A project left the list: nothing of it is looked up or compared any more. */
  function forget(id: string): void {
    unfile(id);
    stored.delete(id);
    members.delete(id);
  }

  /** A project's document left memory: its keys and stored snapshot are dropped; `members` is already current. */
  function cooled(id: string): void {
    unfile(id);
    stored.delete(id);
  }

  /**
   * A project in memory may have changed its keys — a rotated share token, a file added.
   * The in-memory lookup follows its document from now on; the table catches up at the save.
   */
  function keysChanged(project: any): void {
    if (!isLoaded(project)) return; // not in memory: its keys are its row's
    const id = project.id;
    const next = new Set<string>();
    for (const [key, kind] of lookupKeysOf(project)) {
      next.add(key);
      byKey.set(key, { projectId: id, kind });
    }
    for (const key of filed.get(id) ?? []) {
      const hit = byKey.get(key);
      if (!next.has(key) && hit?.projectId === id && hit.kind !== null) byKey.set(key, { projectId: id, kind: null });
      next.add(key);
    }
    filed.set(id, next);
  }

  /** The stored document of a project, as text; null when the store has none. */
  function documentOf(id: string): string | null {
    const row = documentSelect.get(id) as { data?: string } | null;
    if (row?.data == null) return null;
    stored.set(id, row.data);
    // The document is in memory from now on, so its keys are read from it. Those it had as it
    // was stored are filed first: a key the document drops later is known to lead nowhere.
    const keys = new Set<string>();
    for (const k of projectKeysSelect.all(id) as unknown as Row[]) {
      keys.add(k.key);
      byKey.set(k.key, { projectId: id, kind: k.kind });
    }
    filed.set(id, keys);
    return row.data;
  }

  /**
   * A project's document was just read into memory, as it was stored. That document is kept
   * as this process prints it — a text written by another hand (an import, a patch inside
   * SQLite) orders or prints its values its own way, and must not pass for a change.
   */
  function adopt(project: any): void {
    stored.set(project.id, serializeDocument(project));
  }

  /**
   * Whether the document a project holds now differs from its stored text. A text that SQLite
   * patched may still print a value otherwise than JavaScript does while meaning the same;
   * so a difference in text is settled by meaning, once.
   */
  function changedSinceStored(id: string, text: string): boolean {
    const known = stored.get(id);
    if (known === undefined) return true;
    if (known === text) return false;
    try {
      if (JSON.stringify(JSON.parse(known)) === text) {
        stored.set(id, text);
        return false;
      }
    } catch {
      /* not JSON: it differs */
    }
    return true;
  }

  /**
   * The safety net behind the change marks: what `state` holds against what was written.
   * Writes what the marks missed and resolves to how much that was; `onMiss` hears of each
   * one ("project <id>: <keys>", "profile <id>", ...). `pending` names what is already marked
   * and about to be saved.
   *
   * It compares the documents that are in memory — a project that is not in memory cannot
   * have changed but in its listing, and a listing is written only through the marks (in
   * audit mode every listing is compared with its row as well). Then the rows against the
   * list, then the settings. It yields to the server between stretches, so a large world never
   * blocks it for long; what is compared stands, and what changed meanwhile is the next pass's.
   */
  async function reconcile(
    state: any,
    slice = RECONCILE_SLICE,
    onMiss?: (what: string) => void,
    pending?: ReadonlyMap<string, unknown>,
  ): Promise<number> {
    const missed = createChangeSet();
    const note = (what: string): void => onMiss?.(what);
    const isPending = (id: string): boolean => pending?.has(id) === true;
    // Without the list nothing can be concluded about projects — certainly not that they are
    // all gone. An empty list is a list: it means what it says.
    const list: any[] | null = lazyMode
      ? [...(context.inMemoryProjects?.() ?? [])]
      : Array.isArray(state.projects)
        ? state.projects
        : null;
    const gone = new Set<string>();

    for (let n = 0; list && n < list.length; n++) {
      if (n > 0 && n % slice === 0) await breathe();
      const p = list[n];
      if (!p?.id || !hasDocument(p) || isPending(p.id)) continue;
      const text = serializeDocument(p);
      const known = stored.get(p.id);
      if (known !== undefined && !changedSinceStored(p.id, text)) continue;
      missed.projects.set(p.id, p);
      note(`project ${p.id}: ${known === undefined ? 'not stored' : changedKeys(known, text).join(', ') || 'content'}`);
    }

    if (list === null || lazyMode) {
      // no list, or lazy SQLite mode: not one absent row is judged
    } else if (audit) {
      const byId = new Map<string, any>();
      for (const p of list) if (p?.id) byId.set(p.id, p);
      for (const row of listingSelect.all() as unknown as Row[]) {
        const p = byId.get(row.id);
        if (!p) {
          if (!isPending(row.id)) gone.add(row.id);
          continue;
        }
        if (!isCold(p) || isPending(p.id)) continue;
        if (listingText(listingOf(p)) !== rowListing(row)) {
          missed.projects.set(p.id, p);
          note(`project ${p.id}: listing`);
        }
      }
    } else if (projectCount.get().n !== list.length || pass % scanEvery === 0) {
      // The numbers differ — or it is the pass that looks at every row whatever the numbers:
      // a removal and an addition that both went unmarked leave the numbers as they were.
      // Both sides are walked in short stretches: a quarter of a million ids, never in one go.
      // The rows are paged by id over the primary key's index, which holds every id and nothing
      // else: an OFFSET would make every later stretch walk past every row before it, and paging
      // by rowid walks the table itself, past every project's document — on a world of two and a
      // half million projects the whole table read for the sake of its ids, a page at a time.
      const alive = new Set<string>();
      for (let at = 0; at < list.length; at += SCAN_SLICE) {
        for (const p of list.slice(at, at + SCAN_SLICE)) if (p?.id) alive.add(p.id);
        await breathe();
      }
      const scan = statement(`SELECT id FROM projects WHERE id > ? ORDER BY id LIMIT ${SCAN_SLICE}`);
      for (let after = ''; ; ) {
        const batch = scan.all(after) as unknown as Array<{ id: string }>;
        for (const row of batch) if (!alive.has(row.id) && !isPending(row.id)) gone.add(row.id);
        if (batch.length < SCAN_SLICE) break;
        after = batch[batch.length - 1].id;
        await breathe();
      }
    }
    pass++;

    // A profile that was never written has never been changed — nothing marked it because
    // nothing happened to it. Only one that was written and now reads differently was missed.
    const profiles = Object.entries(state.profiles ?? {});
    for (let at = 0; at < profiles.length; at += slice) {
      for (const [uid, profile] of profiles.slice(at, at + slice)) {
        if (!uid || !profile) continue;
        const known = written.userPrefs.get(uid);
        if (known !== undefined && known !== JSON.stringify(userPrefsOf(profile))) missed.profiles.set(uid, profile);
      }
      if (at + slice < profiles.length) await breathe();
    }
    for (const uid of written.userPrefs.keys()) if (state.profiles?.[uid] == null) missed.profiles.set(uid, null);
    const teams: any[] = state.teams ?? [];
    for (const team of teams) {
      if (!team?.id) continue;
      const known = written.teamPrefs.get(team.id);
      if (known !== undefined && known !== JSON.stringify(teamPrefsOf(team))) missed.teams.set(team.id, team);
    }
    for (const id of written.teamPrefs.keys()) if (!teams.some((t) => t?.id === id)) missed.teams.set(id, null);
    const invitations = invitationsOf(state);
    const differs = (cache: Map<string, string>, table: Map<string, string>): boolean => {
      if (cache.size !== table.size) return true;
      for (const [id, json] of table) if (cache.get(id) !== json) return true;
      return false;
    };
    if (differs(written.projectInvitations, invitations.projectInvitations.json) || differs(written.teamInvitations, invitations.teamInvitations.json)) {
      missed.invitations = true;
      note('an invitation list');
    }
    for (const id of gone) {
      missed.projects.set(id, null);
      note(`project ${id} (gone)`);
    }
    for (const [id] of missed.profiles) note(`profile ${id}`);
    for (const [id] of missed.teams) note(`team ${id}`);

    // A pass that finds a great deal — a restore, a repair — writes it in bounded pieces.
    const pieces: ChangeSet[] = [];
    let piece = createChangeSet();
    piece.invitations = missed.invitations;
    for (const [uid, entry] of missed.profiles) piece.profiles.set(uid, entry);
    for (const [id, entry] of missed.teams) piece.teams.set(id, entry);
    pieces.push(piece);
    for (const [id, p] of missed.projects) {
      if (piece.projects.size >= RECONCILE_WRITE) {
        piece = createChangeSet();
        pieces.push(piece);
      }
      piece.projects.set(id, p);
    }
    for (const next of pieces) {
      if (sizeOf(next)) inOwnTransaction(() => write(state, next));
      await breathe();
    }
    return sizeOf(missed);
  }

  return {
    isInitialized,
    load,
    /** Writes what `changes` names in one transaction — everything when it says so. */
    save: (state: any, changes?: ChangeSet): void => inOwnTransaction(() => write(state, changes)),
    reconcile,
    /** First-time load of `state` into the empty store, in one transaction. */
    importLegacy: (state: any): void => {
      inOwnTransaction(() => {
        const commit = write(state);
        markInitialized.run(new Date().toISOString());
        // the document keys met so far, for the projects that start cold (projects.ts)
        const keys = new Set<string>();
        for (const p of state.projects ?? []) for (const key of Object.keys(p ?? {})) keys.add(key);
        documentKeys = [...keys].sort();
        documentKeysSet.run(JSON.stringify(documentKeys));
        return commit;
      });
      load();
    },
    documentOf,
    /** Where a key leads — a project's id, a share token, a file id — or null. */
    lookup: (key: string): { projectId: string; kind: string } | null => {
      const filedKey = byKey.get(key);
      if (filedKey !== undefined) return filedKey.kind === null ? null : filedKey;
      return (keyLookup.get(key) as { projectId: string; kind: string } | undefined) ?? null;
    },
    /** The external-member keys the store holds for a project that is not in memory; none are one shared, read-only list. */
    membersOf: (id: string): string[] => {
      const hit = members.get(id);
      if (hit !== undefined) return hit;
      if (!lazyMode) return NO_MEMBERS;
      const keys = (membersSelect.all(id) as unknown as Row[]).map((r) => r.key);
      if (keys.length) members.set(id, keys);
      return keys.length ? keys : NO_MEMBERS;
    },
    countProjects: (): number => Number((projectCount.get() as Row).n),
    rowById: (id: string): ProjectRow | null => {
      const r = rowByIdSelect.get(id) as Row | null;
      return r ? toProjectRow(r) : null;
    },
    rowsByOwner: (ownerId: string): ProjectRow[] => (rowsByOwnerSelect.all(ownerId) as unknown as Row[]).map(toProjectRow),
    projectIdsByMemberKeys: (keys: string[]): string[] => {
      if (!keys.length) return [];
      const marks = keys.map(() => '?').join(', ');
      return (statement(`SELECT DISTINCT project_id FROM project_members WHERE key IN (${marks})`).all(...keys) as unknown as Row[]).map((r) => String(r.project_id));
    },
    allProjectIds: (): string[] => (allIdsSelect.all() as unknown as Row[]).map((r) => String(r.id)),
    keysChanged,
    forget,
    cooled,
    adopt,
    /** Per project — by id, for those the store holds: bytes in its files, how many files, and whether it counts as active — without reading a document. */
    stats: (ids: Iterable<string>): Map<string, ProjectStats> => {
      const out = new Map<string, ProjectStats>();
      for (const row of statsSelect.all(JSON.stringify([...ids])) as unknown as Row[]) {
        out.set(row.id, { size: Number(row.size), files: Number(row.files), active: !Number(row.deleted) });
      }
      return out;
    },
    /** Whether the stored document of a project in memory is exactly what the project holds now. */
    isCurrent: (project: any): boolean => !changedSinceStored(project?.id, serializeDocument(project)),
    /** A document key was met for the first time: the next start knows it before the first read. */
    rememberDocumentKey: (key: string): void => {
      if (documentKeys.includes(key)) return;
      documentKeys = [...documentKeys, key];
      documentKeysSet.run(JSON.stringify(documentKeys));
    },
  };
}
