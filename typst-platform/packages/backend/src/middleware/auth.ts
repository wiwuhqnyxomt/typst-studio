import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types/context.js';
import { resolveUser } from '../auth/middleware.js';
import { UnauthorizedError, ForbiddenError } from '../common/errors.js';

/**
 * Once a request, before any route: who is signed in, and by what (auth/middleware.ts says how
 * a token is read and checked). Kept on the context as `auth`, `user`, `userId` and `session`, for
 * every route that asks — a route that does not, a static file say, pays two map lookups.
 */
export const requestContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  resolveUser(c);
  await next();
};

/** Guard ensuring visitor is authenticated. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    throw new UnauthorizedError('You need to sign in to access this resource.');
  }
  await next();
};

/** Guard ensuring visitor is an administrator. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    throw new UnauthorizedError('Authentication required.');
  }
  if (!user.is_admin) {
    throw new ForbiddenError('Administrator access required.');
  }
  await next();
};
