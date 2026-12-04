/**
 * The signed-in user's own account: settings, emails, terms, multi-factor authentication, password,
 * feedback, and deleting the account. Nothing here acts on anyone else, so being signed in is what
 * each operation needs; what an operation asks beyond that — a password, a code — it asks itself.
 */
import { withPolicy, type OperationTable, type Policy } from '../operation.js';

/** What these operations act on: the caller. */
const POLICY = {
  EditSettingsMutation: { scope: 'user' },
  AddEmailMutation: { scope: 'user' },
  PromoteEmailMutation: { scope: 'user' },
  DeleteEmailMutation: { scope: 'user' },
  AcceptTos: { scope: 'user' },
  HeadsUpAcknowledgeMutation: { scope: 'user' },
  SetUserInfoSource: { scope: 'user' },
  ClearUserInfoSource: { scope: 'user' },
  BeginMfaEnrollment: { scope: 'user' },
  ConfirmMfaEnrollment: { scope: 'user' },
  DisableMfa: { scope: 'user' },
  RegenerateBackupCodes: { scope: 'user' },
  ConfirmRegenerateBackupCodes: { scope: 'user' },
  BeginMfaTotpChange: { scope: 'user' },
  ConfirmMfaTotpChange: { scope: 'user' },
  AddPassword: { scope: 'user' },
  AddNative: { scope: 'user' },
  DeleteUserMutation: { scope: 'user' },
  CancelSubscription: { scope: 'user' },
  EditUserMutation: { scope: 'user' },
  SubmitFeedback: { scope: 'user' },
} satisfies Record<string, Policy>;

