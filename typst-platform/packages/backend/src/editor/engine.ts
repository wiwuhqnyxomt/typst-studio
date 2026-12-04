/**
 * Editor engine: project/file state, the `/v1/*` editor API, GraphQL, version
 * history, invitations, OAuth callbacks and the realtime (Yjs) protocol.
 *
 * `server.ts` owns the HTTP listener. Every request that no native Hono router in
 * `app.ts` answers is handed to `handleEditorRequest`; WebSocket upgrades go to
 * `editorSessions` (server.ts).
 *
 * The editor's own state (projects, invitations, per-user/team settings) is kept in
 * memory as one object graph and persisted to SQLite by `store.ts`. A project holds its
 * listing in memory and its document only while it is in use (projects.ts). File content
 * stays on disk under TYPST_DATA_DIR: Yjs documents, seeds, blobs, thumbnails.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip, readZip } from './zip.js';
import crypto from 'node:crypto';
import * as integrations from './integrations.js';
import { createGraphQLDispatcher } from '../graphql/graphql.js';
import { createRealtimeProtocol } from '../modules/realtime/realtime.js';
import { createUserIntegrations } from './user-integrations.js';
import { createQuotaService } from './quotas.js';
import { createDashboardViews } from './dashboard-views.js';
import { createPrivatePackageService, parsePackageManifest } from '../packages/private-packages.js';
import { createProjectProjections } from '../projects/project-projections.js';
import { createProjectDataService } from '../projects/project-data.js';
import { publicHttpsOrigin } from '../common/security.js';
import { createHistoryService } from '../history/history.js';
import * as Y from 'yjs';
import { db as authDb, getMirrorVersion } from '../auth/db.js';
import { hashPasswordAsync, verifyPasswordAsync } from '../auth/crypto.js';
import { getMailConfig } from '../auth/smtp.js';
import { PRODUCTION } from '../auth/config.js';
import { escHtml, renderInterstitialHtml, renderErrorPage } from './engine-html.js';
import type { Hono } from 'hono';
import type { AppEnv } from '../types/context.js';
import { createEditorRoutes } from './http/index.js';
import { editorUser } from './http/reply.js';
import { LOCAL_ORIGIN, ISOLATION, userFromReq, signedInUser, clearedAuthCookies, corsHeaders, checkRateLimitForRequest } from './engine-auth.js';
import { createProfileService } from './services/profile.service.js';
import { createProjectService } from './services/project.service.js';
import { createInvitationService } from './services/invitation.service.js';
import { createFileService, mimeFor } from './services/file.service.js';
import { createEditorStore, userPrefsOf } from './store.js';
import { createChangeSet } from './changeset.js';
import { createProjectIndex } from './project-index.js';
import { createProjects, isCold, isLoaded } from './projects.js';
import { memberKeysFor } from './project-shape.js';
import { handleRemoteFontRequest } from './http/remote-fonts.js';
import { buildFontScan, findBaseScanPath, listFontFamilies } from './services/font-scan.js';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const SHARED = path.join(ROOT, 'shared');
const DATA = process.env.TYPST_DATA_DIR || path.join(ROOT, 'data');
const APP = process.env.FRONTEND_DIST || path.join(ROOT, '../frontend/dist');
const API = path.join(ROOT, 'api');
const SKIP_SEED = /^(1|true|yes|on)$/i.test(String(process.env.EDITOR_SKIP_SEED ?? ''));
fs.mkdirSync(DATA, { recursive: true });

let lastLog = '';
function log(line) {
  if (line === lastLog) return; // dedupe repeated polls
  lastLog = line;
  console.log(line);
}
/**
 * For what happens on every request and every keystroke. In production that is tens of
 * thousands of lines a second under load, each a synchronous write, and the access log of
 * the proxy in front (deploy/Caddyfile) says the same; so there the lines are off unless
 * EDITOR_LOG_TRAFFIC asks for them.
 */
const trace: (line: string) => void =
  PRODUCTION && !/^(1|true|yes|on)$/i.test(String(process.env.EDITOR_LOG_TRAFFIC ?? '')) ? () => {} : log;

/**
 * The shared connection as the engine hands it out: without `close`. A query never closes it; the
 * server closes the database when it stops (server.ts), and nothing else can.
 */
export type SharedConnection = Omit<typeof authDb, 'close'>;
function getAuthDb(): SharedConnection {
  return authDb;
}

function getConfiguredGitLabHost() {
  const adb = getAuthDb();
  if (!adb) return 'https://gitlab.com';
  try {
    const row = adb.prepare("SELECT value FROM settings WHERE key = 'gitlab_host'").get();
    return publicHttpsOrigin(row?.value, 'https://gitlab.com');
  } catch {
    return 'https://gitlab.com';
  } finally {
  }
}

// ---- MFA (two-factor) --------------------------------------------------
// The auth service owns the TOTP secrets (users.mfa_secret / mfa_enabled /
// mfa_backup), so the editor's GraphQL mutations delegate to the same code
// instead of keeping a second copy of the state.
const mfaPending = new Map();
const mfaSupportRecovery = new Map();
let mfaModule = null;
async function mfa() {
  if (!mfaModule) mfaModule = await import('../auth/users.js');
  return mfaModule;
}
function cryptoModule() {
  return import('../auth/crypto.js');
}

/**
 * The auth-service user row that backs this editor session. Read once per user and kept
 * until a mirrored table is written — `users` is one, so the row cannot be stale while the
 * version stands — and for a minute at most: a request asks for it two or three times.
 */
const authRows = new Map<string, { version: number; at: number; row: any }>();
function authUserRow(targetUserId = null) {
  const adb = getAuthDb();
  if (!adb) return null;
  const uid = targetUserId || state.user?.id || USER_ID;
  if (!uid) return null;
  const version = getMirrorVersion();
  const nowMs = Date.now();
  const hit = authRows.get(uid);
  if (hit && hit.version === version && nowMs - hit.at < 60_000) return hit.row ? { ...hit.row } : null;
  let row: any = null;
  try {
    row = adb.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(uid) ?? null;
  } catch {
    return null;
  }
  if (authRows.size >= 20_000) authRows.clear();
  authRows.set(uid, { version, at: nowMs, row });
  return row ? { ...row } : null;
}

// `user.mfa` is `null` until enrolment completes: the settings page treats
// "an object" as "enrolled" (`typeof mfa === "object" && !!mfa`), so returning
// an empty object for a disabled account would render the "secured" state.
function mfaView(row) {
  if (!row?.mfa_enabled) return null;
  let remaining = 0;
  try {
    remaining = JSON.parse(row.mfa_backup ?? '[]').length;
  } catch {
    remaining = 0;
  }
  return {
    enabledAt: row.modified ?? null,
    backupCodesRemaining: remaining,
    backupCodesGeneratedAt: row.modified ?? null,
    // the local auth schema has no support-recovery column; the flag is echoed
    // back so the UI's checkbox keeps its state within a session
    allowSupportRecovery: Boolean(mfaSupportRecovery.get(row.id)),
    __typename: 'UserMfa',
  };
}
async function checkPassword(password, targetUserId = null) {
  const row = authUserRow(targetUserId);
  if (!row) return { ok: false, row: null };
  return { ok: await verifyPasswordAsync(password ?? '', String(row.password_hash), String(row.password_salt)), row };
}

// Live yjs documents: pid/fid -> Y.Doc. Each is persisted as its history log (history.ts) —
// the one form of it on disk; nothing else is written when it is typed in.

// 1x1 fully transparent PNG (RGBA 0,0,0,0). The previous constant was
// *semi-transparent blue* (0,0,255,127): scaled to 32x32 over the pastel avatar
// background it painted a solid blue disc instead of showing the initials.
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
  'base64',
);

// ---- Live project state (seeded from the captured ProjectFiles response) ----
// Mutations update the in-memory state and persist it to the database (store.ts), so
// renames/comments/settings survive restarts and are served by the queries.
const PROJECT_ID = 'pSw8KiMkHCiRUbUMUWWip0';
// the only file whose content was captured (api_yjs_snapshot.bin)
const CAPTURED_FILE_ID = 'flCsWqt40w9UBbUQM4QBqv';
let USER_ID = null;
/** The pre-database state file. Read once by the import, then left alone as a backup. */
const STATE_PATH = path.join(DATA, 'project.json');
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// keep in sync with the bundle's LATEST_COMPILER_VERSION / URLS map
const LATEST_COMPILER_VERSION = '0.15.1';
function genId(len = 22) {
  let s = '';
  for (let i = 0; i < len; i++) s += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
  return s;
}
function now() {
  return Date.now();
}
// ---- Domain services & state management ----
// `state` is the editor's working set. Its durable copy is the database (store.ts):
// projects and invitations as rows, the rest of the graph only as the settings the
// editor owns. Nothing here writes a state file any more.
let state: any;
let userIntegrations: any;
let readSeed: any;
const ydocs = new Map();
/**
 * `EDITOR_AUDIT=1`: after every save, compare what is in memory — every document, and every listing too —
 * and the index against what the marks said.
 */
