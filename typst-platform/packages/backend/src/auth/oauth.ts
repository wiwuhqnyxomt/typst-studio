/**
 * OAuth account linking for GitHub / GitLab / Zotero / Mendeley.
 *
 * Two modes:
 *  - configured (client id + secret present): the real provider authorize URL is
 *    used, the browser lands on github.com / gitlab.com / zotero.org, and the
 *    callback exchanges the code for a token.
 *  - unconfigured: a local consent page performs the same bookkeeping so the UI
 *    stays functional without registering OAuth apps.
 */
import crypto from 'node:crypto';
import { db, audit } from './db.js';
import { config, type OAuthProviderConfig } from './config.js';
import { newId, newToken, encryptSecret, decryptSecret } from './crypto.js';
import { publicHttpsOrigin } from '../common/security.js';

const now = (): number => Date.now();

export interface ResolvedProvider extends OAuthProviderConfig {
  name: string;
}

export function getProvider(name: string): ResolvedProvider | null {
  const provName = String(name).toLowerCase();
  const p = config.providers[provName as keyof typeof config.providers];
  if (!p) return null;
  let clientId = p.clientId;
  let clientSecret = p.clientSecret;
  let host = p.host || (provName === 'gitlab' ? 'https://gitlab.com' : undefined);
  try {
    const cidRow = db.prepare('SELECT value FROM settings WHERE key = ?').get(`${provName}_client_id`) as { value: string } | null;
    if (cidRow?.value) clientId = cidRow.value;
    const csecRow = db.prepare('SELECT value FROM settings WHERE key = ?').get(`${provName}_client_secret`) as { value: string } | null;
    if (csecRow?.value) clientSecret = csecRow.value;
    if (provName === 'gitlab') {
      const hostRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('gitlab_host') as { value: string } | null;
      if (hostRow?.value) host = hostRow.value;
    }
  } catch {}
  return { name: provName, ...p, clientId, clientSecret, host };
}

export function providerConfigured(name: string): boolean {
  const p = getProvider(name);
  return Boolean(p?.clientId && p.clientSecret);
}

export interface ConnectionSummary {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  provider: string;
  provider_user_id: string;
  username: string;
  created: number;
}

export function listAllConnections(): ConnectionSummary[] {
  try {
    return (db.prepare(`SELECT c.id, c.user_id, u.name AS user_name, (SELECT address FROM emails WHERE user_id = u.id AND primary_ = 1 LIMIT 1) AS user_email, c.provider, c.provider_user_id, c.username, c.created
                       FROM connections c
                       JOIN users u ON u.id = c.user_id
                       ORDER BY c.created DESC`).all() as unknown) as ConnectionSummary[];
  } catch {
    return [];
  }
}

