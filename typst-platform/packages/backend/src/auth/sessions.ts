/**
 * Sessions (cookie) and personal access tokens (bearer).
 * Strongly-typed TypeScript implementation.
 */
import { db, audit, inTransaction, getSessionsVersion } from './db.js';
import { hostInfoOf } from '../common/request.js';
import { config } from './config.js';
import { newId, newToken, sha256 } from './crypto.js';

const now = () => Date.now();
const DAY = 86400_000;

export interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  created: number;
  last_seen: number;
  expires: number;
  user_agent?: string | null;
  ip?: string | null;
}

export interface AccessTokenRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  prefix: string;
  created: number;
  last_used?: number | null;
  expires?: number | null;
}

function sessionExpiryReason(row: SessionRow, at = now()): 'expired' | 'idle' | null {
  if (row.expires <= at) return 'expired';
  const idleDays = config.sessionIdleDays;
  if (idleDays > 0 && row.last_seen + idleDays * DAY <= at) return 'idle';
  return null;
}

export function pruneSessions(): { expired: number; idle: number; orphaned: number } {
  const at = now();
  const orphaned = db.prepare(`
    DELETE FROM sessions
    WHERE user_id NOT IN (SELECT id FROM users WHERE status = 'active' AND disabled = 0)
  `).run();

  const expired = db.prepare('DELETE FROM sessions WHERE expires <= ?').run(at);

  let idleChanges = 0;
  const idleDays = config.sessionIdleDays;
  if (idleDays > 0) {
    const idleCutoff = at - idleDays * DAY;
    const idle = db.prepare('DELETE FROM sessions WHERE last_seen <= ?').run(idleCutoff);
    idleChanges = Number(idle.changes ?? 0);
  }

  return {
    expired: Number(expired.changes ?? 0),
    idle: idleChanges,
    orphaned: Number(orphaned.changes ?? 0),
  };
}

export function enforceSessionLimit(userId: any, keepId: string | null = null): number {
  const uid = String(userId);
  const max = config.maxSessionsPerUser;
  if (!max || max <= 0) return 0;
  const rows = db.prepare('SELECT id FROM sessions WHERE user_id = ? ORDER BY last_seen DESC, created DESC')
    .all(uid) as unknown as Array<{ id: string }>;
  if (rows.length <= max) return 0;
  const drop = db.prepare('DELETE FROM sessions WHERE id = ?');
  let removed = 0;
  for (const row of rows.slice(max)) {
    if (row.id === keepId) continue;
    drop.run(row.id);
    removed += 1;
  }
  if (removed === 0 && rows.length > max) {
    const victim = rows.slice(max).find((r) => r.id !== keepId) ?? rows[max];
    if (victim && victim.id !== keepId) { drop.run(victim.id); removed = 1; }
  }
  return removed;
}

export interface CreateSessionOptions {
  ip?: string | null;
  userAgent?: string | null;
}

let lastPruneAt = 0;
const PRUNE_INTERVAL_MS = 5 * 60_000;