const AUDIT = /^(1|true|yes|on)$/i.test(String(process.env.EDITOR_AUDIT ?? ''));
const store = createEditorStore(authDb, log, {
  audit: AUDIT,
  load: (project) => projects.load(project),
  inMemoryProjects: () => projects.inMemoryProjects(),
});
/**
 * Choose eager (all cold project stubs in RAM) vs lazy (SQLite-backed index) from
 * available system memory, worker count, and project count unless overridden via
 * `EDITOR_LAZY_PROJECTS` (`1`/`0`/`auto`).
 */
function resolveMemoryPolicy(): { lazyProjects: boolean; maxLoaded: number } {
  const totalMemBytes = os.totalmem();
  const workers = Math.max(1, Number(process.env.TYPST_WORKERS) || 1);
  const perWorkerMB = totalMemBytes / (1024 * 1024 * workers);
  const rawLazy = (process.env.EDITOR_LAZY_PROJECTS ?? '').trim().toLowerCase();
  let lazyProjects: boolean;
  if (/^(1|true|yes|on)$/.test(rawLazy)) {
    lazyProjects = true;
  } else if (/^(0|false|no|off)$/.test(rawLazy)) {
    lazyProjects = false;
  } else {
    const projectCount = store.countProjects();
    const estimatedBytes = workers * (projectCount * 512 + 300 * 1024 * 1024);
    lazyProjects = estimatedBytes > totalMemBytes * 0.5;
  }
  const defaultMaxLoaded = perWorkerMB >= 4096 ? 32768 : perWorkerMB >= 2048 ? 24576 : 16384;
  const maxLoaded = process.env.EDITOR_MAX_LOADED !== undefined
    ? Math.max(0, Number(process.env.EDITOR_MAX_LOADED) || 0)
    : defaultMaxLoaded;
  return { lazyProjects, maxLoaded };
}
const { lazyProjects: LAZY_PROJECTS, maxLoaded: MAX_LOADED } = resolveMemoryPolicy();
/** What changed in `state` since it was last written out (changeset.ts). */
const changes = createChangeSet();
/**
 * The project list, with a project's document in memory only while the project is in use
 * (projects.ts). What has been idle longer than this is let go of again.
 * `EDITOR_IDLE_MS` overrides the period.
 */
const IDLE_MS = Number(process.env.EDITOR_IDLE_MS) || 10 * 60_000;
const projects = createProjects({
  read: (id) => store.documentOf(id),
  onLoad: (project) => store.adopt(project),
  onRead: (project) => {
    // Whatever a stored document lacked is filled in as it is read: a repair like any other.
    const repaired = normalizeProject(project);
    const migrated = migrateMagicFiles(project);
    if (repaired || migrated) {
      markProject(project);
      persistState();
    }
  },
  onCool: (project) => {
    store.cooled(project.id);
    projectIndex.note(project);
  },
  canCool: (project) => !changes.projects.has(project.id) && store.isCurrent(project),
  onLearn: (key) => store.rememberDocumentKey(key),
  features: () => state?.features ?? [],
  log,
});
/** Lookups over the project list that do not walk it (project-index.ts). */
const projectIndex = createProjectIndex({
  getState: () => state,
  membersOf: (id) => store.membersOf(id),
  lazy: LAZY_PROJECTS
    ? {
        getById: (id) => {
          const r = store.rowById(id);
          return r ? projects.cold(r) : null;
        },
        getByOwner: (ownerId) => store.rowsByOwner(ownerId).map((r) => projects.cold(r)),
        getSharedWith: (keys) => store.projectIdsByMemberKeys(keys),
        allIds: () => store.allProjectIds(),
        isInMemory: (p) => isLoaded(p),
      }
    : undefined,
});
/**
 * How often what is in memory is compared with what was written, in case a mark was missed.
 * A missed change is thus on disk within half a minute rather than at the next shutdown.
 * `EDITOR_RECONCILE_MS` overrides the interval.
 */
const RECONCILE_MS = Number(process.env.EDITOR_RECONCILE_MS) || 30_000;

export function getEditorState() {
  return state;
}

/** A project was added or changed: the next save writes it, and every lookup sees it as it is now. */
function markProject(project: any): void {
  if (!project?.id) return;
  changes.project(project);
  projectIndex.note(project);
  store.keysChanged(project);
}

/** A project left the list. */
function markProjectGone(id: string): void {
  if (!id) return;
  changes.projectGone(id);
  projectIndex.note(null, id);
  store.forget(id);
}

/** What the store knows of a few projects — size, file count, active — without reading their documents. */
const projectStats = (ids: Iterable<string>) => store.stats(ids);

/**
 * What the health check reports about the editor's state: how many projects there are, and
 * how many of their documents are in memory. A scan of the list with one property read per
 * project — about a millisecond for a quarter of a million.
 */
export function editorHealth(): { projects: number; documentsInMemory: number } {
  // The count is kept as documents come in and go (projects.ts): walking the list would be a
  // walk over every project in the world, millions of them, on every probe.
  return { projects: LAZY_PROJECTS ? store.countProjects() : (state?.projects?.length ?? 0), documentsInMemory: projects.loadedCount() };
}

/**
 * A project created at runtime: an object of the list's kind, holding its document from the
 * start. The code that builds it keeps changing it, then puts it in the list and marks it
 * (`state.projects.push`, markProject) once it is whole — so that its keys are known at once.
 */
function createProject(document: any): any {
  return projects.create(document);
}

function markProfile(profile: any): void {
  changes.profile(profile);
}

function markTeam(team: any): void {
  changes.team(team);
}

/** A team is gone, and so are its stored settings. */
function markTeamGone(id: string): void {
  changes.teamGone(id);
}

/**
 * A GraphQL mutation ran. It reports what it may have changed through its own two feet — its
 * user, the project it targets, and every team it names — so that no resolver has to.
 */
function noteMutation(info: { userId: string | null; vars: any; project: any }): void {
  if (info.userId) changes.profile(profileFor(info.userId));
  if (info.project) markProject(info.project);
  changes.invitationsChanged();
  for (const value of namedIds(info.vars)) {
    const team = teamWithId(value);
    if (team) changes.team(team);
  }
}

/** Every string in a mutation's variables, two levels deep: ids of teams, projects, files. */
function namedIds(vars: any, depth = 2): string[] {
  const out: string[] = [];
  const visit = (value: any, level: number): void => {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object' && level < depth) for (const inner of Object.values(value)) visit(inner, level + 1);
  };
  visit(vars, 0);
  return out;
}

function auditSave(): void {
  const missed: string[] = [];  store
    .reconcile(state, Infinity, (what) => missed.push(what))
    .then((count) => {
      if (count) console.error(`[audit] the last save missed ${count} change(s) that no mark reported: ${missed.slice(0, 6).join(', ')}${count > 6 ? ', …' : ''}`);
    })
    .catch((e: any) => console.error(`[audit] reconcile failed: ${e.message}`));
  const problems = projectIndex.audit();
  if (problems.length) console.error(`[audit] project index out of date: ${problems.slice(0, 5).join('; ')}`);
}

function saveNow(): void {
  try {
    // The legacy default user and project are still reached without marks by old paths. The
    // project is marked while its document is in memory; while it is not, nothing but its
    // listing can have changed, and that is marked where it is written.
    if (state.user?.id) changes.profile(state.user);
    if (state.project && !isCold(state.project)) markProject(state.project);
    store.save(state, changes);
    if (AUDIT) auditSave();
  } catch (e: any) {
    log(`state persist failed: ${e.message}`);
  }
}

/** Writes the state out now, all of it: account changes and admin rebuilds must not wait for the debounce. */
export function persistEditorState() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  changes.everything();
  saveNow();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Writes everything out now; used on shutdown. */
export function flushState(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  changes.everything();
  saveNow();
  // versions a closing session still owes (history.ts takes them a moment after the close)
  historyService.flushClosingCaptures();
}

/**
 * Persist the in-memory state. A mutation updates `state`, says what it touched
 * (markProject, noteMutation, ...) and calls this; the save then writes only that, in one
 * transaction. Calls are coalesced behind a 50 ms debounce unless `immediate` is set
 * (deletions, invitation decisions), which writes the marked changes at once.
 */
function persistState(immediate = false) {
  changes.invitationsChanged();
  if (immediate) {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    saveNow();
    return;
  }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveNow();
  }, 50);
  persistTimer.unref?.();
}