export async function verifyOAuthAppCredentials(
  provider: string,
  { clientId, clientSecret, host = 'https://gitlab.com' }: { clientId: string; clientSecret: string; host?: string }
): Promise<{ ok: boolean; name?: string; verifiedAt?: number; error?: string }> {
  const p = String(provider).toLowerCase();
  const cid = String(clientId || '').trim();
  const csec = String(clientSecret || '').trim();

  if (!cid || !csec) {
    return { ok: false, error: 'Both Client ID and Client Secret are required.' };
  }

  const timeoutMs = 6000;

  try {
    if (p === 'github') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Typst-Admin-Verifier',
        },
        body: new URLSearchParams({
          client_id: cid,
          client_secret: csec,
          code: 'typst_probe_token',
        }).toString(),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const data = (await res.json().catch(() => ({}))) as any;
      if (data.error === 'bad_verification_code') {
        return { ok: true, name: 'GitHub OAuth App', verifiedAt: Date.now() };
      }
      if (res.status === 200 && data.access_token) {
        return { ok: true, name: 'GitHub OAuth App', verifiedAt: Date.now() };
      }
      if (res.status === 404 || data.error === 'Not Found') {
        return { ok: false, error: 'GitHub OAuth App not found. Please verify the Client ID.' };
      }
      if (data.error === 'incorrect_client_credentials') {
        return { ok: false, error: 'GitHub rejected credentials: Bad Client Secret or Client ID.' };
      }
      return { ok: false, error: data.error_description || data.error || `GitHub returned HTTP ${res.status}` };
    }

    if (p === 'gitlab') {
      // Only a public https origin is ever contacted: a configured host that is
      // not one (loopback, private range, metadata, plain http) falls back.
      const baseUrl = publicHttpsOrigin(host, 'https://gitlab.com');
      const body = new URLSearchParams({
        client_id: cid,
        client_secret: csec,
        grant_type: 'authorization_code',
        code: 'typst_probe_token',
        redirect_uri: callbackUrl(p),
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Typst-Admin-Verifier',
        },
        body: body.toString(),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const data = (await res.json().catch(() => ({}))) as any;
      if (res.status === 400 && data.error === 'invalid_grant') {
        return { ok: true, name: 'GitLab Application', verifiedAt: Date.now() };
      }
      if (res.status === 200) {
        return { ok: true, name: 'GitLab Application', verifiedAt: Date.now() };
      }
      if (res.status === 401 && data.error === 'invalid_client') {
        return { ok: false, error: 'GitLab rejected credentials: Unknown Client ID or invalid Client Secret.' };
      }
      return { ok: false, error: data.error_description || data.error || `GitLab returned HTTP ${res.status}` };
    }

    if (p === 'zotero') {
      const nonce = crypto.randomBytes(16).toString('hex');
      const timestamp = Math.floor(Date.now() / 1000).toString();
      
      const encode = (s: string) => encodeURIComponent(s).replace(/[!\x27()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      const params: Record<string, string> = {
        oauth_callback: callbackUrl(p),
        oauth_consumer_key: cid,
        oauth_nonce: nonce,
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: timestamp,
        oauth_version: '1.0',
      };
      const sortedParamString = Object.keys(params)
        .sort()
        .map(k => `${encode(k)}=${encode(params[k])}`)
        .join('&');
      const baseString = `POST&${encode('https://www.zotero.org/oauth/request')}&${encode(sortedParamString)}`;
      const signingKey = `${encode(csec)}&`;
      const signature = crypto.createHmac('sha1', signingKey).update(baseString).digest('base64');
      params.oauth_signature = signature;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch('https://www.zotero.org/oauth/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Typst-Admin-Verifier',
        },
        body: new URLSearchParams(params).toString(),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const text = await res.text().catch(() => '');
      if (res.status === 200 && text.includes('oauth_token=')) {
        return { ok: true, name: 'Zotero Client App', verifiedAt: Date.now() };
      }
      if (text.includes('consumer_key_unknown')) {
        return { ok: false, error: 'Zotero Client Key (ID) not found.' };
      }
      if (text.includes('signature_invalid')) {
        return { ok: false, error: 'Zotero Client Secret is invalid.' };
      }
      return { ok: false, error: `Zotero error (${res.status}): ${text.slice(0, 100)}` };
    }

    if (p === 'mendeley') {
      const auth = Buffer.from(`${cid}:${csec}`).toString('base64');
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'typst_probe_token',
        redirect_uri: callbackUrl(p),
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch('https://api.mendeley.com/oauth/token', {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          'User-Agent': 'Typst-Admin-Verifier',
        },
        body: body.toString(),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const data = (await res.json().catch(() => ({}))) as any;
      if (res.status === 200 || (res.status === 400 && data.error === 'invalid_grant')) {
        return { ok: true, name: 'Mendeley Application', verifiedAt: Date.now() };
      }
      if (res.status === 401) {
        return { ok: false, error: 'Mendeley rejected credentials: Invalid Client ID or Client Secret.' };
      }
      return { ok: false, error: data.message || `Mendeley returned HTTP ${res.status}` };
    }

    return { ok: false, error: `Unknown provider: ${provider}` };
  } catch (err: any) {
    return { ok: false, error: `Verification request failed: ${err.message}` };
  }
}

export interface ProviderStatusInfo {
  clientId: string;
  hasSecret: boolean;
  configured: boolean;
  verified: boolean;
  status: string;
  error: string | null;
  host?: string;
}

export function getOAuthConfig(): Record<string, ProviderStatusInfo> {
  const getSetting = (k: string, dflt = ''): string => {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | null;
      return row ? row.value : dflt;
    } catch {
      return dflt;
    }
  };

  const getProviderInfo = (prov: string, fallback: Partial<OAuthProviderConfig> = {}): ProviderStatusInfo => {
    const clientId = getSetting(`${prov}_client_id`, fallback.clientId || '');
    const hasSecret = Boolean(getSetting(`${prov}_client_secret`, fallback.clientSecret || ''));
    const verified = getSetting(`${prov}_verified`, '0') === '1';
    const error = getSetting(`${prov}_error`, '') || null;
    const isConfigured = Boolean(clientId && hasSecret && verified);
    let status = 'unconfigured';
    if (clientId && hasSecret) {
      status = verified ? 'active' : 'error';
    } else if (clientId) {
      status = 'error';
    }
    return {
      clientId,
      hasSecret,
      configured: isConfigured,
      verified,
      status,
      error,
      host: prov === 'gitlab' ? getSetting('gitlab_host', 'https://gitlab.com') : undefined,
    };
  };

  return {
    github: getProviderInfo('github', config.providers.github),
    gitlab: getProviderInfo('gitlab', config.providers.gitlab),
    zotero: getProviderInfo('zotero', config.providers.zotero),
    mendeley: getProviderInfo('mendeley', config.providers.mendeley),
  };
}

export async function saveOAuthConfig(cfg: Record<string, any>): Promise<Record<string, any>> {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const getExisting = (k: string): string => {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | null;
      return row ? row.value : '';
    } catch { return ''; }
  };

  const results: Record<string, any> = {};
  const providers = ['github', 'gitlab', 'zotero', 'mendeley'];

  for (const prov of providers) {
    if (!cfg[prov]) continue;
    const pCfg = cfg[prov];
    const incomingCid = pCfg.clientId !== undefined ? String(pCfg.clientId).trim() : undefined;
    const incomingSec = pCfg.clientSecret !== undefined ? String(pCfg.clientSecret).trim() : undefined;
    const host = prov === 'gitlab' ? (pCfg.host !== undefined ? String(pCfg.host).trim() : getExisting('gitlab_host') || 'https://gitlab.com') : undefined;

    if (incomingCid !== undefined) set.run(`${prov}_client_id`, incomingCid);
    if (incomingSec) set.run(`${prov}_client_secret`, incomingSec);
    if (host !== undefined && prov === 'gitlab') set.run('gitlab_host', host);

    const effectiveCid = incomingCid !== undefined ? incomingCid : getExisting(`${prov}_client_id`);
    const effectiveSec = incomingSec || getExisting(`${prov}_client_secret`);

    if (!effectiveCid) {
      set.run(`${prov}_verified`, '0');
      set.run(`${prov}_error`, '');
      results[prov] = { status: 'unconfigured' };
      continue;
    }

    if (!effectiveSec) {
      const err = 'Client Secret is required to verify OAuth application.';
      set.run(`${prov}_verified`, '0');
      set.run(`${prov}_error`, err);
      results[prov] = { ok: false, status: 'error', error: err };
      continue;
    }

    const ver = await verifyOAuthAppCredentials(prov, {
      clientId: effectiveCid,
      clientSecret: effectiveSec,
      host,
    });

    if (ver.ok) {
      set.run(`${prov}_verified`, '1');
      set.run(`${prov}_error`, '');
      results[prov] = { ok: true, status: 'active', message: ver.name };
    } else {
      set.run(`${prov}_verified`, '0');
      set.run(`${prov}_error`, ver.error);
      results[prov] = { ok: false, status: 'error', error: ver.error };
    }
  }

  return results;
}

