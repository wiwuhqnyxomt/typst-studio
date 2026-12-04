import { config } from '../auth/config.js';
import { sessionFromToken } from '../auth/sessions.js';
import { findById } from '../auth/users.js';
import { clientAddress, isAllowedOrigin } from '../common/security.js';
import { requestView, hostInfoOf } from '../common/request.js';
import { parseCookies } from '../auth/sessions.js';
import type { Context } from 'hono';

const PORT = Number(process.env.PORT || 8070);
export const LOCAL_ORIGIN = process.env.LOCAL_ORIGIN || `http://localhost:${PORT}`;
/** One definition with the auth service's (auth/config.ts): secure by default in production. */
export const SECURE_COOKIES = config.secureCookies;
export const COOKIE_DOMAIN = process.env.AUTH_COOKIE_DOMAIN || null;
export const SIGNIN_COOKIE = 'INSECURE_SIGNED_IN';
export const EDITOR_SESSION_COOKIE = 'typst-editor-session';
export const SESSION_COOKIE = '__Http-typst-session';

export const ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'X-Content-Type-Options': 'nosniff',
  // Nothing of this app is meant to be framed: the preview's sheet is a document written by
  // script, with no response of its own. The same at the proxy (deploy/Caddyfile).
  'X-Frame-Options': 'DENY',
};

export function cookieValue(c: Context, name: string): string | null {
  const raw = c.req.header('cookie') ?? '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      const val = part.slice(i + 1).trim();
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function userFromReq(target: Context | Request): string | null {
  if (!target) return null;
  const cookie = requestView(target).header('cookie') ?? '';
  const token = parseCookies(cookie)['typst-session'] || parseCookies(cookie)['__Http-typst-session'];
  if (!token) return null;
  // The same session and the same user the auth middleware resolves (auth/middleware.ts), kept
  // by those modules for as long as nothing writes them: one lookup of each for a whole minute
  // of requests, not one each per request.
  try {
    const session = sessionFromToken(token);
    if (!session) return null;
    const user = findById(String(session.user_id));
    return user && user.status === 'active' && !user.disabled ? String(user.id) : null;
  } catch {
    return null;
  }
}

/**
 * Who is signed in to a request: what the app resolved for it — a session cookie or a bearer token,
 * once, by requestContext — and, where nothing resolved it, the cookie alone. The one answer every
 * route, the GraphQL route and the Yjs routes act on.
 */
export function signedInUser(c: Context | any): string | null {
  return c?.get?.('userId') ?? userFromReq(c);
}

export function isSignedIn(req: any): boolean {
  return Boolean(userFromReq(req));
}

export function authCookieNames(): string[] {
  return [
    'typst-session',
    '__Http-typst-session',
    'typst-editor-session',
    'INSECURE_SIGNED_IN',
  ];
}

export function cookieScopeAttrs(target: Context | Request | null = null): { domain: string; secure: string } {
  const host = String(hostInfoOf(target).host ?? '').split(':')[0].trim().toLowerCase();
  // Secure whatever the scope (auth/sessions.ts says why); the domain only when the request's
  // host is under the one configured.
  const domainMatches = Boolean(COOKIE_DOMAIN) && Boolean(host)
    && (host === COOKIE_DOMAIN!.toLowerCase() || host.endsWith(`.${COOKIE_DOMAIN!.toLowerCase()}`));
  return {
    domain: domainMatches ? `; Domain=${COOKIE_DOMAIN}` : '',
    secure: SECURE_COOKIES ? '; Secure' : '',
  };
}

export function clearedAuthCookies(req: any = null): string[] {
  const { domain, secure } = cookieScopeAttrs(req);
  return [
    ...authCookieNames().map((name) => `${name}=; Path=/${domain}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`),
    `${SESSION_COOKIE}=; Path=/${domain}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
    `${SIGNIN_COOKIE}=; Path=/${domain}; Max-Age=0; SameSite=Lax${secure}`,
    `${EDITOR_SESSION_COOKIE}=; Path=/${domain}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
  ];
}

export function corsHeaders(target: Context | Request): Record<string, string> {
  const view = requestView(target);
  const host = view.header('host');
  const reqOrigin = view.header('origin') ?? null;
  const allowed = reqOrigin && isAllowedOrigin(reqOrigin, { host, extraOrigins: [LOCAL_ORIGIN] });
  const origin = allowed ? reqOrigin : host ? `http://${host}` : LOCAL_ORIGIN;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-typst-preflight, x-typst-client-id, authorization, cookie',
    'Access-Control-Expose-Headers': 'etag, content-type',
    'Vary': 'Origin',
  };
}

// In-memory sliding window rate limiter
interface RateLimitBucket {
  count: number;
  resetAt: number;
}
const ipBuckets = new Map<string, RateLimitBucket>();

export function checkRateLimit(target: Context | Request, userId: string | null = null): boolean {
  const ip = clientAddress(target) || '127.0.0.1';
  const key = userId ? `u:${userId}` : `ip:${ip}`;
  const now = Date.now();
  const limit = userId ? 1000 : 300; // 1000 rpm for users, 300 for anonymous
  const windowMs = 60_000;

  if (ipBuckets.size > 1000) {
    for (const [k, b] of ipBuckets) {
      if (b.resetAt <= now) ipBuckets.delete(k);
    }
  }

  let bucket = ipBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 1, resetAt: now + windowMs };
    ipBuckets.set(key, bucket);
    return true;
  }

  bucket.count++;
  if (bucket.count > limit) {
    return false;
  }
  return true;
}

export function checkRateLimitForRequest(target: Context | Request): boolean {
  return checkRateLimit(target, userFromReq(target));
}