const profileService = createProfileService({
  getState: () => state,
  getAuthDb,
  persistState: (immediate?: boolean) => persistState(immediate),
  log,
  syncUserConnections: (uid: string) => userIntegrations?.syncUserConnections?.(uid),
  projectIndex,
  markProject,
  markTeam,
});
const {
  profileFor,
  resetIdentity,
  ensureIdentityFresh,
  syncCurrentUser,
  teamsFromAuthDb,
  teamWithId,
  teamProjectsOf,
  currentUserObj,
  userRef,
  getUserEmailAddresses,
  getUserDisplay,
  userEmails,
  emailConfirmed,
  vcsConnections,
  vcsConnectionFor,
  vcsConnectionsView,
} = profileService;

const projectService = createProjectService({
  getState: () => state,
  getAuthDb,
  profileFor,
  userEmails,
  DATA,
  log,
  markProject,
  lookup: (key) => store.lookup(key),
  byId: (id) => projectIndex.byId(id),
});
const {
  project,
  access,
  resolveToken,
  accessFor,
  projectById,
  projectViewFor,
  findTeamInDbOrState,
  userHasProjectAccess,
  touchProject,
  projectOwningFile,
  extractTarGz,
  pruneOldThumbnails,
} = projectService;

const invitationService = createInvitationService({
  getState: () => state,
  LOCAL_ORIGIN,
  findTeamInDbOrState,
  profileFor,
  userEmails,
  currentUserObj,
  persistState,
  markProject,
  log,
});
const {
  invitations,
  teamInvitations,
  findInvitationRecord,
  addProjectInvitation,
  removeProjectInvitation,
  addTeamInvitation,
  myProjectInvitations,
  myTeamInvitations,
} = invitationService;

// every client-known feature (FEATURES map in the bundle) - unlocked locally.
const ALL_FEATURES = [
  'create-comments',
  'dashboard-folders',
  'presentation-mode',
  'speaker-notes',
  'project-email-invites',
  'publish-packages',
  'use-sync',
  'vcs-sync',
  'server-sync',
  'vcs-preview',
  'pdf-images',
  'github-sync',
  'gitlab-sync',
  'mendeley-sync',
  'zotero-sync',
  'start-theme',
  'tub-theme',
  'ubuntu-theme',
  'christmas-theme',
  'storage-subscription',
  'storage-credit',
];
let quotaService = null;
const featureObj = (name, targetUserId = null) => ({
  name,
  expires: null,
  metric:
    name === 'storage-subscription'
      ? quotaService?.getUserQuotas
        ? Math.floor(quotaService.getUserQuotas(targetUserId).totalStorageBytes / 1024)
        : 10485760
      : null,
  __typename: 'Feature',
});

// Fields every project needs in order to be openable in the editor.
// (The dashboard capture only carries CoreProjectFields; the editor's
// ProjectFiles query wants the full ProjectMetaFragment + files + comments.)
function editorDefaults(p, feats) {
  return {
    id: p.id,
    name: p.name,
    created: p.created,
    modified: p.modified,
    owner: p.owner,
    access: p.access ?? { canReview: true, canWrite: true, canManage: true, __typename: 'Access' },
    thumbnail: p.thumbnail ?? null,
    packages: p.packages ?? [],
    folder: p.folder ?? null,
    shareLinkReadOnly: null,
    shareLinkReviewOnly: null,
    shareLinkReadWrite: null,
    externalMembers: [],
    previewed: null,
    // null = "not pinned": the client then derives the compiler from the
    // project's modified date (latestReleaseAt) and may suggest an upgrade.
    pinnedVersion: null,
    features: feats,
    vcs: null,
    sharedPackages: [],
    pendingInvitations: [],
    settings: '{}',
    files: [],
    comments: [],
    __typename: 'Project',
  };
}

// A file list for projects whose content was not captured. We do know the real
// file ids from the ProjectFileIds capture, so keep those ids (stable) and give
// them readable names.
function placeholderFiles(project, capturedIds, placeholderText) {
  const ids = capturedIds ?? [genId()];
  return ids.map((fid, i) => {
    const name = i === 0 ? 'main.typ' : `file-${i + 1}.typ`;
    return {
      id: fid,
      name,
      isMultiplayable: true,
      lastChange: { date: project.modified, __typename: 'Change' },
      size: i === 0 ? placeholderText.length : 0,
      version: '1',
      magicKind: null,
      magic: null,
      etag: null,
      __typename: 'File',
      // not sent to the client - used to seed the server-side Y.Doc lazily
      _seed: i === 0 ? placeholderText : '',
    };
  });
}

function seedState() {
  // EDITOR_SKIP_SEED deployments: an empty workspace instead of the frozen
  // capture demo. The shape satisfies every seed consumer without seeding:
  // loadState's projects loops no-op on [], the capture migration reads only
  // .projects and defined user keys (all null/[] -> no stomp), and the
  // features refill at the end of loadState() rebuilds state.features.
  if (SKIP_SEED) {
    return {
      project: null,
      projects: [],
      user: blankLegacyUser(),
    };
  }
  const data = JSON.parse(fs.readFileSync(path.join(API, 'graphql/ProjectFiles.response.json'), 'utf8')).data;
  const feats = ALL_FEATURES.map(featureObj);
  data.user.features = feats;
  data.features = feats;
  data.project.features = feats;

  // ---- dashboard capture: user profile + the full project list ----
  let dash = null,
    fileIds = {};
  try {
    dash = JSON.parse(fs.readFileSync(path.join(API, 'dashboard/DashboardContent.response.json'), 'utf8')).data.user;
    const ids = JSON.parse(fs.readFileSync(path.join(API, 'dashboard/ProjectFileIds.response.json'), 'utf8')).data
      .projectFiles;
    for (const p of ids) fileIds[p.id] = p.files.map((f) => f.id);
  } catch (e) {
    log(`dashboard seed unavailable: ${e.message}`);
  }

  if (dash) {
    // user-level dashboard fields
    for (const k of [
      'email',
      'emailOptin',
      'teams',
      'subscriptions',
      'terms',
      'feed',
      'headsUp',
      'teamInvitations',
      'projectInvitations',
      'personalWorkspaceAccessError',
      'telemetryLevel',
      'folders',
    ]) {
      if (dash[k] !== undefined) data.user[k] = dash[k];
    }
    data.user.folders = data.user.folders ?? [];

    // every captured project becomes an openable project
    const seeded = [];
    for (const cp of dash.projects) {
      if (cp.id === data.project.id) {
        seeded.push(data.project);
        continue;
      } // real content
      const p: any = editorDefaults(cp, feats);
      p._imported = true;
      const text = `= ${cp.name}\n\nThis project was imported from the dashboard capture.\nIts document content was not part of the capture, so this file starts empty.\n`;
      p.files = placeholderFiles(p, fileIds[cp.id], text);
      p.previewed = p.files[0]?.id ?? null;
      seeded.push(p);
    }
    data.projects = seeded;
    // the real captured project keeps its own content and metadata
    const real = data.projects.find((p) => p.id === data.project.id);
    if (real) {
      real.name = data.project.name;
      real.files = data.project.files;
      real.comments = data.project.comments;
      real.previewed = data.project.previewed;
    }
  }
  return data;
}

/** The default user when there is none: the shape every reader of `state.user` expects. */
function blankLegacyUser() {
  return {
    id: null, name: null, avatar: null, email: null, emails: [], is_admin: false,
    folders: [], teams: [], teamInvitations: [], projectInvitations: [], invitations: [],
    subscriptions: [], headsUp: [], feed: [], terms: null, telemetryLevel: 'ANONYMIZED',
    features: [], __typename: 'User',
  };
}

/**
 * The capture-era migrations the old loader applied on every start. They run exactly
 * once, here, so a project the user deletes stays deleted.
 */
