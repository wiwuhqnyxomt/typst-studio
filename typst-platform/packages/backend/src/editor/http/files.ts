/**
 * Files over HTTP: creating one in a project (`POST /v1/files/:pid`), and a stored file read, or
 * replaced whole (`/v1/files/:pid/:fid`). A project is named by its id or by a share link. Who may
 * do what to it is the access service's answer, and what is stored, and how, is the file service's;
 * this file reads the request and words the answers.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { safeId } from '../../common/security.js';
import { isRefusal, refusalStatus, type Access, type AccessService, type Grant } from '../services/access.service.js';
import { wasRefused, type FileRefusal, type FileService } from '../services/file.service.js';
import { editorUser, json, bytes, text, empty, readBody, declaredOver, tooLarge, type EditorContext } from './reply.js';

export interface FileRoutesDeps {
  files: FileService;
  access: AccessService;
  profileFor: (uid: string) => any;
}

interface Reached {
  pid: string;
  project: any;
  access: Access;
}

/** The project a route names and the caller's access to it — or the refusal, as these routes have worded them. */
function reach(c: EditorContext, deps: FileRoutesDeps, ref: string, grant: Grant): Reached | Response {
  if (!safeId(ref)) return json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid project ID.' } });
  const uid = editorUser(c);
  const result = deps.access.authorize(ref, uid ? deps.profileFor(uid) : null, grant);
  if (!isRefusal(result)) return { pid: result.pid, project: result.project, access: result.access };
  if (result.reason === 'signin') return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in.' });
  const { status, code, message } = refusalStatus(result);
  return json(c, status, { error: { code, message } });
}

const refused = (c: EditorContext, refusal: FileRefusal): Response =>
  json(c, refusal.status, { error: { code: refusal.code, message: refusal.message } });

export function createFileRoutes(deps: FileRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post('/v1/files/:pid', async (c) => {
    const reached = reach(c, deps, c.req.param('pid'), 'write');
    if (reached instanceof Response) return reached;
    const { project } = reached;
    const { quotas, tooBig } = deps.files.limits(project);
    // the size a request declares is judged before its body is read
    const early = deps.files.admit(project, Number(c.req.header('content-length') ?? 0), { declared: true });
    if (early) return refused(c, early);
    const body = await readBody(c, quotas.maxFileSizeBytes);
    if (!body) return tooLarge(c, tooBig);
    const name = c.req.query('name') ?? 'unnamed';
    const made = await deps.files.create(project, { name, bytes: body, keepAsUploaded: c.req.query('convert') === 'true' });
    if (wasRefused(made)) return refused(c, made.refusal);
    return json(c, 200, made.value);
  });

  app.options('/v1/files/:pid/:fid', (c) => empty(c, 204));

  app.on(['GET', 'HEAD'], '/v1/files/:pid/:fid', async (c) => {
    const { pid: ref, fid } = c.req.param();
    if (!safeId(ref) || !safeId(fid)) return json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid project or file ID.' } });
    const reached = reach(c, deps, ref, 'read');
    if (reached instanceof Response) return reached;
    const target = deps.files.held(reached.project, fid);
    if (wasRefused(target)) return text(c, 404, 'blob not found');
    // Always download, never render inline: a stored HTML/SVG (or extensionless) blob must
    // not execute in the app origin.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a sanitizer — control characters are what it takes out of a download's file name.
    const disposition = `attachment; filename="${String(target.value.name || fid).replace(/[\\"\x00-\x1f]/g, '_').slice(0, 200) || fid}"`;
    const headers = { 'Content-Type': deps.files.mimeFor(target.value.name), 'Content-Disposition': disposition };
    const size = await deps.files.sizeOf(reached.project, fid);
    if (size === null) return text(c, 404, 'blob not found');
    if (c.req.method === 'HEAD') return empty(c, 200, { ...headers, 'Content-Length': String(size), ETag: `"${fid}-${size}"` });
    const stored = await deps.files.read(reached.project, fid);
    if (!stored) return text(c, 404, 'blob not found');
    return bytes(c, 200, stored.bytes, { ...headers, 'Content-Length': String(stored.bytes.length), ETag: `"${fid}-${stored.bytes.length}"` });
  });

  app.put('/v1/files/:pid/:fid', async (c) => {
    const { pid: ref, fid } = c.req.param();
    if (!safeId(ref) || !safeId(fid)) return json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid project or file ID.' } });
    const reached = reach(c, deps, ref, 'write');
    if (reached instanceof Response) return reached;
    const { quotas, tooBig } = deps.files.limits(reached.project);
    if (declaredOver(c, quotas.maxFileSizeBytes)) return tooLarge(c, tooBig);
    const body = await readBody(c, quotas.maxFileSizeBytes);
    if (!body) return tooLarge(c, tooBig);
    const replaced = await deps.files.replace(reached.project, fid, body);
    if (wasRefused(replaced)) return refused(c, replaced.refusal);
    return empty(c, 200);
  });

  // any other method on a stored file
  app.all('/v1/files/:pid/:fid', (c) =>
    json(c, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `Nothing is done to a file with ${c.req.method}.` } }));

  return app;
}
