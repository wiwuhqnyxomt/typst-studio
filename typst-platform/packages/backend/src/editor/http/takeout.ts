/**
 * The account's data as one archive (`GET /v1/data_takeout`), and such an archive brought back
 * in as new projects (`POST /v1/projects/import_takeout`).
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { editorUser, json, bytes, readBody } from './reply.js';

const MAX_TAKEOUT_BYTES = 512 * 1024 * 1024;

export interface TakeoutRoutesDeps {
  buildDataTakeout: (uid: string | null) => Buffer;
  readZip: (buf: Buffer) => Array<{ name: string; data: Buffer }>;
  createProjectWithFiles: (opts: any) => any;
  safeEntryName: (name: string, fallback: string) => string;
  log: (msg: string) => void;
}

export function createTakeoutRoutes(deps: TakeoutRoutesDeps): Hono<AppEnv> {
  const { buildDataTakeout, readZip, createProjectWithFiles, safeEntryName, log } = deps;
  const app = new Hono<AppEnv>();

  app.all('/v1/data_takeout', (c) => {
    const uid = editorUser(c);
    if (!uid) return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in to export a takeout.' });
    const zip = buildDataTakeout(uid);
    log(`  data takeout: ${zip.length} bytes`);
    return bytes(c, 200, zip, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="Typst Data Takeout.zip"',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  app.all('/v1/projects/import_takeout', async (c) => {
    const uid = editorUser(c);
    if (!uid) return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in to import a takeout.' });
    const failed = (message: string) => json(c, 400, { code: ['TAKEOUT_IMPORT_FAILED'], message });
    if (Number(c.req.header('content-length') ?? 0) > MAX_TAKEOUT_BYTES) return failed('The archive is too large.');
    const body = await readBody(c, MAX_TAKEOUT_BYTES);
    if (!body) return failed('The archive is too large.');
    try {
      const entries = readZip(body);
      const userEntry = entries.find((e) => e.name === 'User.json');
      if (!userEntry) throw new Error('Not a Typst data takeout: User.json is missing.');
      let manifest: any;
      try { manifest = JSON.parse(userEntry.data.toString('utf8')); } catch { throw new Error('User.json is not valid JSON.'); }
      const projectsMeta = Array.isArray(manifest.projects) ? manifest.projects : [];
      const byPath = new Map(entries.map((e) => [e.name, e.data]));
      const created: any[] = [];
      // the directory the archive says the project's files are in; an archive from before it said
    // has them under the project's name alone
    const dirOf = (pm: any): string =>
      typeof pm.archivePath === 'string' && !pm.archivePath.split(/[\\/]/).includes('..') && !pm.archivePath.startsWith('/')
        ? pm.archivePath
        : `Personal Projects/Projects/${safeEntryName(pm.name, `project-${pm.id?.id ?? 'unnamed'}`)}`;
    const importProject = (pm: any, dir: string) => {
        const files: any[] = [];
        for (const fm of Array.isArray(pm.files) ? pm.files : []) {
          const target = `${dir}/${safeEntryName(fm.name, `file-${fm.blobId?.id ?? files.length}`)}`;
          const data = byPath.get(target);
          if (fm.isYjs) files.push({ name: fm.name, text: data ? data.toString('utf8') : '' });
          else if (data) files.push({ name: fm.name, data });
        }
        const proj = createProjectWithFiles({ name: pm.name, ownerId: null, folderId: null, files, entrypoint: 'main.typ', uid });
        created.push({ id: proj.id, name: proj.name, files: files.length });
        log(`  takeout import: "${pm.name}" -> ${proj.id} (${files.length} files)`);
      };
      for (const pm of projectsMeta) {
        importProject(pm, dirOf(pm));
      }
      const personalCount = created.length;
      let teamCount = 0;
      for (const tm of Array.isArray(manifest.teams) ? manifest.teams : []) {
        const tid = typeof tm.id === 'string' ? tm.id : tm.id?.id;
        const teamPrefix = `Teams/${safeEntryName(tm.name, 'team')}${tid ? ` (${tid})` : ''}/Projects`;
        for (const pm of Array.isArray(tm.projects) ? tm.projects : []) {
          importProject(pm, `${teamPrefix}/${safeEntryName(pm.name, `project-${pm.id?.id ?? created.length}`)}`);
          teamCount += 1;
        }
      }
      log(`  takeout import complete: ${personalCount} personal + ${teamCount} team project(s) for ${uid}`);
      return json(c, 201, { projects: created, count: created.length, personalCount, teamCount });
    } catch (e: any) {
      log(`  takeout import failed: ${e.message}`);
      return failed(e.message);
    }
  });

  return app;
}
