import { config } from '../config.js';
import {
  getProvider,
  listConnections,
  getConnection,
  saveConnection,
  removeConnection,
  createState,
  consumeState,
  authorizeRedirect,
  exchangeCode,
  fetchProfile,
  localConsentUser,
  providerConfigured,
} from '../oauth.js';
import {
  readForm,
  sendJson,
  sendHtml,
  redirect,
  bad,
  clientIp,
} from '../http.js';
import { requireUser } from '../middleware.js';
import { consentPage } from './helpers.js';
import { escHtml } from '../../common/html.js';
import type { Route } from './types.js';

export const oauthRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/api/oauth/:provider/authorize',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const provider = String(c.req.param('provider')).toLowerCase();
      const p = getProvider(provider);
      if (!p) throw bad(404, 'PROVIDER_UNKNOWN', 'Unknown provider.');
      const state = createState(user.id, provider, null);
      if (providerConfigured(provider)) {
        return redirect(c, authorizeRedirect(provider, state));
      }
      return sendHtml(c, 200, consentPage(provider, state, p.label));
    },
  },

  {
    method: 'GET',
    pattern: '/api/oauth/:provider/callback',
    handler: async (c) => {
      const url = new URL(c.req.url);
      const provider = String(c.req.param('provider')).toLowerCase();
      const p = getProvider(provider);
      if (!p) throw bad(404, 'PROVIDER_UNKNOWN', 'Unknown provider.');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const row = consumeState(state, provider);
      if (!row) return sendHtml(c, 400, '<p>This authorisation request expired. Please try again.</p>');
      try {
        const { accessToken, refreshToken } = await exchangeCode(provider, code);
        const profile = await fetchProfile(provider, accessToken);
        saveConnection(
          row.user_id,
          provider,
          {
            providerUserId: profile.providerUserId,
            username: profile.username,
            accessToken,
            refreshToken,
          },
          clientIp(c)
        );
        return sendHtml(c, 200, `<p>Connected your ${p.label} account. You can close this tab.</p>`);
      } catch (e: any) {
        return sendHtml(c, 502, `<p>Could not complete the ${escHtml(p.label)} connection: ${escHtml(e?.message || 'Unknown error')}</p>`);
      }
    },
  },

  {
    method: 'POST',
    pattern: '/api/oauth/:provider/consent',
    handler: async (c) => {
      const provider = String(c.req.param('provider')).toLowerCase();
      const p = getProvider(provider);
      if (!p) throw bad(404, 'PROVIDER_UNKNOWN', 'Unknown provider.');
      const form = await readForm(c);
      const state = form.get('state');
      const row = consumeState(state, provider);
      if (!row) return sendHtml(c, 400, consentPage(provider, '', p.label, 'This request expired. Start again.'));
      const profile = localConsentUser(provider);
      saveConnection(row.user_id, provider, profile as any, clientIp(c));
      return sendHtml(c, 200, `<p>Connected your ${p.label} account. You can close this tab.</p>`);
    },
  },

  {
    method: 'POST',
    pattern: '/api/oauth/:provider/disconnect',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const provider = String(c.req.param('provider')).toLowerCase();
      if (!getProvider(provider)) throw bad(404, 'PROVIDER_UNKNOWN', 'Unknown provider.');
      const ok = removeConnection(user.id, provider, clientIp(c));
      if (!ok) throw bad(404, 'NOT_CONNECTED', 'That account is not connected.');
      return sendJson(c, 200, { ok: true, connections: listConnections(user.id) });
    },
  },

  {
    method: 'GET',
    pattern: '/api/connections',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      return sendJson(c, 200, {
        connections: listConnections(user.id).map((c: any) => ({
          ...c,
          configured: providerConfigured(c.provider),
        })),
        providers: Object.entries(config.providers).map(([name, p]: [string, any]) => ({
          name,
          label: p.label,
          configured: providerConfigured(name),
          connected: Boolean(getConnection(user.id, name)),
        })),
      });
    },
  },
];
