/**
 * Project file seed persistence and account data exports.
 * Strongly-typed TypeScript implementation.
 */
import type fsType from 'node:fs';
import type pathType from 'node:path';
import type * as Y from 'yjs';
import type { ProjectIndex } from '../editor/project-index.js';
import { memberKeysFor } from '../editor/project-shape.js';

export interface ProjectDataContext {
  DATA: string;
  createZip: (entries: Array<{ name: string; data: string | Buffer | Uint8Array; store?: boolean }>) => Buffer;
  fs: typeof fsType;
  getUserId: () => string;
  profileFor: (uid: string) => any;
  userEmails: (uid: string) => any[];
  loadPackageIndex: () => Array<{ name: string; version: string; [key: string]: any }>;
  /** An archive entry name made safe: the takeout's directories and the import's lookups agree on it. */
  safeEntryName: (name: string, fallback: string) => string;
  /** The owner a release's name belongs to, and where its tarball is. */
  releaseOwner: (entry: { name: string; version: string }) => string | null;
  tarballOf: (entry: { name: string; version: string }) => string | null;
  path: typeof pathType;
  state: any;
  /** Lookups over the project list that do not walk it (project-index.ts). */
  projectIndex: ProjectIndex;
  /** The projects a team shows right now: those it owns plus those linked to it. */
  teamProjects: (team: any) => any[];
  ydocFor: (pid: string, fid: string) => Y.Doc;
}

