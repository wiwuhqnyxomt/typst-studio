/**
 * Project domain service: the capture-seed project, a team's record, thumbnails, and templates.
 * Who may reach a project is not decided here — that is `services/access.service.ts`, which this
 * service builds and re-exposes under the names its callers have used.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import { createAccessService, type Access, type ProjectRef, type Share } from './access.service.js';

export interface ProjectServiceContext {
  state?: any;
  getState?: () => any;
  getAuthDb: () => any;
  profileFor: (uid: string) => any;
  userEmails: (uid: string) => any[];
  DATA: string;
  log: (msg: string) => void;
  /** Reports a project whose content changed (engine.ts); `touchProject` calls it. */
  markProject?: (project: any) => void;
  /**
   * Where a key leads: a project's id, one of its share tokens, the id of one of its files
   * (store.ts). Projects in memory are found from their documents, the others in a table.
   */
  lookup: (key: string) => { projectId: string; kind: string } | null;
  /** The project object with this id, loaded or not. */
  byId: (id: string) => any;
  /** The team object with this id, wherever it is kept. */
  teamWithId?: (id: string) => any;
}

export function createProjectService(context: ProjectServiceContext) {
  const { getState, profileFor, DATA, log } = context;
  const access = createAccessService(context);

  function project(): any {
    return getState()?.project;
  }

  // ---- access, as every caller has asked for it --------------------------------------------------
  const resolveToken = (token: string): ProjectRef | null => access.resolve(token);
  const accessFor = (p: any, share: Share | null | undefined, user?: any | null): Access =>
    access.accessOf({ project: p, share: share ?? null }, user ?? null);
  const projectById = (id: string): any => (id ? (access.resolve(id)?.project ?? null) : null);
  const projectViewFor = (id: string, user?: any): any => {
    const r = access.resolve(id);
    return r ? { project: r.project, access: access.accessOf(r, user ?? null), share: r.share } : null;
  };
  const userHasTeamAccess = (teamId: string, user: any): boolean => access.ofTeam(teamId, user);
  const userHasProjectAccess = (proj: any, share: any, user: any): boolean =>
    access.mayRead({ project: proj, share: share ?? null }, user ?? null);
  const projectOwningFile = (fid: string): any => access.ofFile(fid)?.project ?? null;

  function findTeamInDbOrState(teamId: string): any {
    if (!teamId) return null;
    const adb = context.getAuthDb();
    if (adb) {
      try {
        const row = adb.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
        if (row) return row;
      } catch {
      } finally {
      }
    }
    const st = getState();
    return (
      (st?.teams ?? []).find((t: any) => t.id === teamId) ||
      (profileFor(st?.user?.id)?.teams ?? []).find((t: any) => t.id === teamId) ||
      null
    );
  }

  function touchProject(p: any = project()): void {
    if (!p) return;
    p.modified = Date.now();
    // With the engine's marks a save writes just this project.
    if (context.markProject) context.markProject(p);
  }

  function extractTarGz(tarPath: string, dest: string): boolean {
    tar.x({ file: tarPath, cwd: dest, sync: true });
    return true;
  }

  /** Thumbnails of projects that are gone, or that a project no longer shows. */
  function pruneOldThumbnails(): number {
    const thumbsDir = path.join(DATA, 'thumbs');
    if (!fs.existsSync(thumbsDir)) return 0;
    const activeThumbnails = new Map<string, string>();
    for (const p of getState()?.projects || []) {
      if (p.thumbnail?.id) {
        activeThumbnails.set(p.id, p.thumbnail.id);
      }
    }
    let prunedCount = 0;
    try {
      const files = fs.readdirSync(thumbsDir);
      for (const file of files) {
        const match = file.match(/^([^_]+)_(.+)\.(webp|png|jpg|jpeg)$/);
        if (!match) continue;
        const [, pid, hash] = match;
        const currentActiveId = activeThumbnails.get(pid);
        if (!currentActiveId || currentActiveId !== `${pid}/${hash}`) {
          try {
            fs.rmSync(path.join(thumbsDir, file), { force: true });
            prunedCount++;
          } catch {}
        }
      }
    } catch (err: any) {
      log(`  [thumbs] pruneOldThumbnails error: ${err.message}`);
    }
    return prunedCount;
  }

  return {
    project,
    access,
    resolveToken,
    accessFor,
    projectById,
    projectViewFor,
    findTeamInDbOrState,
    userHasTeamAccess,
    userHasProjectAccess,
    touchProject,
    projectOwningFile,
    extractTarGz,
    pruneOldThumbnails,
    TEMPLATE_CACHE: path.join(DATA, 'templates'),
  };
}