function withCaptureMigrations(legacy: any) {
  if (!legacy.projects) legacy.projects = legacy.project ? [legacy.project] : [];
  try {
    // pull in projects from the dashboard capture that an older state predates
    const seed = seedState();
    const known = new Set(legacy.projects.map((p: any) => p.id));
    for (const p of seed.projects) if (!known.has(p.id)) legacy.projects.push(p);
    if (!legacy.user) legacy.user = blankLegacyUser();
    // A project without an owner used to be shown to everybody. It belongs to the user the
    // installation was: that is who it was created for, in the single-user days.
    if (legacy.user.id) {
      const owner = { id: legacy.user.id, name: legacy.user.name ?? null, avatar: legacy.user.avatar ?? null, __typename: 'User' };
      for (const p of legacy.projects) if (!p.owner?.id) p.owner = { ...owner };
    }
    for (const k of [
      'email',
      'emailOptin',
      'teams',
      'subscriptions',
      'terms',
      'feed',
      'headsUp',
      'teamInvitations',
      'projectInvitations',
      'personalWorkspaceAccessError',
    ]) {
      const cur = legacy.user[k];
      const fromSeed = seed.user[k];
      const missing =
        cur === undefined || (Array.isArray(cur) && cur.length === 0 && Array.isArray(fromSeed) && fromSeed.length > 0);
      if (missing && fromSeed !== undefined) legacy.user[k] = fromSeed;
    }
    if (!legacy.user.folders) legacy.user.folders = [];
  } catch (e: any) {
    log(`state migration skipped: ${e.message}`);
  }
  // un-pin dashboard imports: pinned to the latest compiler, they suppressed the
  // client's "Upgrade your project" dialog
  try {
    const dash = JSON.parse(fs.readFileSync(path.join(API, 'dashboard/DashboardContent.response.json'), 'utf8')).data
      .user;
    const capturedIds = new Set(dash.projects.map((x: any) => x.id));
    for (const p of legacy.projects) {
      if (p._imported !== undefined) continue;
      if (capturedIds.has(p.id) && p.id !== PROJECT_ID) {
        p._imported = true;
        if (p.pinnedVersion === '0.15.1') p.pinnedVersion = null;
      }
    }
  } catch {
    /* capture unavailable */
  }
  return legacy;
}

/** The legacy top-level shape, reduced to what the store keeps. */
function toStorable(legacy: any) {
  const profiles = { ...(legacy.profiles ?? {}) };
  const legacyUserId = legacy.user?.id ?? null;
  if (legacyUserId) {
    // The profile is the copy the code mutates; the legacy `user` copy only fills gaps.
    const live = Object.fromEntries(Object.entries(profiles[legacyUserId] ?? {}).filter(([, v]) => v !== undefined));
    profiles[legacyUserId] = { ...userPrefsOf(legacy.user), ...live, id: legacyUserId };
  }
  return {
    projects: legacy.projects ?? [],
    project: legacy.project ?? null,
    invitations: legacy.invitations ?? [],
    teamInvitations: legacy.teamInvitations ?? [],
    profiles,
    teams: legacy.teams ?? [],
    user: legacyUserId ? profiles[legacyUserId] : null,
    lastLogout: legacy.lastLogout,
    accountDeleted: legacy.accountDeleted,
    sessions: legacy.sessions,
    feedback: legacy.feedback,
  };
}

/**
 * One-time, while the store is still empty: loads the legacy project.json (or, on a
 * fresh install, the capture seed) into the database. The file is renamed rather than
 * deleted, so the pre-migration state stays available.
 */
function importInitialState() {
  const legacyFile = fs.existsSync(STATE_PATH) ? STATE_PATH : null;
  // A state file that cannot be parsed is reported, not replaced by an empty
  // workspace: nothing is written until the whole import has succeeded.
  const legacy = withCaptureMigrations(legacyFile ? JSON.parse(fs.readFileSync(legacyFile, 'utf8')) : seedState());
  // The fields older state files predate are filled in once, here: a document is whole from the
  // day it is stored, and need not be repaired when it is read.
  for (const p of legacy.projects) normalizeProject(p);
  store.importLegacy(toStorable(legacy));
  if (!legacyFile) return;
  const migrated = `${STATE_PATH}.migrated`;
  try {
    fs.renameSync(legacyFile, fs.existsSync(migrated) ? `${migrated}-${Date.now()}` : migrated);
  } catch (e: any) {
    log(`project.json was imported but could not be renamed: ${e.message}`);
  }
  log(`imported ${legacy.projects.length} projects from project.json into the database`);
}

/** The user of the frozen capture demo, whose projects belong to whoever installed this. */
const CAPTURE_USER_ID = 'a4J4YJoJ8AyxR2aZkBRZWN';

function loadState() {
  if (!store.isInitialized()) importInitialState();
  const stored = store.load({ lazyProjects: LAZY_PROJECTS });
  projects.learnKeys(stored.documentKeys);

  state = {
    // Each row is a project that holds its listing; its document is read when it is first used.
    projects: stored.projects.map((row) => projects.cold(row)),
    project: null,
    // The legacy singletons are references, not the stale copies the old state file kept of
    // them: `user` is that user's live profile, `project` the live project of that id.
    user: stored.profiles[stored.kv.legacy_user_id] ?? blankLegacyUser(),
    profiles: stored.profiles,
    teams: stored.teams,
    invitations: stored.invitations,
    teamInvitations: stored.teamInvitations,
    features: ALL_FEATURES.map(featureObj),
    dashboardUser: {},
    lastLogout: stored.kv.last_logout,
    accountDeleted: stored.kv.account_deleted,
    sessions: stored.kv.sessions ?? [],
    feedback: stored.kv.feedback,
  };
  state.project = projectIndex.byId(stored.kv.legacy_project_id);

  // ---- Sync user with auth.db so editor reflects real user name & avatar ----
  try {
    const adb = authDb;
    const currentId = state.user?.id;
    const authUser = currentId
      ? adb.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(currentId)
      : null;
    if (authUser) {
      USER_ID = authUser.id;
      state.user.id = authUser.id;
      state.user.name = authUser.name;
      state.user.avatar = authUser.avatar ?? null;
      state.user.is_admin = Boolean(authUser.is_admin);
      state.user.role = authUser.is_admin ? 'admin' : 'member';
      const emailRow = adb
        .prepare(
          'SELECT id, address, verified FROM emails WHERE user_id = ? ORDER BY primary_ DESC, created ASC LIMIT 1',
        )
        .get(authUser.id);
      if (emailRow) {
        state.user.email = {
          id: emailRow.id,
          address: emailRow.address,
          confirmed: Boolean(emailRow.verified),
          primary: true,
          __typename: 'Email',
        };
      }
      // The projects of the capture persona — and those without an owner, which used to be
      // shown to everybody — belong to the user this installation is.
      const owner = { id: authUser.id, name: authUser.name, avatar: authUser.avatar ?? null, __typename: 'User' };
      if (authUser.id !== CAPTURE_USER_ID) {
        for (const p of [...projectIndex.ownedBy(''), ...projectIndex.ownedBy(CAPTURE_USER_ID)]) {
          p.owner = { ...owner };
          markProject(p);
        }
      }

      // Sync teams from auth.db (membership) while keeping the local,
      // editor-only team state (invitations, domains, IdPs). Rebuilding the
      // team objects from scratch used to reset `teamInvitations` to [] on
      // every boot, so pending invites disappeared after a restart.
      const synced = teamsFromAuthDb(String(authUser.id));
      if (synced) {
        state.teams = synced.all;
        state.user.teams = synced.mine;
      }
    }
  } catch (e) {
    log(`auth db sync skipped: ${e.message}`);
  }

  // keep features normalized on every boot (unlocked list evolves with the bundle)
  const feats = ALL_FEATURES.map(featureObj);
  state.features = feats;
  if (state.user) state.user.features = feats;
  for (const p of Object.values(state.profiles ?? {}) as any[]) {
    p.features = feats;
    if (p.telemetryLevel === undefined) p.telemetryLevel = 'ANONYMIZED';
    if (!p.emailOptin && p.emailOptin !== false) p.emailOptin = false;
    if (!Array.isArray(p.folders)) p.folders = [];
    if (!Array.isArray(p.teams)) p.teams = [];
    if (!Array.isArray(p.vcsConnections)) p.vcsConnections = [];
  }

  // ---- normalize fields that older state files predate ----
  if (state.user?.subscriptions && Array.isArray(state.user.subscriptions)) {
    for (const sub of state.user.subscriptions) {
      if (sub && sub.__typename === 'GrantSubscription' && !sub.grantPeriod) {
        sub.grantPeriod = { startsAt: 1704067200000, endsAt: null, __typename: 'Period' };
      }
    }
  }
  if (state.user.telemetryLevel === undefined) state.user.telemetryLevel = 'ANONYMIZED';
  if (!state.user.emailOptin && state.user.emailOptin !== false) state.user.emailOptin = false;

  if (!state.invitations) state.invitations = [];
  if (!state.teamInvitations) state.teamInvitations = [];
  persistState();
  pruneOldThumbnails();
}
loadState();

/**
 * Fills in what a project document may lack — the defaults older state files predate, and a
 * previewed file that was deleted or renamed away. It runs when a document is read, so it
 * must hold for a document wherever it came from. Returns whether anything was repaired.
 */
