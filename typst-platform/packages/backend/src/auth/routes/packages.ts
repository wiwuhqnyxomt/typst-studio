/**
 * Packages over the account API: the caller's own — published, to publish, to take back — and which
 * of a project's packages the project shares. Who may see or change a project's sharing is the access
 * service's answer for the caller; it is not a parameter of the request.
 */
import {
  publishPackage,
  listPackages,
  latestPackages,
  deletePackage,
  sharedPackagesFor,
  setSharedPackages,
} from '../packages.js';
import { readJson, sendJson, clientIp, bad } from '../http.js';
import { requireUser } from '../middleware.js';
import type { AccessService, Granted } from '../../editor/services/access.service.js';
import type { AppEnv } from '../../types/context.js';
import type { Context } from 'hono';
import type { Route } from './types.js';

export interface PackageRoutesDeps {
  access: AccessService;
  profileFor: (uid: string) => any;
}

export function createPackageRoutes(deps: PackageRoutesDeps): Route[] {
  /** The project the path names, with the caller's access to it for what the route does. */
  const reach = (c: Context<AppEnv>, userId: string, grant: 'read' | 'manage'): Granted => {
    const reached = deps.access.authorize(c.req.param('projectId'), deps.profileFor(userId), grant);
    if ('reason' in reached) {
      if (reached.reason === 'not_found') throw bad(404, 'PROJECT_NOT_FOUND', 'Project not found.');
      if (reached.reason === 'readonly') throw bad(403, 'ACCESS_DENIED', 'You do not have permission to manage this project.');
      throw bad(403, 'ACCESS_DENIED', 'You do not have access to this project.');
    }
    return reached;
  };
  /** A project's packages are its owner's: an account's, or a team's. */
  const ownerOf = (reached: Granted, userId: string): string => reached.project.owner?.id ?? userId;

  return [
    {
      method: 'GET',
      pattern: '/api/me/packages',
      handler: async (c) => {
        const user = requireUser(c.get('auth'));
        return sendJson(c, 200, { packages: listPackages(user.id), latest: latestPackages(user.id) });
      },
    },

    {
      method: 'POST',
      pattern: '/api/me/packages',
      handler: async (c) => {
        const user = requireUser(c.get('auth'));
        const body = await readJson(c);
        const pkg = publishPackage(user.id, body, clientIp(c));
        return sendJson(c, 201, { package: pkg });
      },
    },

    {
      method: 'DELETE',
      pattern: '/api/me/packages/:name/:version',
      handler: async (c) => {
        const user = requireUser(c.get('auth'));
        deletePackage(user.id, c.req.param('name'), c.req.param('version'), clientIp(c));
        return sendJson(c, 200, { ok: true });
      },
    },

    {
      method: 'GET',
      pattern: '/api/projects/:projectId/shared-packages',
      handler: async (c) => {
        const user = requireUser(c.get('auth'));
        const reached = reach(c, user.id, 'read');
        return sendJson(c, 200, {
          sharedPackages: sharedPackagesFor(reached.pid, ownerOf(reached, user.id), { canManage: reached.access.canManage }),
        });
      },
    },

    {
      method: 'PUT',
      pattern: '/api/projects/:projectId/shared-packages',
      handler: async (c) => {
        const user = requireUser(c.get('auth'));
        const reached = reach(c, user.id, 'manage');
        const { names } = await readJson(c);
        return sendJson(c, 200, {
          sharedPackages: setSharedPackages(reached.pid, ownerOf(reached, user.id), names ?? [], clientIp(c)),
        });
      },
    },
  ];
}