export function createSession(userId: any, { ip, userAgent }: CreateSessionOptions = {}): { id: string; token: string; expires: number } {
  const uid = String(userId);
  const token = newToken(32);
  const id = newId('s');
  const ts = now();
  const expires = ts + config.sessionTtlDays * DAY;

  if (ts - lastPruneAt > PRUNE_INTERVAL_MS) {
    lastPruneAt = ts;
    pruneSessions();
  }

  db.prepare(`INSERT INTO sessions (id,user_id,token_hash,created,last_seen,expires,user_agent,ip)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, uid, sha256(token), ts, ts, expires, userAgent ?? null, ip ?? null);

  enforceSessionLimit(uid, id);
  return { id, token, expires };
}

/** How precisely "last seen / last used" timestamps are recorded. They only drive
 *  the idle-expiry clock and the sessions/tokens lists, so a write per request is churn. */
const LAST_SEEN_GRANULARITY_MS = 60_000;

// ---- the session behind a token, as most requests ask for it --------------------------------------
// Nearly every request of a signed-in user asks for its session by the hash of its token, and
// the answer changes only when the session is written — made, ended, extended — which the
// database layer counts (getSessionsVersion). So the row is kept by hash for as long as that
// count stands still, its last_seen kept up to date here rather than read back. A token that is
// nobody's session is kept too, for the same while: whoever sent it asks again. Nothing is kept
// of a read made inside a transaction: it may be a row the transaction is about to undo.
type CachedSession = { row: SessionRow | null; version: number };
const sessionCache = new Map<string, CachedSession>();
const SESSION_CACHE_MAX = 50_000;

function rememberSession(hash: string, row: SessionRow | null): void {
  if (inTransaction()) return;
  if (sessionCache.size >= SESSION_CACHE_MAX) sessionCache.delete(sessionCache.keys().next().value as string);
  sessionCache.set(hash, { row, version: getSessionsVersion() });
}

/** Ends a session that has run out, and brings a live one's last_seen up to date when it is due. */
function sessionStillLive(row: SessionRow): boolean {
  if (sessionExpiryReason(row)) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return false;
  }
  const ts = now();
  if (ts - Number(row.last_seen) >= LAST_SEEN_GRANULARITY_MS) {
    db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').run(ts, row.id);
    row.last_seen = ts;
  }
  return true;
}

export function sessionFromToken(token?: string | null): SessionRow | null {
  if (!token) return null;
  const hash = sha256(token);
  const version = getSessionsVersion();
  const cached = inTransaction() ? undefined : sessionCache.get(hash);
  if (cached && cached.version === version) {
    if (!cached.row) return null;
    if (!sessionStillLive(cached.row)) {
      sessionCache.delete(hash);
      return null;
    }
    return { ...cached.row };
  }
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hash) as unknown as SessionRow | null;
  if (!row) {
    rememberSession(hash, null);
    return null;
  }
  if (!sessionStillLive(row)) {
    sessionCache.delete(hash);
    return null;
  }
  rememberSession(hash, row);
  return { ...row };
}

export function listSessions(userId: any): SessionRow[] {
  const uid = String(userId);
  return db.prepare('SELECT id, user_id, token_hash, created, last_seen, expires, user_agent, ip FROM sessions WHERE user_id = ? ORDER BY last_seen DESC')
    .all(uid) as unknown as SessionRow[];
}

export function deleteSession(userId: any, sessionId: string, ip?: string | null): boolean {
  const uid = String(userId);
  const row = db.prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?').get(sessionId, uid);
  if (!row) return false;
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  audit(uid, 'session.revoked', { sessionId }, ip ?? null);
  return true;
}

export function deleteSessionByToken(token: string): boolean {
  const row = sessionFromToken(token);
  if (!row) return false;
  db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
  return true;
}

export function deleteOtherSessions(userId: any, keepSessionId?: string | null): void {
  const uid = String(userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(uid, keepSessionId ?? '');
}

export function deleteAllSessions(userId: any, ip?: string | null): number {
  const uid = String(userId);
  const before = (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(uid) as any)?.n ?? 0;
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  audit(uid, 'session.revoked_all', { count: before }, ip ?? null);
  return before;
}

// ---- personal access tokens ----

export function createAccessToken(userId: string, name?: string | null, ip?: string | null) {
  const token = `typst_${newToken(24)}`;
  const id = newId('t');
  const prefix = token.slice(0, 12);
  db.prepare('INSERT INTO tokens (id,user_id,name,token_hash,prefix,created) VALUES (?,?,?,?,?,?)')
    .run(id, userId, String(name || 'token').slice(0, 80), sha256(token), prefix, now());
  audit(userId, 'token.created', { name }, ip ?? null);
  return { id, name, token, prefix, created: now() };
}

export function listAccessTokens(userId: string): AccessTokenRow[] {
  return db.prepare('SELECT id, user_id, name, token_hash, prefix, created, last_used FROM tokens WHERE user_id = ? ORDER BY created DESC')
    .all(userId) as unknown as AccessTokenRow[];
}

export function userFromAccessToken(token?: string | null) {
  if (!token?.startsWith('typst_')) return null;
  const row = db.prepare('SELECT * FROM tokens WHERE token_hash = ?').get(sha256(token)) as unknown as AccessTokenRow | undefined;
  if (!row) return null;
  if (row.expires && Number(row.expires) <= now()) return null;
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0").get(row.user_id);
  if (!user) return null;
  const ts = now();
  if (ts - Number(row.last_used ?? 0) >= LAST_SEEN_GRANULARITY_MS) {
    db.prepare('UPDATE tokens SET last_used = ? WHERE id = ?').run(ts, row.id);
  }
  return user;
}

export function deleteAccessToken(userId: string, id: string, ip?: string | null): boolean {
  const row = db.prepare('SELECT * FROM tokens WHERE id = ? AND user_id = ?').get(id, userId) as any;
  if (!row) return false;
  db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
  audit(userId, 'token.revoked', { name: row.name }, ip ?? null);
  return true;
}

// ---- cookies ----

export function parseCookies(header = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export interface CookieScope {
  name: string;
  domain: string | null;
  secure: boolean;
}

/** `target` is the request the cookie is for; its two host headers decide the cookie's scope. */
export function cookieScopeFor(target?: any): CookieScope {
  const domain = config.cookieDomain || null;
  // Secure is Secure whatever the scope: it used to be tied to a configured cookie domain that
  // the request's host was under, so with no domain configured — the default — the session
  // cookie never carried the attribute, whatever AUTH_SECURE_COOKIES said.
  const secure = !!config.secureCookies;
  if (!target || !domain) return { name: config.cookieName, domain, secure };
  const info = hostInfoOf(target);
  const fwd = String(info.forwardedHost ?? '').split(',')[0].trim();
  const host = (fwd || String(info.host ?? '')).split(':')[0].trim().toLowerCase();
  // a domain this request's host is not under is not this cookie's to set: host-only then
  const matches = !!host && (host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`));
  return { name: config.cookieName, domain: matches ? domain : null, secure };
}

