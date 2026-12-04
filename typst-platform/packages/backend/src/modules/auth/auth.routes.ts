import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { AppEnv } from '../../types/context.js';
import { loginSchema, signupSchema, changePasswordSchema } from './auth.schema.js';
import { UnauthorizedError, BadRequestError, ConflictError } from '../../common/errors.js';
import { verifyPasswordAsync } from '../../auth/crypto.js';
import {
  authenticateAsync,
  createUser,
  publicUser,
  editorUserView,
  mfaStatus,
  checkSecondFactor,
  setPassword,
  normalizeEmail,
} from '../../auth/users.js';
import {
  createSession,
  editorSessionCookies,
  clearCookie,
  deleteSessionByToken,
} from '../../auth/sessions.js';
import { assertNotLocked, recordAttempt } from '../../auth/middleware.js';
import { setupStatus } from '../../auth/setup.js';
import { audit } from '../../auth/db.js';
import { clientIp, userAgent, passwordProblem, currentSessionToken } from '../../auth/http.js';

export const authRoutes = new Hono<AppEnv>()
  /**
   * User sign-in with email & password (and optional 2FA code)
   */
  .post('/signin', zValidator('json', loginSchema), async (c) => {
    const { email, password, code } = c.req.valid('json');
    const ip = clientIp(c);

    assertNotLocked(email);
    const user = await authenticateAsync(email, password);
    if (!user) {
      recordAttempt(email, ip, false);
      audit(null, 'signin.failed', { email: normalizeEmail(email) }, ip);
      throw new UnauthorizedError('Incorrect email or password.');
    }

    if (user.mfa_enabled) {
      if (!code) {
        return c.json({ mfa_required: true, user: null, token: null });
      }
      if (!checkSecondFactor(user, code, ip)) {
        recordAttempt(email, ip, false);
        throw new UnauthorizedError('That verification code is not valid.');
      }
    }

    recordAttempt(email, ip, true);
    const sess = createSession(user.id, { ip, userAgent: userAgent(c) });
    const cookies = editorSessionCookies(user.id, sess.token, c, sess.expires);
    for (const cookie of cookies) {
      c.header('Set-Cookie', cookie, { append: true });
    }

    return c.json({
      mfa_required: false,
      user: publicUser(user),
      editor_user: editorUserView(user),
      token: sess.token,
    });
  })

  /**
   * User registration
   */
  .post('/signup', zValidator('json', signupSchema), async (c) => {
    if (setupStatus().needsSetup) {
      throw new ConflictError('This instance has no accounts yet. Complete initial setup first.');
    }
    const { email, password, name } = c.req.valid('json');
    const ip = clientIp(c);

    const problem = passwordProblem(password);
    if (problem) throw new BadRequestError(problem);

    const user = await createUser({ email, password, name }, ip);
    const sess = createSession(user.id, { ip, userAgent: userAgent(c) });
    const cookies = editorSessionCookies(user.id, sess.token, c, sess.expires);
    for (const cookie of cookies) {
      c.header('Set-Cookie', cookie, { append: true });
    }

    return c.json({
      user: publicUser(user),
      editor_user: editorUserView(user),
      token: sess.token,
    }, 201);
  })

  /**
   * End current session
   */
  .post('/signout', async (c) => {
    const token = currentSessionToken(c);
    if (token) deleteSessionByToken(token);
    const user = c.get('user');
    if (user) audit(user.id, 'signout', null, clientIp(c));
    const cookies = clearCookie(c);
    if (Array.isArray(cookies)) {
      for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true });
    } else if (cookies) {
      c.header('Set-Cookie', String(cookies));
    }
    return c.json({ ok: true });
  })

  /**
   * Session verification & active account status
   */
  .get('/session', async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ user: null, editor_user: null, mfa: null });
    return c.json({
      user: publicUser(user as any),
      editor_user: editorUserView(user as any),
      mfa: mfaStatus(user as any),
    });
  })

  /**
   * Current user profile
   */
  .get('/me', async (c) => {
    const user = c.get('user');
    if (!user) throw new UnauthorizedError('Authentication required');
    return c.json({ user: publicUser(user as any) });
  })

  /**
   * Change current account password
   */
  .post('/password/change', zValidator('json', changePasswordSchema), async (c) => {
    const user = c.get('user');
    if (!user) throw new UnauthorizedError('Authentication required');
    const { currentPassword, newPassword } = c.req.valid('json');

    // `user` is the raw account row at runtime (users have no email column), so check
    // the current password against that row's own hash.
    const account = user as any;
    if (!(await verifyPasswordAsync(currentPassword, account.password_hash, account.password_salt))) {
      throw new UnauthorizedError('Current password is incorrect.');
    }

    const problem = passwordProblem(newPassword);
    if (problem) throw new BadRequestError(problem);

    await setPassword(user.id, newPassword);
    audit(user.id, 'password.change', null, clientIp(c));
    return c.json({ ok: true });
  });
