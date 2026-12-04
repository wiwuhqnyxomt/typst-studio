/**
 * Teams: who is of them and in what role, their invitations, their name and avatar, their mail
 * domains and sign-on policy. Changing any of that takes being the team's administrator; an
 * invitation is accepted or declined by the one it was sent to; a team is made by whoever asks.
 */
import { withPolicy, type OperationTable, type Policy } from '../operation.js';
import { teamVariable } from '../targets.js';
import { config } from '../../auth/config.js';
import { safeId } from '../../common/security.js';
import { ownerWith } from '../../editor/project-shape.js';

const notFound = () => ({ data: null, errors: [{ message: 'Team not found.' }] });

const administered = { scope: 'team', grant: 'admin', target: teamVariable, missing: notFound } as const;
const invited = { scope: 'team', grant: 'invitation', target: teamVariable, missing: notFound } as const;

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  TeamMemberEditMutation: administered,
  TeamMemberDeleteMutation: administered,
  AddTeamDomainMutation: administered,
  DeleteTeamDomainMutation: administered,
  RerollTeamDomainTokenMutation: administered,
  TryVerifyTeamDomainMutation: administered,
  UpdateTeamIdpAccessPolicyMutation: administered,
  TeamInvitationAcceptMutation: invited,
  TeamInvitationDeclineMutation: invited,
  CreateTeamMutation: { scope: 'user' },
  TeamEditMutation: administered,
  TeamDeleteMutation: administered,
  TeamMemberInviteMutation: administered,
  TeamResendInvitationMutation: administered,
  TeamRevokeInvitationMutation: administered,
} satisfies Record<string, Policy>;

