/**
 * The editor's HTTP routes, assembled: every path the GraphQL API and the auth API do not
 * answer. Each group is a router of its own (the files beside this one); this one mounts them,
 * counts the editor API's requests against their minute, and answers for a path none knows.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { editorUser } from './reply.js';
import { createFileRoutes, type FileRoutesDeps } from './files.js';
import { createAvatarRoutes, type AvatarRoutesDeps } from './avatars.js';
import { createThumbnailRoutes, createLocalPackageRoutes, createAssetRoutes, type ThumbnailRoutesDeps, type PackageRoutesDeps, type AssetRoutesDeps } from './assets.js';
import { createTakeoutRoutes, type TakeoutRoutesDeps } from './takeout.js';
import { createAuthPageRoutes, type AuthPageRoutesDeps } from './auth-pages.js';
import { createConversionRoutes, type ConversionRoutesDeps } from './convert.js';
import { createHistoryRoutes, type HistoryRoutesDeps } from './history.js';
import { createInvitationRoutes, type InvitationRoutesDeps } from './invitations.js';
import { createOAuthRoutes, type OAuthRoutesDeps } from './oauth.js';

export type EditorRoutesDeps = FileRoutesDeps & AvatarRoutesDeps & ThumbnailRoutesDeps & PackageRoutesDeps & AssetRoutesDeps & TakeoutRoutesDeps & AuthPageRoutesDeps & ConversionRoutesDeps & HistoryRoutesDeps & InvitationRoutesDeps & OAuthRoutesDeps & {
  /** Counts a request against the editor API's minute; the refusal to return when it is used up, else null (quotas.ts). */
  rateLimit: (c: any, userId: string | null) => Response | null;
  /** The page for a path none of the routes knows. */
  notFoundPage: (c: any) => Response;
}

/**
 * Three places in the app, each where the routes in it have always stood: `api` before the auth
 * API's own catch-all (the history of a project lives under `/api/projects`); `pages` before the
 * static files (an invitation page is not the app's shell); `routes` after them, for what the
 * files do not have.
 */
export function createEditorRoutes(deps: EditorRoutesDeps): { api: Hono<AppEnv>; pages: Hono<AppEnv>; routes: Hono<AppEnv> } {
  const api = new Hono<AppEnv>();
  const pages = new Hono<AppEnv>();
  const app = new Hono<AppEnv>();

  // The editor API's minute: per user, or per address for nobody (quotas.ts). A preflight is not a request.
  app.use('/v1/*', async (c, next) => {
    if (c.req.method === 'OPTIONS') return next();
    return deps.rateLimit(c, editorUser(c)) ?? next();
  });

  app.route('/', createFileRoutes(deps));
  app.route('/', createTakeoutRoutes(deps));
  app.route('/', createAuthPageRoutes(deps));
  app.route('/', createLocalPackageRoutes(deps));
  app.route('/', createConversionRoutes(deps));
  app.route('/', createAvatarRoutes(deps));
  app.route('/', createThumbnailRoutes(deps));
  app.route('/', createAssetRoutes(deps));

  api.route('/', createHistoryRoutes(deps));
  pages.route('/', createInvitationRoutes(deps));
  app.route('/', createOAuthRoutes(deps));

  app.all('*', (c) => deps.notFoundPage(c));
  return { api, pages, routes: app };
}

