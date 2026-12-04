/**
 * User + email model.
 */
import { db, audit, inTransaction, getMirrorVersion } from './db.js';
import {
  newId, hashPasswordAsync, verifyPasswordAsync, newToken, sha256,
  newTotpSecret, verifyTotp, backupCodes as makeBackupCodes, sha256 as hashBackup,
} from './crypto.js';
import { config } from './config.js';

const now = (): number => Date.now();

export interface TierRecord {
  id: string;
  name: string;
  total_storage_mb: number;
  max_file_size_mb: number;
  max_active_projects: number;
  version_retention_days: number;
  max_concurrent_editors: number;
  rate_limit_rpm: number;
  created: number;
  user_count?: number;
}

export interface UserQuotasView {
  tierId: string;
  tierName: string;
  totalStorageMb: number;
  totalStorageBytes: number;
  maxFileSizeMb: number;
  maxFileSizeBytes: number;
  maxActiveProjects: number;
  versionRetentionDays: number;
  maxConcurrentEditors: number;
  rateLimitRpm: number;
  isCustom: boolean;
  quotaMode?: string;
  ownerId?: string | null;
}

export interface PublicUserView {
  id: string;
  name: string;
  avatar: string | null;
  status: string;
  created: number;
  modified: number;
  mfa_enabled: boolean;
  is_admin: boolean;
  disabled: boolean;
  tier_id: string;
  custom_storage_mb: number | null;
  custom_max_file_mb: number | null;
  custom_max_projects: number | null;
  custom_max_editors: number | null;
  custom_rate_limit: number | null;
  quotas: UserQuotasView;
  email: string | null;
  emails: Array<{ id: string; address: string; verified: boolean; primary: boolean }>;
}

export interface EditorUserView {
  id: string;
  name: string;
  avatar: string | null;
  status: string;
  created: number;
  modified: number;
  is_admin: boolean;
  disabled: boolean;
  mfa_enabled: boolean;
  email: {
    id: string;
    address: string;
    confirmed: boolean;
    primary: boolean;
    __typename: 'Email';
  } | null;
  emails: Array<{
    id: string;
    address: string;
    confirmed: boolean;
    verified: boolean;
    primary: boolean;
    __typename: 'Email';
  }>;
  telemetryLevel: string;
  emailOptin: boolean;
  __typename: 'User';
}

export function getTier(tierId: string | null | undefined): TierRecord | null {
  const row = (db.prepare('SELECT * FROM tiers WHERE id = ?').get(tierId ?? '')
    ?? db.prepare("SELECT * FROM tiers WHERE id = 'standard'").get()) as unknown as TierRecord | null;
  return row ?? null;
}

export function getAllTiers(): TierRecord[] {
  return (db.prepare(`
    SELECT t.*, (SELECT COUNT(*) FROM users u WHERE u.tier_id = t.id AND u.status = 'active') AS user_count
    FROM tiers t
    ORDER BY t.total_storage_mb ASC
  `).all() as unknown) as TierRecord[];
}

export function createTier({
  id,
  name,
  total_storage_mb,
  max_file_size_mb,
  max_active_projects,
  max_concurrent_editors,
  rate_limit_rpm,
}: {
  id: string;
  name?: string;
  total_storage_mb?: number;
  max_file_size_mb?: number;
  max_active_projects?: number;
  max_concurrent_editors?: number;
  rate_limit_rpm?: number;
}): TierRecord | null {
  const cleanId = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleanId) throw new Error('Tier ID is required and must contain alphanumeric characters.');
  const existing = db.prepare('SELECT id FROM tiers WHERE id = ?').get(cleanId);
  if (existing) throw new Error(`Tier with ID "${cleanId}" already exists.`);
  
  db.prepare(`
    INSERT INTO tiers (id, name, total_storage_mb, max_file_size_mb, max_active_projects, version_retention_days, max_concurrent_editors, rate_limit_rpm, created)
    VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?)
  `).run(
    cleanId,
    name || cleanId,
    Number(total_storage_mb) || 1024,
    Number(max_file_size_mb) || 25,
    max_active_projects !== undefined ? Number(max_active_projects) : 20,
    Number(max_concurrent_editors) || 5,
    Number(rate_limit_rpm) || 120,
    Date.now()
  );
  return getTier(cleanId);
}

