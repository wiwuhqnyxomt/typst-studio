import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { requireAdmin } from '../../middleware/auth.js';
import { NotFoundError, BadRequestError, ConflictError } from '../../common/errors.js';
import { db, audit } from '../../auth/db.js';
import { config } from '../../auth/config.js';
import { newId } from '../../auth/crypto.js';
import { ownerWith } from '../../editor/project-shape.js';
import {
  findById,
  publicUser,
  createUser,
  setPassword,
  getUserQuotas,
  getTeamQuotas,
  getAllTiers,
  createTier,
  deleteTier,
  validEmail,
  emailTaken,
  normalizeEmail,
  emailAddressOf,
  issueVerificationToken,
} from '../../auth/users.js';
import {
  listSessions,
  pruneSessions,
  enforceSessionLimit,
} from '../../auth/sessions.js';
import {
  getOAuthConfig,
  saveOAuthConfig,
  listAllConnections,
} from '../../auth/oauth.js';
import {
  getAdminInvitations,
  purgeAllUserData,
  syncEmailChangeToEditorState,
  syncTeamsToEditorState,
  DATA_DIR,
} from '../../auth/routes/helpers.js';
import { passwordProblem } from '../../auth/http.js';
import { sendMail, getMailConfig, saveMailConfig } from '../../auth/smtp.js';
import {
  eraseProjects,
  getEditorState,
  markProject,
  markProjectGone,
  persistEditorState,
  projectById,
  projectIndex,
  projectStats,
} from '../../editor/engine.js';
import {
  findBaseScanPath,
  invalidateFontScan,
  listAdminFonts,
  scanFontFile,
} from '../../editor/services/font-scan.js';
import { resolveSafePath } from '../../common/security.js';
import { readPackageIndex, tarballOfRelease, thumbsOfRelease, writePackageIndex } from '../../packages/private-packages.js';

const now = () => Date.now();
const getClientIp = (c: any) =>
  c.req.header('x-forwarded-for')?.split(',')[0].trim() ||
  c.req.header('x-real-ip') ||
  '127.0.0.1';

// Published packages live in the file index the compiler and dashboard read
// (not in the legacy `packages` SQL table), so admin reads and writes the same one — through
// the accessors that keep it in memory, so a removal here is what every reader sees next.
const PACKAGE_INDEX = path.join(DATA_DIR, 'packages', 'index.json');
const loadPackageIndex = (): any[] => readPackageIndex(PACKAGE_INDEX);
// a name is the owner's to give, so a release is named by both: two owners may each hold an `astro-blog`
const releaseOwner = (pkg: any): string | null => (pkg._projectId ? projectById(pkg._projectId)?.owner?.id : undefined) ?? pkg._ownerId ?? null;
const packageId = (pkg: any) => `${pkg.name}:${pkg.version}@${releaseOwner(pkg) ?? '-'}`;
const publishedPackages = () => {
  return loadPackageIndex().map((pkg) => {
    const owner = pkg._projectId ? projectById(pkg._projectId)?.owner : undefined;
    return {
      id: packageId(pkg),
      owner_id: owner?.id ?? null,
      owner_name: owner?.name ?? null,
      name: pkg.name,
      version: pkg.version,
      entrypoint: pkg.entrypoint ?? 'lib.typ',
      created: Math.round(Number(pkg.updatedAt ?? 0) * 1000),
    };
  });
};