export function createProjectDataService(context: ProjectDataContext) {
  const {
    DATA, createZip, fs, getUserId, profileFor, userEmails, loadPackageIndex, path, releaseOwner, safeEntryName, tarballOf, state,
    projectIndex, teamProjects, ydocFor,
  } = context;

  function seedPath(pid: string, fid: string): string {
    return path.join(DATA, 'seeds', `${pid}__${fid}.txt`);
  }

  function writeSeed(pid: string, fid: string, text?: string | null): void {
    fs.mkdirSync(path.join(DATA, 'seeds'), { recursive: true });
    fs.writeFileSync(seedPath(pid, fid), text ?? '');
  }

  function readSeed(pid: string, fid: string): Buffer | null {
    const p = seedPath(pid, fid);
    return fs.existsSync(p) ? fs.readFileSync(p) : null;
  }

  function seedDocText(pid: string, fid: string, text?: string | null): void {
    writeSeed(pid, fid, text);
    const doc = ydocFor(pid, fid);
    const t = doc.getText('text');
    if (t.length === 0 && text) t.insert(0, text);
  }

  function docText(pid: string, fid: string): string {
    return ydocFor(pid, fid).getText('text').toString();
  }

  /**
   * A text file's content as the editor shows it: the document's text or — for a file nobody has
   * opened yet, brought in by an upload or a takeout import — the seed the editor inserts into the
   * empty document on first open (the rule of the editor's file list). A takeout that read the
   * document alone exported such a file empty, and the text was lost with the archive.
   */
  function textOf(pid: string, fid: string): string {
    const text = docText(pid, fid);
    if (text) return text;
    return readSeed(pid, fid)?.toString('utf8') ?? '';
  }

  function buildDataTakeout(uid: string | null = null): Buffer {
    const iso = (ms?: number | null) => (ms ? new Date(ms).toISOString() : null);
    const idObj = (id: string) => ({ id });
    const entries: Array<{ name: string; data: string | Buffer | Uint8Array; store?: boolean }> = [];

    const targetUid = uid || state.user?.id || getUserId();
    const targetProfile = profileFor(targetUid);
    // The projects the account can open — its own, those of its teams, and those shared with
    // it — are the ones the index knows; the rest of the list is never read for one account.
    const accessible = new Map<string, any>();
    const owned = projectIndex.ownedBy(targetUid);
    for (const p of owned) accessible.set(p.id, p);
    for (const team of targetProfile?.teams ?? []) {
      for (const p of teamProjects(team)) accessible.set(p.id, p);
    }
    const mails = userEmails(targetUid).map((e: any) => String(e.address ?? '').toLowerCase());
    for (const p of projectIndex.sharedWith(memberKeysFor(targetUid, mails))) accessible.set(p.id, p);
    const userProjects: any[] = [];
    // every project its own directory: two projects may be called the same, and one archive path
    // can hold the files of only one of them. The first of a name keeps it; the others take their id.
    const taken = new Set<string>();
    const archiveDir = (name: string, id: string): string => {
      const base = safeEntryName(name, `project-${id}`).replace(/\//g, ' - ');
      let dir = base;
      while (taken.has(dir)) dir = `${base} (${id})`;
      taken.add(dir);
      return dir;
    };
    for (const p of accessible.values()) {
      const dir = `Personal Projects/Projects/${archiveDir(p.name, p.id)}`;
      const files: any[] = [];
      for (const f of (p.files || [])) {
        files.push({
          id: idObj(f.id),
          name: f.name,
          created: iso(f.lastChange?.date ?? p.created),
          lastChange: { date: iso(f.lastChange?.date ?? p.modified), agent: null },
          size: f.size ?? 0,
          isYjs: Boolean(f.isMultiplayable),
          blobId: idObj(f.id),
        });
        const target = `${dir}/${f.name}`;
        if (f.isMultiplayable) {
          entries.push({ name: target, data: textOf(p.id, f.id) });
        } else {
          const blob = path.join(DATA, 'blobs', p.id, f.id);
          if (fs.existsSync(blob)) entries.push({ name: target, data: fs.readFileSync(blob), store: true });
        }
      }
      userProjects.push({
        id: idObj(p.id),
        name: p.name,
        // where in this archive the project's files are; the import reads them from here
        archivePath: dir,
        owner: { id: p.owner?.id ?? (state.user?.id || getUserId()), name: p.owner?.name ?? (state.user?.name || 'Demo User') },
        created: iso(p.created),
        previewed: p.previewed ? idObj(p.previewed) : null,
        shareLinks: {
          ...(p.shareLinkReadOnly ? { read: p.shareLinkReadOnly } : {}),
          ...(p.shareLinkReviewOnly ? { review: p.shareLinkReviewOnly } : {}),
          ...(p.shareLinkReadWrite ? { write: p.shareLinkReadWrite } : {}),
        },
        pinnedTypstVersion: p.pinnedVersion ?? null,
        files,
        packages: (p.packages ?? []).map((x: any) => ({ name: x.name, version: x.version, created: iso(x.created) })),
      });
    }

    // the user's own releases — a team's belong to the team — each from where its entry says it is
    for (const pkg of loadPackageIndex()) {
      if (releaseOwner(pkg) !== targetUid) continue;
      const file = tarballOf(pkg);
      if (file && fs.existsSync(file)) {
        entries.push({ name: `Private Packages/${pkg.name}-${pkg.version}.tar.gz`, data: fs.readFileSync(file), store: true });
      }
    }

    const u = profileFor(uid || state.user?.id || getUserId()) ?? state.user ?? {};
    const user = {
      id: u.id,
      name: u.name,
      email_marketing_optin: Boolean(u.emailOptin),
      // the account's own date, else that of its first project: an installation without a
      // legacy default project has no `state.project` to fall back on
      created: iso(u.created ?? owned[0]?.created ?? null),
      storage_used: String(u.storageUsed ?? 0),
      settings: (() => { try { return JSON.parse(u.settings ?? '{}'); } catch { return {}; } })(),
      referred_by: null,
      attribution: null,
      telemetry_level: u.telemetryLevel ?? 'ANONYMIZED',
      emails: [{
        email: u.email?.address ?? null,
        confirmed_since: u.email?.confirmed === false ? null : iso(u.created ?? Date.now()),
        academic_since: null,
        primary: true,
      }].filter((e) => e.email),
      projects: userProjects,
      teams: (u.teams ?? []).map((t: any) => ({ id: idObj(t.id), name: t.name })),
      // what is shared with the account: the projects above that it does not own
      shared: [...accessible.values()].filter((p: any) => p.owner?.id !== targetUid).map((p: any) => idObj(p.id)),
      occupations: u.occupations ?? [],
      sessions: [],
      nps: null,
      feedback: [],
    };

    entries.unshift({ name: 'User.json', data: JSON.stringify(user, null, 2) });
    return createZip(entries);
  }

  return { buildDataTakeout, docText, readSeed, seedDocText, seedPath, writeSeed };
}