export function deleteTier(tierId: string): boolean {
  const BUILTIN_TIERS = new Set(['standard', 'power', 'enterprise', 'team']);
  if (BUILTIN_TIERS.has(tierId)) {
    throw new Error(`Cannot delete built-in system tier "${tierId}".`);
  }
  const tier = db.prepare('SELECT * FROM tiers WHERE id = ?').get(tierId);
  if (!tier) throw new Error('Tier not found.');

  // Reassign any users on this tier to 'standard'
  db.prepare("UPDATE users SET tier_id = 'standard', modified = ? WHERE tier_id = ?").run(Date.now(), tierId);
  // Reassign any teams on this tier to 'team'
  db.prepare("UPDATE teams SET tier_id = 'team', modified = ? WHERE tier_id = ?").run(Date.now(), tierId);
  // Delete the tier
  db.prepare('DELETE FROM tiers WHERE id = ?').run(tierId);
  return true;
}

export function getUserQuotas(userRowOrId: string | Record<string, any> | null | undefined): UserQuotasView {
  const row = (typeof userRowOrId === 'string' ? findById(userRowOrId) : userRowOrId) as Record<string, any> | null | undefined;
  const tier = getTier(row?.tier_id || 'standard');
  const totalStorageMb = Number(row?.custom_storage_mb ?? tier?.total_storage_mb ?? 1024);
  const maxFileSizeMb = Number(row?.custom_max_file_mb ?? tier?.max_file_size_mb ?? 25);
  const maxActiveProjects = Number(row?.custom_max_projects ?? tier?.max_active_projects ?? 20);
  const versionRetentionDays = -1; // Organization policy: always unlimited
  const maxConcurrentEditors = Number(row?.custom_max_editors ?? tier?.max_concurrent_editors ?? 5);
  const rateLimitRpm = Number(row?.custom_rate_limit ?? tier?.rate_limit_rpm ?? 120);

  return {
    tierId: tier?.id || 'standard',
    tierName: tier?.name || 'Standard Employee',
    totalStorageMb,
    totalStorageBytes: totalStorageMb * 1024 * 1024,
    maxFileSizeMb,
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    maxActiveProjects,
    versionRetentionDays,
    maxConcurrentEditors,
    rateLimitRpm,
    isCustom: Boolean(
      row?.custom_storage_mb != null ||
      row?.custom_max_file_mb != null ||
      row?.custom_max_projects != null ||
      row?.custom_max_editors != null ||
      row?.custom_rate_limit != null
    ),
  };
}