export const adminRoutes = new Hono<AppEnv>()
  .use('*', requireAdmin)

  /**
   * System overview, stats and health indicators
   */
  .get('/overview', async (c) => {
    const one = (sql: string, ...args: any[]) =>
      Number((db.prepare(sql).get(...args) as any)?.n ?? 0);
    const adminInvites = getAdminInvitations();
    const pendingInvites = adminInvites.filter((x: any) => x.status === 'pending').length;

    return c.json({
      sessionPolicy: {
        ttlDays: config.sessionTtlDays,
        idleDays: config.sessionIdleDays,
        maxPerUser: config.maxSessionsPerUser,
      },
      totals: {
        users: one('SELECT COUNT(*) AS n FROM users'),
        admins: one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1'),
        disabled: one('SELECT COUNT(*) AS n FROM users WHERE disabled = 1'),
        mfa: one('SELECT COUNT(*) AS n FROM users WHERE mfa_enabled = 1'),
        unverified_emails: one('SELECT COUNT(*) AS n FROM emails WHERE verified = 0'),
        sessions: one(
          'SELECT COUNT(*) AS n FROM sessions WHERE expires > ? AND (? <= 0 OR last_seen > ?)',
          now(),
          config.sessionIdleDays,
          now() - config.sessionIdleDays * 86400_000,
        ),
        sessions_stale: one(
          'SELECT COUNT(*) AS n FROM sessions WHERE expires <= ? OR (? > 0 AND last_seen <= ?)',
          now(),
          config.sessionIdleDays,
          now() - config.sessionIdleDays * 86400_000,
        ),
        tokens: one('SELECT COUNT(*) AS n FROM tokens'),
        connections: one('SELECT COUNT(*) AS n FROM connections'),
        packages: loadPackageIndex().length,
        invitations: pendingInvites,
        invitations_pending: pendingInvites,
        invitations_total: adminInvites.length,
        mail_sent: one("SELECT COUNT(*) AS n FROM mail_log WHERE status = 'sent'"),
        mail_failed: one("SELECT COUNT(*) AS n FROM mail_log WHERE status = 'failed'"),
      },
      recent_audit: db
        .prepare('SELECT id, user_id, action, detail, ip, created FROM audit_log ORDER BY id DESC LIMIT 25')
        .all()
        .map((r: any) => ({ ...r, detail: r.detail ? JSON.parse(r.detail as string) : null })),
    });
  })

  /**
   * List all system users with search, quotas, and session counts
   */
  .get('/users', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit')) || 50));
    const offset = Math.max(0, Number(c.req.query('offset')) || 0);
    const like = `%${q}%`;
    const total = q
      ? Number((db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE LOWER(u.name) LIKE ? OR EXISTS (SELECT 1 FROM emails e WHERE e.user_id = u.id AND LOWER(e.address) LIKE ?)`).get(like, like) as any)?.n ?? 0)
      : Number((db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as any)?.n ?? 0);
    const rows = (q
      ? db.prepare(`
          SELECT u.*, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > ?) AS session_count
          FROM users u
          WHERE LOWER(u.name) LIKE ? OR EXISTS (SELECT 1 FROM emails e WHERE e.user_id = u.id AND LOWER(e.address) LIKE ?)
          ORDER BY u.created DESC LIMIT ? OFFSET ?`).all(now(), like, like, limit, offset)
      : db.prepare(`
          SELECT u.*, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > ?) AS session_count
          FROM users u ORDER BY u.created DESC LIMIT ? OFFSET ?`).all(now(), limit, offset)) as any[];

    const emailsByUser = new Map<string, Array<{ id: string; address: string; verified: boolean; primary: boolean }>>();
    if (rows.length > 0) {
      const placeholders = rows.map(() => '?').join(',');
      for (const e of db.prepare(`SELECT id, user_id, address, verified, primary_ FROM emails WHERE user_id IN (${placeholders}) ORDER BY primary_ DESC, created ASC`).all(...rows.map((r) => r.id)) as any[]) {
        const list = emailsByUser.get(e.user_id) ?? [];
        list.push({ id: e.id, address: e.address, verified: Boolean(e.verified), primary: Boolean(e.primary_) });
        emailsByUser.set(e.user_id, list);
      }
    }

    const owned = new Map<string, number>();
    for (const pkg of publishedPackages()) if (pkg.owner_id) owned.set(pkg.owner_id, (owned.get(pkg.owner_id) ?? 0) + 1);

    const users = rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      avatar: r.avatar ?? null,
      is_admin: Boolean(r.is_admin),
      disabled: Boolean(r.disabled),
      mfa: Boolean(r.mfa_enabled),
      created: r.created,
      modified: r.modified,
      tier_id: r.tier_id || 'standard',
      custom_storage_mb: r.custom_storage_mb ?? null,
      custom_max_file_mb: r.custom_max_file_mb ?? null,
      custom_max_projects: r.custom_max_projects ?? null,
      custom_max_editors: r.custom_max_editors ?? null,
      custom_rate_limit: r.custom_rate_limit ?? null,
      quotas: getUserQuotas(r),
      sessions: Number(r.session_count ?? 0),
      packages: owned.get(r.id) ?? 0,
      emails: emailsByUser.get(r.id) ?? [],
    }));

    return c.json({ users, total, limit, offset, hasMore: offset + users.length < total });
  })

  /**
   * Create a new user
   */
  .post('/users', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    const { name, email, password, is_admin } = body;
    const problem = passwordProblem(password);
    if (problem) throw new BadRequestError(problem);
    if (!validEmail(email)) throw new BadRequestError('Invalid email address.');
    if (emailTaken(email)) throw new ConflictError('That email address is already registered.');

    const user = await createUser({ email, password, name }, getClientIp(c));
    if (is_admin) {
      db.prepare('UPDATE users SET is_admin = 1, modified = ? WHERE id = ?').run(now(), user.id);
    }
    audit(admin.id, 'admin.user_created', { userId: user.id, email: normalizeEmail(email), is_admin: Boolean(is_admin) }, getClientIp(c));
    return c.json({ user: publicUser(findById(user.id)) }, 201);
  })

  /**
   * Update user details
   */
  .patch('/users/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const body = await c.req.json<any>();
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    if (target.id === admin.id && (body.is_admin === false || body.disabled === true)) {
      throw new BadRequestError('You cannot remove your own administrator access or disable yourself.');
    }
    if (target.is_admin && (body.is_admin === false || body.disabled === true)) {
      const activeAdmins = Number((db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1 AND disabled = 0').get() as any)?.c ?? 0);
      if (activeAdmins <= 1) {
        throw new BadRequestError('Cannot demote or disable the last active administrator. The instance must have at least one active administrator.');
      }
    }
    if (body.is_admin !== undefined) {
      db.prepare('UPDATE users SET is_admin = ?, modified = ? WHERE id = ?').run(body.is_admin ? 1 : 0, now(), target.id);
    }
    if (body.disabled !== undefined) {
      db.prepare('UPDATE users SET disabled = ?, modified = ? WHERE id = ?').run(body.disabled ? 1 : 0, now(), target.id);
      if (body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    }
    if (body.name !== undefined) {
      db.prepare('UPDATE users SET name = ?, modified = ? WHERE id = ?').run(String(body.name).slice(0, 200), now(), target.id);
    }
    if (body.avatar !== undefined) {
      db.prepare('UPDATE users SET avatar = ?, modified = ? WHERE id = ?').run(body.avatar || null, now(), target.id);
    }
    if (body.tier_id !== undefined) {
      db.prepare('UPDATE users SET tier_id = ?, modified = ? WHERE id = ?').run(body.tier_id || 'standard', now(), target.id);
    }
    const customFields = ['custom_storage_mb', 'custom_max_file_mb', 'custom_max_projects', 'custom_max_editors', 'custom_rate_limit'];
    for (const f of customFields) {
      if (body[f] !== undefined) {
        const val = body[f] === null || body[f] === '' ? null : Number(body[f]);
        db.prepare(`UPDATE users SET ${f} = ?, modified = ? WHERE id = ?`).run(val, now(), target.id);
      }
    }
    if (body.email && validEmail(body.email)) {
      const cleanEmail = normalizeEmail(body.email);
      const existing = db.prepare('SELECT * FROM emails WHERE user_id = ? AND primary_ = 1').get(target.id) as any;
      if (existing) {
        db.prepare('UPDATE emails SET address = ? WHERE id = ?').run(cleanEmail, existing.id);
      } else {
        db.prepare('INSERT INTO emails (id, user_id, address, verified, primary_, created) VALUES (?,?,?,1,1,?)')
          .run(newId('e'), target.id, cleanEmail, now());
      }
    }

    {
        const pj = getEditorState();
        if (pj.user && (pj.user.id === target.id || pj.user.email?.address === target.email)) {
          if (body.name !== undefined) pj.user.name = body.name;
          if (body.avatar !== undefined) pj.user.avatar = body.avatar;
          if (body.email && validEmail(body.email)) {
            pj.user.email = { id: `e_${target.id}`, address: normalizeEmail(body.email), confirmed: true, primary: true, __typename: 'Email' };
          }
        }
        // The user is embedded by reference as the owner of their projects; keep those true.
        // An owner is a value shared by every project that carries it: it is replaced, never edited.
        const ownerPatch: Record<string, unknown> = { id: target.id };
        if (body.name !== undefined) ownerPatch.name = body.name;
        if (body.avatar !== undefined) ownerPatch.avatar = body.avatar;
        for (const p of projectIndex.ownedBy(target.id)) {
          ownerWith(p, ownerPatch);
          markProject(p);
        }
        persistEditorState();
    }

    audit(admin.id, 'admin.user_updated', { userId: target.id, changes: Object.keys(body) }, getClientIp(c));
    return c.json({ user: publicUser(findById(target.id)) });
  })

  /**
   * Delete a user account (with data purge)
   */
  .delete('/users/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    if (target.id === admin.id) {
      throw new BadRequestError('You cannot delete your own account while acting as administrator. Another administrator must change your role or delete the account.');
    }
    if (target.is_admin) {
      const activeAdmins = Number((db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1 AND disabled = 0').get() as any)?.c ?? 0);
      if (activeAdmins <= 1) {
        throw new BadRequestError('Cannot delete the last administrator. The instance must have at least one active administrator.');
      }
    }

    purgeAllUserData(String(target.id), getClientIp(c));
    audit(admin.id, 'admin.user_deleted', { userId: target.id, email: target.email }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Set user avatar
   */
  .post('/users/:id/avatar', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);
    const body = await c.req.json<any>();

    let avatarUrl = body.url || null;
    if (body.dataUrl?.includes('base64,')) {
      const base64Data = body.dataUrl.split('base64,')[1];
      const buf = Buffer.from(base64Data, 'base64');
      const avatarDir = path.join(DATA_DIR, 'avatars');
      fs.mkdirSync(avatarDir, { recursive: true });
      fs.writeFileSync(path.join(avatarDir, String(target.id)), buf);
      avatarUrl = `/v1/avatar/${target.id}/`;
    }
    db.prepare('UPDATE users SET avatar = ?, modified = ? WHERE id = ?').run(avatarUrl, now(), target.id);
    audit(admin.id, 'admin.avatar_updated', { userId: target.id, avatarUrl }, getClientIp(c));
    return c.json({ ok: true, avatar: avatarUrl });
  })

  /**
   * Delete user avatar
   */
  .delete('/users/:id/avatar', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const avatarFile = path.join(DATA_DIR, 'avatars', String(target.id));
    try { fs.rmSync(avatarFile, { force: true }); } catch { /* ignore */ }
    db.prepare('UPDATE users SET avatar = NULL, modified = ? WHERE id = ?').run(now(), target.id);
    audit(admin.id, 'admin.avatar_deleted', { userId: target.id }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Reset user password
   */
  .post('/users/:id/reset-password', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const { password } = await c.req.json<any>();
    const problem = passwordProblem(password);
    if (problem) throw new BadRequestError(problem);

    await setPassword(target.id, password, getClientIp(c));
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    audit(admin.id, 'admin.password_reset', { userId: target.id }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Clear user MFA
   */
  .post('/users/:id/clear-mfa', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    db.prepare('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_backup = NULL, modified = ? WHERE id = ?').run(now(), target.id);
    audit(admin.id, 'admin.mfa_cleared', { userId: target.id }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * List user sessions
   */
  .get('/users/:id/sessions', async (c) => {
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);
    return c.json({ sessions: listSessions(target.id) });
  })

  /**
   * Revoke specific session
   */
  .delete('/users/:id/sessions/:sessionId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const sessionId = c.req.param('sessionId');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(sessionId, target.id);
    audit(admin.id, 'admin.session_revoked', { userId: target.id, sessionId }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Revoke all sessions for user
   */
  .delete('/users/:id/sessions', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    audit(admin.id, 'admin.all_sessions_revoked', { userId: target.id }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Update user quota & tier overrides
   */
  .patch('/users/:id/quota', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);
    const body = await c.req.json<any>();

    if (body.tier_id !== undefined) {
      if (body.tier_id) {
        const t = db.prepare('SELECT id FROM tiers WHERE id = ?').get(body.tier_id);
        if (!t) throw new BadRequestError('Tier does not exist.');
      }
      db.prepare('UPDATE users SET tier_id = ?, modified = ? WHERE id = ?').run(body.tier_id || 'standard', now(), target.id);
    }

    const customFields = ['custom_storage_mb', 'custom_max_file_mb', 'custom_max_projects', 'custom_max_editors', 'custom_rate_limit'];
    for (const f of customFields) {
      if (body[f] !== undefined) {
        const val = body[f] === null || body[f] === '' ? null : Number(body[f]);
        db.prepare(`UPDATE users SET ${f} = ?, modified = ? WHERE id = ?`).run(val, now(), target.id);
      }
    }

    const updated = findById(target.id);
    audit(admin.id, 'admin.user_quota_updated', { userId: target.id, quotas: getUserQuotas(updated) }, getClientIp(c));
    return c.json({ ok: true, user: publicUser(updated) });
  })

  /**
   * Add email to user
   */
  .post('/users/:id/emails', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const body = await c.req.json<any>();
    const address = normalizeEmail(body.address);
    if (!validEmail(address)) throw new BadRequestError('The email address is invalid.');
    if (emailTaken(address)) throw new ConflictError('This email address is already registered.');

    const emailId = newId('e');
    const verified = Boolean(body.verified);
    const ts = now();
    db.prepare('INSERT INTO emails (id, user_id, address, verified, primary_, created) VALUES (?,?,?,?,?,?)')
      .run(emailId, target.id, address, verified ? 1 : 0, 0, ts);
    syncEmailChangeToEditorState('add', { id: emailId, address, verified, primary: false });
    audit(admin.id, 'admin.email_added', { userId: target.id, address, verified }, getClientIp(c));
    return c.json({ ok: true, email: { id: emailId, address, verified, primary: false } }, 201);
  })

  /**
   * Verify email
   */
  .post('/users/:id/emails/:emailId/verify', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const emailId = c.req.param('emailId');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const emailRow = db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(emailId, target.id) as any;
    if (!emailRow) throw new NotFoundError('Email', emailId);

    db.prepare('UPDATE emails SET verified = 1 WHERE id = ?').run(emailRow.id);
    syncEmailChangeToEditorState('verify', { id: emailRow.id, address: emailRow.address });
    audit(admin.id, 'admin.email_verified', { userId: target.id, address: emailRow.address }, getClientIp(c));
    return c.json({ ok: true, verified: true });
  })

  /**
   * Set primary email
   */
  .post('/users/:id/emails/:emailId/primary', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const emailId = c.req.param('emailId');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const emailRow = db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(emailId, target.id) as any;
    if (!emailRow) throw new NotFoundError('Email', emailId);

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE emails SET primary_ = 0 WHERE user_id = ?').run(target.id);
      db.prepare('UPDATE emails SET primary_ = 1 WHERE id = ?').run(emailRow.id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    syncEmailChangeToEditorState('primary', { id: emailRow.id, address: emailRow.address });
    audit(admin.id, 'admin.email_primary', { userId: target.id, address: emailRow.address }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Delete email
   */
  .delete('/users/:id/emails/:emailId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const emailId = c.req.param('emailId');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const all = db.prepare('SELECT * FROM emails WHERE user_id = ?').all(target.id) as any[];
    if (all.length <= 1) {
      throw new BadRequestError("Cannot remove user's only email address. An account must have at least one email.");
    }
    const emailRow = all.find((e) => e.id === emailId);
    if (!emailRow) throw new NotFoundError('Email', emailId);

    let newPrimaryId = c.req.query('newPrimaryId') || null;
    if (!newPrimaryId) {
      const body = await c.req.json<any>().catch(() => ({}));
      if (body?.newPrimaryId) newPrimaryId = body.newPrimaryId;
    }

    db.exec('BEGIN');
    try {
      if (emailRow.primary_) {
        const remaining = all.filter((e) => e.id !== emailRow.id);
        let targetPrimary = remaining.find((e) => e.id === newPrimaryId);
        if (!targetPrimary) targetPrimary = remaining[0];
        db.prepare('UPDATE emails SET primary_ = 0 WHERE user_id = ?').run(target.id);
        db.prepare('UPDATE emails SET primary_ = 1 WHERE id = ?').run(targetPrimary.id);
        newPrimaryId = String(targetPrimary.id);
      }
      db.prepare('DELETE FROM emails WHERE id = ?').run(emailRow.id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    syncEmailChangeToEditorState('delete', { id: emailRow.id, address: emailRow.address, primary: Boolean(emailRow.primary_), newPrimaryId });
    audit(admin.id, 'admin.email_deleted', { userId: target.id, address: emailRow.address, newPrimaryId }, getClientIp(c));
    return c.json({ ok: true, newPrimaryId });
  })

  /**
   * Resend email verification
   */
  .post('/users/:id/emails/:emailId/resend', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const emailId = c.req.param('emailId');
    const target = findById(id);
    if (!target) throw new NotFoundError('User', id);

    const emailRow = db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(emailId, target.id) as any;
    if (!emailRow) throw new NotFoundError('Email', emailId);

    if (emailRow.verified) {
      db.prepare('UPDATE emails SET verified = 0 WHERE id = ?').run(emailRow.id);
    }
    const token = issueVerificationToken(target.id, 'email_verify', { email: String(emailRow.address) });
    const confirmUrl = `${config.publicUrl}/api/emails/verify?token=${encodeURIComponent(token)}`;
    const message = 'Confirm your email address to open your Typst account by clicking the button below.';
    const delivery = await sendMail(String(emailRow.address), 'Confirm your Typst email', `${message}\n\n${confirmUrl}`, {
      link: confirmUrl,
      buttonText: 'Confirm your email',
      message,
      recipient: String(emailRow.address),
    });

    audit(admin.id, 'admin.email_resend_verification', { userId: target.id, address: emailRow.address }, getClientIp(c));
    return c.json({
      ok: true,
      email: emailRow.address,
      confirm_url: confirmUrl,
      email_sent: delivery.status === 'sent',
      delivery_status: delivery.status,
      transport: delivery.transport,
    });
  })

  /**
   * Prune sessions maintenance
   */
  .post('/maintenance/prune-sessions', async (c) => {
    const admin = c.get('user')!;
    const removed = pruneSessions();
    const users = db.prepare('SELECT id FROM users').all() as any[];
    let overLimit = 0;
    for (const u of users) overLimit += enforceSessionLimit(u.id);
    const remaining = (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as any).n;
    audit(admin.id, 'admin.sessions_pruned', { ...removed, overLimit, remaining }, getClientIp(c));
    return c.json({ ok: true, ...removed, overLimit, remaining });
  })

  /**
   * Vacuum database & prune expired data
   */
  .post('/maintenance/vacuum', async (c) => {
    const admin = c.get('user')!;
    const sessions = pruneSessions();
    const users = db.prepare('SELECT id FROM users').all() as any[];
    let overLimit = 0;
    for (const u of users) overLimit += enforceSessionLimit(u.id);
    db.prepare('DELETE FROM oauth_states WHERE created < ?').run(now() - 3600_000);
    db.prepare('DELETE FROM login_attempts WHERE created < ?').run(now() - 7 * 86400_000);
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    try { db.exec('VACUUM'); } catch { /* ignore */ }
    audit(admin.id, 'admin.maintenance_vacuum', { ...sessions, overLimit }, getClientIp(c));
    const removed = sessions.expired + sessions.idle + sessions.orphaned + overLimit;
    return c.json({
      ok: true,
      ...sessions,
      overLimit,
      message: `Maintenance completed: ${removed} session(s) removed, WAL truncated, database vacuumed.`,
    });
  })

  /**
   * Projects management
   */
  .get('/projects', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit')) || 50));
    const offset = Math.max(0, Number(c.req.query('offset')) || 0);
    const like = `%${q}%`;
    const total = q
      ? Number((db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE deleted = 0 AND (LOWER(name) LIKE ? OR LOWER(id) LIKE ?)`).get(like, like) as any)?.n ?? 0)
      : Number((db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE deleted = 0`).get() as any)?.n ?? 0);
    const rows = (q
      ? db.prepare(`SELECT id, name, owner_id, created, modified, size, owner_json, data FROM projects WHERE deleted = 0 AND (LOWER(name) LIKE ? OR LOWER(id) LIKE ?) ORDER BY modified DESC LIMIT ? OFFSET ?`).all(like, like, limit, offset)
      : db.prepare(`SELECT id, name, owner_id, created, modified, size, owner_json, data FROM projects WHERE deleted = 0 ORDER BY modified DESC LIMIT ? OFFSET ?`).all(limit, offset)) as any[];

    const projects = rows.map((row) => {
      let p: any = null;
      try { p = JSON.parse(row.data); } catch {}
      let owner = p?.owner ?? null;
      if (!owner && row.owner_json) {
        try { owner = JSON.parse(row.owner_json); } catch {}
      }
      const ownerId = owner?.id ?? row.owner_id ?? null;
      return {
        id: row.id,
        name: row.name,
        owner: ownerId
          ? {
              id: ownerId,
              name: owner?.name ?? ownerId,
              email:
                owner?.email ??
                (db.prepare('SELECT address FROM emails WHERE user_id = ? ORDER BY primary_ DESC LIMIT 1').get(ownerId) as any)?.address ??
                null,
              avatar: owner?.avatar ?? null,
            }
          : null,
        created: row.created,
        modified: row.modified,
        files_count: (p?.files ?? []).length,
        total_size: Number(row.size ?? 0) || (p?.files ?? []).reduce((acc: number, f: any) => acc + (f.size ?? 0), 0),
        share_read: Boolean(p?.shareLinkReadOnly),
        share_write: Boolean(p?.shareLinkReadWrite),
        externalMembers: (p?.externalMembers ?? []).map((m: any) => ({
          user: m.user ? { id: m.user.id, name: m.user.name, avatar: m.user.avatar ?? null } : null,
          canWrite: Boolean(m.canWrite),
          canReview: Boolean(m.canReview),
        })),
        pendingInvitations: (p?.pendingInvitations ?? [])
          .filter((inv: any) => {
            const invEmail = (inv.email || '').toLowerCase();
            const isExt = (p?.externalMembers ?? []).some((m: any) => emailAddressOf(m.user).toLowerCase() === invEmail);
            const isOwner = emailAddressOf(owner).toLowerCase() === invEmail;
            return !isExt && !isOwner;
          })
          .map((inv: any) => ({
            id: inv.id,
            email: inv.email,
            canWrite: Boolean(inv.canWrite),
            canReview: Boolean(inv.canReview),
            created: inv.created,
          })),
      };
    });
    return c.json({ projects, total, limit, offset, hasMore: offset + projects.length < total });
  })

  .patch('/projects/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const body = await c.req.json<any>();
    const newName = (body.name || '').trim();
    if (!newName) throw new BadRequestError('Project name is required.');

    const p = projectById(id);
    if (!p) throw new NotFoundError('Project', id);
    p.name = newName;
    p.modified = now();
    markProject(p);
    persistEditorState();
    audit(admin.id, 'admin.project_renamed', { projectId: id, newName }, getClientIp(c));
    return c.json({ ok: true, name: newName });
  })

  .delete('/projects/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const pj = getEditorState();
    const targetProj = projectById(id);
    if (!targetProj) throw new NotFoundError('Project', id);

    pj.projects = pj.projects.filter((p: any) => p !== targetProj);
    if (pj.project === targetProj) {
      pj.project = pj.projects[0] || null;
    }
    markProjectGone(id);

    eraseProjects([targetProj]);

    try { db.prepare('DELETE FROM team_projects WHERE project_id = ?').run(id); } catch {}
    try { db.prepare('DELETE FROM project_packages WHERE project_id = ?').run(id); } catch {}

    persistEditorState();
    syncTeamsToEditorState();
    audit(admin.id, 'admin.project_deleted', { projectId: id, name: targetProj.name }, getClientIp(c));
    return c.json({ ok: true, deletedId: id });
  })

  .delete('/projects/:id/members/:userId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const userId = c.req.param('userId');
    const targetProj = projectById(id);
    if (!targetProj) throw new NotFoundError('Project', id);

    const beforeLen = (targetProj.externalMembers || []).length;
    targetProj.externalMembers = (targetProj.externalMembers || []).filter((m: any) => {
      const mid = m.user?.id || m.user;
      return mid !== userId;
    });
    markProject(targetProj);

    persistEditorState();
    audit(admin.id, 'admin.project_sharing_removed', { projectId: id, userId, projectName: targetProj.name }, getClientIp(c));
    return c.json({ ok: true, removed: beforeLen !== (targetProj.externalMembers || []).length, externalMembers: targetProj.externalMembers });
  })

  .delete('/projects/:id/invitations/:inviteId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const inviteId = c.req.param('inviteId');
    const pj = getEditorState();
    const targetProj = projectById(id);
    if (!targetProj) throw new NotFoundError('Project', id);

    targetProj.pendingInvitations = (targetProj.pendingInvitations || []).filter((x: any) => x.id !== inviteId);
    markProject(targetProj);
    pj.invitations = (pj.invitations || []).filter((x: any) => x.id !== inviteId);

    persistEditorState();
    audit(admin.id, 'admin.project_invite_revoked', { projectId: id, inviteId }, getClientIp(c));
    return c.json({ ok: true });
  })

  .post('/projects/:id/transfer', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const body = await c.req.json<any>();
    const targetId = body.targetId;
    const targetType = body.targetType || 'user';
    if (!targetId) throw new BadRequestError('Target user or team ID is required.');

    const targetProj = projectById(id);
    if (!targetProj) throw new NotFoundError('Project', id);
    let targetOwner: any = null;

    if (targetType === 'team') {
      const team = db.prepare('SELECT id, name, avatar FROM teams WHERE id = ?').get(targetId) as any;
      if (!team) throw new NotFoundError('Team', targetId);
      targetOwner = { id: team.id, name: team.name, avatar: team.avatar || null, __typename: 'Team' };
      db.prepare('DELETE FROM team_projects WHERE project_id = ?').run(id);
      db.prepare('INSERT OR IGNORE INTO team_projects (team_id, project_id, created) VALUES (?, ?, ?)').run(team.id, id, now());
    } else {
      const user = db.prepare('SELECT id, name, avatar FROM users WHERE id = ?').get(targetId) as any;
      if (!user) throw new NotFoundError('User', targetId);
      targetOwner = { id: user.id, name: user.name, avatar: user.avatar || null, __typename: 'User' };
      db.prepare('DELETE FROM team_projects WHERE project_id = ?').run(id);
    }

    targetProj.owner = targetOwner;
    targetProj.modified = now();
    markProject(targetProj);
    persistEditorState();
    syncTeamsToEditorState();
    audit(admin.id, 'admin.project_transferred', { projectId: id, targetOwner }, getClientIp(c));
    return c.json({ ok: true, owner: targetOwner });
  })

  /**
   * Packages management
   */
  .get('/packages', async (c) => c.json({ packages: publishedPackages() }))

  .delete('/packages/:id', async (c) => {
    const admin = c.get('user')!;
    const id = decodeURIComponent(c.req.param('id'));
    const index = loadPackageIndex();
    const pkg = index.find((x) => packageId(x) === id);
    if (!pkg) throw new NotFoundError('Package', id);
    writePackageIndex(PACKAGE_INDEX, index.filter((x) => x !== pkg));
    // the release's own files, under its owner: another owner's release of the same name stays
    const packagesDir = path.join(DATA_DIR, 'packages');
    const tarball = tarballOfRelease(packagesDir, pkg);
    for (const file of [...(tarball ? [tarball] : []), ...thumbsOfRelease(packagesDir, pkg)]) fs.rmSync(file, { force: true });
    // the package goes from the listing of the project that published it
    const publisher = pkg._projectId ? projectById(pkg._projectId) : null;
    if (publisher) {
      publisher.packages = (publisher.packages ?? []).filter((x: any) => !(x.name === pkg.name && x.version === pkg.version));
      markProject(publisher);
    }
    persistEditorState();
    audit(admin.id, 'admin.package_deleted', { packageId: id, name: pkg.name, version: pkg.version }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * List all indexed fonts (built-in, server bundle, and external bundle dir)
   */
  .get('/fonts', async (c) => {
    const baseScan = findBaseScanPath(DATA_DIR);
    return c.json({ fonts: baseScan ? listAdminFonts(DATA_DIR, baseScan) : [] });
  })

  /**
   * Upload one or more .ttf/.otf/.ttc font files into <DATA_DIR>/fonts
   */
  .post('/fonts', async (c) => {
    const admin = c.get('user')!;
    const fontsDir = path.join(DATA_DIR, 'fonts');
    fs.mkdirSync(fontsDir, { recursive: true });
    const added: string[] = [];

    const ct = c.req.header('content-type') || '';
    const saveFont = (rawName: string, buf: Buffer) => {
      const base = path.basename(rawName).replace(/[^A-Za-z0-9_.-]/g, '_');
      if (!/\.(ttf|otf|ttc)$/i.test(base)) {
        throw new BadRequestError(`Unsupported font extension for ${base}. Use .ttf, .otf, or .ttc.`);
      }
      if (scanFontFile(buf, base).length === 0) {
        throw new BadRequestError(`Invalid or unreadable font file: ${base}`);
      }
      const target = resolveSafePath(fontsDir, base);
      if (!target) throw new BadRequestError('Invalid font filename');
      fs.writeFileSync(target, buf);
      added.push(base);
    };

    if (ct.includes('multipart/form-data')) {
      const form = await c.req.formData();
      for (const entry of form.values()) {
        if (entry && typeof entry === 'object' && 'arrayBuffer' in entry && 'name' in entry) {
          const file = entry as File;
          saveFont(file.name, Buffer.from(await file.arrayBuffer()));
        }
      }
    } else {
      const body = await c.req.json<{ name?: string; dataBase64?: string }>();
      if (!body.name || !body.dataBase64) throw new BadRequestError('Missing font name or dataBase64');
      saveFont(body.name, Buffer.from(body.dataBase64, 'base64'));
    }

    if (added.length === 0) throw new BadRequestError('No font files provided');
    invalidateFontScan(DATA_DIR);
    const baseScan = findBaseScanPath(DATA_DIR);
    audit(admin.id, 'admin.fonts_uploaded', { files: added }, getClientIp(c));
    return c.json({ ok: true, added, fonts: baseScan ? listAdminFonts(DATA_DIR, baseScan) : [] });
  })

  /**
   * Force rescan of server font directories
   */
  .post('/fonts/rescan', async (c) => {
    const admin = c.get('user')!;
    invalidateFontScan(DATA_DIR);
    const baseScan = findBaseScanPath(DATA_DIR);
    const fonts = baseScan ? listAdminFonts(DATA_DIR, baseScan) : [];
    audit(admin.id, 'admin.fonts_rescanned', { count: fonts.length }, getClientIp(c));
    return c.json({ ok: true, fonts });
  })

  /**
   * Delete a server-uploaded font file from <DATA_DIR>/fonts
   */
  .delete('/fonts/:file', async (c) => {
    const admin = c.get('user')!;
    const rel = decodeURIComponent(c.req.param('file'));
    const fontsDir = path.join(DATA_DIR, 'fonts');
    const target = resolveSafePath(fontsDir, rel);
    if (!target || !fs.existsSync(target)) throw new NotFoundError('Font', rel);
    fs.unlinkSync(target);
    invalidateFontScan(DATA_DIR);
    const baseScan = findBaseScanPath(DATA_DIR);
    audit(admin.id, 'admin.font_deleted', { file: rel }, getClientIp(c));
    return c.json({ ok: true, fonts: baseScan ? listAdminFonts(DATA_DIR, baseScan) : [] });
  })

  /**
   * System invitations
   */
  .get('/invitations', async (c) => {
    return c.json({ invitations: getAdminInvitations() });
  })

  .post('/invitations', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) throw new BadRequestError('The email address is invalid.');
    const type = body.type === 'team' ? 'team' : 'project';
    const targetId = body.targetId;
    if (!targetId) throw new BadRequestError('Target project or team ID is required.');

    const pj = getEditorState();
    const ts = now();
    const invId = Buffer.from(`${email};${targetId};${new Date(ts).toISOString()}`, 'utf8').toString('base64');
    let targetName = targetId;
    const inviteUrl = `${config.appOrigin}/invitation/${encodeURIComponent(invId)}`;
    let roleLabel = 'Editor';

    if (type === 'project') {
      const targetProj = projectById(targetId);
      if (!targetProj) throw new NotFoundError('Project', targetId);
      targetName = targetProj.name;
      const canWrite = body.role === 'canWrite';
      const canReview = body.role !== 'readOnly';
      roleLabel = canWrite ? 'Editor' : canReview ? 'Reviewer' : 'Viewer';
      pj.invitations = pj.invitations || [];
      pj.invitations = pj.invitations.filter((x: any) => !(x.email === email && x.projectId === targetId));
      pj.invitations.push({ id: invId, projectId: targetId, email, canWrite, canReview, invited: ts, status: 'pending' });
      targetProj.pendingInvitations = targetProj.pendingInvitations || [];
      targetProj.pendingInvitations = targetProj.pendingInvitations.filter((x: any) => x.email !== email);
      targetProj.pendingInvitations.push({ id: invId, email, canWrite, canReview, __typename: 'ProjectInvitation' });
      markProject(targetProj);
    } else {
      const dbTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(targetId) as any;
      const targetTeam = (pj.user?.teams || []).find((t: any) => t.id === targetId) || (pj.teams || []).find((t: any) => t.id === targetId) || dbTeam;
      if (!targetTeam) throw new NotFoundError('Team', targetId);
      targetName = targetTeam.name;
      const asAdmin = Boolean(body.role === 'admin' || body.asAdmin);
      roleLabel = asAdmin ? 'Administrator' : 'Team Member';
      pj.teamInvitations = pj.teamInvitations || [];
      pj.teamInvitations = pj.teamInvitations.filter((x: any) => !(x.email === email && x.teamId === targetId));
      pj.teamInvitations.push({ id: invId, teamId: targetId, email, asAdmin, invited: ts, status: 'pending' });
    }
    persistEditorState();

    let emailDelivered = false;
    if (body.sendEmail !== false) {
      try {
        const subject = `You're invited to collaborate on ${targetName}`;
        const msg = `You have been invited by the administrator to collaborate on ${targetName} (${roleLabel}). Click the button below to join:`;
        await sendMail(email, subject, `${msg}\n\n${inviteUrl}`, {
          link: inviteUrl,
          buttonText: type === 'team' ? 'Join Team Workspace' : 'Open Project',
          message: msg,
          recipient: email,
        });
        emailDelivered = true;
      } catch (err: any) {
        console.log(`[auth/invitations] email notification failed: ${err.message}`);
      }
    }

    audit(admin.id, 'admin.invitation_sent', { email, type, targetId, targetName }, getClientIp(c));
    return c.json({ ok: true, id: invId, invite_url: inviteUrl, target_name: targetName, email_delivered: emailDelivered }, 201);
  })

  .delete('/invitations/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const pj = getEditorState();

    const pinv = (pj.invitations || []).find((x: any) => x.id === id);
    const tinv = (pj.teamInvitations || []).find((x: any) => x.id === id);
    const targetEmail = (pinv?.email || tinv?.email || '').toLowerCase();

    pj.invitations = (pj.invitations || []).filter((x: any) => x.id !== id);
    pj.teamInvitations = (pj.teamInvitations || []).filter((x: any) => x.id !== id);
    // The invitation is withdrawn from the project it was for: its entry, and the e-mail's.
    const invitedProject = pinv ? projectById(pinv.projectId) : null;
    if (invitedProject) {
      invitedProject.pendingInvitations = (invitedProject.pendingInvitations || []).filter(
        (x: any) => x.id !== id && (!targetEmail || (x.email || '').toLowerCase() !== targetEmail),
      );
      markProject(invitedProject);
    }
    persistEditorState();
    audit(admin.id, 'admin.invitation_revoked', { id, email: targetEmail }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Teams management
   */
  .get('/teams', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit')) || 50));
    const offset = Math.max(0, Number(c.req.query('offset')) || 0);
    const like = `%${q}%`;
    const total = q
      ? Number((db.prepare('SELECT COUNT(*) AS n FROM teams WHERE LOWER(name) LIKE ?').get(like) as any)?.n ?? 0)
      : Number((db.prepare('SELECT COUNT(*) AS n FROM teams').get() as any)?.n ?? 0);
    const teamRows = (q
      ? db.prepare(`
          SELECT t.*,
            (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS member_count,
            (SELECT COUNT(*) FROM team_projects tp WHERE tp.team_id = t.id) AS project_count
          FROM teams t WHERE LOWER(t.name) LIKE ? ORDER BY t.created DESC LIMIT ? OFFSET ?`).all(like, limit, offset)
      : db.prepare(`
          SELECT t.*,
            (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS member_count,
            (SELECT COUNT(*) FROM team_projects tp WHERE tp.team_id = t.id) AS project_count
          FROM teams t ORDER BY t.created DESC LIMIT ? OFFSET ?`).all(limit, offset)) as any[];

    const teams = teamRows.map((t) => {
      const members = db.prepare(`
        SELECT u.id, u.name, u.avatar, tm.is_admin, tm.created,
          (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email
        FROM team_members tm
        JOIN users u ON u.id = tm.user_id
        WHERE tm.team_id = ?
        ORDER BY tm.is_admin DESC, tm.created ASC
      `).all(t.id).map((m: any) => ({
        id: m.id,
        name: m.name,
        avatar: m.avatar ?? null,
        email: m.email ?? null,
        is_admin: Boolean(m.is_admin),
        created: m.created,
      }));

      const linkedProjectIds = new Set(
        (db.prepare('SELECT project_id FROM team_projects WHERE team_id = ?').all(t.id) as any[])
          .map((row) => row.project_id),
      );
      const teamProjects = projectIndex.ofTeam(t.id, linkedProjectIds);
      const stats = projectStats(teamProjects.map((project: any) => project.id));
      const projects = teamProjects.map((project: any) => ({
        id: project.id,
        name: project.name,
        files_count: stats.get(project.id)?.files ?? 0,
        total_size: stats.get(project.id)?.size ?? 0,
        modified: project.modified,
      }));

      return {
        id: t.id,
        name: t.name,
        avatar: t.avatar ?? null,
        ownerId: t.owner_id ?? (members[0]?.id || null),
        tierId: t.tier_id || 'team',
        quotaMode: t.quota_mode || 'policy',
        custom_storage_mb: t.custom_storage_mb ?? null,
        custom_max_file_mb: t.custom_max_file_mb ?? null,
        custom_max_projects: t.custom_max_projects ?? null,
        custom_max_editors: t.custom_max_editors ?? null,
        custom_rate_limit: t.custom_rate_limit ?? null,
        quotas: getTeamQuotas(t),
        memberCount: members.length,
        projectCount: projects.length,
        created: t.created,
        modified: t.modified,
        members,
        projects,
      };
    });

    return c.json({ teams, total, limit, offset, hasMore: offset + teams.length < total });
  })

  .post('/teams', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    const name = String(body.name || '').trim();
    if (!name) throw new BadRequestError('Team name is required.');

    const existing = db.prepare('SELECT 1 FROM teams WHERE name = ? COLLATE NOCASE').get(name);
    if (existing) throw new ConflictError(`A team named "${name}" already exists on the server.`);

    const id = newId('team');
    const ts = now();
    const ownerId = body.ownerId || admin.id;
    const tierId = body.tierId || 'team';
    const quotaMode = body.quotaMode || 'policy';

    db.prepare('INSERT INTO teams (id, name, avatar, owner_id, tier_id, quota_mode, created, modified) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, body.avatar || null, ownerId, tierId, quotaMode, ts, ts);
    db.prepare('INSERT INTO team_members (team_id, user_id, is_admin, created) VALUES (?, ?, 1, ?)').run(id, ownerId, ts);

    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_created', { teamId: id, name, ownerId }, getClientIp(c));
    return c.json({ ok: true, id, name }, 201);
  })

  .patch('/teams/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    const body = await c.req.json<{ name?: string; avatar?: string | null }>();
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) throw new BadRequestError('Team name cannot be empty.');
      if (db.prepare('SELECT 1 FROM teams WHERE name = ? COLLATE NOCASE AND id != ?').get(name, id)) {
        throw new ConflictError(`A team named "${name}" already exists on the server.`);
      }
      db.prepare('UPDATE teams SET name = ?, modified = ? WHERE id = ?').run(name, now(), id);
    }
    if (body.avatar !== undefined) {
      db.prepare('UPDATE teams SET avatar = ?, modified = ? WHERE id = ?').run(body.avatar || null, now(), id);
    }
    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_updated', { teamId: id, changes: Object.keys(body) }, getClientIp(c));
    return c.json({ ok: true });
  })

  .delete('/teams/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);

    db.prepare('DELETE FROM team_members WHERE team_id = ?').run(id);
    db.prepare('DELETE FROM team_projects WHERE team_id = ?').run(id);
    db.prepare('DELETE FROM teams WHERE id = ?').run(id);

    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_deleted', { teamId: id, name: team.name }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Audit log
   */
  .get('/audit', async (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100), 500);
    const userId = c.req.query('userId');
    const rows = userId
      ? db.prepare('SELECT * FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit)
      : db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
    return c.json({
      entries: (rows as any[]).map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail as string) : null })),
    });
  })

  /**
   * Mail settings and test
   */
  .get('/mail/config', async (c) => {
    const { _pass, ...mailConfig } = getMailConfig() as any;
    return c.json({ config: mailConfig });
  })

  .post('/mail/config', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    saveMailConfig(body);
    audit(admin.id, 'admin.mail_config_updated', { host: body.host, port: body.port, user: body.user, from: body.from }, getClientIp(c));
    const { _pass, ...mailConfig } = getMailConfig() as any;
    return c.json({ ok: true, config: mailConfig });
  })

  .post('/mail/test', async (c) => {
    const admin = c.get('user')!;
    const { to } = await c.req.json<any>();
    if (!to) throw new BadRequestError('Recipient email is required.');
    const result = await sendMail(to, 'Test Email from Typst Management Console',
      `This is a test email sent from your Typst instance to verify SMTP deliverability.\n\nTimestamp: ${new Date().toISOString()}`,
      {
        link: `${config.publicUrl}/admin`,
        buttonText: 'Open Admin Console',
        message: `This is a test email sent from your Typst instance to verify email delivery.\n\nTimestamp: ${new Date().toISOString()}`,
        recipient: to,
      }
    );
    audit(admin.id, 'admin.mail_test_sent', { to, status: result.status, error: result.error }, getClientIp(c));
    return c.json({ ok: result.status === 'sent', result });
  })

  .get('/mail/logs', async (c) => {
    const logs = db.prepare('SELECT id, recipient, subject, body, link, status, error, transport, created FROM mail_log ORDER BY id DESC LIMIT 100').all();
    return c.json({ logs, max_retention: 500 });
  })

  .delete('/mail/logs', async (c) => {
    const admin = c.get('user')!;
    db.prepare('DELETE FROM mail_log').run();
    audit(admin.id, 'admin.mail_logs_cleared', {}, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * OAuth and Integrations configuration
   */
  .get('/oauth/config', async (c) => {
    return c.json({ config: getOAuthConfig() });
  })

  .post('/oauth/config', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    const results = await saveOAuthConfig(body);
    audit(admin.id, 'admin.oauth_config_updated', {
      github: Boolean(body.github?.clientId),
      gitlab: Boolean(body.gitlab?.clientId),
      zotero: Boolean(body.zotero?.clientId),
      mendeley: Boolean(body.mendeley?.clientId),
    }, getClientIp(c));
    return c.json({ ok: true, config: getOAuthConfig(), results });
  })

  .get('/connections', async (c) => {
    return c.json({ connections: listAllConnections() });
  })

  .delete('/connections/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const conn = db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as any;
    if (!conn) throw new NotFoundError('Connection', id);
    db.prepare('DELETE FROM connections WHERE id = ?').run(id);
    audit(admin.id, 'admin.connection_deleted', { connectionId: id, userId: conn.user_id, provider: conn.provider }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Subscription tiers and quota limits
   */
  .get('/tiers', async (c) => {
    return c.json({ tiers: getAllTiers() });
  })

  .post('/tiers', async (c) => {
    const admin = c.get('user')!;
    const body = await c.req.json<any>();
    const tier = createTier(body);
    audit(admin.id, 'admin.tier_created', { tierId: tier.id, name: tier.name }, getClientIp(c));
    return c.json({ ok: true, tier }, 201);
  })

  .patch('/tiers/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const body = await c.req.json<any>();
    const tier = db.prepare('SELECT * FROM tiers WHERE id = ?').get(id) as any;
    if (!tier) throw new NotFoundError('Tier', id);

    const name = body.name ?? tier.name;
    const totalStorageMb = body.total_storage_mb !== undefined ? Number(body.total_storage_mb) : tier.total_storage_mb;
    const maxFileSizeMb = body.max_file_size_mb !== undefined ? Number(body.max_file_size_mb) : tier.max_file_size_mb;
    const maxActiveProjects = body.max_active_projects !== undefined ? Number(body.max_active_projects) : tier.max_active_projects;
    const versionRetentionDays = -1;
    const maxConcurrentEditors = body.max_concurrent_editors !== undefined ? Number(body.max_concurrent_editors) : tier.max_concurrent_editors;
    const rateLimitRpm = body.rate_limit_rpm !== undefined ? Number(body.rate_limit_rpm) : tier.rate_limit_rpm;

    db.prepare(`
      UPDATE tiers
      SET name = ?, total_storage_mb = ?, max_file_size_mb = ?, max_active_projects = ?,
          version_retention_days = ?, max_concurrent_editors = ?, rate_limit_rpm = ?
      WHERE id = ?
    `).run(name, totalStorageMb, maxFileSizeMb, maxActiveProjects, versionRetentionDays, maxConcurrentEditors, rateLimitRpm, tier.id);

    audit(admin.id, 'admin.tier_updated', { tierId: tier.id, changes: Object.keys(body) }, getClientIp(c));
    return c.json({ ok: true, tier: db.prepare('SELECT * FROM tiers WHERE id = ?').get(tier.id) });
  })

  .delete('/tiers/:id', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const BUILTIN_TIERS = new Set(['standard', 'power', 'enterprise', 'team']);
    if (BUILTIN_TIERS.has(id)) {
      throw new BadRequestError(`Cannot delete built-in system tier "${id}".`);
    }
    deleteTier(id);
    audit(admin.id, 'admin.tier_deleted', { tierId: id }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Team quota, member, and project management
   */
  .patch('/teams/:id/quota', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    const body = await c.req.json<any>();

    if (body.quota_mode !== undefined) {
      const mode = body.quota_mode === 'inherit' ? 'inherit' : 'policy';
      db.prepare('UPDATE teams SET quota_mode = ?, modified = ? WHERE id = ?').run(mode, now(), team.id);
    }
    if (body.tier_id !== undefined) {
      if (body.tier_id) {
        const t = db.prepare('SELECT id FROM tiers WHERE id = ?').get(body.tier_id);
        if (!t) throw new BadRequestError('Tier does not exist.');
      }
      db.prepare('UPDATE teams SET tier_id = ?, modified = ? WHERE id = ?').run(body.tier_id || 'team', now(), team.id);
    }
    if (body.owner_id !== undefined) {
      db.prepare('UPDATE teams SET owner_id = ?, modified = ? WHERE id = ?').run(body.owner_id || null, now(), team.id);
    }
    const customFields = ['custom_storage_mb', 'custom_max_file_mb', 'custom_max_projects', 'custom_max_editors', 'custom_rate_limit'];
    for (const f of customFields) {
      if (body[f] !== undefined) {
        const val = body[f] === null || body[f] === '' ? null : Number(body[f]);
        db.prepare(`UPDATE teams SET ${f} = ?, modified = ? WHERE id = ?`).run(val, now(), team.id);
      }
    }

    const updated = db.prepare('SELECT * FROM teams WHERE id = ?').get(team.id) as any;
    const quotas = getTeamQuotas(updated);
    audit(admin.id, 'admin.team_quota_updated', { teamId: team.id, quotas }, getClientIp(c));
    return c.json({ ok: true, quotas, team: updated });
  })

  .post('/teams/:id/members', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    const body = await c.req.json<any>();
    const userId = body.userId;
    if (!userId) throw new BadRequestError('User ID is required.');
    const user = findById(userId);
    if (!user) throw new NotFoundError('User', userId);
    const isAdmin = body.isAdmin ? 1 : 0;
    db.prepare(`
      INSERT INTO team_members (team_id, user_id, is_admin, created)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(team_id, user_id) DO UPDATE SET is_admin = excluded.is_admin
    `).run(team.id, user.id, isAdmin, now());
    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_member_added', { teamId: team.id, userId: user.id, isAdmin }, getClientIp(c));
    return c.json({ ok: true });
  })

  .patch('/teams/:id/members/:userId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const userId = c.req.param('userId');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    const body = await c.req.json<any>();
    const isAdmin = body.isAdmin ? 1 : 0;
    db.prepare('UPDATE team_members SET is_admin = ? WHERE team_id = ? AND user_id = ?').run(isAdmin, team.id, userId);
    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_member_role_updated', { teamId: team.id, userId, isAdmin }, getClientIp(c));
    return c.json({ ok: true });
  })

  .delete('/teams/:id/members/:userId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const userId = c.req.param('userId');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    db.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(team.id, userId);
    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_member_removed', { teamId: team.id, userId }, getClientIp(c));
    return c.json({ ok: true });
  })

  .post('/teams/:id/projects', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    const body = await c.req.json<any>();
    const projectId = body.projectId;
    if (!projectId) throw new BadRequestError('Project ID is required.');
    if (!projectById(projectId)) {
      throw new NotFoundError('Project', projectId);
    }
    db.prepare('INSERT OR IGNORE INTO team_projects (team_id, project_id, created) VALUES (?, ?, ?)').run(team.id, projectId, now());
    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_project_added', { teamId: team.id, projectId }, getClientIp(c));
    return c.json({ ok: true });
  })

  .delete('/teams/:id/projects/:projectId', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const projectId = c.req.param('projectId');
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
    if (!team) throw new NotFoundError('Team', id);
    db.prepare('DELETE FROM team_projects WHERE team_id = ? AND project_id = ?').run(team.id, projectId);

    // a project the team owned outright belongs to the administrator who unlinked it
    const unlinked = projectById(projectId);
    if (unlinked && unlinked.owner?.id === team.id) {
      unlinked.owner = { id: admin.id, name: admin.name, avatar: (admin as any).avatar || null, __typename: 'User' };
      markProject(unlinked);
      persistEditorState();
    }

    syncTeamsToEditorState();
    audit(admin.id, 'admin.team_project_removed', { teamId: team.id, projectId }, getClientIp(c));
    return c.json({ ok: true });
  })

  /**
   * Invitation resend & admin force-accept
   */
  .post('/invitations/:id/resend', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const pj = getEditorState();

    const pinv = (pj.invitations || []).find((x: any) => x.id === id);
    const tinv = (pj.teamInvitations || []).find((x: any) => x.id === id);
    if (!pinv && !tinv) throw new NotFoundError('Invitation', id);

    const email = pinv?.email || tinv?.email;
    const isTeam = Boolean(tinv);
    const targetId = pinv?.projectId || tinv?.teamId;
    let targetName = targetId;
    if (isTeam) {
      targetName = (pj.user?.teams || []).find((t: any) => t.id === targetId)?.name || 'Team';
    } else {
      targetName = projectById(targetId)?.name || 'Project';
    }
    const inviteUrl = `${config.appOrigin}/invitation/${encodeURIComponent(id)}`;
    const subject = `Invitation reminder: collaborate on ${targetName}`;
    const msg = `This is a reminder that you have been invited to collaborate on ${targetName}. Click the button below to join:`;
    await sendMail(email, subject, `${msg}\n\n${inviteUrl}`, {
      link: inviteUrl,
      buttonText: isTeam ? 'Join Team Workspace' : 'Open Project',
      message: msg,
      recipient: email,
    });

    audit(admin.id, 'admin.invitation_resent', { id, email, targetId, targetName }, getClientIp(c));
    return c.json({ ok: true, email, invite_url: inviteUrl });
  })

  .post('/invitations/:id/accept', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const pj = getEditorState();

    const pinv = (pj.invitations || []).find((x: any) => x.id === id);
    const tinv = (pj.teamInvitations || []).find((x: any) => x.id === id);
    if (!pinv && !tinv) throw new NotFoundError('Invitation', id);

    const email = pinv?.email || tinv?.email;
    if (pinv) {
      pinv.status = 'accepted';
      const targetProj = projectById(pinv.projectId);
      if (targetProj) {
        targetProj.pendingInvitations = (targetProj.pendingInvitations || []).filter((x: any) => x.id !== id && x.email !== pinv.email);
        const existingMembers = targetProj.externalMembers || [];
        if (!existingMembers.some((m: any) => m.user?.email === pinv.email)) {
          const userRow = db.prepare('SELECT u.id, u.name, u.avatar FROM users u JOIN emails e ON e.user_id = u.id WHERE e.address = ? COLLATE NOCASE').get(pinv.email) as any;
          targetProj.externalMembers = [
            ...existingMembers,
            {
              user: {
                id: userRow?.id || 'usr_' + Math.random().toString(36).slice(2, 11),
                name: userRow?.name || pinv.email.split('@')[0],
                avatar: userRow?.avatar || null,
                __typename: 'User',
              },
              canWrite: pinv.canWrite,
              canReview: pinv.canReview,
              __typename: 'ProjectMember',
            },
          ];
        }
        markProject(targetProj);
      }
    } else if (tinv) {
      tinv.status = 'accepted';
      const allTeams = [...(pj.user?.teams || []), ...(pj.teams || [])];
      for (const team of allTeams) {
        if (team.id === tinv.teamId) {
          team.teamInvitations = (team.teamInvitations || []).filter((x: any) => x.id !== id && (x.email || '').toLowerCase() !== tinv.email.toLowerCase());
          team.members = team.members || [];
          if (!team.members.some((m: any) => (m.email || '').toLowerCase() === tinv.email.toLowerCase())) {
            const userRow = db.prepare('SELECT u.id, u.name, u.avatar FROM users u JOIN emails e ON e.user_id = u.id WHERE e.address = ? COLLATE NOCASE').get(tinv.email) as any;
            team.members.push({
              id: userRow?.id || 'usr_' + Math.random().toString(36).slice(2, 11),
              name: userRow?.name || tinv.email.split('@')[0],
              email: tinv.email,
              avatar: userRow?.avatar || null,
              role: tinv.asAdmin ? 'admin' : 'member',
              __typename: 'TeamMember',
            });
          }
        }
      }
      const userRow = db.prepare('SELECT u.id, u.name, u.avatar FROM users u JOIN emails e ON e.user_id = u.id WHERE e.address = ? COLLATE NOCASE').get(tinv.email) as any;
      let uid = userRow?.id;
      if (!uid) {
        uid = 'usr_' + Math.random().toString(36).slice(2, 11);
        const uName = tinv.email.split('@')[0];
        db.prepare('INSERT INTO users (id, name, password_hash, password_salt, created, modified) VALUES (?, ?, ?, ?, ?, ?)').run(uid, uName, '', '', now(), now());
        db.prepare('INSERT INTO emails (id, user_id, address, primary_, verified, created) VALUES (?, ?, ?, 1, 1, ?)').run('eml_' + Math.random().toString(36).slice(2, 11), uid, tinv.email, now());
      }
      db.prepare('INSERT OR REPLACE INTO team_members (team_id, user_id, is_admin, created) VALUES (?, ?, ?, ?)').run(tinv.teamId, uid, tinv.asAdmin ? 1 : 0, now());
    }

    persistEditorState();
    audit(admin.id, 'admin.invitation_accepted', { id, email }, getClientIp(c));
    return c.json({ ok: true, email });
  })

  /**
   * Mail log resend
   */
  .post('/mail/logs/:id/resend', async (c) => {
    const admin = c.get('user')!;
    const id = c.req.param('id');
    const entry = db.prepare('SELECT * FROM mail_log WHERE id = ?').get(id) as any;
    if (!entry) throw new NotFoundError('Mail log entry', id);
    const result = await sendMail(String(entry.recipient), String(entry.subject), String(entry.body), { link: entry.link ? String(entry.link) : null });
    audit(admin.id, 'admin.mail_resent', { id: entry.id, recipient: entry.recipient, status: result.status }, getClientIp(c));
    return c.json({ ok: result.status === 'sent', result });
  });
