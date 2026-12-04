/**
 * Queries of teams: their members and invitations, as a team's page reads them — the caller's own
 * teams, or any team for the instance's administrator — and their sign-on settings.
 */
import { withPolicy, type OperationTable, type Policy } from '../operation.js';

const own = { scope: 'user' } as const;

/** What these operations act on: the caller, who is asked which teams are theirs. */
const POLICY = {
  PendingOidcProvidersQuery: own,
  TeamMemberQuery: own,
  OidcProviderSettingsQuery: own,
} satisfies Record<string, Policy>;

export function createTeamQueries(context: Record<string, any>): OperationTable {
  const { state, syncCurrentUser, teamInvitations, teamProjects: projectsOfTeam, currentUserObj, getEntityQuotas, getEntityStorageUsage } = context;

  return withPolicy(POLICY, {
    PendingOidcProvidersQuery: async (vars) => ({ data: { team: { id: vars?.teamId ?? null, pendingOidcProvider: null, __typename: 'Team' } } }),
    TeamMemberQuery: async (vars, ctx) => {
      const { me, userId } = ctx;
      syncCurrentUser(userId); // brings the user's teams up to date; an administrator reads them all
      const targetId = vars?.id || vars?.teamId;
      const t = (me.teams ?? []).find((x: any) => x.id === targetId) || (me.is_admin ? (state.teams ?? []).find((x: any) => x.id === targetId) : null);
      if (!t) return { data: { team: null } };
      const teamMembers =
        t.members && t.members.length > 0
          ? t.members.map((m: any) => ({
              id: m.id,
              user: { id: m.user?.id || m.id, name: m.user?.name || m.name, avatar: m.user?.avatar ?? m.avatar ?? null, __typename: 'User' },
              isAdmin: Boolean(m.isAdmin),
              email: m.email || null,
              __typename: 'TeamMember',
            }))
          : [{ id: me.id, user: currentUserObj(userId), isAdmin: true, __typename: 'TeamMember' }];
      const teamProjects = projectsOfTeam(t);
      const memberEmails = new Set(teamMembers.map((m: any) => (m.email || '').toLowerCase()));
      const pendingInvitations = (teamInvitations() || [])
        .filter((inv: any) => inv.teamId === t.id && (inv.status || 'pending') === 'pending')
        .filter((inv: any) => !memberEmails.has((inv.email || '').toLowerCase()))
        .map((inv: any) => ({ id: inv.id, email: inv.email, asAdmin: Boolean(inv.asAdmin), __typename: 'TeamInvitation' }));
      return {
        data: {
          team: {
            id: t.id,
            name: t.name,
            avatar: t.avatar ?? null,
            members: teamMembers,
            pendingInvitations,
            storageUsage: {
              used: Math.ceil(getEntityStorageUsage(t.id) / 1024),
              available: Math.floor(getEntityQuotas(t.id).totalStorageBytes / 1024),
              __typename: 'StorageUsage',
            },
            projects: teamProjects.map((p: any) => ({
              id: p.id,
              name: p.name,
              vcs: p.vcs ? { backendUser: { id: p.vcs.backendUser?.id ?? null, __typename: 'VcsUser' }, __typename: 'ProjectVcs' } : null,
              __typename: 'Project',
            })),
            domains: t.domains ?? [],
            idps: t.idps ?? [],
            idpAccessPolicy: t.idpAccessPolicy ?? 'ALL',
            __typename: 'Team',
          },
        },
      };
    },
    OidcProviderSettingsQuery: async (vars, { me }) => {
      const t = (me.teams ?? []).find((x: any) => x.id === vars.teamId);
      const idp = (t?.idps ?? []).find((i: any) => i.id === vars.providerId);
      return { data: { team: t ? { id: t.id, idp: idp ?? null, __typename: 'Team' } : null } };
    },
  });
}