export function getTeamQuotas(teamRowOrId: string | Record<string, any> | null | undefined): UserQuotasView {
  const row = (typeof teamRowOrId === 'string'
    ? db.prepare('SELECT * FROM teams WHERE id = ?').get(teamRowOrId)
    : teamRowOrId) as Record<string, any> | undefined;
  if (!row) return getUserQuotas(null);

  const ownerId = row.owner_id || (db.prepare('SELECT user_id FROM team_members WHERE team_id = ? AND is_admin = 1 LIMIT 1').get(row.id) as any)?.user_id;
  if (row.quota_mode === 'inherit' && ownerId) {
    const ownerQuotas = getUserQuotas(ownerId);
    return {
      ...ownerQuotas,
      quotaMode: 'inherit',
      ownerId,
      isCustom: false,
    };
  }

  const tier = getTier(row.tier_id || 'team') || getTier('team') || getTier('standard');
  const totalStorageMb = Number(row.custom_storage_mb ?? tier?.total_storage_mb ?? 10240);
  const maxFileSizeMb = Number(row.custom_max_file_mb ?? tier?.max_file_size_mb ?? 100);
  const maxActiveProjects = Number(row.custom_max_projects ?? tier?.max_active_projects ?? 50);
  const versionRetentionDays = -1; // Unlimited under the organization retention policy
  const maxConcurrentEditors = Number(row.custom_max_editors ?? tier?.max_concurrent_editors ?? 20);
  const rateLimitRpm = Number(row.custom_rate_limit ?? tier?.rate_limit_rpm ?? 300);

  return {
    tierId: tier?.id || 'team',
    tierName: tier?.name || 'Organization Team Policy',
    quotaMode: 'policy',
    ownerId: row.owner_id ?? null,
    totalStorageMb,
    totalStorageBytes: totalStorageMb * 1024 * 1024,
    maxFileSizeMb,
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    maxActiveProjects,
    versionRetentionDays,
    maxConcurrentEditors,
    rateLimitRpm,
    isCustom: Boolean(
      row.custom_storage_mb != null ||
      row.custom_max_file_mb != null ||
      row.custom_max_projects != null ||
      row.custom_max_editors != null ||
      row.custom_rate_limit != null
    ),
  };
}

export function publicUser(row: Record<string, any> | null | undefined): PublicUserView | null {
  if (!row) return null;
  const emails = db.prepare('SELECT id, address, verified, primary_ FROM emails WHERE user_id = ? ORDER BY primary_ DESC, created ASC').all(row.id) as Record<string, any>[];
  const quotas = getUserQuotas(row);
  return {
    id: String(row.id),
    name: String(row.name),
    avatar: row.avatar ? String(row.avatar) : null,
    status: String(row.status),
    created: Number(row.created),
    modified: Number(row.modified),
    mfa_enabled: Boolean(row.mfa_enabled),
    is_admin: Boolean(row.is_admin),
    disabled: Boolean(row.disabled),
    tier_id: row.tier_id ? String(row.tier_id) : 'standard',
    custom_storage_mb: row.custom_storage_mb != null ? Number(row.custom_storage_mb) : null,
    custom_max_file_mb: row.custom_max_file_mb != null ? Number(row.custom_max_file_mb) : null,
    custom_max_projects: row.custom_max_projects != null ? Number(row.custom_max_projects) : null,
    custom_max_editors: row.custom_max_editors != null ? Number(row.custom_max_editors) : null,
    custom_rate_limit: row.custom_rate_limit != null ? Number(row.custom_rate_limit) : null,
    quotas,
    email: (emails.find((e) => e.primary_)?.address ?? emails[0]?.address ?? null) as string | null,
    emails: emails.map((e) => ({
      id: String(e.id),
      address: String(e.address),
      verified: Boolean(e.verified),
      primary: Boolean(e.primary_),
    })),
  };
}

export function editorUserView(row: Record<string, any> | null | undefined): EditorUserView | null {
  if (!row) return null;
  const emails = db.prepare('SELECT id, address, verified, primary_ FROM emails WHERE user_id = ? ORDER BY primary_ DESC, created ASC').all(row.id) as Record<string, any>[];
  const primaryEmail = emails.find((e) => e.primary_) ?? emails[0] ?? null;
  return {
    id: String(row.id),
    name: String(row.name),
    avatar: row.avatar ? String(row.avatar) : null,
    status: String(row.status),
    created: Number(row.created),
    modified: Number(row.modified),
    is_admin: Boolean(row.is_admin),
    disabled: Boolean(row.disabled),
    mfa_enabled: Boolean(row.mfa_enabled),
    email: primaryEmail ? {
      id: String(primaryEmail.id),
      address: String(primaryEmail.address),
      confirmed: Boolean(primaryEmail.verified),
      primary: true,
      __typename: 'Email',
    } : null,
    emails: emails.map((e) => ({
      id: String(e.id),
      address: String(e.address),
      confirmed: Boolean(e.verified),
      verified: Boolean(e.verified),
      primary: Boolean(e.primary_),
      __typename: 'Email',
    })),
    telemetryLevel: 'ANONYMIZED',
    emailOptin: false,
    __typename: 'User',
  };
}

