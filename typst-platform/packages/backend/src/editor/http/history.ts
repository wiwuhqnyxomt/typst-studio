/**
 * A project's version history — the editor's own API, deliberately not under /v1, so that the
 * frozen typst.app contract and its goldens stay untouched. For the owner, collaborators and
 * anyone a share token admits; signed-in sessions only.
 *
 *   GET  /api/projects/:pid/history                    the versions (rows only)
 *   POST /api/projects/:pid/history/labels             a version captured under a label
 *   GET  /api/projects/:pid/history/live               the current state, as a version
 *   GET  /api/projects/:pid/history/live/:fid          one file's current text
 *   GET  /api/projects/:pid/history/blob/:vid/:fid     a version's pinned upload
 *   GET  /api/projects/:pid/history/authorship/:fid/:vid  who wrote which range
 *   GET  /api/projects/:pid/history/:vid               a version, materialised
 *   POST /api/projects/:pid/history/:vid/restore       the whole project ({}) or one file ({fileId})
 */
import { Hono } from 'hono';
import type { AccessService } from '../services/access.service.js';
import path from 'node:path';
import type fsType from 'node:fs';
import crypto from 'node:crypto';
import type { AppEnv } from '../../types/context.js';
import { editorUser, json, bytes, empty, readBody, type EditorContext } from './reply.js';
import { corsHeaders } from '../engine-auth.js';

export interface HistoryRoutesDeps {
  DATA: string;
  fs: typeof fsType;
  /** Who may do what to a project (services/access.service.ts). */
  access: AccessService;
  profileFor: (uid: string) => any;
  authUserRow: (uid: string | null) => any;
  getAuthDb: () => any;
  history: any;
  ydocFor: (pid: string, fid: string) => any;
  /** A Refresh for the sessions that have one of `projects` open (`ids` name what changed). */
  broadcastRefresh: (domain: number, action: number, ids: string[], projects?: string[]) => void;
  broadcastTextUpdate: (pid: string, fid: string, diff: Buffer) => void;
  getProjectEffectiveOwner: (pid: string) => string | null;
  getUserDisplay: (uid: string) => { name?: string; email?: string };
  persistState: () => void;
  /** Reports a project this route changed. */
  markProject: (project: any) => void;
  mimeFor: (fileName: string) => string;
  log: (msg: string) => void;
}

const MAX_BODY_BYTES = 1024 * 1024; // label and restore bodies are tiny

/** sha256 and size of a live upload, kept by its modification time: the live poll (every four seconds) asks. */
const blobShaCache = new Map<string, { mtimeMs: number; sha: string; size: number }>();
const MAX_BLOB_SHA_CACHE = 500;