function normalizeProject(p): boolean {
  let repaired = false;
  const set = (key: string, value: unknown): void => {
    p[key] = value;
    repaired = true;
  };
  if (p.created === undefined) set('created', p.modified ?? now());
  if (!p.access) set('access', { canReview: true, canWrite: true, canManage: true, __typename: 'Access' });
  if (!p.comments) set('comments', []);
  if (!p.sharedPackages) set('sharedPackages', []);
  if (!p.pendingInvitations) set('pendingInvitations', []);
  if (!p.externalMembers) set('externalMembers', []);
  if (p.settings === undefined) set('settings', '{}');
  if (p.pinnedVersion === undefined) set('pinnedVersion', null);
  if (p.thumbnail === undefined) set('thumbnail', null);
  // a previewed file may have been deleted/renamed away - never leave it dangling
  if (!p.files.some((f) => f.id === p.previewed)) {
    // template packages intentionally preview nothing; the user can enable a
    // preview per session (it stays a local override, never persisted)
    if (isTemplatePackage(p)) {
      set('previewed', null);
    } else {
      const firstTyp =
        p.files.find((f) => f.name.endsWith('.typ') && !f.name.includes('/')) ??
        p.files.find((f) => f.name.endsWith('.typ')) ??
        p.files[0];
      set('previewed', firstTyp ? firstTyp.id : null);
    }
  }
  return repaired;
}

/**
 * Magic files (Mendeley, Zotero) were not multiplayable before: make them so and seed their
 * Y.Doc from whatever content the file has. Idempotent, and it runs when a document is read —
 * after the document services exist, which is why it is not part of `normalizeProject`.
 */
function migrateMagicFiles(p): boolean {
  let migrated = false;
  for (const f of p.files || []) {
    if (f.magicKind !== 'MENDELEY' && f.magicKind !== 'ZOTERO') continue;
    f.isMultiplayable = true;
    const blobPath = path.join(DATA, 'blobs', p.id, f.id);
    let content = f._seed;
    if (!content && fs.existsSync(blobPath)) {
      content = fs.readFileSync(blobPath, 'utf8');
    }
    if (content) {
      f._seed = content;
      f.size = Buffer.byteLength(content, 'utf8');
      seedDocText(p.id, f.id, content);
    }
    migrated = true;
  }
  return migrated;
}

/**
 * Documents in memory that nobody has used for a while are let go of — but only once the
 * stored copy is exactly what they hold, so that nothing in them can be lost. One that differs
 * was changed without a mark: it is written now, and let go of at the next sweep.
 */
function coolIdleProjects(): number {
  let cooled = 0;
  for (const p of projects.inMemoryProjects()) {
    if (!isLoaded(p) || projects.idleFor(p) < IDLE_MS || changes.projects.has(p.id)) continue;
    if (!store.isCurrent(p)) {
      markProject(p);
      continue;
    }
    projects.cool(p);
    cooled++;
  }
  return cooled;
}

// The change marks are checked against the graph now and then; whatever they missed is
// written here, and what has gone idle is let go of. The comparison is sliced, so it never
// blocks the server for long, and passes never overlap.
let reconciling = false;
setInterval(() => {
  if (reconciling) return;
  reconciling = true;
  const cooled = coolIdleProjects() + (MAX_LOADED > 0 ? projects.coolExcess(MAX_LOADED, 2048) : 0);
  const found: string[] = [];
  store.reconcile(state, undefined, (what) => { if (found.length < 5) found.push(what); }, changes.projects).then((missed) => {
    if (missed) log(`reconciled ${missed} change(s) that no mark reported: ${found.join(', ')}${missed > found.length ? ', …' : ''}`);
    if (cooled) log(`let go of ${cooled} idle project document(s)`);
  }).catch((e: any) => log(`reconcile failed: ${e.message}`)).finally(() => { reconciling = false; });
}, RECONCILE_MS).unref?.();

if (AUDIT) log('audit mode (EDITOR_AUDIT): every save is followed by a comparison of the whole graph. That is slow: for tests, not for production.');

quotaService = createQuotaService({
  corsHeaders,
  getAuthDb,
  getIsolation: () => ISOLATION,
  getUserId: () => USER_ID,
  project,
  PROJECT_ID,
  state,
  projectIndex,
  stats: (ids) => store.stats(ids),
});
const {
  rateLimit,
  getEntityActiveProjectsCount,
  getEntityQuotas,
  getEntityStorageUsage,
  getProjectEffectiveOwner,
  getUserQuotas,
  getUserStorageUsage,
} = quotaService;
/**
 * What an account's settings show of its quotas: its storage in bytes and its active projects —
 * the numbers its limits are enforced on, from the same service that enforces them.
 */
export function accountUsageOf(userId: string): { storageUsed: number; activeProjects: number } {
  return { storageUsed: getUserStorageUsage(userId), activeProjects: getEntityActiveProjectsCount(userId) };
}
// Project version history (docs/VERSIONING.md): gc:false mirrors + snapshot-
// pinning version rows + burst/idle capture hooks. Created before the
// realtime protocol because the ydoc update handler taps into it.
const historyService = createHistoryService({
  DATA,
  genId,
  log,
  getAuthDb,
  projectById,
  ydocs,
  getProjectEffectiveOwner,
});
// Snapshots written by an older deployment (a document saved whole as a file) are taken into
// their documents' histories before anything is served — once: nothing writes them any more.
const snapshotsTaken = historyService.adoptSnapshots();
if (snapshotsTaken > 0) console.log(`  ${snapshotsTaken.toLocaleString()} document snapshot${snapshotsTaken === 1 ? '' : 's'} from an older deployment taken into their histories`);
// Capture sweeps: the burst autosave ticks fast (cuts land in typing pauses),
// the idle sweep is the 30-minute floor. Both no-op when nothing is pending;
// unref'd so they never hold the process open.
const historyBurstTimer = setInterval(() => {
  try {
    historyService.sweepBurstCaptures(getAuthDb());
  } catch {
    /* never break serving */
  }
}, 5000);
historyBurstTimer.unref?.();
const historyIdleTimer = setInterval(
  () => {
    try {
      historyService.sweepIdleCaptures(getAuthDb());
    } catch {
      /* never break serving */
    }
    // the history mirrors of documents idle for ten minutes: read back from disk when needed again
    try {
      historyService.sweepIdleMirrors();
    } catch {
      /* never break serving */
    }
  },
  5 * 60 * 1000,
);
historyIdleTimer.unref?.();
const realtimeProtocol = createRealtimeProtocol({
  CAPTURED_FILE_ID,
  PROJECT_ID,
  ROOT,
  access: projectService.access,
  authUserRow,
  genId,
  getEntityQuotas,
  getProjectEffectiveOwner,
  log,
  readSeed: (...args) => readSeed(...args),
  findProject: (pid: string) => projectIndex.byId(pid),
  userFromReq,
  ydocs,
  history: historyService,
  onProjectClosed: (pid) => historyService.onProjectClosed(pid),
  trace,
});
const { broadcastRefresh, broadcastTextUpdate, ydocFor } = realtimeProtocol;
/**
 * The editor's sessions, for the server: an upgrade request is `accept`ed (refused with a
 * Response, or taken), then `opened` once the runtime's handshake is done; `abandoned` if that
 * handshake fails. realtime.ts says what each does.
 */
export const editorSessions = realtimeProtocol;
/** The server is going down: every editor session is told to reconnect; what is still in memory of the typing is appended to the documents' logs right after (flushState). */
export async function closeSessions(): Promise<void> {
  await realtimeProtocol.shutdown();
  await historyService.whenQuiet(); // a seal being written holds a burst that is on disk only once it is in place
}
userIntegrations = createUserIntegrations({
  getAuthDb,
  getUserId: () => USER_ID,
  genId,
  integrations,
  log,
  now,
  persistState,
  profileFor,
  state,
  vcsConnectionFor,
  vcsConnections,
});
const {
  connectOAuthService,
  getAuthDbConnection,
  handleRevokedConnection,
  integrationsCache,
  refreshMendeleyIntegration,
  refreshUserIntegrations,
  refreshUserVcs,
  refreshZoteroIntegration,
  syncUserConnections,
} = userIntegrations;
// Confirmation mail is sent by the auth service; the editor's dashboard view
// needs to know whether confirmation is even possible: the SPA badges its
// "Incoming invites" menus whenever the user payload carries `null`
// invitations — typst.app's nudge to confirm your email before invitations
// become visible. Without a mail transport that nudge can never be settled
// (nobody can confirm), so the dashboard view serves the real lists instead
// of null unless mail is configured.
const mailConfigured = () => {
  try {
    const c = getMailConfig();
    return Boolean((c._pass?.startsWith('xkeysib-')) || c.host);
  } catch {
    return false;
  }
};
const dashboardViews = createDashboardViews({
  DATA,
  emailConfirmed,
  fs,
  getUserQuotas,
  getUserId: () => USER_ID,
  mailConfigured,
  myProjectInvitations,
  myTeamInvitations,
  profileFor,
  state,
  ensureIdentityFresh,
  userEmails,
  projectIndex,
  teamProjects: teamProjectsOf,
  teamWithId,
});
const { coreProjectView, dashboardUserView, folderView, thumbnailView, userSubscriptionsView, vcsView } =
  dashboardViews;
