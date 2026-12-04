/**
 * Configuration for the auth service.
 * Strongly-typed TypeScript implementation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function bool(v: unknown, dflt = false): boolean {
  if (v === undefined || v === '') return dflt;
  return /^(1|true|yes|on)$/i.test(String(v));
}

/** Whether this is a production deployment (`NODE_ENV=production`): the defaults below assume it. */
export const PRODUCTION = process.env.NODE_ENV === 'production';

/**
 * Secure cookies — and the `__Http-` session cookie that goes with them — are the default of a
 * production deployment. One reached over plain HTTP opts out with `AUTH_SECURE_COOKIES=0`.
 */
const SECURE_COOKIES = bool(process.env.AUTH_SECURE_COOKIES, PRODUCTION);

/**
 * A test run never reaches the real data. The suite is given a scratch database by vitest's
 * configuration — the root's, and packages/backend/vitest.config.ts for a run started there — and
 * a run that found neither would open data/auth.db the moment this module was imported, for a
 * test's clean-up to empty it (which happened once: the projects were rebuilt from the state
 * file and the file's free pages). Vitest marks its workers; nothing else is changed.
 */
if (bool(process.env.VITEST) && !process.env.AUTH_DATA_DIR && !process.env.AUTH_DB) {
  throw new Error(
    `a test run without a scratch database: AUTH_DATA_DIR and AUTH_DB are not set, so the modules would open the real ${path.join(ROOT, 'data', 'auth.db')}. Start vitest where its configuration is found: the repository root, or packages/backend.`,
  );
}

const DATA_DIR = process.env.AUTH_DATA_DIR || path.join(ROOT, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
function loadSecret(): string {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch { /* create below */ }
  const s = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
  return s;
}

export interface OAuthProviderConfig {
  label: string;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  userUrl: string;
  scope: string;
  host?: string;
}

export interface AuthConfig {
  port: number;
  dbFile: string;
  publicUrl: string;
  appOrigin: string;
  secret: string;
  cookieName: string;
  cookieDomain: string | null;
  secureCookies: boolean;
  sessionTtlDays: number;
  sessionIdleDays: number;
  maxSessionsPerUser: number;
  maxFailedLogins: number;
  lockoutMinutes: number;
  exposeTokens: boolean;
  adminEmail: string;
  firstUserIsAdmin: boolean;
  providers: Record<'github' | 'gitlab' | 'zotero' | 'mendeley' | string, OAuthProviderConfig>;
}

export const config: AuthConfig = {
  port: Number(process.env.AUTH_PORT || process.env.PORT || 8070),
  dbFile: process.env.AUTH_DB || path.join(DATA_DIR, 'auth.db'),
  publicUrl: (process.env.AUTH_PUBLIC_URL || process.env.PUBLIC_URL || `http://localhost:${process.env.AUTH_PORT || process.env.PORT || 8070}`).replace(/\/$/, ''),
  appOrigin: (process.env.APP_ORIGIN || process.env.AUTH_PUBLIC_URL || process.env.PUBLIC_URL || `http://localhost:${process.env.AUTH_PORT || process.env.PORT || 8070}`).replace(/\/$/, ''),
  secret: loadSecret(),
  cookieName: process.env.AUTH_COOKIE_NAME || (SECURE_COOKIES ? '__Http-typst-session' : 'typst-session'),
  cookieDomain: process.env.AUTH_COOKIE_DOMAIN || null,
  secureCookies: SECURE_COOKIES,
  sessionTtlDays: Number(process.env.AUTH_SESSION_TTL_DAYS || 30),
  sessionIdleDays: Number(process.env.AUTH_SESSION_IDLE_DAYS ?? 14),
  maxSessionsPerUser: Number(process.env.AUTH_MAX_SESSIONS || 10),
  maxFailedLogins: Number(process.env.AUTH_MAX_FAILED_LOGINS || 10),
  lockoutMinutes: Number(process.env.AUTH_LOCKOUT_MINUTES || 15),
  exposeTokens: bool(process.env.AUTH_EXPOSE_TOKENS, false),
  adminEmail: (process.env.AUTH_ADMIN_EMAIL || '').toLowerCase(),
  firstUserIsAdmin: bool(process.env.AUTH_FIRST_USER_ADMIN, true),
  providers: {
    github: {
      label: 'GitHub',
      clientId: process.env.GITHUB_CLIENT_ID || '',
      clientSecret: process.env.GITHUB_CLIENT_SECRET || '',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      userUrl: 'https://api.github.com/user',
      scope: 'read:user repo',
    },
    gitlab: {
      label: 'GitLab',
      clientId: process.env.GITLAB_CLIENT_ID || '',
      clientSecret: process.env.GITLAB_CLIENT_SECRET || '',
      authorizeUrl: 'https://gitlab.com/oauth/authorize',
      tokenUrl: 'https://gitlab.com/oauth/token',
      userUrl: 'https://gitlab.com/api/v4/user',
      scope: 'read_user read_repository',
    },
    zotero: {
      label: 'Zotero',
      clientId: process.env.ZOTERO_CLIENT_ID || '',
      clientSecret: process.env.ZOTERO_CLIENT_SECRET || '',
      authorizeUrl: 'https://www.zotero.org/oauth/authorize',
      tokenUrl: 'https://www.zotero.org/oauth/access',
      userUrl: 'https://api.zotero.org/keys/current',
      scope: 'library:read',
    },
    mendeley: {
      label: 'Mendeley',
      clientId: process.env.MENDELEY_CLIENT_ID || '',
      clientSecret: process.env.MENDELEY_CLIENT_SECRET || '',
      authorizeUrl: 'https://api.mendeley.com/oauth/authorize',
      tokenUrl: 'https://api.mendeley.com/oauth/token',
      userUrl: 'https://api.mendeley.com/profiles/me',
      scope: 'library:read',
    },
  },
};

const isLocalOrigin = (origin: string): boolean => {
  let host = '';
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
};

/**
 * What contradicts itself in this configuration, as warnings for the operator at start —
 * nothing here stops the server, but each of these leaves it unreachable or unsafe in a way
 * that is hard to see from inside.
 */
export function configWarnings(): string[] {
  const out: string[] = [];
  const origin = config.appOrigin;
  if (config.secureCookies && !/^https:/i.test(origin)) {
    out.push(
      `Secure cookies are on (the default in production) but the app origin is ${origin}. Browsers send no secure cookie over plain HTTP, so nobody could stay signed in. ` +
        'Put TLS in front (deploy/Caddyfile), or set AUTH_SECURE_COOKIES=0 to allow sign-in over plain HTTP.',
    );
  }
  if (PRODUCTION && isLocalOrigin(origin)) {
    out.push(
      `The app origin is ${origin} in a production deployment. Links, CORS and the cookie scope are derived from it: set APP_ORIGIN to the address users reach.`,
    );
  }
  return out;
}

export function providerConfigured(name: string): boolean {
  const p = config.providers[name];
  return Boolean(p?.clientId && p.clientSecret);
}