export function createUserResolvers(deps: Record<string, any>): OperationTable {
  const {
      USER_ID, authUserRow, checkPassword, cryptoModule, deleteAccount, emailView, genId,
      getAuthDb, hashPasswordAsync, log, logConfirmationLink, mfa, mfaPending,
      mfaSupportRecovery, mfaView, now, persistState, project, state, userEmails,
      verifyPasswordAsync
  } = deps;

  return withPolicy(POLICY, {
  "EditSettingsMutation":   async (vars, { me }) => {
          if (vars.userSettings !== undefined) me.settings = vars.userSettings;
          // Only the user's own settings are stored. The project settings this mutation
          // carries used to go into the old single-project state copy, which nothing
          // read back (every project serves its own `settings`), so they are echoed.
          persistState();
          return { data: { updateUser: { settings: me.settings, __typename: 'User' }, updateProject: { settings: vars.projectSettings ?? project()?.settings ?? '{}', __typename: 'Project' } } };
        // ---- account: emails, password, deletion ----
        // The editor's settings page uses these mutations. `DetailedEmailFields` is
        // { id address confirmed primary academic sso }.
  },
  "AddEmailMutation":   async (vars, { me, reqUserId }) => {

          const u = me;
          const address = String(vars.email ?? '').trim().toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
            return { data: null, errors: [{ message: 'The email address is invalid.' }] };
          }
          const all = userEmails(reqUserId);
          if (all.some((e) => e.address.toLowerCase() === address)) {
            return { data: null, errors: [{ message: 'This email address is already added.' }] };
          }
          const email = {
            id: genId(11), address, confirmed: false,
            primary: all.length === 0, academic: false, sso: null, __typename: 'Email',
            _token: genId(24),
          };
          u.emails = [...all, email];
          if (email.primary) u.email = email;
          persistState();
          try {
            const adb = getAuthDb();
            if (adb) {
              // the account this editor session belongs to, not "the first admin":
              // the old lookup attached emails to whichever admin sorted first,
              // which put one person's address on another person's account
              const targetUid = u.id;
              const exists = adb.prepare("SELECT 1 FROM emails WHERE address = ? COLLATE NOCASE").get(address);
              if (!exists) {
                adb.prepare("INSERT INTO emails (id, user_id, address, verified, primary_, created) VALUES (?,?,?,0,?,?)")
                  .run(email.id, targetUid, address, email.primary ? 1 : 0, now());
              }
            }
          } catch (e) { log(`auth db email sync error: ${e.message}`); }
          logConfirmationLink(email);
          return { data: { addEmail: emailView(email) } };
  },
  "PromoteEmailMutation":   async (vars, { me, reqUserId }) => {

          const u = me;
          const all = userEmails(reqUserId);
          const target = all.find((e) => (vars.email && e.address.toLowerCase() === String(vars.email).toLowerCase()) || (vars.id && e.id === vars.id));
          if (!target) return { data: null, errors: [{ message: 'Email not found.' }] };
          const updatedTarget = { ...target, primary: true };
          const others = all.filter((e) => e.id !== target.id).map((e) => ({ ...e, primary: false }));
          u.emails = [updatedTarget, ...others];
          u.email = updatedTarget;
          persistState();
          try {
            const adb = getAuthDb();
            if (adb) {
              adb.prepare("UPDATE emails SET primary_ = CASE WHEN address = ? COLLATE NOCASE THEN 1 ELSE 0 END WHERE user_id = ?")
                .run(target.address, u.id);
              adb.prepare("UPDATE users SET modified = ? WHERE id = ?").run(Date.now(), u.id);
            }
          } catch (e) { log(`auth db promote email sync error: ${e.message}`); }
          // The client writes the result into the cache as the new `user.email`
          // (DETAILED_EMAIL_FRAGMENT), so return the projected Email — never the
          // raw state object, which still carries the private `_token`.
          return { data: { promoteEmail: emailView(u.email) } };
  },
  "DeleteEmailMutation":   async (vars, { me, reqUserId }) => {
{
          const u = me;
          const all = userEmails(reqUserId);
          if (all.length <= 1) return { data: null, errors: [{ message: 'You cannot remove your only email address.' }] };
          const target = all.find((e) => e.address.toLowerCase() === String(vars.email ?? '').toLowerCase());
          if (!target) return { data: null, errors: [{ message: 'Email not found.' }] };
          // The settings page only offers "delete" for a non-primary address, and
          // its cache update only rewrites `user.emails` — so removing the primary
          // would leave `user.email` dangling. Refuse it, like typst.app does.
          if (target.primary) {
            return {
              data: null,
              errors: [{ message: 'Promote another email address before deleting this one.' }],
            };
          }
          u.emails = all.filter((e) => e.id !== target.id);
          persistState();
          try {
            const adb = getAuthDb();
            if (adb) {
              adb.prepare("DELETE FROM emails WHERE address = ? COLLATE NOCASE").run(target.address);
            }
          } catch (e) { log(`auth db delete email sync error: ${e.message}`); }
          // `deleteEmail` returns the ID of the removed address, not a boolean: the
          // client does listRemover(cache, identify({__typename:"Email", id})), so
          // `true` matches no cache entry and the row stays on screen until reload.
          return { data: { deleteEmail: target.id } };
        }
        // ---- project sharing -------------------------------------------------
  },
  "AcceptTos":   async (vars, { me }) => {

          // `acceptTermsChangeEarly` is the current terms version after accepting
          me.terms = { version: vars.version ?? 0, state: 'ACCEPTED', __typename: 'TermsInfo' };
          persistState();
          return { data: { acceptTermsChangeEarly: me.terms.version } };
  },
  "HeadsUpAcknowledgeMutation":   async (vars, { me }) => {

          const u = me;
          u.headsUp = (u.headsUp ?? []).filter((h) => h.id !== vars.id);
          if (vars.data) {
            u.headsUpData = u.headsUpData ?? {};
            try { u.headsUpData[vars.id] = JSON.parse(vars.data); } catch { u.headsUpData[vars.id] = vars.data; }
          }
          persistState();
          return { data: { acknowledgeHeadsUp: { id: vars.id, __typename: 'HeadsUp' } } };
  },
  "SetUserInfoSource":   async (vars, { me }) => {

          const u = me;
          const team = (me.teams ?? []).find((t) => t.id === vars.providerId);
          u.userInfoSource = team
            ? { id: team.id, name: team.name, provider: { id: team.id, team: { id: team.id, name: team.name } }, __typename: 'UserInfoSource' }
            : null;
          persistState();
          return {
            data: {
              setUserInfoSource: {
                id: u.id, name: u.name, avatar: u.avatar ?? null,
                userInfoSource: u.userInfoSource, __typename: 'User',
              },
            },
          };
  },
  "ClearUserInfoSource":   async (_vars, { me }) => {
          me.userInfoSource = null;
          persistState();
          return {
            data: {
              clearUserInfoSource: {
                id: me.id, name: me.name, avatar: me.avatar ?? null,
                userInfoSource: null, __typename: 'User',
              },
            },
          };
    
        // ---- files -----------------------------------------------------------
  },
  "BeginMfaEnrollment":   async (vars, { reqUserId }) => {

          // Two-factor enrolment: verify the password, mint a TOTP secret, and hand
          // the client the otpauth URI plus the one-time backup codes.
          const { ok: passwordOk } = await checkPassword(vars.password, reqUserId);
          if (!passwordOk) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          const row = authUserRow(reqUserId);
          if (!row) return { data: null, errors: [{ message: 'No account to enrol.' }] };
          const users = await mfa();
          const { otpauthUrl, backupCodes } = await cryptoModule();
          const secret = users.startMfa(row.id);
          const codes = backupCodes(10);
          // shown to the user now, stored (hashed) only when they confirm a code
          mfaPending.set(row.id, codes);
          log(`  mfa enrolment started for ${row.id}`);
          return {
            data: {
              beginMfaEnrollment: {
                totp: { secret, otpauthUri: otpauthUrl(secret, row.email ?? row.name ?? 'typst'), __typename: 'MfaTotp' },
                backupCodes: codes,
                __typename: 'MfaEnrollment',
              },
            },
          };
  },
  "ConfirmMfaEnrollment":   async (vars, { reqUserId }) => {

          const row = authUserRow(reqUserId);
          if (!row) return { data: null, errors: [{ message: 'No account to enrol.' }] };
          const users = await mfa();
          const pending = mfaPending.get(row.id);
          const codes = Array.isArray(vars.backupCodes) && vars.backupCodes.length ? vars.backupCodes : pending;
          try {
            users.confirmMfa(row.id, String(vars.code ?? ''), null, codes);
          } catch (e) {
            return { data: null, errors: [{ message: e.message || 'That code is not valid.' }] };
          }
          mfaPending.delete(row.id);
          if (vars.allowSupportRecovery !== undefined) {
            mfaSupportRecovery.set(row.id, Boolean(vars.allowSupportRecovery));
          }
          persistState();
          return { data: { confirmMfaEnrollment: mfaView(authUserRow(reqUserId)) } };
  },
  "DisableMfa":   async (vars, { reqUserId }) => {

          const { ok: passwordOk, row } = await checkPassword(vars.password, reqUserId);
          if (!passwordOk) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          if (!row) return { data: null, errors: [{ message: 'No account.' }] };
          const users = await mfa();
          if (!users.checkSecondFactor(row, String(vars.code ?? ''), null)) {
            return { data: null, errors: [{ message: 'That code is not valid.' }] };
          }
          users.disableMfa(row.id, null);
          persistState();
          return { data: { disableMfa: true } };
  },
  "RegenerateBackupCodes":   async (vars, { reqUserId }) => {

          const { ok: passwordOk, row } = await checkPassword(vars.password, reqUserId);
          if (!passwordOk) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          if (!row?.mfa_enabled) return { data: null, errors: [{ message: 'Two-factor authentication is not enabled.' }] };
          const { checkSecondFactor } = await mfa();
          if (!checkSecondFactor(row, String(vars.code ?? ''), null)) {
            return { data: null, errors: [{ message: 'That code is not valid.' }] };
          }
          const { backupCodes } = await cryptoModule();
          mfaPending.set(row.id, backupCodes(10));
          return { data: { regenerateBackupCodes: true } };
  },
  "ConfirmRegenerateBackupCodes":   async (vars, { reqUserId }) => {

          const row = authUserRow(reqUserId);
          if (!row) return { data: null, errors: [{ message: 'No account.' }] };
          const codes = Array.isArray(vars.backupCodes) && vars.backupCodes.length
            ? vars.backupCodes
            : mfaPending.get(row.id) ?? [];
          const { sha256 } = await cryptoModule();
          try {
            getAuthDb()?.prepare('UPDATE users SET mfa_backup = ? WHERE id = ?')
              .run(JSON.stringify(codes.map((c) => sha256(String(c).toUpperCase()))), row.id);
          } catch (e) { log(`  mfa backup update failed: ${e.message}`); }
          mfaPending.delete(row.id);
          return { data: { confirmRegenerateBackupCodes: mfaView(authUserRow(reqUserId) ?? row) } };
  },
  "BeginMfaTotpChange":   async (vars, { reqUserId }) => {

          const { ok: passwordOk, row } = await checkPassword(vars.password, reqUserId);
          if (!passwordOk) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          if (!row?.mfa_enabled) return { data: null, errors: [{ message: 'Two-factor authentication is not enabled.' }] };
          const { checkSecondFactor } = await mfa();
          if (!checkSecondFactor(row, String(vars.code ?? ''), null)) {
            return { data: null, errors: [{ message: 'That code is not valid.' }] };
          }
          const users = await mfa();
          const { otpauthUrl } = await cryptoModule();
          const secret = users.startMfa(row.id);
          return {
            data: {
              beginMfaTotpChange: {
                secret, otpauthUri: otpauthUrl(secret, row.email ?? row.name ?? 'typst'), __typename: 'MfaTotp',
              },
            },
          };
  },
  "ConfirmMfaTotpChange":   async (vars, { reqUserId }) => {

          const row = authUserRow(reqUserId);
          if (!row) return { data: null, errors: [{ message: 'No account.' }] };
          const users = await mfa();
          try {
            users.confirmMfa(row.id, String(vars.code ?? ''), null, mfaPending.get(row.id));
          } catch (e) {
            return { data: null, errors: [{ message: e.message || 'That code is not valid.' }] };
          }
          mfaPending.delete(row.id);
          return { data: { confirmMfaTotpChange: mfaView(authUserRow(reqUserId) ?? row) } };
  },
  "AddPassword":   async (vars, { me }) => {

          const u = me;
          if (!vars.newPassword || vars.newPassword.length < 8) {
            return { data: null, errors: [{ message: 'Password must be at least 8 characters.' }] };
          }
          // A password is added to an account that has none; one that has a password is changed,
          // with the old one (EditUserMutation).
          const existing = getAuthDb()?.prepare('SELECT password_hash FROM users WHERE id = ?').get(u.id);
          if (existing?.password_hash) {
            return { data: null, errors: [{ message: 'This account has a password already. Change it in your account settings.' }] };
          }
          u.hasPassword = true;
          try {
            const adb = getAuthDb();
            if (adb) {
              const { hash, salt } = await hashPasswordAsync(vars.newPassword);
              adb.prepare("UPDATE users SET password_hash = ?, password_salt = ?, modified = ? WHERE id = ?")
                .run(hash, salt, now(), u.id);
            }
          } catch (e) { log(`auth db addPassword error: ${e.message}`); }
          persistState();
          return { data: { addPassword: { id: u.id, hasPassword: true, __typename: 'User' } } };
  },
  "AddNative":   async (vars, { me }) => {

          const u = me;
          if (!vars.password || vars.password.length < 8) {
            return { data: null, errors: [{ message: 'Password must be at least 8 characters.' }] };
          }
          // A password is added to an account that has none; one that has a password is changed,
          // with the old one (EditUserMutation).
          const existing = getAuthDb()?.prepare('SELECT password_hash FROM users WHERE id = ?').get(u.id);
          if (existing?.password_hash) {
            return { data: null, errors: [{ message: 'This account has a password already. Change it in your account settings.' }] };
          }
          u.hasPassword = true;
          try {
            const adb = getAuthDb();
            if (adb) {
              const { hash, salt } = await hashPasswordAsync(vars.password);
              adb.prepare("UPDATE users SET password_hash = ?, password_salt = ?, modified = ? WHERE id = ?")
                .run(hash, salt, now(), u.id);
            }
          } catch (e) { log(`auth db addNative error: ${e.message}`); }
          persistState();
          return { data: { addNative: true } };
  },
  "DeleteUserMutation":   async (vars, { me, reqUserId }) => {

          if (!vars.password) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          const uid = reqUserId || me?.id;
          if (!uid) return { data: null, errors: [{ message: 'Not authenticated.' }] };
          const { ok: passwordOk, row: authUser } = await checkPassword(vars.password, uid);
          if (!passwordOk) return { data: null, errors: [{ message: 'The password is incorrect.' }] };
          const isAdmin = Boolean(authUser ? authUser.is_admin : me?.is_admin);
          if (isAdmin) {
            return {
              data: null,
              errors: [{ message: 'Administrator accounts cannot be deleted in the editor. Please change the user role in the Admin Console first.' }]
            };
          }
          log(`  ACCOUNT DELETION requested for ${uid} (${authUser?.name || uid})`);
          deleteAccount(uid);
          return { data: { deleteUser: true } };
  },
  "CancelSubscription":   async (_vars, { me }) => {

          // Real accounts cancel through Paddle; locally we simply drop the
          // subscription so flows gated on "is subscribed" (e.g. account deletion)
          // can proceed.
          me.subscriptions = [];
          persistState();
          log('  subscription cancelled locally');
          // the client reads this as a date (`new Date(result)`), not a boolean
          return { data: { cancelSubscription: new Date(now()).toISOString() } };
  },
  "EditUserMutation":   async (vars, { me }) => {

          const u = me;
          if (vars.name !== undefined) {
            u.name = vars.name;
            try {
              const adb = getAuthDb();
              if (adb) {
                adb.prepare("UPDATE users SET name = ?, modified = ? WHERE id = ?").run(vars.name, now(), u.id);
              }
            } catch (e) { log(`auth db name update error: ${e.message}`); }
          }
          if (vars.telemetryLevel !== undefined) u.telemetryLevel = vars.telemetryLevel;
          if (vars.settings !== undefined) u.settings = vars.settings;
          if (vars.emailOptin !== undefined) u.emailOptin = vars.emailOptin;
          if (vars.occupations !== undefined) u.occupations = vars.occupations;
          if (vars.allowNonNativePersonalAccess !== undefined) u.allowNonNativePersonalAccess = vars.allowNonNativePersonalAccess;
          if (vars.passwords) {
            const { oldPassword, newPassword } = vars.passwords;
            if (!newPassword || newPassword.length < 8) {
              return { data: null, errors: [{ message: 'Password must be at least 8 characters.' }] };
            }
            try {
              const adb = getAuthDb();
              if (adb) {
                const userRow = adb.prepare("SELECT * FROM users WHERE id = ?").get(u.id);
                const currentOk = oldPassword && await verifyPasswordAsync(oldPassword, userRow.password_hash, userRow.password_salt);
                if (userRow?.password_hash && !currentOk) {
                  return { data: null, errors: [{ message: 'The old password is incorrect.' }] };
                }
                const { hash, salt } = await hashPasswordAsync(newPassword);
                adb.prepare("UPDATE users SET password_hash = ?, password_salt = ?, modified = ? WHERE id = ?")
                  .run(hash, salt, now(), u.id);
                u.hasPassword = true;
              }
            } catch (e) { log(`auth db password update error: ${e.message}`); }
          }
          persistState();
          return { data: { updateUser: { id: u.id, name: u.name, email: u.email, emailOptin: u.emailOptin ?? false, telemetryLevel: u.telemetryLevel, settings: u.settings, occupations: u.occupations ?? null, allowNonNativePersonalAccess: u.allowNonNativePersonalAccess ?? null, __typename: 'User' } } };
  },
  "SubmitFeedback":   async (vars, { me }) => {

          // the feedback dialog: stored locally, shown in the admin console
          const entry = {
            id: genId(11), content: vars.content ?? '', mood: vars.mood ?? null,
            created: now(), user: { id: USER_ID, name: me.name ?? 'Jack', __typename: 'User' },
            __typename: 'Feedback',
          };
          state.feedback = [...(state.feedback ?? []), entry];
          persistState();
          log(`  feedback received (${entry.content.length} chars)`);
          return { data: { submitFeedback: true } };
  },
  });
}