const privatePackages = createPrivatePackageService({
  DATA,
  docText: (...args) => docText(...args),
  fs,
  path,
  ownerForProject: (pid) => projectIndex.byId(pid)?.owner?.id ?? null,
});
const {
  buildPackageTarball, heldBy, loadPackageIndex, PACKAGE_DIR, publicEntry, releaseOwner, releasePaths, removeFiles,
  resolvePackageThumbnail, savePackageIndex, scopeLegacyReleases, tarballOf, thumbsOf, visibleTo, visibleToUser,
} = privatePackages;
// releases published before names belonged to owners are moved under their owners, once
try {
  const scoped = scopeLegacyReleases();
  if (scoped) log(`moved ${scoped} private package release(s) under their owner`);
} catch (e: any) {
  log(`private packages: old releases could not be moved under their owners: ${e.message}`);
}
const projectProjections = createProjectProjections({ loadPackageIndex, releaseOwner });
const { fileView, commentView, sharedPackagesView, applySharedPackages, metaView } = projectProjections;
const projectData = createProjectDataService({
  DATA,
  createZip,
  fs,
  getUserId: () => USER_ID,
  profileFor,
  loadPackageIndex,
  path,
  releaseOwner,
  safeEntryName,
  tarballOf,
  state,
  ydocFor,
  projectIndex,
  teamProjects: teamProjectsOf,
  userEmails,
});
let buildDataTakeout: any, docText: any, seedDocText: any, seedPath: any, writeSeed: any;
({ buildDataTakeout, docText, readSeed, seedDocText, seedPath, writeSeed } = projectData);

// Files are made, replaced, read and removed in one place (services/file.service.ts). What a change
// to a project's files means for the engine — its marks, a save, the sessions that have it open —
// is the engine's, and is handed in here.
const files = createFileService({
  DATA,
  fs,
  now,
  genId,
  log,
  ownerOf: (project: any) => getProjectEffectiveOwner(project.id),
  quotasOf: (ownerId: string) => getEntityQuotas(ownerId),
  storageUsed: (ownerId: string) => getEntityStorageUsage(ownerId),
  startDocument: (pid: string, fid: string, text: string) => {
    writeSeed(pid, fid, text);
    const doc = ydocFor(pid, fid);
    if (!doc.getText('text').length && text) doc.getText('text').insert(0, text);
  },
  dropDocument: (pid: string, fid: string) => {
    ydocs.delete(`${pid}/${fid}`);
    fs.rmSync(seedPath(pid, fid), { force: true });
  },
  changed: (project: any, action: 'create' | 'update' | 'delete', fileIds: string[]) => {
    markProject(project);
    persistState();
    if (action === 'create') broadcastRefresh(0 /* File */, 0 /* Create */, fileIds, [project.id]);
    else if (action === 'delete') broadcastRefresh(0 /* File */, 2 /* Delete */, fileIds, [project.id]);
  },
  ydocs,
  readSeed: (pid: string, fid: string) => (typeof readSeed === 'function' ? readSeed(pid, fid) : null),
  // a document not in memory has its text where the history service last wrote it
  readPersisted: (pid: string, fid: string) => historyService.persistedText(pid, fid),
});
const { fileTextNoCache } = files;

// Emails carry an internal `_token` used for the local confirmation link; never
// send it to the client.
function emailView(e) {
  if (!e) return null;
  return {
    id: e.id,
    address: e.address,
    confirmed: Boolean(e.confirmed),
    primary: Boolean(e.primary),
    academic: Boolean(e.academic),
    sso: e.sso ?? null,
    __typename: 'Email',
  };
}
// Delivery uses the auth service SMTP / sendmail transport when configured,
// and always logs the confirmation link to the server console and outbox.
function logConfirmationLink(email) {
  if (!email._token) email._token = genId(24);
  const url = `${LOCAL_ORIGIN}/v1/auth/confirm-email?token=${email._token}`;
  log(`  [mail] confirm ${email.address}: ${url}`);
  // Dispatch asynchronous delivery via the auth service SMTP transport
  import('../auth/smtp.js')
    .then(({ sendMail }) => {
      sendMail(
        email.address,
        'Confirm your email',
        `Confirm your email address to open your account on typst.app by clicking the button below:\n${url}\n\nThis email has been sent to ${email.address}.\nYou are receiving this transactional email because you interacted with Typst.\n\nTypst GmbH, Heidestraße 34, c/o beyond Quartier Heidestraße, 10557 Berlin, Germany`,
        {
          link: url,
          buttonText: 'Confirm your email',
          buttonUrl: url,
          message: 'Confirm your email address to open your account on typst.app by clicking the button below.',
          recipient: email.address,
        },
      ).catch((err) => log(`  [mail] send failed: ${err.message}`));
    })
    .catch(() => {});
  return url;
}

// ---- Sessions ----
// The mimic keeps a lightweight session registry so `logout?all=true` can revoke
// every device and the auth service can be told about it.
function logoutSession(all) {
  const record = { at: now(), all: Boolean(all) };
  state.lastLogout = record;
  if (all) state.sessions = [];
  persistState();
  log(`  session ${all ? 'revoked everywhere' : 'signed out'}`);
}

/**
 * Takes projects off the disk and out of memory: their live documents, whatever lies under DATA
 * named after them (the text their files were created from, thumbnails, a snapshot of an older
 * deployment), their uploads, and their whole history — a history mirror holds every past
 * state's content, so keeping it would keep deleted material. Every way a project or an account
 * is deleted goes through here. Only these projects are touched: a deletion is no reason to
 * walk the whole list.
 */
export function eraseProjects(projects: any[]): void {
  const ids = projects.map((p) => p?.id).filter(Boolean);
  if (!ids.length) return;
  const starts = (name: string, separator: string) => ids.some((id) => name.startsWith(id + separator));
  for (const key of [...ydocs.keys()]) if (starts(key, '/')) ydocs.delete(key);
  for (const [dir, separator] of [['', '__'], ['seeds', '__'], ['thumbs', '_']]) {
    const at = dir ? path.join(DATA, dir) : DATA;
    let names: string[] = [];
    try {
      names = fs.readdirSync(at);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!starts(name, separator)) continue;
      try {
        fs.rmSync(path.join(at, name), { recursive: true, force: true });
      } catch {
        /* nothing more to do about it */
      }
    }
  }
  for (const id of ids) {
    try {
      fs.rmSync(path.join(DATA, 'blobs', id), { recursive: true, force: true });
    } catch {
      /* no uploads */
    }
    try {
      historyService.dropProjectHistory(id);
    } catch {
      /* no history */
    }
  }
  try {
    historyService.dropVersionsForProjects(getAuthDb(), ids);
  } catch {
    /* nothing pinned */
  }
}

