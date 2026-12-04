/**
 * Small HTTP helpers for the JSON routes: bodies, cookies, replies, the origin check.
 * Written against Hono's context: a request is `c.req`, and an answer is what a handler returns.
 * A handler refuses by throwing (`bad`); app.onError answers every such throw as
 * `{ error: { code, message, details } }` with its status.
 */
import type { Context } from 'hono';
import { requestView } from '../common/request.js';
import { config } from './config.js';
import { parseCookies, sessionCookie } from './sessions.js';
import { clientAddress, isAllowedOrigin } from '../common/security.js';
import { AppError } from '../common/errors.js';

const MAX_BODY = 1 << 20; // 1 MiB

/** A refusal with its status and code. */
export type HttpError = AppError;

export function bad(status: number, code: string, message: string, details?: unknown): HttpError {
  return new AppError(status as any, code, message, details);
}

/** The body as a JSON object; `{}` when there is none. */
export async function readJson<T = any>(c: Context): Promise<T> {
  const raw = await c.req.text();
  if (!raw) return {} as T;
  if (raw.length > MAX_BODY) throw bad(413, 'BODY_TOO_LARGE', 'Request body too large.');
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value !== 'object') throw new Error('not an object');
    return value;
  } catch {
    throw bad(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
}

/** The body as an `application/x-www-form-urlencoded` form. */
export async function readForm(c: Context): Promise<URLSearchParams> {
  return new URLSearchParams(await c.req.text());
}

const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'X-Frame-Options': 'DENY',
};

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...ISOLATION_HEADERS,
};

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': `default-src 'self' ${config.appOrigin}; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'`,
  ...ISOLATION_HEADERS,
};

/**
 * A reply, for the handler to return. `c` is the request's context when the reply depends on
 * the request — a redirect that sets the session's cookies — and left out for a page of fixed
 * headers.
 */
export function sendJson(c: Context | undefined, status: number, payload: unknown, headers: Record<string, string | string[]> = {}): Response {
  return reply(c, JSON.stringify(payload ?? null), status, { ...JSON_HEADERS, ...headers });
}

export function sendHtml(c: Context | undefined, status: number, html: string, headers: Record<string, string | string[]> = {}): Response {
  return reply(c, html, status, { ...HTML_HEADERS, ...headers });
}

/** A redirect the browser follows with a GET, whatever the request's method. */
export function redirect(c: Context | undefined, location: string, headers: Record<string, string | string[]> = {}): Response {
  return reply(c, null, 303, { Location: location, ...headers });
}

function reply(c: Context | undefined, body: string | null, status: number, headers: Record<string, string | string[]>): Response {
  return c ? c.newResponse(body, status as any, headers) : new Response(body, { status, headers: headers as any });
}

/** The `Set-Cookie` for a session, scoped to the request it answers. */
export function cookieHeader(token: string, maxAgeMs?: number, c?: Context): string {
  return sessionCookie(token, { maxAge: maxAgeMs, req: c });
}

export function currentSessionToken(c: Context): string | null {
  const view = requestView(c);
  const cookies = parseCookies(view.header('cookie') ?? '');
  const fromCookie = cookies[config.cookieName] || cookies['typst-session'] || cookies['__Http-typst-session'];
  if (fromCookie) return fromCookie;
  const auth = view.header('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return null;
}

export function clientIp(c: Context): string | null {
  return clientAddress(c) || null;
}

export function userAgent(c: Context): string {
  return String(requestView(c).header('user-agent') ?? '').slice(0, 300);
}

/** A state-changing request says where it came from, and it must be one of ours. */
export function checkOrigin(c: Context): void {
  const view = requestView(c);
  if (view.method === 'GET' || view.method === 'HEAD' || view.method === 'OPTIONS') return;
  const origin = view.header('origin') ?? null;
  if (!origin) return;
  if (!isAllowedOrigin(origin, { host: view.header('host'), extraOrigins: [config.publicUrl, config.appOrigin] })) {
    throw bad(403, 'BAD_ORIGIN', 'Cross-origin request rejected.');
  }
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 512) return 'Password is too long.';
  return null;
}
