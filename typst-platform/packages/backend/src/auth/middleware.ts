import { db } from './db.js';
import { config } from './config.js';
import { normalizeEmail, findById } from './users.js';
import { sessionFromToken, userFromAccessToken } from './sessions.js';
import { currentSessionToken, bad } from './http.js';
import type { Context } from 'hono';
import type { AppEnv } from '../types/context.js';

/** Who is signed in to a request, and by what: a session cookie or a bearer token. */
export interface UserContext {
  user: any | null;
  session: any | null;
  token: any | null;
  isBearer: boolean;
}

export const now = () => Date.now();

export function recordAttempt(email: string, ip: string | null, ok: boolean) {
  db.prepare('INSERT INTO login_attempts (email, ip, ok, created) VALUES (?,?,?,?)')
    .run(normalizeEmail(email), ip ?? null, ok ? 1 : 0, now());
}

export function recentFailures(email: string): number {
  const since = now() - config.lockoutMinutes * 60_000;
  const row = db.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE email = ? AND ok = 0 AND created > ?')
    .get(normalizeEmail(email), since) as any;
  return Number(row?.n ?? 0);
}

export function assertNotLocked(email: string) {
  if (recentFailures(email) >= config.maxFailedLogins) {
    throw bad(429, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again in ${config.lockoutMinutes} minutes.`);
  }
}

// Resolving a session is asked of several places in one request — the auth middleware, a route,
// a resolver — and the answer cannot change in between: it is made once and kept on the context.
export function resolveUser(c: Context<AppEnv>): UserContext {
  const done = c.get('auth');
  if (done) return done as UserContext;
  const ctx = resolveSession(c);
  c.set('auth', ctx as any);
  if (ctx.user) {
    c.set('user', ctx.user as any);
    c.set('userId', String(ctx.user.id));
  }
  if (ctx.session) c.set('session', ctx.session as any);
  return ctx;
}

export function resolveSession(target: any): UserContext {
  let ctx: UserContext = { user: null, session: null, token: null, isBearer: false };
  const token = currentSessionToken(target);
  if (token) {
    const session = sessionFromToken(token);
    const user = session ? findById(session.user_id) : null;
    if (user && user.status === 'active' && !user.disabled) {
      ctx = { user, session: session!, token, isBearer: false };
    } else {
      const bearer = userFromAccessToken(token);
      if (bearer) ctx = { user: bearer, session: null, token, isBearer: true };
    }
  }
  return ctx;
}

export function requireUser(ctx: UserContext) {
  if (!ctx.user) throw bad(401, 'SIGNIN_NEEDED', 'You need to sign in.');
  return ctx.user;
}

export function requireAdmin(ctx: UserContext) {
  const user = requireUser(ctx);
  if (!user.is_admin) throw bad(403, 'FORBIDDEN', 'Administrator access required.');
  return user;
}