// ---- Account deletion ----
// Clears the target account: projects owned by him, project sharing records to/by him,
// packages, invitations, disk files, and cascades in SQLite.
function deleteAccount(targetUserId) {
  const userId = targetUserId;
  if (!userId) return;
  const userEmails = (profileFor(userId)?.emails || []).map((e) => (e.address || '').toLowerCase());
  try {
    const adb = getAuthDb();
    if (adb) {
      const emailRows = adb.prepare('SELECT address FROM emails WHERE user_id = ?').all(userId);
      for (const er of emailRows) {
        if (!userEmails.includes(String(er.address).toLowerCase())) userEmails.push(String(er.address).toLowerCase());
      }
    }
  } catch {}

  // The account's projects go, with their files on disk; the sharing records to the account go
  // from everybody else's. Only those projects are touched: a deletion is no reason to read
  // the whole list.
  const owned = projectIndex.ownedBy(userId);
  const gone = new Set(owned);
  eraseProjects(owned);
  state.projects = state.projects.filter((p) => !gone.has(p));
  if (state.project && gone.has(state.project)) {
    state.project = state.projects[0] ?? null;
  }
  for (const p of owned) markProjectGone(p.id);
  for (const p of projectIndex.sharedWith(memberKeysFor(userId, userEmails))) {
    // Remove sharing records TO this user
    if (p.externalMembers) {
      p.externalMembers = p.externalMembers.filter((m) => m.user?.id !== userId && m.user !== userId);
    }
    if (p.pendingInvitations) {
      p.pendingInvitations = p.pendingInvitations.filter(
        (inv) => !userEmails.includes((inv.email || '').toLowerCase()),
      );
    }
    markProject(p);
  }

  // Remove invitations BY or TO user
  state.invitations = (state.invitations || []).filter((inv) => {
    if (inv.inviter?.id === userId || inv.inviter === userId) return false;
    if (userEmails.includes((inv.email || '').toLowerCase())) return false;
    return true;
  });
  state.teamInvitations = (state.teamInvitations || []).filter((inv) => {
    if (inv.inviter?.id === userId || inv.inviter === userId) return false;
    if (userEmails.includes((inv.email || '').toLowerCase())) return false;
    return true;
  });

  // Remove user from teams
  const deletedProfileTeams = profileFor(userId)?.teams;
  if (deletedProfileTeams) {
    for (const t of deletedProfileTeams) {
      if (t.members) {
        t.members = t.members.filter((m) => m.user?.id !== userId && m.user !== userId);
      }
      if (t.teamInvitations) {
        t.teamInvitations = t.teamInvitations.filter((inv) => !userEmails.includes((inv.email || '').toLowerCase()));
      }
    }
  }

  // packages owned by user: the releases published from their projects, and no other owner's
  try {
    const pkgs = loadPackageIndex().filter((pkg) => releaseOwner(pkg) === userId);
    savePackageIndex(loadPackageIndex().filter((pkg) => !pkgs.includes(pkg)));
    for (const pkg of pkgs) removeFiles(pkg);
  } catch {}

  try {
    fs.rmSync(path.join(DATA, 'avatars', userId), { force: true });
  } catch {}

  // SQLite auth.db cleanup
  try {
    const adb = getAuthDb();
    if (adb) {
      adb.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      for (const table of [
        'sessions',
        'tokens',
        'connections',
        'verification_tokens',
        'team_members',
        'emails',
        'users',
      ]) {
        try {
          if (table === 'users') {
            adb.prepare('DELETE FROM users WHERE id = ?').run(userId);
          } else {
            adb.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
          }
        } catch (e) {
          log(`deleteAccount table ${table} error: ${e.message}`);
        }
      }
    }
  } catch {}

  // Clear session identity if it was this user (do not rebind to admin!)
  state.accountDeleted = now();
  const deletedProfile = profileFor(userId);
  if (deletedProfile) resetIdentity(deletedProfile);
  if (state.user?.id === userId) {
    resetIdentity(state.user);
  }
  if (USER_ID === userId) {
    USER_ID = null;
  }

  // Deletion reaches the whole graph — projects, memberships, invitations — so all of it is written.
  persistEditorState();
  broadcastRefresh(1 /* Project */, 2 /* Delete */, []);
}
// ---- Shared private packages ----
// Verified against api.typst.app: `Project.sharedPackages` lists **every private
// package owned by the user** (not only the ones the project imports) — e.g. the
// "plot" project shows `astro-blog` even though it never imports it. The `shared`
// flag is per project: it decides whether collaborators may use that package here.
// The share modal renders the section whenever this list is non-empty, which is
// why it is "always visible for the owner" once they have published a package.
// A "template package" is a project whose typst.toml declares a [template]
// section. Verified on typst.app: such projects have `previewed: null` (no file
// previewed) while ordinary package projects keep a previewed file.
// NOTE: runs during loadState(), i.e. before the Y.Doc cache exists, so it must
// not go through docText()/ydocFor(). Reads the persisted state or the seed.
function isTemplatePackage(p) {
  const toml = p.files?.find((f) => f.name === 'typst.toml');
  if (!toml) return false;
  try {
    const meta = parsePackageManifest(fileTextNoCache(p.id, toml.id));
    return Boolean(meta.template?.path || meta.template?.entrypoint);
  } catch {
    return false;
  }
}

// ---- dashboard views ----
// The captured thumbnails live on api.typst.app (auth-gated); we mirror them
// into data/thumbs and serve them from this origin.
// Prune any outdated thumbnail revisions or orphan thumbnails across projects,
// ensuring only the single latest version of each project's thumbnail is kept on disk.
// ---- Template projects ----
// A template is a Universe package whose typst.toml declares a `template`
// directory, e.g. ilm-3.0.0.tar.gz -> template/main.typ. typst.app copies that
// directory into the new project (renaming nothing). We reproduce it locally.
const TEMPLATE_CACHE = path.join(DATA, 'templates');
// `ownerId`: the owner the new project will have — a local package's template is its owner's release
// of the name, and the cache of extracted templates is kept per owner as the releases are.
async function templateFiles(tpl, ownerId?: string) {
  const { name, version, namespace = 'preview' } = tpl;
  const dir = path.join(TEMPLATE_CACHE, namespace === 'local' ? `local-${ownerId ?? ''}-${name}-${version}` : `${namespace}-${name}-${version}`);
  const manifest = path.join(dir, '.ok');
  try {
    if (!fs.existsSync(manifest)) {
      let tarball: string;
      if (namespace === 'local') {
        // a private package published under this owner, from this instance
        const release = ownerId ? heldBy(ownerId, name) : undefined;
        const file = release?.version === version ? tarballOf(release) : null;
        if (!file || !fs.existsSync(file)) {
          log(`  template: local package ${name}:${version} not published under this owner`);
          return [];
        }
        tarball = file;
      } else {
        // reuse the local package cache when the proxy already fetched it
        tarball = path.join(APP, namespace, `${name}-${version}.tar.gz`);
        if (!fs.existsSync(tarball)) {
          const url = `https://packages.typst.org/${namespace}/${name}-${version}.tar.gz`;
          log(`  template: fetching ${url}`);
          const r = await fetch(url);
          if (!r.ok) {
            log(`  template: HTTP ${r.status}`);
            return [];
          }
          await fs.promises.mkdir(path.dirname(tarball), { recursive: true });
          await fs.promises.writeFile(tarball, Buffer.from(await r.arrayBuffer()));
        }
      }
      fs.mkdirSync(dir, { recursive: true });
      extractTarGz(tarball, dir);
      fs.writeFileSync(manifest, '1');
    }
    // the template directory + entrypoint come from the package manifest
    let tplDir = 'template';
    let entry = 'main.typ';
    const tomlPath = path.join(dir, 'typst.toml');
    if (fs.existsSync(tomlPath)) {
      const meta = parsePackageManifest(fs.readFileSync(tomlPath, 'utf8'));
      if (meta.template?.path) tplDir = meta.template.path;
      if (meta.template?.entrypoint) entry = meta.template.entrypoint;
    }
    const base = path.join(dir, tplDir);
    if (!fs.existsSync(base)) {
      if (namespace === 'local') {
        return [{ name: 'main.typ', text: `#import "@local/${name}:${version}": *\n\n` }];
      }
      return [];
    }
    const TEXT_EXT = new Set([
      'typ',
      'txt',
      'toml',
      'yaml',
      'yml',
      'json',
      'bib',
      'csv',
      'csl',
      'md',
      'html',
      'css',
      'js',
      'py',
      'rs',
      'gitignore',
    ]);
    const out = [];
    const walk = (rel) => {
      for (const ent of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          walk(r);
          continue;
        }
        const abs = path.join(base, r);
        const ext = r.split('.').pop().toLowerCase();
        if (TEXT_EXT.has(ext) || !r.includes('.')) {
          out.push({ name: r, text: fs.readFileSync(abs, 'utf8') });
        } else {
          // images / fonts / other binaries become blob files in the new project
          out.push({ name: r, blob: fs.readFileSync(abs) });
        }
      }
    };
    walk('');
    log(
      `  template: ${namespace}/${name}:${version} -> ${out.length} file(s) (${out.filter((f) => f.blob).length} binary), entry ${entry}`,
    );
    return out;
  } catch (e) {
    log(`  template extract failed: ${e.message}`);
    return [];
  }
}

// ---- "Start from a file" project creation ----
// The dashboard's conversion modal posts the raw upload to
//   POST /v1/projects?convert=true&name=…&fileName=…[&teamId=…][&folder=…]
// and expects a CoreProjectFields object back. The real service converts
// server-side (pandoc); see convert/index.ts.
function ownerAgentFor(ownerId, uid = null) {
  const team = ownerId
    ? (profileFor(uid || state.user?.id || USER_ID)?.teams ?? []).find((t) => t.id === ownerId)
    : null;
  if (team) return { id: team.id, name: team.name, avatar: team.avatar ?? null, __typename: 'Team' };
  const u = profileFor(uid || state.user?.id || USER_ID);
  return {
    id: uid || USER_ID,
    name: u?.name ?? 'Jack',
    avatar: u?.avatar ?? null,
    __typename: 'User',
  };
}

// entry names inside takeout archives: no absolute paths, no dot segments (a
// hostile name would mis-address whoever maps archive entries to projects)
function safeEntryName(name, fallback = 'file') {
  const s = String(name ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^([A-Za-z]:)/, '');
  const clean = s
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  return clean || fallback;
}