// ---- a user's row, as most requests ask for it ----------------------------------------------------
// Read on every request of that user, and changed only by a write to an account or team table,
// which the database layer counts (getMirrorVersion). So the row is kept by id for as long as
// that count stands still, and handed out as a copy, as fresh as a row read would be. Nothing
// is kept of a read made inside a transaction.
type CachedUser = { row: Record<string, any> | null; version: number };
const userCache = new Map<string, CachedUser>();
const USER_CACHE_MAX = 50_000;

export function findById(id: string | null | undefined): Record<string, any> | null {
  if (!id) return null;
  const version = getMirrorVersion();
  const inTx = inTransaction();
  const cached = inTx ? undefined : userCache.get(id);
  if (cached && cached.version === version) return cached.row ? { ...cached.row } : null;
  const row = (db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, any> | null) ?? null;
  if (!inTx) {
    if (userCache.size >= USER_CACHE_MAX) userCache.delete(userCache.keys().next().value as string);
    userCache.set(id, { row, version });
  }
  return row ? { ...row } : null;
}

export function findByEmail(address: string): Record<string, any> | null {
  return (db.prepare(`
    SELECT u.* FROM users u JOIN emails e ON e.user_id = u.id
    WHERE e.address = ? COLLATE NOCASE LIMIT 1
  `).get(address) as Record<string, any> | null) ?? null;
}

export function emailTaken(address: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM emails WHERE address = ? COLLATE NOCASE').get(address));
}

export function normalizeEmail(address: string | null | undefined): string {
  return String(address ?? '').trim().toLowerCase();
}

/** The address of a user reference embedded in state. Its `email` is an address;
 *  older state stored a whole Email object there instead. */
export function emailAddressOf(user: any): string {
  const email = user?.email;
  return typeof email === 'string' ? email : String(email?.address ?? '');
}

export function validEmail(address: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) && address.length <= 254;
}

export interface CreateUserInput {
  email: string;
  password?: string;
  name?: string;
}

export interface CreateUserOptions {
  forceAdmin?: boolean;
  requireEmpty?: boolean;
}

/**
 * Create a new user account.
 */
export async function createUser({ email, password = '', name }: CreateUserInput, ip: string | null, options: CreateUserOptions = {}): Promise<Record<string, any> | null> {
  const address = normalizeEmail(email);
  if (!validEmail(address)) throw httpError(400, 'INVALID_EMAIL', 'The email address is invalid.');
  // Hash before the taken-check: everything from that check to the INSERT below runs
  // without yielding, so two concurrent signups cannot both pass it.
  const { hash, salt } = await hashPasswordAsync(password);
  if (emailTaken(address)) throw httpError(409, 'EMAIL_TAKEN', 'This email address is already registered.');
  const id = newId('u');
  const ts = now();
  let makeAdmin = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (options.requireEmpty) {
      const n = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as any)?.n ?? 0);
      if (n > 0) throw httpError(409, 'ALREADY_SETUP', 'This instance is already set up.');
    }
    db.prepare(`INSERT INTO users (id,name,avatar,password_hash,password_salt,status,created,modified)
                VALUES (?,?,?,?,?,?,?,?)`).run(id, name || address.split('@')[0], null, hash, salt, 'active', ts, ts);
    db.prepare('INSERT INTO emails (id,user_id,address,verified,primary_,created) VALUES (?,?,?,?,?,?)')
      .run(newId('e'), id, address, 0, 1, ts);
    // bootstrap: explicit setup, the configured admin address, or the very first account
    const userCount = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as any)?.n ?? 0);
    makeAdmin = Boolean(options.forceAdmin)
      || Boolean(config.adminEmail && address === config.adminEmail)
      || Boolean(config.firstUserIsAdmin && userCount === 1);
    if (makeAdmin) db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  audit(id, 'user.created', { email: address, admin: makeAdmin }, ip);
  return findById(id);
}

