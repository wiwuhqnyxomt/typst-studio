/**
 * The OAuth pages of the editor: `/oauth/authorize` (a service's connection page, with the
 * consent form), `/oauth/start` (the redirect to the provider) and `/oauth/callback` (the
 * provider's answer, and the form that posts a token). Third-party integrations — GitHub,
 * GitLab, Zotero, Mendeley — are linked from here.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { renderOAuthConsentPage as renderOAuthConsentPageHtml } from '../engine-html.js';
import { escHtml, renderCardPage } from '../../common/html.js';
import { editorUser, text, readBody } from './reply.js';
import { ISOLATION } from '../engine-auth.js';

export interface OAuthRoutesDeps {
  LOCAL_ORIGIN: string;
  getAuthDb: () => any;
  getAuthDbConnection: (uid: string | null, prov: string) => any;
  getConfiguredGitLabHost: () => string;
  genId: (len?: number) => string;
  now: () => number;
  log: (msg: string) => void;
  integrations: any;
  integrationsCache: Map<any, any>;
  connectOAuthService: (svc: string, uid: string | null, data: any) => void;
  syncUserConnections: (uid: string | null) => void;
  refreshUserVcs: (uid: string | null) => Promise<void>;
  refreshUserIntegrations: (uid: string | null, force?: boolean) => Promise<void>;
  profileFor: (uid: string) => any;
  persistState: (immediate?: boolean) => void;
}

function renderOAuthSuccessPage(svc: string, username: string): string {
  const service = String(svc).toUpperCase();
  const names: Record<string, string> = { ZOTERO: 'Zotero', MENDELEY: 'Mendeley', GITHUB: 'GitHub', GITLAB: 'GitLab' };
  const name = names[service] ?? service;
  return renderCardPage({
    title: `Connected to ${name}`,
    centered: true,
    body: `
<div class="typst-card-icon">✓</div>
<h1>Connected to ${escHtml(name)}</h1>
<p>Successfully linked account <strong>${escHtml(username)}</strong> to your Typst profile. You can now sync documents and citations directly.</p>
<button class="typst-card-btn" onclick="finish()">Return to Typst</button>
<script>
function finish() {
  try {
    if (window.opener) {
      window.opener.postMessage({ type: 'typst:oauth_connected', service: '${service}' }, window.location.origin);
    }
  } catch(e) {}
  setTimeout(() => {
    try { window.close(); } catch(e) {}
    window.location.href = '/settings?connected=' + encodeURIComponent('${service}');
  }, 600);
}
finish();
</script>`,
  });
}

export function createOAuthRoutes(deps: OAuthRoutesDeps): Hono<AppEnv> {
  const { LOCAL_ORIGIN, getAuthDb, getAuthDbConnection, getConfiguredGitLabHost, genId, now, log, integrations, integrationsCache, connectOAuthService, syncUserConnections, refreshUserVcs, refreshUserIntegrations, profileFor, persistState } = deps;
  const app = new Hono<AppEnv>();

  app.on(['GET', 'POST'], ['/oauth/authorize', '/oauth/start', '/oauth/callback'], async (c, next) => {
    const p = c.req.path;
    const u = new URL(c.req.url);
    const reqUserId = editorUser(c);
    /** An answer: its status, its headers, and its body. */
    const answer = (status: number, headers: Record<string, string | string[]>, body?: string) => c.newResponse(body ?? null, status as any, headers);

  function isProviderOAuthConfigured(prov: string): boolean {
    const k = String(prov).toLowerCase();
    const adb = getAuthDb();
    if (!adb) return false;
    try {
      const cid = adb.prepare('SELECT value FROM settings WHERE key = ?').get(`${k}_client_id`);
      const csec = adb.prepare('SELECT value FROM settings WHERE key = ?').get(`${k}_client_secret`);
      const ver = adb.prepare('SELECT value FROM settings WHERE key = ?').get(`${k}_verified`);
      return Boolean(cid?.value && csec?.value && ver?.value === '1');
    } catch {
      return false;
    }
  }

  function renderOAuthConsentPage(svc: string, uid: string | null, errorMsg: string | null = null): string {
    const prov = String(svc).toLowerCase();
    const conn = getAuthDbConnection(uid, prov);
    return renderOAuthConsentPageHtml({
      service: svc,
      isConnected: Boolean(conn),
      oauthConfigured: isProviderOAuthConfigured(prov),
      conn,
      errorMsg,
    });
  }

  function getOAuthClientCreds(prov: string, svc: string): { clientId: string; clientSecret: string } {
    let clientId = '';
    let clientSecret = '';
    const adb = getAuthDb();
    if (adb) {
      try {
        const rowId = adb.prepare('SELECT value FROM settings WHERE key = ?').get(`${prov}_client_id`);
        const rowSec = adb.prepare('SELECT value FROM settings WHERE key = ?').get(`${prov}_client_secret`);
        if (rowId?.value) clientId = String(rowId.value);
        if (rowSec?.value) clientSecret = String(rowSec.value);
      } catch { /* ignore */ }
    }
    if (!clientId) clientId = process.env[`${svc}_CLIENT_ID`] || '';
    if (!clientSecret) clientSecret = process.env[`${svc}_CLIENT_SECRET`] || '';
    return { clientId, clientSecret };
  }

  if (p === '/oauth/authorize') {
    const svc = String(u.searchParams.get('service') ?? 'GITHUB').toUpperCase();
    const prov = svc.toLowerCase();
    const forcePrompt = u.searchParams.get('prompt') === 'select' || u.searchParams.get('manual') === '1';

    if (isProviderOAuthConfigured(prov) && !forcePrompt) {
      return answer(302, { Location: `/oauth/start?service=${encodeURIComponent(svc)}`, ...ISOLATION }, );
    }

    const html = renderOAuthConsentPage(svc, reqUserId);
    return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, html);
  }

  if (p === '/oauth/start' && c.req.method === 'GET') {
    if (!reqUserId) {
      return answer(302, { Location: '/signin', ...ISOLATION }, );
    }
    const svc = String(u.searchParams.get('service') ?? 'GITHUB').toUpperCase();
    const prov = svc.toLowerCase();
    const { clientId, clientSecret } = getOAuthClientCreds(prov, svc);
    if (!clientId) {
      return answer(400, { 'Content-Type': 'text/plain; charset=utf-8' }, `OAuth client ID not configured for ${svc}.`);
    }

    if (prov === 'zotero') {
      try {
        if (!clientSecret) {
          return answer(400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Zotero Client Secret is not configured.');
        }
        const redirectUri = `${LOCAL_ORIGIN}/oauth/callback`;
        const nonce = crypto.randomBytes(16).toString('hex');
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
        const params: Record<string, string> = {
          oauth_callback: redirectUri,
          oauth_consumer_key: clientId,
          oauth_nonce: nonce,
          oauth_signature_method: 'HMAC-SHA1',
          oauth_timestamp: timestamp,
          oauth_version: '1.0',
        };
        const sortedParamString = Object.keys(params).sort().map((k) => `${encode(k)}=${encode(params[k])}`).join('&');
        const baseString = `POST&${encode('https://www.zotero.org/oauth/request')}&${encode(sortedParamString)}`;
        params.oauth_signature = crypto.createHmac('sha1', `${encode(clientSecret)}&`).update(baseString).digest('base64');

        const zRes = await fetch('https://www.zotero.org/oauth/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(params).toString(),
        });
        const zText = await zRes.text();
        const zParsed = new URLSearchParams(zText);
        const oauthToken = zParsed.get('oauth_token');
        const oauthTokenSecret = zParsed.get('oauth_token_secret');
        if (!oauthToken || !oauthTokenSecret) throw new Error(`Zotero returned: ${zText}`);

        const db2 = getAuthDb();
        db2?.prepare('INSERT INTO oauth_states (state, user_id, provider, redirect, created) VALUES (?, ?, ?, ?, ?)')
          .run(oauthToken, reqUserId, 'zotero', oauthTokenSecret, now());

        const target = `https://www.zotero.org/oauth/authorize?oauth_token=${encodeURIComponent(oauthToken)}&name=Typst&library_access=1&notes_access=0&write_access=0&all_groups=read`;
        return answer(302, { Location: target, ...ISOLATION }, );
      } catch (err: any) {
        log(`Zotero OAuth init error: ${err.message}`);
        return answer(502, { 'Content-Type': 'text/plain; charset=utf-8' }, `Failed to initialize Zotero authorization: ${err.message}`);
      }
    }

    const stateToken = genId(24);
    getAuthDb()?.prepare('INSERT INTO oauth_states (state, user_id, provider, redirect, created) VALUES (?, ?, ?, ?, ?)')
      .run(stateToken, reqUserId, prov, null, now());

    const redirectUri = `${LOCAL_ORIGIN}/oauth/callback`;
    let target = '';
    if (prov === 'github') {
      target = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=repo,read:user,user:email&state=${encodeURIComponent(stateToken)}`;
    } else if (prov === 'gitlab') {
      target = `${getConfiguredGitLabHost()}/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=api+read_user+write_repository&state=${encodeURIComponent(stateToken)}`;
    } else if (prov === 'mendeley') {
      target = `https://api.mendeley.com/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=all&state=${encodeURIComponent(stateToken)}`;
    }

    return answer(302, { Location: target, ...ISOLATION }, );
  }

  if (p === '/oauth/callback' && c.req.method === 'GET') {
    const oauthToken = u.searchParams.get('oauth_token');
    const oauthVerifier = u.searchParams.get('oauth_verifier');

    if (oauthToken && oauthVerifier) {
      const adb = getAuthDb();
      const stateRow = adb?.prepare('SELECT * FROM oauth_states WHERE state = ?').get(oauthToken);
      if (stateRow) adb?.prepare('DELETE FROM oauth_states WHERE state = ?').run(oauthToken);
      if (!stateRow) {
        return answer(400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Zotero OAuth session expired or invalid. Please restart the authorization flow.');
      }

      const uid = stateRow.user_id;
      const oauthTokenSecret = stateRow.redirect;
      try {
        const { clientId, clientSecret } = getOAuthClientCreds('zotero', 'ZOTERO');
        const nonce = crypto.randomBytes(16).toString('hex');
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
        const accessParams: Record<string, string> = {
          oauth_consumer_key: clientId,
          oauth_nonce: nonce,
          oauth_signature_method: 'HMAC-SHA1',
          oauth_timestamp: timestamp,
          oauth_token: oauthToken,
          oauth_verifier: oauthVerifier,
          oauth_version: '1.0',
        };
        const sortedParamString = Object.keys(accessParams).sort().map((k) => `${encode(k)}=${encode(accessParams[k])}`).join('&');
        const baseString = `POST&${encode('https://www.zotero.org/oauth/access')}&${encode(sortedParamString)}`;
        accessParams.oauth_signature = crypto.createHmac('sha1', `${encode(clientSecret)}&${encode(oauthTokenSecret)}`).update(baseString).digest('base64');

        const accRes = await fetch('https://www.zotero.org/oauth/access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(accessParams).toString(),
        });
        const accParsed = new URLSearchParams(await accRes.text());
        const permanentKey = accParsed.get('oauth_token');
        const zUserId = accParsed.get('userID');
        const zUsername = accParsed.get('username') || `Zotero User ${zUserId}`;
        if (!permanentKey || !zUserId) throw new Error('Failed to exchange Zotero access token.');

        const val = await integrations.validateCredentials('ZOTERO', { apiKey: permanentKey, userId: zUserId });
        if (!val.ok) throw new Error(val.error);

        connectOAuthService('ZOTERO', uid, { username: zUsername, providerUserId: zUserId, accessToken: permanentKey });
        await refreshUserIntegrations(uid, true);

        return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderOAuthSuccessPage('ZOTERO', zUsername));
      } catch (err: any) {
        log(`Zotero OAuth exchange error: ${err.message}`);
        return answer(502, { 'Content-Type': 'text/plain; charset=utf-8' }, `Failed to link Zotero account: ${err.message}`);
      }
    }

    const code = u.searchParams.get('code');
    const stateToken = u.searchParams.get('state');
    if (!code || !stateToken) {
      return answer(400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Missing OAuth code or state parameter.');
    }
    const adb = getAuthDb();
    const stateRow = adb?.prepare('SELECT * FROM oauth_states WHERE state = ?').get(stateToken);
    if (stateRow) adb?.prepare('DELETE FROM oauth_states WHERE state = ?').run(stateToken);
    if (!stateRow) {
      return answer(400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'OAuth session expired. Please restart the authorization flow.');
    }

    const prov = stateRow.provider;
    const svc = prov.toUpperCase();
    const uid = stateRow.user_id;

    try {
      const { clientId, clientSecret } = getOAuthClientCreds(prov, svc);
      const redirectUri = `${LOCAL_ORIGIN}/oauth/callback`;
      const gitlabHost = prov === 'gitlab' ? getConfiguredGitLabHost() : null;
      const tokenUrl = prov === 'github'
        ? 'https://github.com/login/oauth/access_token'
        : prov === 'gitlab'
          ? `${gitlabHost}/oauth/token`
          : 'https://api.mendeley.com/oauth/token';

      const tokenRes = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });

      const tokenData: any = await tokenRes.json();
      if (!tokenData.access_token) throw new Error('No access token returned by provider.');

      const val = await integrations.validateCredentials(svc, { accessToken: tokenData.access_token, baseUrl: gitlabHost });
      if (!val.ok) throw new Error(val.error);

      connectOAuthService(svc, uid, {
        username: val.username,
        providerUserId: val.providerUserId,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || null,
        baseUrl: gitlabHost,
      });
      await refreshUserVcs(uid);

      return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderOAuthSuccessPage(svc, val.username));
    } catch (err: any) {
      log(`OAuth code exchange error: ${err.message}`);
      return answer(502, { 'Content-Type': 'text/plain; charset=utf-8' }, `Failed to link account: ${err.message}`);
    }
  }

  if (p === '/oauth/callback' && c.req.method === 'POST') {
    if (!reqUserId) {
      return answer(401, { 'Content-Type': 'application/json; charset=utf-8', ...ISOLATION }, JSON.stringify({ code: ['SIGNIN_NEEDED'], message: 'You need to sign in.' }));
    }
    const MAX_FORM_BYTES = 64 * 1024;
    const form = await readBody(c, MAX_FORM_BYTES);
    if (!form) return text(c, 413, 'The form is too large.');
    const body = form.toString('utf8');
    try {
      const params = new URLSearchParams(body);
      const svc = String(params.get('service') ?? 'GITHUB').toUpperCase();
      const mode = params.get('mode') ?? 'token';
      const token = (params.get('token') ?? '').trim();
      const userId = (params.get('userId') ?? '').trim();
      const host = (params.get('host') ?? '').trim();

      if (mode === 'disconnect') {
        const prov = svc.toLowerCase();
        if (reqUserId) {
          getAuthDb()?.prepare('DELETE FROM connections WHERE user_id = ? AND provider = ?').run(reqUserId, prov);
        }
        integrationsCache.delete(reqUserId);
        syncUserConnections(reqUserId);
        persistState();
        return answer(303, { Location: `/oauth/authorize?service=${svc}`, ...ISOLATION }, );
      }

      if (mode === 'simulated' || (!token && mode !== 'token')) {
        connectOAuthService(svc, reqUserId, {
          username: profileFor(reqUserId)?.name || 'Demo User',
          providerUserId: `sim_${svc.toLowerCase()}_${Date.now()}`,
          accessToken: `sim_${genId(16)}`,
        });
        log(`  oauth connected (simulated): ${svc} for ${reqUserId}`);
        return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderOAuthSuccessPage(svc, profileFor(reqUserId)?.name || 'Demo User'));
      }

      const val = await integrations.validateCredentials(svc, { accessToken: token, userId, baseUrl: host });
      if (!val.ok) {
        log(`  oauth validation failed for ${svc}: ${val.error}`);
        return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderOAuthConsentPage(svc, reqUserId, val.error));
      }

      connectOAuthService(svc, reqUserId, {
        username: val.username,
        providerUserId: val.providerUserId,
        accessToken: token,
        refreshToken: null,
        baseUrl: svc === 'GITLAB' ? (val.baseUrl || host || getConfiguredGitLabHost()) : null,
      });

      log(`  oauth connected live: ${svc} (@${val.username}) for ${reqUserId}`);
      if (svc === 'GITHUB' || svc === 'GITLAB') await refreshUserVcs(reqUserId);
      else await refreshUserIntegrations(reqUserId, true);

      return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderOAuthSuccessPage(svc, val.username));
    } catch (err: any) {
      log(`oauth callback error: ${err.message}`);
      return answer(500, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION }, `Internal Server Error: ${err.message}`);
    }
  }


    // another method on these pages: nothing here is done with it
    return next();
  });

  return app;
}
