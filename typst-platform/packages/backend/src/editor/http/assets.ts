/**
 * The routes that hand out bytes: a project's thumbnail, the local packages (their index, a
 * thumbnail, a tarball), the spellcheck dictionaries, the design system's own files, and —
 * where the build has no copy — an asset fetched from upstream once and kept.
 * A path none of these know falls through to the router's own last answer.
 */
import { Hono } from 'hono';
import path from 'node:path';
import type fsType from 'node:fs';
import type { AppEnv } from '../../types/context.js';
import { StorageService } from '../../common/storage.js';
import { safeId } from '../../common/security.js';
import { json, bytes, empty, text, editorUser, type EditorContext } from './reply.js';
import { isRefusal, refusalStatus, type AccessService, type Refusal } from '../services/access.service.js';
import type { PackageEntry } from '../../packages/private-packages.js';

const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
const THUMBNAIL_TYPE = (buf: Buffer): string =>
  buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png'
    : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg'
      : buf.subarray(0, 4).toString() === 'RIFF' ? 'image/webp'
        : 'application/octet-stream';

export interface ThumbnailRoutesDeps {
  DATA: string;
  fs: typeof fsType;
  access: AccessService;
  profileFor: (uid: string) => any;
  persistState: () => void;
  /** Reports a project this route changed. */
  markProject: (project: any) => void;
  log: (msg: string) => void;
}

