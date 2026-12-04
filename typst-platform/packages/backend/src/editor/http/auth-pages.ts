/**
 * The editor's own sign-out and account-switch pages, the confirmation of an email address,
 * and the font list the editor offers. These are pages a browser is navigated to: most answer
 * with a redirect.
 */
import { Hono } from 'hono';
import type { AppEnv as Env } from '../../types/context.js';
import { sameOriginPath, clientAddress } from '../../common/security.js';
import { currentSessionToken } from '../../auth/http.js';
import { audit } from '../../auth/db.js';
import { deleteSessionByToken, deleteAllSessions } from '../../auth/sessions.js';
import { resolveUser } from '../../auth/middleware.js';
import { clearedAuthCookies } from '../engine-auth.js';
import { editorUser, json, bytes, text, redirect } from './reply.js';

export interface AuthPageRoutesDeps {
  state: any;
  /** Ends the browser's session in the editor's own record: all of them with `all`. */
  logoutSession: (all: boolean) => void;
  userEmails: (uid: string | null) => any[];
  persistState: () => void;
  getAuthDb: () => any;
  log: (msg: string) => void;
  logConfirmationLink: (email: any) => string;
  /** Where the build's base font scan is, if it has one. */
  findBaseScanPath: (root: string) => string | null;
  listFontFamilies: (dataDir: string, baseScan: string) => any[];
  buildFontScan: (dataDir: string, baseScan: string) => Uint8Array | null;
  ROOT: string;
  DATA: string;
}

/**
 * Ends the session this request is signed in with — every session of the account with `all` —
 * and says how many were ended. The session functions are called directly: the editor and the
 * accounts are one process.
 */
function revokeAuthSession(c: any, all = false): number {
  const token = currentSessionToken(c);
  if (!token) return 0;
  const user = resolveUser(c).user as any;
  if (!user) return 0;
  const ip = clientAddress(c) || null;
  if (all) return deleteAllSessions(user.id, ip);
  const ended = deleteSessionByToken(token);
  if (ended) audit(user.id, 'signout', null, ip);
  return ended ? 1 : 0;
}

export function createAuthPageRoutes(deps: AuthPageRoutesDeps): Hono<Env> {
  const { state, logoutSession, userEmails, persistState, getAuthDb, log, logConfirmationLink, findBaseScanPath, listFontFamilies, buildFontScan, ROOT, DATA } = deps;
  const app = new Hono<Env>();

  // The client navigates here (and clears its own cookies first):
  //   /v1/auth/logout                                  -> back to the sign-in page
  //   /v1/auth/logout?all=true                         -> revoke every session
  //   /v1/auth/logout?redirect-after-signin=/project/x -> return there afterwards
  // The session is revoked in the account's records too, not just in the browser: otherwise the
  // row stays in `sessions` for its full lifetime and the table grows with every sign-in.
  app.all('/v1/auth/logout', async (c) => {
    const all = c.req.query('all') === 'true';
    const target = sameOriginPath(c.req.query('redirect-after-signin') ?? c.req.query('redirect'), '/');
    const revoked = revokeAuthSession(c, all);
    logoutSession(all);
    log(`  logout${all ? ' (all sessions)' : ''}${revoked ? `, ${revoked} revoked` : ''} -> ${target}`);
    return redirect(c, 303, target, { 'Set-Cookie': clearedAuthCookies(c) }, false);
  });

  // Switch account: ends the current session and pre-fills the address to sign in as instead.
  app.all('/v1/auth/switch-account', (c) => {
    const email = (c.req.query('email') || '').trim();
    const next = sameOriginPath(c.req.query('next'), '/');
    revokeAuthSession(c, false);
    logoutSession(false);
    let isRegistered = false;
    if (email) {
      const adb = getAuthDb();
      if (adb) {
        try {
          isRegistered = Boolean(adb.prepare('SELECT 1 FROM users WHERE LOWER(email) = LOWER(?)').get(email));
        } catch {
        } finally {
        }
      }
    }
    const notice = email
      ? isRegistered
        ? `Please sign in as ${email} to accept the invitation.`
        : `Create an account with ${email} to accept the invitation.`
      : 'Please sign in with your other account.';
    const dest =
      isRegistered || !email
        ? `/signin?${email ? 'email=' + encodeURIComponent(email) + '&' : ''}next=${encodeURIComponent(next)}&notice=${encodeURIComponent(notice)}`
        : `/signin?mode=signup&email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}&notice=${encodeURIComponent(notice)}`;
    return redirect(c, 303, dest, { 'Set-Cookie': clearedAuthCookies(c) }, false);
  });

  app.all('/v1/auth/confirm-email', (c) => {
    const token = c.req.query('token') ?? '';
    const profiles = Object.values(state.profiles ?? {}) as any[];
    const allEmails = [...profiles.flatMap((p: any) => p.emails ?? []), ...(state.user?.emails ?? [])];
    const email = allEmails.find((e) => e._token && e._token === token);
    if (!email) {
      return redirect(c, 303, `/signin?error=${encodeURIComponent('This confirmation link is invalid or expired.')}`, {}, false);
    }
    email.confirmed = true;
    delete email._token;
    const owner = profiles.find((p: any) => (p.emails ?? []).includes(email)) || ((state.user?.emails ?? []).includes(email) ? state.user : null);
    if (owner && email.primary) (owner as any).email = { ...email };
    persistState();
    try {
      const adb = getAuthDb();
      if (adb) adb.prepare('UPDATE emails SET verified = 1 WHERE address = ? COLLATE NOCASE').run(email.address);
    } catch (e: any) {
      log(`auth db confirm email sync error: ${e.message}`);
    }
    log(`  email confirmed: ${email.address}`);
    return redirect(c, 303, `/signin?verified=1&email=${encodeURIComponent(email.address)}`, {}, false);
  });

  app.post('/v1/auth/resend-validation', async (c) => {
    let address: string | null = null;
    try { address = JSON.parse((await c.req.text()) || '{}').email ?? null; } catch { /* ignore */ }
    const uid = editorUser(c);
    const emails = userEmails(uid);
    const email = emails.find((e) => e.address.toLowerCase() === String(address ?? '').toLowerCase()) ?? emails.find((e) => !e.confirmed);
    const link = email ? logConfirmationLink(email) : null;
    persistState();
    log(`  resend-validation ${address ?? '(current)'}`);
    return json(c, 200, { ok: true, confirm_url: link }, { 'Content-Type': 'application/json' });
  });

  /** The fonts the editor offers: their families, and the scan the compiler loads to match them. */
  app.get('/v1/fonts', (c) => {
    const baseScan = findBaseScanPath(ROOT);
    const fonts = baseScan ? listFontFamilies(DATA, baseScan) : [];
    return json(c, 200, { fonts }, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }, false);
  });

  app.get('/v1/fonts/scan.bin', (c) => {
    const baseScan = findBaseScanPath(ROOT);
    const scan = baseScan ? buildFontScan(DATA, baseScan) : null;
    if (!scan) return text(c, 404, 'not found', { 'Content-Type': 'text/plain' }, false);
    return bytes(c, 200, scan, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-cache' }, false);
  });

  return app;
}
