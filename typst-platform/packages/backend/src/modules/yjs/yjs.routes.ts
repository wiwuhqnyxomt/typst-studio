/**
 * Native Hono Yjs Route Module.
 * Directly serves Yjs binary state vectors and updates without stream-buffering overhead.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { safeId } from '../../common/security.js';
import { ydocFor, access, profileFor, signedInUser, Y, log } from '../../editor/engine.js';
import type { AccessService } from '../../editor/services/access.service.js';

const MAX_YJS_UPDATE_BYTES = 16 * 1024 * 1024;

type Reached = { realPid: string; fid: string } | { error: Response };

/** The project a sync request names (by id or share link) and whether its caller may sync into it. */
function authorizeYjsAccess(c: any, pid: string, requireWrite: boolean): Reached {
  const fid = c.req.param('fid');
  if (!safeId(pid) || !safeId(fid)) {
    return { error: c.json({ code: ['INVALID_ID'], message: 'Invalid project or file ID.' }, 400) };
  }
  const service: AccessService = access;
  const userId = signedInUser(c);
  const reached = service.authorize(pid, userId ? profileFor(userId) : null, requireWrite ? 'write' : 'read');
  if (!('reason' in reached)) {
    const targetFile = reached.project.files?.find((x: any) => x.id === fid);
    if (requireWrite && targetFile?.magicKind) return { error: c.text('magic file is read-only', 403) };
    return { realPid: reached.pid, fid };
  }
  switch (reached.reason) {
    case 'not_found':
      return { error: c.json({ code: ['PROJECT_NOT_FOUND'], message: 'Project not found.' }, 404) };
    case 'signin':
      return { error: c.json({ code: ['SIGNIN_NEEDED'], message: 'You need to sign in.' }, 401) };
    case 'denied':
      return { error: c.json({ code: ['ACCESS_DENIED'], message: 'You do not have access to this project.' }, 403) };
    case 'readonly':
      return { error: c.text(reached.viaShare ? 'read-only share' : 'read-only project member', 403) };
  }
}

export const yjsRoutes: Hono<AppEnv> = new Hono<AppEnv>()
  .options('/:pid/:fid/yjs', (c) => {
    return c.body(null, 204);
  })
  .get('/:pid/:fid/yjs', (c) => {
    const auth = authorizeYjsAccess(c, c.req.param('pid'), false);
    if ('error' in auth) return auth.error;
    const doc = ydocFor(auth.realPid, auth.fid);
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));

    return new Response(state, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(state.byteLength),
        'Cache-Control': 'no-store',
        'Last-Modified': new Date().toUTCString(),
      },
    });
  })
  .put('/:pid/:fid/yjs', async (c) => {
    const auth = authorizeYjsAccess(c, c.req.param('pid'), true);
    if ('error' in auth) return auth.error;

    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > MAX_YJS_UPDATE_BYTES) {
      return c.text('Yjs update too large', 413);
    }
    if (buf.byteLength > 0) {
      try {
        Y.applyUpdate(ydocFor(auth.realPid, auth.fid), new Uint8Array(buf));
        log(`  yjs PUT: ${auth.realPid}/${auth.fid} merged (${buf.byteLength} byte diff)`);
      } catch (err: any) {
        log(`  yjs PUT rejected (${auth.realPid}/${auth.fid}): ${err.message}`);
      }
    }
    return c.body(null, 200);
  });
