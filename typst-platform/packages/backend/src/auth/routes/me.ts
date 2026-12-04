import { db } from '../db.js';
import { config } from '../config.js';
import { otpauthUrl, verifyPasswordAsync } from '../crypto.js';
import {
  publicUser,
  findById,
  addEmail,
  verifyEmail,
  setPrimaryEmail,
  removeEmail,
  issueVerificationToken,
  consumeVerificationToken,
  startMfa,
  confirmMfa,
  disableMfa,
} from '../users.js';
import {
  listSessions,
  deleteSession,
  deleteAllSessions,
  createAccessToken,
  listAccessTokens,
  deleteAccessToken,
  clearCookie,
} from '../sessions.js';
import {
  readJson,
  sendJson,
  sendHtml,
  bad,
  clientIp,
} from '../http.js';
import { sendMail } from '../smtp.js';
import { requireUser } from '../middleware.js';
import {
  renderEmailVerificationPage,
  syncEmailChangeToEditorState,
} from './helpers.js';
import type { Route } from './types.js';

export const meRoutes: Route[] = [
  // ---------- emails ----------
  {
    method: 'GET',
    pattern: '/api/me/emails',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      return sendJson(c, 200, { emails: publicUser(user).emails });
    },
  },

  {
    method: 'POST',
    pattern: '/api/me/emails',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const { address } = await readJson(c);
      const email = addEmail(user.id, address, clientIp(c));
      syncEmailChangeToEditorState('add', {
        id: email.id,
        address: email.address,
        verified: false,
        primary: email.primary,
      });
      const token = issueVerificationToken(user.id, 'email_verify', { email: email.address });
      sendMail(
        email.address,
        'Confirm your Typst email',
        `Confirm your email address to open your Typst account:\n${config.publicUrl}/api/emails/verify?token=${token}`,
        {
          link: `${config.publicUrl}/api/emails/verify?token=${token}`,
          buttonText: 'Confirm your email',
          message: 'Confirm your email address to open your Typst account.',
          recipient: email.address,
        }
      );
      return sendJson(c, 201, { email, verification_token: config.exposeTokens ? token : undefined });
    },
  },

  {
    method: 'POST',
    pattern: '/api/emails/verify',
    handler: async (c) => {
      const { token } = await readJson(c);
      const row = consumeVerificationToken(token, 'email_verify');
      if (!row) throw bad(400, 'TOKEN_INVALID', 'This confirmation link is invalid or expired.');
      const email = row.email
        ? (db.prepare('SELECT * FROM emails WHERE user_id = ? AND address = ? COLLATE NOCASE').get(row.user_id, row.email) as any)
        : (db.prepare('SELECT * FROM emails WHERE user_id = ? ORDER BY primary_ DESC LIMIT 1').get(row.user_id) as any);
      if (!email) throw bad(404, 'EMAIL_NOT_FOUND', 'Email not found.');
      verifyEmail(row.user_id, email.id, clientIp(c));
      syncEmailChangeToEditorState('verify', { id: email.id, address: email.address });
      return sendJson(c, 200, { ok: true });
    },
  },

  {
    method: 'GET',
    pattern: '/api/emails/verify',
    handler: async (c) => {
      const url = new URL(c.req.url);
      const u = url || new URL(c.req.url);
      const token = u.searchParams.get('token') ?? '';
      const row = consumeVerificationToken(token, 'email_verify');
      if (!row) return sendHtml(c, 400, renderEmailVerificationPage({ verified: false }));
      const email = row.email
        ? (db.prepare('SELECT * FROM emails WHERE user_id = ? AND address = ? COLLATE NOCASE').get(row.user_id, row.email) as any)
        : (db.prepare('SELECT * FROM emails WHERE user_id = ? ORDER BY primary_ DESC LIMIT 1').get(row.user_id) as any);
      if (email) {
        verifyEmail(row.user_id, email.id, clientIp(c));
        syncEmailChangeToEditorState('verify', { id: email.id, address: email.address });
      }
      return sendHtml(c, 200, renderEmailVerificationPage({ verified: true, address: email?.address ?? '' }));
    },
  },

  {
    method: 'POST',
    pattern: '/api/me/emails/:id/primary',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      setPrimaryEmail(user.id, c.req.param('id'), clientIp(c));
      const em = db.prepare('SELECT address FROM emails WHERE id = ?').get(c.req.param('id')) as any;
      if (em) syncEmailChangeToEditorState('primary', { id: c.req.param('id'), address: em.address });
      return sendJson(c, 200, { emails: publicUser(findById(user.id)).emails });
    },
  },

  {
    method: 'DELETE',
    pattern: '/api/me/emails/:id',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const em = db.prepare('SELECT address FROM emails WHERE id = ?').get(c.req.param('id')) as any;
      removeEmail(user.id, c.req.param('id'), clientIp(c));
      if (em) syncEmailChangeToEditorState('delete', { id: c.req.param('id'), address: em.address });
      return sendJson(c, 200, { emails: publicUser(findById(user.id)).emails });
    },
  },

  // ---------- sessions ----------
  {
    method: 'GET',
    pattern: '/api/me/sessions',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      return sendJson(c, 200, {
        sessions: listSessions(user.id).map((s: any) => ({
          id: s.id,
          created: s.created,
          last_seen: s.last_seen,
          expires: s.expires,
          user_agent: s.user_agent,
          ip: s.ip,
          current: s.id === c.get('session')?.id,
        })),
      });
    },
  },

  {
    method: 'DELETE',
    pattern: '/api/me/sessions/:id',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const ok = deleteSession(user.id, c.req.param('id'), clientIp(c));
      if (!ok) throw bad(404, 'SESSION_NOT_FOUND', 'Session not found.');
      return sendJson(c, 200, { ok: true });
    },
  },

  {
    method: 'DELETE',
    pattern: '/api/me/sessions',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const count = deleteAllSessions(user.id, clientIp(c));
      return sendJson(c, 200, { ok: true, revoked: count }, { 'Set-Cookie': clearCookie(c) });
    },
  },

  // ---------- personal access tokens ----------
  {
    method: 'GET',
    pattern: '/api/me/tokens',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      return sendJson(c, 200, { tokens: listAccessTokens(user.id) });
    },
  },

  {
    method: 'POST',
    pattern: '/api/me/tokens',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const { name } = await readJson(c);
      const created = createAccessToken(user.id, name ?? 'token', clientIp(c));
      return sendJson(c, 201, created);
    },
  },

  {
    method: 'DELETE',
    pattern: '/api/me/tokens/:id',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const ok = deleteAccessToken(user.id, c.req.param('id'), clientIp(c));
      if (!ok) throw bad(404, 'TOKEN_NOT_FOUND', 'Token not found.');
      return sendJson(c, 200, { ok: true });
    },
  },

  // ---------- MFA ----------
  {
    method: 'POST',
    pattern: '/api/me/mfa/start',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const secret = startMfa(user.id);
      return sendJson(c, 200, {
        secret,
        otpauth: otpauthUrl(secret, user.email?.address ?? user.name),
      });
    },
  },

  {
    method: 'POST',
    pattern: '/api/me/mfa/confirm',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const { code } = await readJson(c);
      const backup = confirmMfa(user.id, code, clientIp(c));
      return sendJson(c, 200, { ok: true, backup_codes: backup });
    },
  },

  {
    method: 'POST',
    pattern: '/api/me/mfa/disable',
    handler: async (c) => {
      const user = requireUser(c.get('auth'));
      const { password } = await readJson(c);
      if (!(await verifyPasswordAsync(password ?? '', user.password_hash, user.password_salt))) {
        throw bad(403, 'WRONG_PASSWORD', 'The password is incorrect.');
      }
      disableMfa(user.id, clientIp(c));
      return sendJson(c, 200, { ok: true });
    },
  },
];

