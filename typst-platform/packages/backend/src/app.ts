import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { logger } from 'hono/logger';
import { compress } from 'hono/compress';
import { staticFiles } from './middleware/static.js';
import { requestContext } from './middleware/auth.js';
import { resolveSession } from './auth/middleware.js';
import { getGraphQLRuntime, clearedAuthCookies } from './editor/engine.js';
import { AppError } from './common/errors.js';
import { safeId, resolveSafePath, isAllowedOrigin } from './common/security.js';
import { config } from './auth/config.js';
import type { AppEnv } from './types/context.js';
// Domain modules (Native Hono routers)
import { authRoutes } from './modules/auth/auth.routes.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { accountRoutes } from './modules/account/account.routes.js';
import { graphqlRoutes } from './graphql/route.js';
import { yjsRoutes } from './modules/yjs/yjs.routes.js';
// The editor's routes, and the account, OAuth and package routes
import { createEditorHttpRoutes, editorHealth, access as projectAccess, profileFor } from './editor/engine.js';
import { createAccountRoutes } from './auth/routes/index.js';
import { DATA_DIR } from './auth/routes/helpers.js';
import { findById } from './auth/users.js';
import { pingCluster, isClusterHealthy } from './infra/cluster.js';
import { db } from './auth/db.js';