export async function authenticateAsync(email: string, password: string): Promise<Record<string, any> | null> {
  const user = findByEmail(normalizeEmail(email));
  if (user?.status !== 'active' || user.disabled) return null;
  if (!(await verifyPasswordAsync(password, String(user.password_hash), String(user.password_salt)))) return null;
  return user;
}

export async function setPassword(userId: string, password: string, ip: string | null = null): Promise<void> {
  const { hash, salt } = await hashPasswordAsync(password);
  db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, modified = ? WHERE id = ?').run(hash, salt, now(), userId);
  audit(userId, 'password.changed', null, ip);
}

export function updateProfile(userId: string, { name, avatar }: { name?: string; avatar?: string | null }, ip: string | null = null): Record<string, any> | null {
  const fields: string[] = [];
  const values: any[] = [];
  if (name !== undefined) { fields.push('name = ?'); values.push(String(name).slice(0, 200)); }
  if (avatar !== undefined) { fields.push('avatar = ?'); values.push(avatar || null); }
  if (!fields.length) return findById(userId);
  fields.push('modified = ?'); values.push(now());
  db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...values, userId);
  audit(userId, 'user.updated', { fields: Object.keys({ name, avatar }) }, ip);
  return findById(userId);
}

export function deleteUser(userId: string, ip: string | null = null): void {
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  audit(null, 'user.deleted', { userId }, ip);
}

// ---- emails ----

export function addEmail(userId: string, address: string, ip: string | null): { id: string; address: string; verified: boolean; primary: boolean } {
  const addr = normalizeEmail(address);
  if (!validEmail(addr)) throw httpError(400, 'INVALID_EMAIL', 'The email address is invalid.');
  if (emailTaken(addr)) throw httpError(409, 'EMAIL_TAKEN', 'This email address is already in use.');
  const id = newId('e');
  db.prepare('INSERT INTO emails (id,user_id,address,verified,primary_,created) VALUES (?,?,?,?,?,?)')
    .run(id, userId, addr, 0, 0, now());
  audit(userId, 'email.added', { address: addr }, ip);
  return { id, address: addr, verified: false, primary: false };
}

export function verifyEmail(userId: string, emailId: string, ip: string | null): void {
  const row = db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(emailId, userId);
  if (!row) throw httpError(404, 'EMAIL_NOT_FOUND', 'Email not found.');
  db.prepare('UPDATE emails SET verified = 1 WHERE id = ?').run(emailId);
  audit(userId, 'email.verified', { address: (row as any).address }, ip);
}

