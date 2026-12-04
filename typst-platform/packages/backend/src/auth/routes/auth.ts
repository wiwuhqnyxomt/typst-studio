import { config } from '../config.js';
import { audit } from '../db.js';
import { editorUserView, findByEmail, normalizeEmail, setPassword, issueVerificationToken, consumeVerificationToken } from '../users.js';
import { deleteOtherSessions } from '../sessions.js';
import { readJson, sendJson, bad, clientIp, passwordProblem } from '../http.js';
import { sendMail } from '../smtp.js';
import type { Route } from './types.js';

export const authRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/api/editor/user',
    handler: async (c) => {
      if (!c.get('user')) return sendJson(c, 200, { user: null });
      return sendJson(c, 200, { user: editorUserView(c.get('user')) });
    },
  },

  {
    method: 'POST',
    pattern: '/api/password/forgot',
    handler: async (c) => {
      const { email } = await readJson(c);
      const user = findByEmail(normalizeEmail(email));
      if (user) {
        const token = issueVerificationToken(user.id, 'password_reset', { ttlMs: 60 * 60 * 1000 });
        const resetUrl = `${config.publicUrl}/reset?token=${token}`;
        const uEmail = (user as any).email?.address ?? email;
        const msg = `We received a request to reset the password for your Typst account (${uEmail}). Click the button below to choose a new password. This link is single-use and valid for 1 hour:`;
        await sendMail(uEmail, 'Reset your Typst password', `${msg}\n\n${resetUrl}`, {
          link: resetUrl,
          buttonText: 'Reset Password',
          buttonUrl: resetUrl,
          message: msg,
          recipient: uEmail,
        });
        audit(user.id, 'password.reset_requested', null, clientIp(c));
        return sendJson(c, 200, { ok: true, reset_token: config.exposeTokens ? token : undefined });
      }
      return sendJson(c, 200, { ok: true });
    },
  },

  {
    method: 'POST',
    pattern: '/api/password/reset',
    handler: async (c) => {
      const { token, password } = await readJson(c);
      const row = consumeVerificationToken(token, 'password_reset');
      if (!row) throw bad(400, 'TOKEN_INVALID', 'This reset link is invalid or expired.');
      const problem = passwordProblem(password);
      if (problem) throw bad(400, 'WEAK_PASSWORD', problem);
      await setPassword(row.user_id, password, clientIp(c));
      deleteOtherSessions(row.user_id, null);
      return sendJson(c, 200, { ok: true });
    },
  },
];
