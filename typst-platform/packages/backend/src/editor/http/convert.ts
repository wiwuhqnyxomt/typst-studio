/**
 * A project made from an uploaded document ("Start from a file"): `POST /v1/projects?convert=true`.
 * The document is converted with pandoc, outside the event loop, and the project is created
 * from the result.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { runConversion } from '../convert/pool.js';
import { editorUser, json, tooLarge } from './reply.js';

const MAX_CONVERT_BYTES = 50 * 1024 * 1024; // 50 MiB

export interface ConversionRoutesDeps {
  createProjectWithFiles: (opts: any) => any;
  coreProjectView: (proj: any) => any;
  log: (msg: string) => void;
  /** Whether the user may create a project in this workspace, or why not. */
  validateWorkspace: (userId: string, teamId: string | null, folderId: string | null) => string | null;
}

export function createConversionRoutes(deps: ConversionRoutesDeps): Hono<AppEnv> {
  const { createProjectWithFiles, coreProjectView, log, validateWorkspace } = deps;
  const app = new Hono<AppEnv>();

  app.post('/v1/projects', async (c, next) => {
    if (c.req.query('convert') !== 'true') return next(); // created by GraphQL instead; nothing else is done here
    const uid = editorUser(c);
    const workspaceError = (message: string) => json(c, 403, { code: ['WORKSPACE_ERROR'], message });
    if (!uid) return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in to convert files.' });
    const ownerId = c.req.query('teamId') || null;
    const folderId = c.req.query('folder') || null;
    const error = validateWorkspace(uid, ownerId, folderId);
    if (error) return workspaceError(error);
    if (Number(c.req.header('content-length') ?? 0) > MAX_CONVERT_BYTES) return tooLarge(c, 'The document is too large to convert.');
    const body = Buffer.from(await c.req.arrayBuffer());
    if (body.length > MAX_CONVERT_BYTES) return tooLarge(c, 'The document is too large to convert.');
    const fileName = c.req.query('fileName') || 'document';
    const name = (c.req.query('name') || '').trim() || fileName.replace(/\.[^/.]+$/, '') || 'Untitled';
    try {
      const result = await runConversion(body, fileName);
      const currentError = validateWorkspace(uid, ownerId, folderId);
      if (currentError) return workspaceError(currentError);
      const base = fileName.replace(/\.[^./\\]+$/, '').trim() || 'main';
      const files: any[] = [{ name: `${base}.typ`, text: result.text }];
      for (const asset of result.assets) files.push({ name: asset.name, data: asset.data });
      const proj = createProjectWithFiles({ name, ownerId, folderId, files, entrypoint: `${base}.typ`, uid });
      log(`  project created from ${fileName}: ${proj.id} "${proj.name}" (${result.engine}, ${result.text.length} chars, ${result.assets.length} assets)` + (result.note ? ` - ${result.note}` : ''));
      return json(c, 201, coreProjectView(proj));
    } catch (err: any) {
      const status = err.code === 'FILE_CONVERSION_BUSY' ? 503 : err.conversionError === true ? 415 : 500;
      log(`  conversion failed for ${fileName}: ${err.message}`);
      return json(c, status, { code: [err.code || 'FILE_CONVERSION_FAILED'], message: err.message });
    }
  });

  // The same request under the api prefix was never a conversion route: it says so as it always did.
  app.post('/api/projects', async (c, next) => {
    if (c.req.query('convert') !== 'true') return next();
    return c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
  });

  return app;
}
