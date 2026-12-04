/**
 * First-run setup.
 *
 * A brand-new instance has no accounts, so there is nobody who could sign in to
 * create the first administrator. `setupStatus()` detects that state and the
 * wizard at `/setup` creates the initial administrator explicitly (instead of
 * relying on "whoever signs up first").
 */
import { db, audit } from './db.js';
import { config } from './config.js';
import { createUser, httpError, publicUser, type PublicUserView } from './users.js';
import { createSession } from './sessions.js';
import { passwordProblem } from './http.js';

export function userCount(): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as any)?.n ?? 0);
}

export interface SetupStatus {
  needsSetup: boolean;
  userCount: number;
  adminEmail: string | null;
}

export function setupStatus(): SetupStatus {
  const n = userCount();
  return {
    needsSetup: n === 0,
    userCount: n,
    // surface the configured bootstrap address so the wizard can prefill it
    adminEmail: config.adminEmail || null,
  };
}

/**
 * Creates the first administrator. Refused as soon as any account exists, so the
 * endpoint cannot be used to mint extra admins after installation.
 *
 * The count check and the insert run in one transaction to close the race where
 * two setup requests arrive simultaneously.
 */
export async function createFirstAdmin(
  { email, password, name }: { email: string; password?: string; name?: string },
  ip: string | null
): Promise<Record<string, any>> {
  if (!setupStatus().needsSetup) {
    throw httpError(409, 'ALREADY_SETUP', 'This instance is already set up.');
  }
  const problem = passwordProblem(password);
  if (problem) throw httpError(400, 'WEAK_PASSWORD', problem);

  // createUser performs the emptiness check inside the same transaction as the
  // insert, so concurrent setup requests cannot both succeed.
  const user = await createUser(
    { email, password: password || '', name: name || 'Administrator' },
    ip,
    { forceAdmin: true, requireEmpty: true },
  );
  if (!user) throw httpError(500, 'CREATE_ADMIN_FAILED', 'Failed to create administrator account.');
  audit(user.id, 'setup.completed', { email: String(email).toLowerCase() }, ip);
  return user;
}

export interface SetupSessionResult {
  token: string;
  expires: number;
  user: PublicUserView | null;
}

/** Issues a session for the freshly created admin (same response shape as signup). */
export function startSetupSession(
  user: Record<string, any>,
  { ip, userAgent }: { ip: string | null; userAgent?: string | null }
): SetupSessionResult {
  const { token, expires } = createSession(user.id, { ip, userAgent });
  return { token, expires, user: publicUser(user) };
}