export function createTeamResolvers(deps: Record<string, any>): OperationTable {
  const {
    DATA,
    addTeamInvitation,
    fs,
    genId,
    getAuthDb,
    log,
    markProject,
    markProjectGone,
    markTeamGone,
    now,
    path,
    persistState,
    eraseProjects,
    projectIndex,
    state,
    syncCurrentUser,
    teamInvitations,
    teamsFromAuthDb,
    userEmails
  } = deps;

  return withPolicy(POLICY, {
    TeamMemberEditMutation: async (vars, { me, reqUserId }) => {
      syncCurrentUser(reqUserId);
      if (vars.userId === me.id) {
        return { data: null, errors: [{ message: 'You cannot change your own role.' }] };
      }
      const adb = getAuthDb();
      if (adb) {
        const target = adb
          .prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?')
          .get(vars.teamId, vars.userId);
        if (!target) {
          return { data: null, errors: [{ message: 'Team member not found.' }] };
        }
        adb
          .prepare('UPDATE team_members SET is_admin = ? WHERE team_id = ? AND user_id = ?')
          .run(vars.isAdmin ? 1 : 0, vars.teamId, vars.userId);
      }
      const synced = teamsFromAuthDb(me.id);
      if (synced) {
        state.teams = synced.all;
        me.teams = synced.mine;
      }
      persistState();
      return {
        data: { updateTeamMember: { id: vars.userId, isAdmin: Boolean(vars.isAdmin), __typename: 'TeamMember' } },
      };
    },
    TeamMemberDeleteMutation: async (vars, { me, reqUserId }) => {
      {
        syncCurrentUser(reqUserId);
        if (vars.userId === me.id) {
          return { data: null, errors: [{ message: 'You cannot remove yourself.' }] };
        }
        const adb = getAuthDb();
        if (adb) {
          const target = adb
            .prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?')
            .get(vars.teamId, vars.userId);
          if (!target) {
            return { data: null, errors: [{ message: 'Team member not found.' }] };
          }
          adb.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(vars.teamId, vars.userId);
        }
        const synced = teamsFromAuthDb(me.id);
        if (synced) {
          state.teams = synced.all;
          me.teams = synced.mine;
        }
        persistState();
        return { data: { deleteTeamMember: true } };
      }

      // ---- team domains (SSO email domains) --------------------------------
    },
    AddTeamDomainMutation: async (vars, { team: t }) => {
            t.domains = t.domains ?? [];
      if (t.domains.some((d) => d.domain === vars.domain)) {
        return { data: null, errors: [{ message: 'That domain is already added.' }] };
      }
      const domain = {
        id: genId(11),
        domain: vars.domain,
        active: false,
        verification: {
          labelPrefix: '_typst-verify',
          tokenPrefix: genId(24),
          lastVerified: null,
          active: false,
          __typename: 'DomainVerification',
        },
        __typename: 'Domain',
      };
      t.domains.push(domain);
      persistState();
      return { data: { addTeamDomain: domain } };
    },
    DeleteTeamDomainMutation: async (vars, { team: t }) => {
            t.domains = (t.domains ?? []).filter((d) => d.domain !== vars.domain);
      persistState();
      return { data: { deleteTeamDomain: true } };
    },
    RerollTeamDomainTokenMutation: async (vars, { team: t }) => {
            const d = (t?.domains ?? []).find((x) => x.domain === vars.domain);
      if (!d) return { data: null, errors: [{ message: 'Domain not found.' }] };
      d.verification.tokenPrefix = genId(24);
      persistState();
      return { data: { rerollTeamDomainVerificationToken: d } };
    },
    TryVerifyTeamDomainMutation: async (vars, { team: t }) => {
            const d = (t?.domains ?? []).find((x) => x.domain === vars.domain);
      if (!d) return { data: null, errors: [{ message: 'Domain not found.' }] };
      // There is no DNS lookup locally: verification succeeds immediately so the
      // flow can be exercised end to end.
      d.active = true;
      d.verification.active = true;
      d.verification.lastVerified = now();
      persistState();
      return { data: { tryVerifyTeamDomain: d } };
    },
    UpdateTeamIdpAccessPolicyMutation: async (vars, { team: t }) => {
                t.idpAccessPolicy = vars.policy ?? null;
        persistState();
        return {
          data: { updateTeamIdpAccessPolicy: { id: t.id, idpAccessPolicy: t.idpAccessPolicy, __typename: 'Team' } },
        };

      // ---- account ---------------------------------------------------------
    },
    TeamInvitationAcceptMutation: async (vars, { me, reqUserId }) => {
      const myEmails = userEmails(reqUserId).map((e) => (e.address || e || '').toLowerCase());
      if (me?.email?.address) myEmails.push(me.email.address.toLowerCase());
      const teamId = vars.teamId;
      // an undefined teamId would bind null into the auth.db write below
      if (!teamId) {
        return { data: null, errors: [{ message: 'Team not found.' }] };
      }
      const matchedInv = (teamInvitations() || []).find(
        (rec) => rec.teamId === teamId && (rec.status || 'pending') === 'pending' &&
          myEmails.includes((rec.email || '').toLowerCase()),
      );
      if (!matchedInv) return { data: null, errors: [{ message: 'No pending invitation found.' }] };
      const adb = getAuthDb();
      if (!adb) return { data: null, errors: [{ message: 'Unable to access the team database.' }] };
      let targetTeam: any;
      try {
        const dbT = adb.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
        if (!dbT) return { data: null, errors: [{ message: 'Team not found.' }] };
        adb.prepare(`
          INSERT INTO team_members (team_id, user_id, is_admin, created)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(team_id, user_id) DO NOTHING
        `).run(teamId, reqUserId, matchedInv.asAdmin ? 1 : 0, Date.now());
        targetTeam = {
          id: dbT.id, name: dbT.name, avatar: dbT.avatar ?? null,
          projects: [], folders: [], workspaceAccessError: null, idps: [], __typename: 'Team',
        };
      } finally {
      }

      // 1. Mark status = 'accepted' on in-memory team invitations
      for (const rec of teamInvitations() || []) {
        if (rec.teamId === teamId && myEmails.includes((rec.email || '').toLowerCase())) {
          rec.status = 'accepted';
        }
      }
      if (me) {
        me.teamInvitations = (me.teamInvitations || []).filter((rec) => {
          const matches =
            rec.teamId === teamId && myEmails.includes((rec.email || '').toLowerCase());
          return !matches;
        });
      }

      // Remove from targetTeam.teamInvitations
      if (targetTeam) {
        targetTeam.teamInvitations = (targetTeam.teamInvitations ?? []).filter(
          (x) => !myEmails.includes((x.email || '').toLowerCase()),
        );
      }

      // Live sync user and teams
      syncCurrentUser(reqUserId);
      persistState(true);

      const teamObj = targetTeam ?? {
        id: teamId,
        name: 'Team',
        avatar: null,
        projects: [],
        folders: [],
        workspaceAccessError: null,
        idps: [],
        __typename: 'Team',
      };
      log(`  team invitation accepted: ${teamId} by ${myEmails.join(',')}`);
      return { data: { acceptTeamInvitation: teamObj } };
    },
    TeamInvitationDeclineMutation: async (vars, { me, reqUserId }) => {
      const myEmails = userEmails(reqUserId).map((e) => (e.address || e || '').toLowerCase());
      if (me?.email?.address) myEmails.push(me.email.address.toLowerCase());
      const teamId = vars.teamId;
      const matchedInv = (teamInvitations() || []).find(
        (rec) => rec.teamId === teamId && (rec.status || 'pending') === 'pending' &&
          myEmails.includes((rec.email || '').toLowerCase()),
      );
      if (!matchedInv) return { data: null, errors: [{ message: 'No pending invitation found.' }] };

      for (const rec of teamInvitations() || []) {
        if (rec.teamId === teamId && myEmails.includes((rec.email || '').toLowerCase())) {
          rec.status = 'declined';
        }
      }
      if (me) {
        me.teamInvitations = (me.teamInvitations || []).filter((rec) => {
          const matches =
            rec.teamId === teamId && myEmails.includes((rec.email || '').toLowerCase());
          return !matches;
        });
      }
      persistState(true);
      log(`  team invitation declined: ${teamId}`);
      return { data: { declineTeamInvitation: true } };
    },
    CreateTeamMutation: async (vars, { me }) => {
      const name = String(vars.name ?? '').trim();
      if (!name) {
        return { errors: [{ message: 'Team name cannot be empty.' }] };
      }
      const adb = getAuthDb();
      if (!adb) return { data: null, errors: [{ message: 'Unable to access the team database.' }] };
      const dup = adb.prepare('SELECT id FROM teams WHERE name = ? COLLATE NOCASE').get(name);
      if (dup) {
        return { errors: [{ message: `A team named "${name}" already exists on the server.` }] };
      }
      const id = genId(22);
      const tNow = Date.now();
      try {
        adb
          .prepare('INSERT INTO teams (id, name, avatar, created, modified) VALUES (?,?,?,?,?)')
          .run(id, name, null, tNow, tNow);
        adb
          .prepare('INSERT OR REPLACE INTO team_members (team_id, user_id, is_admin, created) VALUES (?,?,?,?)')
          .run(id, me.id, 1, tNow);
      } finally {
      }
      const synced = teamsFromAuthDb(me.id);
      if (synced) {
        state.teams = synced.all;
        me.teams = synced.mine;
      }
      const team = (me.teams ?? []).find((x) => x.id === id) || {
        id,
        name,
        avatar: null,
        projects: [],
        folders: [],
        workspaceAccessError: null,
        idps: [],
        __typename: 'Team',
      };
      persistState();
      log(`  team created: ${id} "${name}"`);
      return { data: { createTeam: team } };
    },
    TeamEditMutation: async (vars, { team: t }) => {
            if (t && vars.name !== undefined) {
        const newName = String(vars.name).trim();
        if (!newName) return { errors: [{ message: 'Team name cannot be empty.' }] };
        const adb = getAuthDb();
        if (adb) {
          const dup = adb
            .prepare('SELECT id FROM teams WHERE name = ? COLLATE NOCASE AND id != ?')
            .get(newName, vars.id);
          if (dup) {
            return { errors: [{ message: `A team named "${newName}" already exists on the server.` }] };
          }
          adb.prepare('UPDATE teams SET name = ?, modified = ? WHERE id = ?').run(newName, Date.now(), vars.id);
        }
        t.name = newName;
        // The team is embedded by reference in the projects it owns; keep those references true.
        // An owner is a value shared by every project that carries it: it is replaced, never edited.
        for (const p of projectIndex.ownedBy(vars.id)) {
          ownerWith(p, { name: newName });
          markProject(p);
        }
        for (const inv of teamInvitations() || []) {
          if (inv.teamId === vars.id) inv.teamName = newName;
        }
      }
      persistState();
      return { data: { updateTeam: t ? { id: t.id, name: t.name, __typename: 'Team' } : null } };
    },
    TeamDeleteMutation: async (vars, { me }) => {
      if (safeId(vars.id)) {
        try {
          fs.rmSync(path.join(DATA, 'avatars', vars.id), { force: true });
        } catch (error: any) {
          log(`  team avatar cleanup failed: ${error.message}`);
          return { data: null, errors: [{ message: 'Unable to remove the team avatar.' }] };
        }
      }
      const adb = getAuthDb();
      if (adb) {
        adb.prepare('DELETE FROM team_members WHERE team_id = ?').run(vars.id);
        adb.prepare('DELETE FROM team_projects WHERE team_id = ?').run(vars.id);
        adb.prepare('DELETE FROM teams WHERE id = ?').run(vars.id);
      }
      me.teams = (me.teams ?? []).filter((x) => x.id !== vars.id);
      state.teams = (state.teams ?? []).filter((x) => x.id !== vars.id);
      markTeamGone(vars.id);
      state.teamInvitations = (teamInvitations() || []).filter((x) => x.teamId !== vars.id);

      // The projects the team owned go whole, as a deleted project does: their documents, seeds,
      // thumbnails, uploads and history.
      const teamOwnedProjects = projectIndex.ownedBy(vars.id);
      state.projects = (state.projects ?? []).filter((p) => p.owner?.id !== vars.id);
      for (const tp of teamOwnedProjects) markProjectGone(tp.id);
      eraseProjects(teamOwnedProjects);

      persistState();
      log(`  team deleted: ${vars.id}`);
      return { data: { deleteTeam: true } };
    },
    TeamMemberInviteMutation: async (vars, { reqUserId, team: t }) => {
      // The invite modal does not validate beyond "is an email", so every
      // refusal has to come from here. The client already knows the error codes
      // (TeamNativeIssues in the bundle) and shows them as a toast.
      
      const email = String(vars.email ?? '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { data: null, errors: [{ message: 'The email address is invalid.' }] };
      }

      // 1. already a member? Your own addresses count: inviting yourself is the
      //    most common way to hit this, and the members table shows no emails so
      //    the check has to happen server-side.
      const myAddresses = userEmails(reqUserId).map((e) => String(e.address ?? '').toLowerCase());
      if (myAddresses.includes(email)) {
        return {
          data: null,
          errors: [
            {
              message: 'That email address belongs to a member of this team already.',
              code: 'TEAM_MEMBER_ALREADY_EXISTS_OR_UNKNOWN',
            },
          ],
        };
      }
      // a member row is { id, user: { id, name } }; compare against the account
      // emails we know for this instance
      const memberEmails = new Set(myAddresses);
      for (const m of t.members ?? []) {
        const row = m.email ?? m.user?.email;
        if (row) memberEmails.add(String(row).toLowerCase());
      }
      if (memberEmails.has(email)) {
        return {
          data: null,
          errors: [
            {
              message: 'That email address belongs to a member of this team already.',
              code: 'TEAM_MEMBER_ALREADY_EXISTS_OR_UNKNOWN',
            },
          ],
        };
      }

      // 2. already invited and still pending?
      const pending = (teamInvitations() || []).find(
        (x) => x.teamId === t.id && String(x.email).toLowerCase() === email && (x.status || 'pending') === 'pending',
      );
      if (pending) {
        return {
          data: null,
          errors: [
            { message: 'That email address is already invited to this team.', code: 'TEAM_MEMBER_ALREADY_INVITED' },
          ],
        };
      }

      // 3. pending-invitation limit (typst.app caps this per team)
      const MAX_PENDING = 50;
      if (
        (teamInvitations() || []).filter((x) => x.teamId === t.id && (x.status || 'pending') === 'pending').length >=
        MAX_PENDING
      ) {
        return {
          data: null,
          errors: [
            {
              message: 'This team cannot have more pending invitations. Wait for some to be accepted.',
              code: 'TEAM_MEMBER_INVITATION_LIMIT',
            },
          ],
        };
      }

      const { inv: rec, delivery } = await addTeamInvitation(t, email, { asAdmin: vars.asAdmin });
      t.teamInvitations = [
        ...(t.teamInvitations ?? []).filter((x) => String(x.email).toLowerCase() !== email),
        { id: rec.id, email: rec.email, asAdmin: rec.asAdmin, __typename: 'TeamInvitation' },
      ];
      persistState();
      log(`  team invitation: ${email} -> ${t.name} (asAdmin=${Boolean(vars.asAdmin)})`);
      return {
        data: {
          inviteTeamMember: { id: rec.id, email: rec.email, asAdmin: rec.asAdmin, deliveryStatus: delivery.status, deliveryError: delivery.error, __typename: 'TeamInvitation' },
        },
      };
    },
    TeamResendInvitationMutation: async (vars, { team: t }) => {
      const email = String(vars.email ?? '')
        .trim()
        .toLowerCase();
      const teamId = vars.teamId;
      const inv = (teamInvitations() || []).find((x) => x.teamId === teamId && (x.email || '').toLowerCase() === email && (x.status || 'pending') === 'pending');
      if (!inv) return { data: null, errors: [{ message: 'Pending invitation not found.' }] };
      const invId = inv.id;
      const inviteUrl = `${config.appOrigin}/invitation/${encodeURIComponent(invId)}`;
      const { sendMail } = await import('../../auth/smtp.js');
      const message = `You were invited to join team “${t.name}” on Typst. Open your dashboard to accept the invitation:`;
      const delivery = await sendMail(email, `You have been invited to team ${t.name}`, `${message}\n\n${inviteUrl}`, {
        link: inviteUrl,
        buttonText: 'Join Team Workspace',
        buttonUrl: inviteUrl,
        message,
        recipient: email,
      });
      log(`  team invitation resent: ${email} for ${teamId}`);
      return { data: { resendTeamInvitation: { id: invId, deliveryStatus: delivery.status, deliveryError: delivery.error, __typename: 'TeamInvitation' } } };
    },
    TeamRevokeInvitationMutation: async (vars, { me }) => {
      const email = (vars.email || '').toLowerCase();
      const teamId = vars.teamId;
      const targetTeam =
        (me?.teams ?? []).find((t) => t.id === teamId) || (state.teams ?? []).find((t) => t.id === teamId);
      if (targetTeam) {
        targetTeam.teamInvitations = (targetTeam.teamInvitations ?? []).filter(
          (x) => (x.email || '').toLowerCase() !== email,
        );
      }
      state.teamInvitations = (teamInvitations() || []).filter(
        (x) => !(x.teamId === teamId && (x.email || '').toLowerCase() === email),
      );
      if (me) {
        me.teamInvitations = (me.teamInvitations || []).filter(
          (x) => !(x.teamId === teamId && (x.email || '').toLowerCase() === email),
        );
      }
      persistState(true);
      log(`  team invitation revoked: ${email} from ${teamId}`);
      return { data: { revokeTeamInvitation: true } };
    },
  });
}