/** A project's thumbnail (`/v1/projects/:pid/thumb/:hash`): stored on upload, served from the store, else looked for upstream once. */
export function createThumbnailRoutes(deps: ThumbnailRoutesDeps): Hono<AppEnv> {
  const { DATA, fs, access, profileFor, persistState, markProject, log } = deps;
  const app = new Hono<AppEnv>();
  const thumbsDir = path.join(DATA, 'thumbs');
  /** Every earlier version of this project's thumbnail goes, whatever its format. */
  const prune = (pid: string, hash: string): void => {
    try {
      for (const file of fs.readdirSync(thumbsDir)) {
        if (!file.startsWith(`${pid}_`)) continue;
        if (![`${hash}.webp`, `${hash}.png`, `${hash}.jpg`, `${hash}.jpeg`].some((ending) => file.endsWith(ending))) {
          try { fs.rmSync(path.join(thumbsDir, file), { force: true }); } catch {}
        }
      }
    } catch {}
  };

  /** A caller who may not set a project's thumbnail, as this route words it. */
  const refused = (c: any, refusal: Refusal): Response => {
    if (refusal.reason === 'signin') return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in.' }, {});
    const { status, code, message } = refusalStatus(refusal);
    return json(c, status, { error: { code, message } });
  };

  // Storing a project's thumbnail takes write access to the project: the file is named after the
  // project, the project's other thumbnails are pruned, and the project is changed.
  app.on(['POST', 'PUT'], '/v1/projects/:pid/thumb/:hash', async (c) => {
    const { pid, hash } = c.req.param();
    if (!safeId(pid) || !safeId(hash)) {
      return json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid project or thumbnail ID.' } });
    }
    const userId = editorUser(c);
    const reached = access.authorize(pid, userId ? profileFor(userId) : null, 'write');
    if ('reason' in reached) return refused(c, reached);
    const body = Buffer.from(await c.req.arrayBuffer());
    fs.mkdirSync(thumbsDir, { recursive: true });
    prune(reached.pid, hash);
    await StorageService.atomicWrite(path.join(thumbsDir, `${reached.pid}_${hash}.webp`), body);
    reached.project.thumbnail = { id: `${reached.pid}/${hash}`, __typename: 'ProjectThumbnail' };
    markProject(reached.project);
    persistState();
    log(`  thumbnail stored: ${reached.pid}/${hash} (pruned older versions)`);
    return empty(c, 200);
  });

  app.get('/v1/projects/:pid/thumb/:hash', async (c) => {
    const { pid, hash } = c.req.param();
    for (const [ext, type] of [['webp', 'image/webp'], ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg']] as const) {
      const file = path.join(thumbsDir, `${pid}_${hash}.${ext}`);
      if (fs.existsSync(file)) return bytes(c, 200, fs.readFileSync(file), { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
    }
    try {
      const upstream = await fetch(`https://api.typst.app/v1/projects/${pid}/thumb/${hash}`, {
        headers: process.env.TYPST_SESSION ? { Cookie: `__Http-typst-session=${process.env.TYPST_SESSION}; INSECURE_SIGNED_IN=yes` } : {},
      });
      if (upstream.ok) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        fs.mkdirSync(thumbsDir, { recursive: true });
        prune(pid, hash);
        const format =
          buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 ? { ext: 'png', type: 'image/png' }
            : buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 ? { ext: 'jpg', type: 'image/jpeg' }
              : buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP' ? { ext: 'webp', type: 'image/webp' }
                : { ext: 'webp', type: 'image/webp' };
        await StorageService.atomicWrite(path.join(thumbsDir, `${pid}_${hash}.${format.ext}`), buf);
        return bytes(c, 200, buf, { 'Content-Type': format.type });
      }
    } catch {}
    return text(c, 404, 'thumbnail not found');
  });

  return app;
}

export interface PackageRoutesDeps {
  DATA: string;
  fs: typeof fsType;
  BLANK_PNG: Buffer;
  log: (msg: string) => void;
  access: AccessService;
  profileFor: (uid: string) => any;
  /** The releases a project may compile with (its own, its owner's, those shared with it). */
  visibleTo: (project: any, canManage: boolean) => PackageEntry[];
  /** The releases a signed-in user may see with no project in view: their own, and their teams'. */
  visibleToUser: (profile: any) => PackageEntry[];
  tarballOf: (entry: PackageEntry) => string | null;
  thumbsOf: (entry: PackageEntry) => string[];
  /** An entry as an answer may say it: without where its file is kept. */
  publicEntry: (entry: PackageEntry) => PackageEntry;
}

const NAME_RE = /^[a-z][a-z0-9-]*$/;
const VERSION_RE = /^[0-9A-Za-z.+-]+$/;

/**
 * The local private packages as the compiler fetches them: `/v1/package/local/…`.
 *
 * A name is the owner's to give, so what a request is shown depends on who is asking for what.
 * `?context=<project id | share>` names the project being compiled, and the answer is what that
 * project may use — whoever asks, a share's holder included, to the extent of the share. Without a
 * context the answer is the signed-in user's own packages and their teams'; nobody signed in, none.
 * A context the caller may not read is answered like an empty one: it says nothing about what is there.
 */
export function createLocalPackageRoutes(deps: PackageRoutesDeps): Hono<AppEnv> {
  const { fs, BLANK_PNG, log } = deps;
  const app = new Hono<AppEnv>();

  function scope(c: EditorContext): PackageEntry[] {
    const uid = editorUser(c);
    const profile = uid ? deps.profileFor(uid) : null;
    const context = c.req.query('context');
    if (!context) return profile ? deps.visibleToUser(profile) : [];
    if (!safeId(context)) return [];
    const reached = deps.access.authorize(context, profile, 'read');
    if (isRefusal(reached)) return [];
    return deps.visibleTo(reached.project, reached.access.canManage);
  }
  /** The release asked for by name and version, among those the request may see; `?owner=` picks one of two. */
  function pick(c: EditorContext, name: string, version: string): PackageEntry | undefined {
    if (!NAME_RE.test(name) || !VERSION_RE.test(version)) return undefined;
    const found = scope(c).filter((e) => e.name === name && e.version === version);
    const owner = c.req.query('owner');
    return (owner ? found.find((e) => e._ownerId === owner) : undefined) ?? found[0];
  }

  app.get('/v1/package/local/index.json', (c) =>
    json(c, 200, scope(c).map(deps.publicEntry), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }));

  app.get('/v1/package/local/thumbnails/*', async (c, next) => {
    // the name is the package and its version; the client may ask for the `-small` variant of the same picture
    const m = c.req.path.replace(/-small\.webp$/, '.webp').match(new RegExp(String.raw`^/v1/package/local/thumbnails/(.+)-(${VERSION})\.webp$`));
    if (!m) return next();
    const entry = pick(c, m[1], m[2]);
    if (entry) {
      for (const file of deps.thumbsOf(entry)) {
        if (!fs.existsSync(file)) continue;
        const buf = fs.readFileSync(file);
        return bytes(c, 200, buf, { 'Content-Type': THUMBNAIL_TYPE(buf), 'Cache-Control': 'public, max-age=300' });
      }
    }
    return bytes(c, 200, BLANK_PNG, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  });

  app.get('/v1/package/local/*', async (c, next) => {
    const m = c.req.path.match(new RegExp(String.raw`^/v1/package/local/(.+)-(${VERSION}|\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\.tar\.gz$`));
    if (!m) return next();
    const [, name, version] = m;
    const entry = pick(c, name, version);
    const file = entry ? deps.tarballOf(entry) : null;
    if (file && fs.existsSync(file)) return bytes(c, 200, fs.readFileSync(file), { 'Content-Type': 'application/gzip', 'Cache-Control': 'private, max-age=3600' });
    log(`  local package not available to this request: ${name}-${version}`);
    return empty(c, 404);
  });

  return app;
}

export interface AssetRoutesDeps {
  APP: string;
  SHARED: string;
  ROOT: string;
  DATA: string;
  fs: typeof fsType;
  mimeFor: (file: string) => string;
  log: (msg: string) => void;
  /** A font the build does not carry, fetched from upstream: its bytes and type, or null. */
  remoteFont: (pathname: string, dataDir: string) => Promise<{ data: Uint8Array; contentType: string } | null>;
}

export function createAssetRoutes(deps: AssetRoutesDeps): Hono<AppEnv> {
  const { APP, SHARED, ROOT, DATA, fs, mimeFor, log, remoteFont } = deps;
  const app = new Hono<AppEnv>();

  /** The spellcheck dictionaries the build captured. */
  app.get('/v1/dictionary/:lang/:part', async (c, next) => {
    const part = c.req.param('part');
    if (part !== 'dictionary' && part !== 'affixes') return next();
    return bytes(c, 200, fs.readFileSync(path.join(APP, 'assets/dictionaries', part === 'dictionary' ? 'en.dic' : 'en.aff')), { 'Content-Type': 'application/octet-stream' }, false);
  });

  /**
   * An asset or a preview the build has no copy of, fetched from upstream once and kept beside
   * the build. Null when upstream has it not: the router's last answer stands.
   */
  const fromUpstream = async (c: any, p: string): Promise<Response | null> => {
    const search = new URL(c.req.url).search;
    const upstream = p.startsWith('/preview/') ? `https://packages.typst.org${p}${search}` : `https://typst.app${p}${search}`;
    try {
      log(`  proxy miss -> ${upstream}`);
      const response = await fetch(upstream, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!response.ok) {
        log(`  upstream ${response.status}: ${p}`);
        return null;
      }
      const buf = Buffer.from(await response.arrayBuffer());
      await StorageService.atomicWrite(path.join(APP, p.slice(1)), buf);
      return bytes(c, response.status, buf, { 'Content-Type': response.headers.get('content-type') || mimeFor(p) });
    } catch (err: any) {
      log(`  proxy error: ${err.message}`);
      return null;
    }
  };

  /** The design system's own files under /assets: `static.ts` has already served what the frontend build has. */
  app.get('/assets/*', async (c, next) => {
    const p = c.req.path;
    const shared = p.match(/^\/assets\/(?:typst-app\.css|theme-init\.js|(?:fonts|images|icons)\/[\w.-]+)$/);
    if (shared) {
      const file = path.join(SHARED, p.slice('/assets/'.length));
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const css = p.endsWith('.css');
        const js = p.endsWith('.js');
        return bytes(c, 200, fs.readFileSync(file), {
          'Content-Type': css ? 'text/css; charset=utf-8' : js ? 'application/javascript; charset=utf-8' : mimeFor(file),
          'Cache-Control': css ? 'no-cache' : js ? 'public, max-age=3600' : 'public, max-age=86400',
        }, false);
      }
    }
    const pub = path.join(ROOT, 'public', p.slice(1));
    if (fs.existsSync(pub) && fs.statSync(pub).isFile()) {
      return bytes(c, 200, fs.readFileSync(pub), { 'Content-Type': mimeFor(pub), 'Cache-Control': 'public, max-age=3600' }, false);
    }
    if (p.startsWith('/assets/fonts/')) {
      const font = await remoteFont(p, DATA);
      if (font) {
        return bytes(c, 200, font.data, { 'Content-Type': font.contentType, 'Content-Length': String(font.data.byteLength), 'Cache-Control': 'public, max-age=31536000, immutable' }, false);
      }
      return text(c, 404, 'not found', {}, false);
    }
    return (await fromUpstream(c, p)) ?? next();
  });

  app.get('/preview/*', async (c, next) => (await fromUpstream(c, c.req.path)) ?? next());

  return app;
}