function createProjectWithFiles({ name, ownerId, folderId, files, entrypoint = 'main.typ', uid = null }) {
  const nowTs = now();
  const p = createProject(
    editorDefaults(
      {
        id: genId(22),
        name,
        created: nowTs,
        modified: nowTs,
        owner: ownerAgentFor(ownerId, uid),
        access: { canReview: true, canWrite: true, canManage: true, __typename: 'Access' },
        thumbnail: null,
        packages: [],
        folder: folderId ? { id: folderId } : null,
      },
      state.features,
    ),
  );
  p.pinnedVersion = LATEST_COMPILER_VERSION;

  p.files = files.map((f) => {
    const id = genId();
    if (f.data) {
      // binary asset (image/font) -> blob file
      const dir = path.join(DATA, 'blobs', p.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id), f.data);
      return {
        id,
        name: f.name,
        isMultiplayable: false,
        lastChange: { date: nowTs, __typename: 'Change' },
        size: f.data.length,
        version: '1',
        magicKind: null,
        magic: null,
        etag: `"${id}-${f.data.length}"`,
        __typename: 'File',
      };
    }
    return {
      id,
      name: f.name,
      isMultiplayable: true,
      lastChange: { date: nowTs, __typename: 'Change' },
      size: (f.text ?? '').length,
      version: '1',
      magicKind: null,
      magic: null,
      etag: null,
      __typename: 'File',
      _seed: f.text ?? '',
    };
  });

  p.previewed =
    (
      p.files.find((f) => f.name === entrypoint && f.isMultiplayable) ??
      p.files.find((f) => f.name.endsWith('.typ')) ??
      p.files[0]
    )?.id ?? null;

  for (const f of p.files) if (f.isMultiplayable) seedDocText(p.id, f.id, f._seed ?? '');
  state.projects.push(p);
  markProject(p);
  persistState();
  return p;
}

let graphQLRuntime: ReturnType<typeof createGraphQLDispatcher> | undefined;
export function getGraphQLRuntime() {
  if (!graphQLRuntime) {
    graphQLRuntime = createGraphQLDispatcher({
      DATA,
      LATEST_COMPILER_VERSION,
      LOCAL_ORIGIN,
      PROJECT_ID,
      TEMPLATE_CACHE,
      USER_ID,
      // who may reach a project, and how files are stored
      access: projectService.access,
      files,
      accessFor,
      addProjectInvitation,
      removeProjectInvitation,
      addTeamInvitation,
      applySharedPackages,
      authUserRow,
      broadcastRefresh,
      buildPackageTarball,
      checkPassword,
      commentView,
      heldBy,
      coreProjectView,
      cryptoModule,
      currentUserObj,
      dashboardUserView,
      deleteAccount,
      docText,
      editorDefaults,
      eraseProjects,
      emailView,
      ensureIdentityFresh,
      fileView,
      folderView,
      fs,
      genId,
      getAuthDb,
      getAuthDbConnection,
      getEntityActiveProjectsCount,
      getEntityQuotas,
      getEntityStorageUsage,
      getProjectEffectiveOwner,
      getUserQuotas,
      getUserStorageUsage,
      handleRevokedConnection,
      hashPasswordAsync,
      history: historyService,
      integrations,
      invitations,
      loadPackageIndex,
      log,
      logConfirmationLink,
      metaView,
      mfa,
      PACKAGE_DIR,
      releaseOwner,
      releasePaths,
      removeFiles,
      mfaPending,
      mfaSupportRecovery,
      mfaView,
      now,
      parsePackageManifest,
      path,
      markProject,
      markProjectGone,
      markProfile,
      markTeam,
      markTeamGone,
      createProject,
      noteMutation,
      persistState,
      project,
      projectById,
      projectIndex,
      teamProjects: teamProjectsOf,
      teamWithId,
      projectOwningFile,
      projectViewFor,
      readSeed,
      refreshMendeleyIntegration,
      refreshUserIntegrations,
      refreshUserVcs,
      refreshZoteroIntegration,
      resolvePackageThumbnail,
      resolveToken,
      savePackageIndex,
      seedDocText,
      seedPath,
      sharedPackagesView,
      state,
      profileFor,
      syncCurrentUser,
      teamInvitations,
      teamsFromAuthDb,
      templateFiles,
      thumbnailView,
      touchProject,
      userEmails,
      userHasProjectAccess,
      userRef,
      userSubscriptionsView,
      vcsConnectionFor,
      vcsConnections,
      vcsConnectionsView,
      vcsView,
      verifyPasswordAsync,
      writeSeed,
      ydocFor,
      ydocs,
    });
  }
  return graphQLRuntime;
}

/**
 * The editor's HTTP routes (editor/http/): every path the GraphQL API and the auth API do not
 * answer — files, avatars, thumbnails, packages, the account's takeout, the sign-out and
 * account-switch pages, a project made from an uploaded document — and, for a path none of
 * them knows, the page that says so.
 */
export function createEditorHttpRoutes(): { api: Hono<AppEnv>; pages: Hono<AppEnv>; routes: Hono<AppEnv> } {
  return createEditorRoutes({
    // files, and who may reach a project
    files,
    access: projectService.access,
    profileFor,
    // still read by the other route groups: the history routes check access through these until
    // they ask the access service themselves
    DATA, fs, log, now, genId, mimeFor, persistState, markProject, broadcastRefresh,
    getProjectEffectiveOwner,
    projectById,
    ydocFor,
    // avatars
    USER_ID,
    state,
    authUserRow,
    getAuthDb,
    projectIndex,
    teamWithId,
    // local packages, assets
    APP,
    SHARED,
    ROOT,
    visibleTo,
    visibleToUser,
    tarballOf,
    thumbsOf,
    publicEntry,
    BLANK_PNG,
    remoteFont: handleRemoteFontRequest,
    // the takeout
    buildDataTakeout,
    readZip,
    createProjectWithFiles,
    safeEntryName,
    // the pages
    logoutSession,
    userEmails,
    logConfirmationLink,
    findBaseScanPath,
    listFontFamilies,
    buildFontScan,
    // a project from a document
    coreProjectView,
    // its history
    history: historyService,
    // the invitation pages
    findInvitationRecord,
    renderInterstitialHtml,
    getUserEmailAddresses,
    userRef,
    touchProject,
    invitations,
    teamInvitations,
    getUserDisplay,
    escHtml,
    broadcastTextUpdate,
    // the OAuth pages
    LOCAL_ORIGIN,
    getAuthDbConnection,
    getConfiguredGitLabHost,
    integrations,
    integrationsCache,
    connectOAuthService,
    syncUserConnections,
    refreshUserVcs,
    refreshUserIntegrations,
    validateWorkspace: (uid, teamId, folderId) => {
      syncCurrentUser(uid);
      const owner = teamId ? (profileFor(uid)?.teams ?? []).find((team) => team.id === teamId) : profileFor(uid);
      if (!owner) return 'You do not have access to this workspace.';
      if (folderId && !(owner.folders ?? []).some((folder) => folder.id === folderId)) return 'Folder not found in this workspace.';
      const ownerId = teamId || uid;
      const quotas = getEntityQuotas(ownerId);
      if (quotas.maxActiveProjects !== -1 && getEntityActiveProjectsCount(ownerId) >= quotas.maxActiveProjects) {
        return `Active project limit reached (${quotas.maxActiveProjects} projects max for ${quotas.tierName}).`;
      }
      return null;
    },
    rateLimit,
    notFoundPage: (c: any) => {
      const p = c.req.path;
      log(`  404: ${p}`);
      // identity pill only for a real session — the seeded persona in state.user
      // (the capture demo's "Jack") must never surface to anonymous visitors
      const uid = editorUser(c);
      return c.newResponse(
        renderErrorPage({
          status: 404,
          title: 'Page not found',
          subtitle: `Nothing is served at "${p}".`,
          message: 'The page you requested could not be found. Check the URL or return to the dashboard.',
          path: p,
          user: uid ? profileFor(uid) : null,
        }),
        404,
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...ISOLATION },
      );
    },
  });
}

export {
  ydocFor,
  /** Who may do what to a project: the one place that decides. */
  access,
  accessFor,
  resolveToken,
  projectById,
  userHasProjectAccess,
  profileFor,
  signedInUser,
  /** For the admin and account routes: the list's lookups and its change marks, so that they touch the projects they mean and no others. */
  projectIndex,
  markProject,
  markProjectGone,
  projectStats,
  Y,
  log,
  checkRateLimitForRequest,
  userFromReq,
  clearedAuthCookies,
  corsHeaders,
  ISOLATION,
};