export interface SessionCookieOptions {
  maxAge?: number;
  /** The request the cookie is for. */
  req?: any;
}

export function sessionCookie(token: string, optsOrReq?: SessionCookieOptions | null): string {
  const req = (optsOrReq as SessionCookieOptions | undefined)?.req ?? null;
  const maxAge = (optsOrReq as SessionCookieOptions | undefined)?.maxAge;
  const scope = cookieScopeFor(req);
  const bits = [`${scope.name}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (scope.secure) bits.push('Secure');
  if (scope.domain) bits.push(`Domain=${scope.domain}`);
  if (maxAge !== undefined) bits.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  return bits.join('; ');
}

export function editorSessionCookies(userId: string, token: string, target?: any, expires?: number): string[] {
  const maxAge = expires ? Math.max(0, expires - now()) : undefined;
  const maxAgeSec = maxAge !== undefined ? Math.floor(maxAge / 1000) : config.sessionTtlDays * 86400;
  const scope = cookieScopeFor(target);
  const domainPart = scope.domain ? `; Domain=${scope.domain}` : '';
  const securePart = scope.secure ? '; Secure' : '';
  return [
    sessionCookie(token, { maxAge, req: target }),
    `INSECURE_SIGNED_IN=yes; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${securePart}${domainPart}`,
    `typst-editor-session=${encodeURIComponent(userId)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${securePart}${domainPart}`,
  ];
}

export function clearCookie(target?: any): string[] {
  const scope = cookieScopeFor(target);
  const names = new Set([
    scope.name,
    'typst-session',
    '__Http-typst-session',
    'typst-editor-session',
    'INSECURE_SIGNED_IN',
  ]);
  const cookies: string[] = [];
  const secure = scope.secure ? '; Secure' : '';
  for (const name of names) {
    const isHttpOnly = name !== 'INSECURE_SIGNED_IN';
    cookies.push(`${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}${isHttpOnly ? '; HttpOnly' : ''}`);
    if (scope.domain) {
      cookies.push(`${name}=; Path=/; Domain=${scope.domain}; Max-Age=0; SameSite=Lax${secure}${isHttpOnly ? '; HttpOnly' : ''}`);
    }
  }
  return cookies;
}