export function setPrimaryEmail(userId: string, emailId: string, ip: string | null): void {
  const row = db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(emailId, userId);
  if (!row) throw httpError(404, 'EMAIL_NOT_FOUND', 'Email not found.');
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE emails SET primary_ = 0 WHERE user_id = ?').run(userId);
    db.prepare('UPDATE emails SET primary_ = 1 WHERE id = ?').run(emailId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(userId, 'email.primary', { address: (row as any).address }, ip);
}

export function removeEmail(userId: string, emailId: string, ip: string | null): void {
  const rows = db.prepare('SELECT * FROM emails WHERE user_id = ?').all(userId) as Record<string, any>[];
  if (rows.length <= 1) throw httpError(400, 'LAST_EMAIL', 'You cannot remove your only email address.');
  const row = rows.find((r) => r.id === emailId);
  if (!row) throw httpError(404, 'EMAIL_NOT_FOUND', 'Email not found.');
  db.prepare('DELETE FROM emails WHERE id = ?').run(emailId);
  if (row.primary_) {
    const next = db.prepare('SELECT id FROM emails WHERE user_id = ? ORDER BY created ASC LIMIT 1').get(userId) as Record<string, any> | null;
    if (next) db.prepare('UPDATE emails SET primary_ = 1 WHERE id = ?').run(next.id);
  }
  audit(userId, 'email.removed', { address: row.address }, ip);
}

// ---- verification / reset tokens ----

export function issueVerificationToken(userId: string, purpose: string, extra: { email?: any; ttlMs?: number } = {}): string {
  const token = newToken(32);
  db.prepare(`INSERT INTO verification_tokens (id,user_id,purpose,token_hash,email,expires,created)
              VALUES (?,?,?,?,?,?,?)`)
    .run(newId('v'), userId, purpose, sha256(token), extra.email ? String(extra.email) : null, now() + (extra.ttlMs ?? 24 * 3600 * 1000), now());
  return token;
}

export function consumeVerificationToken(token: string, purpose: string): Record<string, any> | null {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM verification_tokens WHERE token_hash = ? AND purpose = ?')
    .get(sha256(token), purpose) as Record<string, any> | undefined;
  if (!row) return null;
  if (row.used) return null;
  if (Number(row.expires) < now()) return null;
  db.prepare('UPDATE verification_tokens SET used = 1 WHERE id = ?').run(row.id);
  return row;
}

// ---- small helper ----

export interface HttpError extends Error {
  status: number;
  code: string;
}

export function httpError(status: number, code: string, message: string): HttpError {
  const err = new Error(message) as HttpError;
  err.status = status;
  err.code = code;
  return err;
}

// ---- MFA (TOTP) ----
export function startMfa(userId: string): string {
  const secret = newTotpSecret();
  db.prepare('UPDATE users SET mfa_secret = ?, mfa_enabled = 0 WHERE id = ?').run(secret, userId);
  return secret;
}

/**
 * Finish enrolment. `codes` lets the caller persist backup codes it has already
 * shown the user (the editor generates them up front); without it fresh codes
 * are minted and returned.
 */
export function confirmMfa(userId: string, code: string, ip: string | null, codes: string[] | null = null): string[] {
  const user = findById(userId);
  if (!user?.mfa_secret) throw httpError(400, 'MFA_NOT_STARTED', 'Start MFA enrolment first.');
  if (!verifyTotp(String(user.mfa_secret), code)) throw httpError(400, 'MFA_CODE_INVALID', 'That code is not valid.');
  const issued = Array.isArray(codes) && codes.length ? codes : makeBackupCodes();
  const hashed = issued.map((c) => hashBackup(c));
  db.prepare('UPDATE users SET mfa_enabled = 1, mfa_backup = ? WHERE id = ?').run(JSON.stringify(hashed), userId);
  audit(userId, 'mfa.enabled', null, ip);
  // plaintext backup codes are shown exactly once
  return issued;
}

export function disableMfa(userId: string, ip: string | null): void {
  db.prepare('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_backup = NULL WHERE id = ?').run(userId);
  audit(userId, 'mfa.disabled', null, ip);
}

/** Accepts a TOTP code or a single-use backup code. */
export function checkSecondFactor(user: Record<string, any>, code: string, ip: string | null): boolean {
  if (!user.mfa_enabled) return true;
  if (verifyTotp(String(user.mfa_secret), code)) return true;
  let hashed: string[] = [];
  try { hashed = JSON.parse(user.mfa_backup ?? '[]'); } catch { hashed = []; }
  const idx = hashed.indexOf(hashBackup(String(code ?? '').toUpperCase()));
  if (idx >= 0) {
    hashed.splice(idx, 1);
    db.prepare('UPDATE users SET mfa_backup = ? WHERE id = ?').run(JSON.stringify(hashed), user.id);
    audit(user.id, 'mfa.backup_code_used', { remaining: hashed.length }, ip);
    return true;
  }
  return false;
}

export function mfaStatus(user: Record<string, any>): { enabled: boolean; backup_codes_remaining: number } {
  return {
    enabled: Boolean(user.mfa_enabled),
    backup_codes_remaining: (() => {
      try { return JSON.parse(user.mfa_backup ?? '[]').length; } catch { return 0; }
    })(),
  };
}