export function createHistoryRoutes(deps: HistoryRoutesDeps): Hono<AppEnv> {
  const { DATA, fs, access, profileFor, authUserRow, getAuthDb, history, ydocFor, broadcastRefresh, broadcastTextUpdate, getProjectEffectiveOwner, getUserDisplay, persistState, markProject, mimeFor, log } = deps;
  const app = new Hono<AppEnv>();

  const jsonErr = (c: EditorContext, status: number, code: string, message: string) => json(c, status, { error: { code, message } }, {}, false);
  const jsonOk = (c: EditorContext, body: any, headers: Record<string, string> = {}) => json(c, 200, body, headers, false);
  const notModified = (c: EditorContext, etag: string, headers: Record<string, string> = {}) => empty(c, 304, { ETag: etag, ...headers }, false);

  const liveBlobSha = (pid: string, fid: string) => {
    try {
      const bp = path.join(DATA, 'blobs', String(pid), String(fid));
      const stat = fs.statSync(bp);
      const hit = blobShaCache.get(bp);
      if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
      const buf = fs.readFileSync(bp);
      const out = { mtimeMs: stat.mtimeMs, sha: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
      if (blobShaCache.size >= MAX_BLOB_SHA_CACHE) blobShaCache.delete(blobShaCache.keys().next().value as string);
      blobShaCache.set(bp, out);
      return out;
    } catch {
      return null;
    }
  };

  // a preflight is answered with the CORS headers alone, as the typst.app contract has it
  app.options('/api/projects/:pid/history*', (c) => c.newResponse(null, 204, corsHeaders(c)));

  app.on(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'], ['/api/projects/:pid/history', '/api/projects/:pid/history/*'], async (c) => {
    try {
      const m = c.req.path.match(/^\/api\/projects\/([^/]+)\/history(?:\/(.*))?$/);
      if (!m) return jsonErr(c, 404, 'NOT_FOUND', 'Not found.');
      const rest = m[2] ?? '';
      const method = c.req.method;
      const liveFidMatch = rest.match(/^live\/([^/]+)$/);
      const blobMatch = rest.match(/^blob\/([^/]+)\/([^/]+)$/);

      // ---- who is asking, and may they ----
      const pid = decodeURIComponent(m[1]);
      if (!access.resolve(pid)) return jsonErr(c, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      const reqUserId = editorUser(c);
      if (!reqUserId) return jsonErr(c, 401, 'SIGNIN_NEEDED', 'Sign in to view project history.');
      const reached = access.authorize(pid, profileFor(reqUserId), 'read');
      if ('reason' in reached) return jsonErr(c, 403, 'ACCESS_DENIED', 'You do not have access to this project.');
      const canWrite = reached.access.canWrite;
      const proj = reached.project;
      const realPid = reached.pid;
      const adb = getAuthDb();

      if (liveFidMatch && method === 'GET') {
        const fid = decodeURIComponent(liveFidMatch[1]);
        const known = (proj.files ?? []).some((f: any) => f.id === fid);
        return jsonOk(c, { ok: true, text: known ? ydocFor(realPid, fid).getText('text').toString() : '' });
      }

      if (blobMatch && method === 'GET') {
        const vid = decodeURIComponent(blobMatch[1]);
        const fid = decodeURIComponent(blobMatch[2]);
        const row = history.getVersionRow(adb, realPid, vid);
        let sha: string | null = null;
        try {
          const pinned = JSON.parse(row?.snapshots ?? 'null');
          if (typeof pinned?.[fid] === 'string' && pinned[fid].startsWith('blob:')) sha = pinned[fid].slice(5);
        } catch {
          /* no pinned copy, then */
        }
        const hdir = history.historyDir(realPid);
        const fpath = sha && hdir ? path.join(hdir, 'blobs', sha) : null;
        if (!sha || !fpath || !hdir || !path.resolve(fpath).startsWith(path.resolve(hdir) + path.sep) || !fs.existsSync(fpath)) {
          return jsonErr(c, 404, 'BLOB_NOT_FOUND', 'No pinned copy of this file exists for that version.');
        }
        let name = '';
        try {
          name = JSON.parse(row.files ?? '[]').find((f: any) => f.fid === fid)?.name ?? '';
        } catch {
          /* the default name */
        }
        const buf = fs.readFileSync(fpath);
        return bytes(c, 200, buf, { 'Content-Type': mimeFor(name) || 'application/octet-stream', 'Content-Length': String(buf.length), 'Cache-Control': 'private, max-age=31536000, immutable' }, false);
      }

      const authorshipMatch = rest.match(/^authorship\/([^/]+)\/([^/]+)$/);
      if (authorshipMatch && method === 'GET') {
        const fid = decodeURIComponent(authorshipMatch[1]);
        const vid = decodeURIComponent(authorshipMatch[2]);
        const authEtag = vid !== 'live' ? `"auth-${vid}-${fid}"` : null;
        if (authEtag && c.req.header('if-none-match') === authEtag) return notModified(c, authEtag, { 'Cache-Control': 'private, no-cache' });
        if (vid === 'live' && !(proj.files ?? []).some((f: any) => f.id === fid)) {
          return jsonErr(c, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
        }
        const doc = vid === 'live' ? ydocFor(realPid, fid) : history.versionDoc(adb, realPid, fid, vid);
        if (!doc) return jsonErr(c, 404, 'AUTHORSHIP_UNAVAILABLE', 'No authorship data exists for that version.');
        const ranges = history.authorshipRanges(realPid, doc);
        const names = new Map<string, string>();
        const nameOf = (key: string) => {
          if (!names.has(key)) {
            names.set(key, key === 'guest' ? 'Guest' : key === 'unknown' ? 'Unknown' : (authUserRow(key)?.name ?? getUserDisplay(key)?.name ?? 'Unknown'));
          }
          return names.get(key)!;
        };
        const authors: Record<string, string> = {};
        for (const r of ranges) {
          const key = r.author ?? 'unknown';
          if (authors[key] === undefined) authors[key] = nameOf(key);
        }
        return jsonOk(c, { ranges, authors, vid }, authEtag ? { ETag: authEtag, 'Cache-Control': 'private, no-cache' } : {});
      }

      const segment = rest && rest !== 'labels' && rest !== 'live' ? (rest.match(/^([^/]+)(?:\/(restore))?$/) ?? [null, rest, null])[1] : null;
      const isRestore = rest.endsWith('/restore');
      const vid = segment && !isRestore ? segment : isRestore ? rest.slice(0, -'/restore'.length) : null;

      // ---- the versions ----
      if (!rest && method === 'GET') {
        const names = new Map<string, string | null>();
        const authorName = (uid: string) => {
          if (!names.has(uid)) names.set(uid, uid ? (authUserRow(uid)?.name ?? getUserDisplay(uid)?.name ?? null) : null);
          return names.get(uid);
        };
        history.ensureInitialVersion(adb, realPid, getProjectEffectiveOwner?.(realPid) ?? proj.owner?.id ?? null, proj.created ?? null);
        const head = adb.prepare('SELECT count(*), max(created), max(rowid), total(length(label)), sum(auto) FROM versions WHERE project_id = ?').get(realPid);
        const etag = `"hist-v2-${realPid}-${head['count(*)']}-${head['max(created)']}-${head['max(rowid)']}-${head['total(length(label))']}-${head['sum(auto)']}"`;
        if (c.req.header('if-none-match') === etag) return notModified(c, etag, { 'Cache-Control': 'private, no-cache' });
        const ownerId = getProjectEffectiveOwner?.(realPid) ?? proj.owner?.id ?? null;
        const rows = history.listVersions(adb, realPid).map((v: any) => ({
          ...v,
          author: authorName(v.authorId) ?? proj.owner?.name ?? null,
          authorUid: v.authorId || ownerId || null,
          contributors: v.contributors
            ? Object.entries(v.contributors).map(([a, st]: [string, any]) => ({
                author: a,
                name: a === 'guest' ? 'Guest' : (authorName(a) ?? 'Unknown'),
                edits: st?.edits ?? 0,
                net: st?.net ?? 0,
              }))
            : null,
        }));
        return jsonOk(c, { versions: rows }, { ETag: etag, 'Cache-Control': 'private, no-cache' });
      }

      if (rest === 'labels' && method === 'POST') {
        if (!canWrite) return jsonErr(c, 403, 'ACCESS_DENIED', 'You do not have write access to this project.');
        const body = await readBody(c, MAX_BODY_BYTES);
        if (!body) return jsonErr(c, 413, 'BODY_TOO_LARGE', 'The label is too large.');
        let label = '';
        try {
          label = String(JSON.parse(body.toString('utf8') || '{}').label ?? '');
        } catch {
          /* not JSON: no label, then */
        }
        label = label.trim().slice(0, 120);
        if (!label) return jsonErr(c, 400, 'LABEL_REQUIRED', 'A version label is required.');
        const row = history.captureVersion(adb, realPid, { label, authorId: reqUserId, auto: false });
        if (!row) return jsonErr(c, 500, 'CAPTURE_FAILED', 'The version could not be captured.');
        return jsonOk(c, { version: { id: row.id, label: row.label, created: row.created } });
      }

      if (rest === 'live' && method === 'GET') {
        const files = (proj.files ?? []).map((f: any) => {
          if (f.isMultiplayable === false) {
            const pinned = liveBlobSha(realPid, f.id);
            return { fid: f.id, name: f.name ?? '', degraded: false, truncated: false, binary: true, sha: pinned?.sha ?? null, size: pinned?.size ?? null, th: '' };
          }
          let text = '';
          let th = '';
          try {
            text = ydocFor(realPid, f.id).getText('text').toString();
            th = crypto.createHash('sha1').update(text).digest('hex');
          } catch {
            text = '';
          }
          return { fid: f.id, name: f.name ?? '', degraded: false, truncated: false, text, th };
        });
        const etag = `"${crypto.createHash('sha1').update(JSON.stringify([files.map((f: any) => [f.fid, f.name, f.th || f.sha || '', f.size ?? null]), proj.comments ?? []])).digest('hex')}"`;
        for (const f of files) delete f.th;
        if (c.req.header('if-none-match') === etag) return notModified(c, etag);
        return jsonOk(c, {
          version: {
            id: 'live',
            label: 'Current state',
            authorId: reqUserId,
            auto: false,
            created: Date.now(),
            files,
            comments: JSON.parse(JSON.stringify(proj.comments ?? [])),
          },
        }, { ETag: etag });
      }

      if (vid && method === 'GET' && !isRestore) {
        const row = history.getVersionRow(adb, realPid, vid);
        if (!row) return jsonErr(c, 404, 'VERSION_NOT_FOUND', 'That version does not exist for this project.');
        const vidEtag = `"vbody-${vid}-${row.label ? Buffer.from(row.label).toString('hex').slice(0, 8) : '0'}"`;
        if (c.req.header('if-none-match') === vidEtag) return notModified(c, vidEtag, { 'Cache-Control': 'private, no-cache' });
        const version = history.materializeVersion(adb, realPid, vid);
        if (!version) return jsonErr(c, 404, 'VERSION_NOT_FOUND', 'That version does not exist for this project.');
        return jsonOk(c, { version }, { ETag: vidEtag, 'Cache-Control': 'private, no-cache' });
      }

      if (vid && isRestore && method === 'POST') {
        if (!canWrite) return jsonErr(c, 403, 'ACCESS_DENIED', 'You do not have write access to this project.');
        const body = await readBody(c, MAX_BODY_BYTES);
        if (!body) return jsonErr(c, 413, 'BODY_TOO_LARGE', 'The request is too large.');
        let fileId: string | null = null;
        try {
          fileId = JSON.parse(body.toString('utf8') || '{}').fileId ?? null;
        } catch {
          /* the whole project, then */
        }
        const version = history.materializeVersion(adb, realPid, vid);
        if (!version) return jsonErr(c, 404, 'VERSION_NOT_FOUND', 'That version does not exist for this project.');
        // what is replaced is itself captured first, so that going back is possible too
        const point = history.captureVersion(adb, realPid, { label: `pre-restore (to ${vid.slice(0, 6)})`, authorId: reqUserId, auto: false });
        const currentFiles = new Set((proj.files ?? []).map((f: any) => f.id));
        const targets = version.files.filter((f: any) => (fileId ? f.fid === fileId : currentFiles.has(f.fid)));
        const skipped = version.files.filter((f: any) => !currentFiles.has(f.fid)).map((f: any) => f.fid);
        if (fileId && targets.length === 0) {
          return jsonErr(c, 400, 'FILE_NOT_IN_PROJECT', 'That file is not part of the project (restoring deleted files is not supported yet).');
        }
        const restored: string[] = [];
        for (const t of targets) {
          try {
            const live = ydocFor(realPid, t.fid);
            const diff = history.applyRestoredText(live, t.text ?? '');
            broadcastTextUpdate(realPid, t.fid, Buffer.from(diff));
            restored.push(t.fid);
          } catch (e: any) {
            log(`  history: restore failed ${realPid}/${t.fid}: ${e.message}`);
          }
        }
        if (restored.length) broadcastRefresh(0 /* File */, 1 /* Update */, restored, [realPid]);
        let commentCount: number | null = null;
        if (Array.isArray(version.comments)) {
          const beforeIds = new Set<string>((proj.comments ?? []).map((c2: any) => String(c2.id)));
          const nowIds = (version.comments as any[]).map((c2: any) => String(c2.id));
          const added = nowIds.filter((id) => !beforeIds.has(id));
          const updated = nowIds.filter((id) => beforeIds.has(id));
          const removed = [...beforeIds].filter((id) => !nowIds.includes(id));
          if (removed.length) broadcastRefresh(2 /* Comment */, 2 /* Delete */, removed, [realPid]);
          proj.comments = JSON.parse(JSON.stringify(version.comments));
          commentCount = proj.comments.length;
          markProject(proj);
          persistState();
          if (added.length) broadcastRefresh(2 /* Comment */, 0 /* Create */, added, [realPid]);
          if (updated.length) broadcastRefresh(2 /* Comment */, 1 /* Update */, updated, [realPid]);
        }
        log(
          `  history: restored ${restored.length} file(s)${commentCount != null ? ` + ${commentCount} comment thread(s)` : ''} of ${realPid} from ${vid}${point ? ` (restore point ${point.id})` : ''}`,
        );
        return jsonOk(c, { ok: true, restored, skipped, restorePoint: point?.id ?? null, comments: commentCount });
      }

      return jsonErr(c, 405, 'METHOD_NOT_ALLOWED', 'Unsupported method for project history.');
    } catch (e: any) {
      log(`  history: request failed: ${e.message}`);
      return jsonErr(c, 500, 'INTERNAL_ERROR', 'History request failed.');
    }
  });

  return app;
}
