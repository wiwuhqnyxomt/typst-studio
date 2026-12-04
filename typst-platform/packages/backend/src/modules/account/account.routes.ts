import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../common/errors.js';
import { db } from '../../auth/db.js';
import { publicUser, updateProfile, setPassword, getUserQuotas, mfaStatus } from '../../auth/users.js';
import { listConnections } from '../../auth/oauth.js';
import { deleteOtherSessions, clearCookie } from '../../auth/sessions.js';
import { verifyPasswordAsync } from '../../auth/crypto.js';
import { purgeAllUserData } from '../../auth/routes/helpers.js';
import { accountUsageOf } from '../../editor/engine.js';

export const accountRoutes = new Hono<AppEnv>()
  .get('/user/quotas', requireAuth, async (c) => {
    const user = c.get('user');
    const userRow = user?.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) : null;
    const quotas = getUserQuotas(userRow || user);
    // what the account holds, as the quota service measures it for the limits themselves
    const usage = user?.id ? accountUsageOf(user.id) : { storageUsed: 0, activeProjects: 0 };
    return c.json({
      quotas,
      storageUsed: usage.storageUsed,
      activeProjects: usage.activeProjects,
      isAdmin: Boolean(user?.is_admin),
    });
  })
  .get('/me', requireAuth, async (c) => {
    const user = c.get('user');
    const userRow = user?.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) : null;
    return c.json({
      user: publicUser(userRow || user),
      connections: listConnections(user?.id),
      mfa: mfaStatus(userRow || user),
    });
  })
  .patch('/me', requireAuth, async (c) => {
    const user = c.get('user');
    const body = await c.req.json<{ name?: string; avatar?: string }>();
    const clientIp = c.req.header('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
    const updated = updateProfile(user?.id, { name: body.name, avatar: body.avatar }, clientIp);
    return c.json({ user: publicUser(updated) });
  })
  .post('/me/password', requireAuth, async (c) => {
    const user = c.get('user');
    const userRow = (user?.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) : null) as Record<string, any> | null;
    const body = await c.req.json<{ current?: string; password?: string }>();
    if (!(await verifyPasswordAsync(body.current ?? '', userRow?.password_hash as string, userRow?.password_salt as string))) {
      throw new AppError(403, 'WRONG_PASSWORD', 'The current password is incorrect.');
    }
    const clientIp = c.req.header('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
    await setPassword(user?.id, body.password, clientIp);
    const session = c.get('session');
    if (session) {
      deleteOtherSessions(user?.id, session.id);
    }
    return c.json({ ok: true });
  })
  .delete('/me', requireAuth, async (c) => {
    const user = c.get('user');
    if (user?.is_admin) {
      throw new AppError(
        400,
        'ADMIN_PROTECTED',
        'Administrator accounts cannot be deleted directly. Change the role in the Admin Console first.'
      );
    }
    const userRow = (user?.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) : null) as Record<string, any> | null;
    const body = await c.req.json<{ password?: string }>();
    if (!(await verifyPasswordAsync(body.password ?? '', userRow?.password_hash as string, userRow?.password_salt as string))) {
      throw new AppError(403, 'WRONG_PASSWORD', 'The password is incorrect.');
    }
    const clientIp = c.req.header('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
    purgeAllUserData(user?.id, clientIp);
    const cookies = clearCookie(c);
    if (Array.isArray(cookies)) {
      for (const cookie of cookies) {
        c.header('Set-Cookie', cookie, { append: true });
      }
    }
    return c.json({ ok: true });
  });