export interface ConnectionView {
  id: string;
  provider: string;
  username: string;
  provider_user_id: string;
  created: number;
}

export function listConnections(userId: string): ConnectionView[] {
  return (db.prepare('SELECT id, provider, provider_user_id, username, created FROM connections WHERE user_id = ? ORDER BY provider')
    .all(userId) as Record<string, any>[])
    .map((c) => ({
      id: String(c.id),
      provider: String(c.provider),
      username: String(c.username),
      provider_user_id: String(c.provider_user_id),
      created: Number(c.created),
    }));
}

export function getConnection(userId: string, provider: string): Record<string, any> | null {
  const row = (db.prepare('SELECT * FROM connections WHERE user_id = ? AND provider = ?').get(userId, String(provider).toLowerCase()) as Record<string, any> | undefined) ?? null;
  if (!row) return null;
  return {
    ...row,
    access_token: decryptSecret(row.access_token),
    refresh_token: decryptSecret(row.refresh_token),
  };
}

export function saveConnection(
  userId: string,
  provider: string,
  { providerUserId, username, accessToken, refreshToken }: {
    providerUserId?: string | null;
    username?: string | null;
    accessToken?: string | null;
    refreshToken?: string | null;
  },
  ip: string | null
): Record<string, any> | null {
  const existing = getConnection(userId, provider);
  const encAccess = encryptSecret(accessToken);
  const encRefresh = encryptSecret(refreshToken);
  if (existing) {
    db.prepare('UPDATE connections SET provider_user_id = ?, username = ?, access_token = ?, refresh_token = ? WHERE id = ?')
      .run(providerUserId ?? null, username ?? null, encAccess ?? null, encRefresh ?? null, existing.id);
  } else {
    db.prepare(`INSERT INTO connections (id,user_id,provider,provider_user_id,username,access_token,refresh_token,created)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(newId('c'), userId, String(provider).toLowerCase(), providerUserId ?? null, username ?? null, encAccess ?? null, encRefresh ?? null, now());
  }
  audit(userId, 'oauth.connected', { provider, username }, ip);
  return getConnection(userId, provider);
}

export function removeConnection(userId: string, provider: string, ip: string | null): boolean {
  const existing = getConnection(userId, provider);
  if (!existing) return false;
  db.prepare('DELETE FROM connections WHERE id = ?').run(existing.id);
  audit(userId, 'oauth.disconnected', { provider }, ip);
  return true;
}

// ---- OAuth state (CSRF for the redirect flow) ----

export function createState(userId: string | null | undefined, provider: string, redirect: string | null | undefined): string {
  const state = newToken(24);
  db.prepare('INSERT INTO oauth_states (state,user_id,provider,redirect,created) VALUES (?,?,?,?,?)')
    .run(state, userId ?? null, provider, redirect ?? null, now());
  return state;
}

export function consumeState(state: string, provider: string): Record<string, any> | null {
  const row = db.prepare('SELECT * FROM oauth_states WHERE state = ? AND provider = ?').get(state, provider) as Record<string, any> | null;
  if (!row) return null;
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  // 10 minute validity
  if (now() - Number(row.created) > 10 * 60 * 1000) return null;
  return row;
}

// ---- redirect URLs ----

export function callbackUrl(provider: string): string {
  return `${config.publicUrl}/api/oauth/${provider}/callback`;
}

export function authorizeRedirect(provider: string, state: string): string | null {
  const p = getProvider(provider);
  if (!p) return null;
  const params = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: callbackUrl(provider),
    scope: p.scope,
    state,
    response_type: 'code',
  });
  return `${p.authorizeUrl}?${params.toString()}`;
}

/** Exchange an authorization code for an access token (real providers). */
export async function exchangeCode(provider: string, code: string): Promise<{ accessToken: string; refreshToken: string | null }> {
  const p = getProvider(provider);
  if (!p) throw new Error('unknown provider');
  const body = new URLSearchParams({
    client_id: p.clientId,
    client_secret: p.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: callbackUrl(provider),
  });
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  if (!res.ok) throw new Error(`token exchange failed (${res.status})`);
  const json = (await res.json()) as any;
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? null };
}

/** Fetch the provider's user profile to get a stable id + username. */
export async function fetchProfile(provider: string, accessToken: string): Promise<{ providerUserId: string; username: string | null }> {
  const p = getProvider(provider);
  if (!p) throw new Error('unknown provider');
  const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': 'typst-local-auth' };
  if (provider === 'github') headers.Authorization = `token ${accessToken}`;
  const res = await fetch(p.userUrl, { headers });
  if (!res.ok) throw new Error(`profile fetch failed (${res.status})`);
  const u = (await res.json()) as any;
  return {
    providerUserId: String(u.id ?? u.userID ?? u.key ?? ''),
    username: u.login ?? u.username ?? u.display_name ?? u.name ?? null,
  };
}

/** Local stand-in used when the provider has no client credentials. */
export function localConsentUser(provider: string): { providerUserId: string; username: string } {
  return { providerUserId: `local-${provider}`, username: 'jack' };
}
