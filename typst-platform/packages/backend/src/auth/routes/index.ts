import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { checkOrigin } from '../http.js';
import { authRoutes } from './auth.js';
import { meRoutes } from './me.js';
import { oauthRoutes } from './oauth.js';
import { createPackageRoutes, type PackageRoutesDeps } from './packages.js';
import { systemRoutes } from './system.js';
import type { Route } from './types.js';

export * from './types.js';
export { resolveUser, requireUser, requireAdmin } from '../middleware.js';

/**
 * The account, OAuth and package routes under /api (and the two setup pages). Every handler
 * reads its request off the context and returns its answer; a refusal it throws is answered,
 * as every refusal in the app is, by app.onError — `{ error: { code, message, details } }`.
 * The CORS and isolation headers of every answer, and the preflight, are the app's middleware.
 */
export function createAccountRoutes(deps: PackageRoutesDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const routes: Route[] = [
    ...systemRoutes,
    ...authRoutes,
    ...meRoutes,
    ...oauthRoutes,
    ...createPackageRoutes(deps),
  ];
  router.use('*', async (c, next) => {
    checkOrigin(c);
    await next();
  });
  for (const r of routes) router.on(r.method, r.pattern, r.handler);
  // the paths this router is reached by, and none other: a path of theirs that no route knows says so in its own words
  router.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], ['/setup', '/setup/*', '/api/*'], (c) =>
    c.json({ error: { code: 'NOT_FOUND', message: `No route for ${c.req.method} ${c.req.path}` } }, 404));
  return router;
}