export function createApp(port: number, frontendDist: string, runtime: { load?: () => any } = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Request logging costs two synchronous console writes per request; conventional
  // NODE_ENV=production (like "test") runs without it.
  if (!['test', 'production'].includes(process.env.NODE_ENV ?? '')) {
    app.use('*', logger());
  }

  // CORS, and the security and isolation headers (Required for Typst WebAssembly & SharedArrayBuffer).
  //
  // Both depend on the request alone, so both are decided here, before the handler runs, and
  // written to the context: a response the handler builds (c.json, c.body…) then carries them at
  // no cost. Set after the handler, as middlewares usually set them, each header() call rebuilds
  // the whole response — through .body, which for a string-backed response means turning it into
  // a stream first — and that cost 42 µs of the 195 of a dashboard request. The CORS part answers
  // as hono's cors middleware answers for these options.
  const allowOrigin = (origin: string, c: Context<AppEnv>): string | null => {
    const host = c.req.header('host');
    if (origin && isAllowedOrigin(origin, { host, extraOrigins: [config.publicUrl, config.appOrigin] })) {
      return origin;
    }
    return host ? `http://${host}` : config.publicUrl;
  };
  app.use('*', async (c, next) => {
    const prepared = new Headers();
    const set = (name: string, value: string, options?: { append?: boolean }) => {
      if (options?.append) {
        prepared.append(name, value);
        c.header(name, value, { append: true });
      } else {
        prepared.set(name, value);
        c.header(name, value);
      }
    };
    const allowed = allowOrigin(c.req.header('origin') || '', c);
    if (allowed) set('Access-Control-Allow-Origin', allowed);
    set('Access-Control-Allow-Credentials', 'true');
    set('Access-Control-Expose-Headers', 'ETag,Date');
    set('Cross-Origin-Opener-Policy', 'same-origin');
    set('Cross-Origin-Embedder-Policy', 'require-corp');
    set('Cross-Origin-Resource-Policy', 'cross-origin');
    set('X-Frame-Options', 'DENY');
    if (c.req.method === 'OPTIONS') {
      set('Vary', 'Origin', { append: true });
      set('Access-Control-Max-Age', '3600');
      set('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
      set('Access-Control-Allow-Headers', 'Content-Type,Authorization,Cookie,X-Requested-With');
      set('Vary', 'Access-Control-Request-Headers', { append: true });
      c.res.headers.delete('Content-Length');
      c.res.headers.delete('Content-Type');
      return new Response(null, { headers: c.res.headers, status: 204, statusText: 'No Content' });
    }
    set('Vary', 'Origin', { append: true });
    await next();
    // a response the handler built itself (new Response(…)) did not see what was prepared for it — told
    // by a header nothing else here sets (the static files set the Cross-Origin-* ones themselves)
    if (!c.res.headers.has('Access-Control-Expose-Headers')) {
      for (const [name, value] of prepared) {
        if (name === 'vary') c.res.headers.append(name, value);
        else if (!c.res.headers.has(name)) c.res.headers.set(name, value);
      }
    }
  });

  // Gzip / Deflate wire compression for JSON, HTML, SVG and text — for a request that comes
  // straight to the server. Through Caddy it is Caddy's to do (deploy/Caddyfile: encode zstd
  // gzip), on its own threads; the backend has one event loop for everything, and encoding
  // every response a second time there cost 10–20% of its processor time under a load of
  // dashboards. A proxied request carries the proxy's mark.
  const compressor = compress();
  app.use('*', (c, next) => (c.req.header('x-forwarded-proto') ? next() : compressor(c, next)));

  // Health check: liveness and readiness in one. The process answers, and so must its
  // database — an orchestrator restarts on the status code. The rest tells "slow" from
  // "full": memory as the runtime sees it, and how many project documents are in memory.
  app.get('/health', async (c) => {
    let database: string;
    try {
      db.prepare('SELECT 1').get();
      database = 'ok';
    } catch (e: any) {
      database = `error: ${e.message}`;
    }
    const cluster = await pingCluster();
    const healthy = database === 'ok' && isClusterHealthy(cluster);
    const memory = process.memoryUsage();
    return c.json(
      {
        status: healthy ? 'healthy' : 'unhealthy',
        version: '1.0.0',
        framework: 'Hono',
        port,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        database,
        cluster,
        memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal },
        editor: editorHealth(),
        load: runtime.load?.() ?? null,
      },
      healthy ? 200 : 503,
    );
  });

  app.get('/ready', async (c) => {
    let database: string;
    try {
      db.prepare('SELECT 1').get();
      database = 'ok';
    } catch (e: any) {
      database = `error: ${e.message}`;
    }
    const cluster = await pingCluster();
    const ready = database === 'ok' && isClusterHealthy(cluster);
    return c.json({ ready, database, cluster }, ready ? 200 : 503);
  });

  // Who is signed in is resolved once a request, before any route, and kept on the context.
  app.use('*', requestContext);

  // High-performance Native Hono Core Routes (Zero stream buffering overhead)
  app.route('/v1/graphql', graphqlRoutes);
  app.route('/v1/files', yjsRoutes);

  // Public Avatars Endpoint
  app.get('/v1/avatar/:id', (c) => {
    const avatarDir = path.join(DATA_DIR, 'avatars');
    const id = c.req.param('id').replace(/\/$/, '');
    if (!safeId(id)) {
      return c.json({ error: { code: 'INVALID_ID', message: 'Invalid avatar ID.' } }, 400);
    }
    const file = resolveSafePath(avatarDir, id);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return new Response(fs.readFileSync(file), {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }
    const user = findById(id);
    const name = String(user?.name || id);
    const parts = name.trim().split(/\s+/);
    const rawInitials = (parts.length >= 2 ? (parts[0][0] + parts[parts.length - 1][0]) : name.slice(0, 2)).toUpperCase();
    const initials = rawInitials.replace(/[&<>"']/g, '');
    const colors = ['#2b6cb0', '#2c7a7b', '#2f855a', '#6b46c1', '#b83280', '#c05621', '#4a5568'];
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash << 5) - hash + name.charCodeAt(i);
    const bg = colors[Math.abs(hash) % colors.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
      <circle cx="48" cy="48" r="48" fill="${bg}"/>
      <text x="48" y="58" font-size="34" font-family="Inter,sans-serif" font-weight="700" fill="#fff" text-anchor="middle">${initials}</text>
    </svg>`;
    return new Response(svg, {
      headers: {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store',
      },
    });
  });

  // Modern Domain Modules with Route Chaining
  app
    .route('/api/auth', authRoutes)
    .route('/api/admin', adminRoutes)
    .route('/api', authRoutes)
    .route('/api', accountRoutes);

  const editorRoutes = createEditorHttpRoutes();

  // A project's history, under /api/projects, is answered before the account router's own /api
  app.route('/', editorRoutes.api);

  // The account, OAuth and package routes
  app.route('/', createAccountRoutes({ access: projectAccess, profileFor }));

  // An invitation page is a page of its own, not the app's shell: before the static files
  app.route('/', editorRoutes.pages);

  // Static assets & Front-end SPA fallback
  app.use('*', staticFiles(frontendDist));

  // The editor's own routes: what no API above answers (files, avatars, pages, and the rest)
  app.route('/', editorRoutes.routes);

  // Structured Error Handling
  app.onError((err, c) => {
    // A refusal: the app's own kind (AppError), or any error that names its status and its code —
    // the account module's do (auth/users.ts), as every handler used to answer for itself.
    const fault = err as any;
    const status = Number(err instanceof AppError ? err.status : fault.status ?? fault.statusCode) || 500;
    const code = fault.code ?? (status === 500 ? 'INTERNAL_ERROR' : 'ERROR');
    if (status >= 500) console.error(`[App Error] ${c.req.method} ${c.req.path}:`, err);
    // a refusal is never cached, and is JSON of the kind every refusal of the app has been
    const body = JSON.stringify({ error: { code, message: err.message || 'An unexpected internal error occurred', details: fault.details } });
    return c.newResponse(body, status as any, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  const origFetch = app.fetch.bind(app);
  const PRODUCTION_OR_TEST = ['test', 'production'].includes(process.env.NODE_ENV ?? '');
  const isHealthGet = (req: Request): boolean => {
    if (req.method !== 'GET') return false;
    const raw = req.url;
    const scheme = raw.indexOf('://');
    const pathStart = scheme >= 0 ? raw.indexOf('/', scheme + 3) : 0;
    if (pathStart < 0) return false;
    const query = raw.indexOf('?', pathStart);
    const pathName = query < 0 ? raw.slice(pathStart) : raw.slice(pathStart, query);
    return pathName === '/health';
  };
  const healthPing = db.prepare('SELECT 1');
  let cachedMemory = process.memoryUsage();
  let cachedMemoryAt = 0;
  const healthFastFetch = (request: Request): Response => {
    let database: string;
    try {
      healthPing.get();
      database = 'ok';
    } catch (e: any) {
      database = `error: ${e.message}`;
    }
    const now = Date.now();
    if (now - cachedMemoryAt >= 200) {
      cachedMemory = process.memoryUsage();
      cachedMemoryAt = now;
    }
    const memory = cachedMemory;
    const origin = request.headers.get('origin') || '';
    const host = request.headers.get('host') || undefined;
    const allowed =
      origin && isAllowedOrigin(origin, { host, extraOrigins: [config.publicUrl, config.appOrigin] })
        ? origin
        : host
          ? `http://${host}`
          : config.publicUrl;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=UTF-8',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'ETag,Date',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Frame-Options': 'DENY',
      Vary: 'Origin',
    };
    if (allowed) headers['Access-Control-Allow-Origin'] = allowed;
    return new Response(
      JSON.stringify({
        status: database === 'ok' ? 'healthy' : 'unhealthy',
        version: '1.0.0',
        framework: 'Hono',
        port,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        database,
        memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal },
        editor: editorHealth(),
        load: runtime.load?.() ?? null,
      }),
      { status: database === 'ok' ? 200 : 503, headers },
    );
  };
  const isGraphqlPost = (req: Request): boolean => {
    if (req.method !== 'POST') return false;
    const raw = req.url;
    const scheme = raw.indexOf('://');
    const pathStart = scheme >= 0 ? raw.indexOf('/', scheme + 3) : 0;
    if (pathStart < 0) return false;
    const query = raw.indexOf('?', pathStart);
    const pathName = query < 0 ? raw.slice(pathStart) : raw.slice(pathStart, query);
    return pathName === '/v1/graphql';
  };
  const jsonHeadersCache = new Map<string, Record<string, string>>();
  const getJsonHeaders = (origin: string, host: string | undefined): Record<string, string> => {
    const key = `${origin}\u0000${host ?? ''}`;
    let cached = jsonHeadersCache.get(key);
    if (cached) return cached;
    const allowed =
      origin && isAllowedOrigin(origin, { host, extraOrigins: [config.publicUrl, config.appOrigin] })
        ? origin
        : host
          ? `http://${host}`
          : config.publicUrl;
    cached = {
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'ETag,Date',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Frame-Options': 'DENY',
      Vary: 'Origin',
      'Content-Type': 'application/json; charset=UTF-8',
    };
    if (allowed) cached['Access-Control-Allow-Origin'] = allowed;
    if (jsonHeadersCache.size < 256) jsonHeadersCache.set(key, cached);
    return cached;
  };
  const graphqlFastFetch = async (request: Request): Promise<Response> => {
    const headers = getJsonHeaders(request.headers.get('origin') || '', request.headers.get('host') || undefined);

    const gql = getGraphQLRuntime();
    let body: any = null;
    let rawText = '';
    try {
      body = await request.json();
    } catch {
      rawText = await request.text().catch(() => '');
    }
    const op = typeof body?.operationName === 'string' && body.operationName ? body.operationName : gql.opNameOf(body || rawText);
    const vars = body?.variables ?? null;
    const query = body?.query ?? '';
    const authUser = resolveSession(request).user;
    const reqUserId = authUser?.id ? String(authUser.id) : null;
    try {
      const result = await gql.handleGraphQL(op, vars, query, reqUserId);
      const normalized = gql.normalizeResult(result, op);
      if (op === 'DeleteUserMutation' && result?.data?.deleteUser) {
        const resHeaders = new Headers(headers);
        const fakeCtx = { req: { header: (k: string) => request.headers.get(k) ?? undefined } };
        for (const cookie of clearedAuthCookies(fakeCtx)) resHeaders.append('Set-Cookie', cookie);
        return new Response(JSON.stringify(normalized), { status: 200, headers: resHeaders });
      }
      return new Response(JSON.stringify(normalized), { status: 200, headers });
    } catch (e: any) {
      return new Response(JSON.stringify({ data: null, errors: [{ message: `[local-mimic] internal error: ${e.message}` }] }), {
        status: 200,
        headers,
      });
    }
  };
  (app as any).fetch = (request: Request, Env?: any, executionCtx?: any) => {
    if (PRODUCTION_OR_TEST) {
      if (isHealthGet(request)) return healthFastFetch(request);
      if (request.headers.has('x-forwarded-proto') && isGraphqlPost(request)) {
        return graphqlFastFetch(request);
      }
    }
    return origFetch(request, Env, executionCtx);
  };

  return app;
}

export type AppType = ReturnType<typeof createApp>;
