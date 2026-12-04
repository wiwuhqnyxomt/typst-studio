import path from 'node:path';
import type { Context } from 'hono';
import { requestView } from './request.js';

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validates that an identifier (project ID, file ID, user ID, etc.) contains
 * only safe URL/filename characters and no path traversal segments.
 */
export function safeId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

/**
 * Resolves a path inside `baseDir` and verifies containment.
 * Returns null if any segment escapes `baseDir`.
 */
export function resolveSafePath(baseDir: string, ...segments: string[]): string | null {
  const root = path.resolve(baseDir);
  const target = path.resolve(root, ...segments);
  if (target === root || !target.startsWith(root + path.sep)) {
    return null;
  }
  return target;
}

/**
 * Validates that a redirect target is a safe same-origin relative path.
 * Rejects protocol-relative URLs (`//evil.com`), schemes (`https://`), backslashes,
 * and control characters.
 */
export function sameOriginPath(target: unknown, fallback = '/'): string {
  if (typeof target !== 'string') return fallback;
  const trimmed = target.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a sanitizer — control characters are what it refuses.
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

/**
 * Hostnames that a server-side fetch must never target: loopback, link-local,
 * RFC1918 private ranges and cloud metadata endpoints.
 */
export function isPrivateOrMetadataHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' ||
    h === '::1' ||
    h === '[::1]' ||
    h === '0.0.0.0' ||
    h === 'metadata.google.internal' ||
    h === 'instance-data' ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('169.254.') ||
    h.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

/**
 * Best-effort client address. `X-Forwarded-For` is honoured only when the peer
 * is loopback (i.e. a same-host reverse proxy set it); coming from anyone else
 * the header is client-controlled, so the socket address is used instead.
 */
export function clientIpOf(peer: string | null | undefined, forwardedFor: string | null | undefined): string {
  const p = String(peer ?? '');
  const loopback = p === '127.0.0.1' || p === '::1' || p === '::ffff:127.0.0.1';
  const forwarded = loopback ? String(forwardedFor ?? '').split(',')[0].trim() : '';
  return forwarded || p;
}

/** The same, read off a request (common/request.ts). */
export function clientAddress(target: Context | Request): string {
  const view = requestView(target);
  return clientIpOf(view.ip, view.header('x-forwarded-for'));
}

/**
 * Normalizes an upstream base URL (e.g. a self-hosted GitLab instance) for
 * server-side use. Returns the clean `https://` origin, or `fallback` when the
 * value is not an https URL or points at a loopback/private/metadata host.
 */
export function publicHttpsOrigin(raw: unknown, fallback: string): string {
  try {
    const url = new URL(String(raw));
    if (url.protocol !== 'https:') return fallback;
    if (isPrivateOrMetadataHost(url.hostname)) return fallback;
    return url.origin.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

/**
 * Checks whether an HTTP `Origin` header is allowed for credentialed CORS requests.
 */
export function isAllowedOrigin(
  origin: string | undefined | null,
  opts: { host?: string | null; extraOrigins?: string[] } = {},
): boolean {
  if (!origin) return false;
  const clean = origin.replace(/\/$/, '').toLowerCase();

  // Explicit configured origins
  const configured = [
    process.env.APP_ORIGIN,
    process.env.AUTH_PUBLIC_URL,
    process.env.PUBLIC_URL,
    process.env.LOCAL_ORIGIN,
    ...(process.env.AUTH_CORS_ORIGINS ? process.env.AUTH_CORS_ORIGINS.split(',') : []),
    ...(opts.extraOrigins ?? []),
  ]
    .filter((v): v is string => Boolean(v?.trim()))
    .map((v) => v.trim().replace(/\/$/, '').toLowerCase());

  if (configured.includes(clean)) return true;

  // Same-host origin (http or https)
  if (opts.host) {
    const h = opts.host.trim().toLowerCase();
    if (clean === `http://${h}` || clean === `https://${h}`) return true;
  }

  // Local development loopback origins
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(clean)) {
    return true;
  }

  return false;
}
