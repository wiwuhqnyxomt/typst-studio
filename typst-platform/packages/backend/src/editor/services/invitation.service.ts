/**
 * Project and team invitation domain service.
 * Strongly typed TypeScript implementation.
 */
import { config } from '../../auth/config.js';

export interface InvitationContext {
  state?: any;
  getState?: () => any;
  LOCAL_ORIGIN: string;
  findTeamInDbOrState: (teamId: string) => any;
  profileFor: (uid: string) => any;
  userEmails: (uid: string) => any[];
  currentUserObj: (uid?: string | null) => any;
  persistState: (immediate?: boolean) => void;
  /** Reports a project whose pending invitations changed (engine.ts). */
  markProject?: (project: any) => void;
  log: (msg: string) => void;
}

export function createInvitationService(context: InvitationContext) {
  const {
    findTeamInDbOrState,
    profileFor,
    userEmails,
    currentUserObj,
    persistState,
    markProject,
    log,
  } = context;
  const getState = context.getState ?? (() => context.state);

  function inviteId(email: string, objectId: string, at: number): string {
    return Buffer.from(`${email};${objectId};${new Date(at).toISOString()}`, 'utf8').toString('base64');
  }

  function invitations(): any[] {
    const st = getState();
    return st.invitations ?? (st.invitations = []);
  }

  function teamInvitations(): any[] {
    const st = getState();
    return st.teamInvitations ?? (st.teamInvitations = []);
  }

  function findInvitationRecord(invId: string): any {
    if (!invId) return null;
    const pinv = invitations().find((x) => x.id === invId);
    const tinv = teamInvitations().find((x) => x.id === invId);

    const st = getState();
    const isTeam = Boolean(tinv);
    const email = (pinv?.email || tinv?.email || '').toLowerCase();
    const targetId = pinv?.projectId || tinv?.teamId;
    if (!targetId || !email) return null;

    let targetName = targetId;
    let targetOwner = 'Owner';
    let roleLabel = 'Editor';

    if (!isTeam) {
      const p = (st?.projects ?? []).find((x: any) => x.id === targetId);
      if (p) {
        targetName = p.name;
        targetOwner = p.owner?.name || p.owner?.email || 'Project Owner';
      }
      const canWrite = pinv?.canWrite ?? true;
      const canReview = pinv?.canReview ?? true;
      roleLabel = canWrite ? 'Editor' : (canReview ? 'Reviewer' : 'Viewer');
    } else {
      const t = findTeamInDbOrState(targetId);
      if (t) {
        targetName = t.name;
        targetOwner = 'Team Administrator';
      }
      const asAdmin = tinv?.asAdmin ?? false;
      roleLabel = asAdmin ? 'Administrator' : 'Team Member';
    }

    return {
      id: invId,
      type: isTeam ? 'team' : 'project',
      email,
      targetId,
      targetName,
      targetOwner,
      role: roleLabel,
      status: (pinv?.status || tinv?.status || 'pending'),
      canWrite: pinv?.canWrite ?? true,
      canReview: pinv?.canReview ?? true,
      asAdmin: tinv?.asAdmin ?? false,
    };
  }

  function addProjectInvitation(p: any, email: string, { canWrite, canReview, at }: { canWrite?: boolean; canReview?: boolean; at?: number } = {}) {
    const ts = at ?? Date.now();
    const inv = {
      id: inviteId(email, p.id, ts),
      email,
      projectId: p.id,
      canWrite: Boolean(canWrite),
      canReview: Boolean(canReview),
      created: ts,
      status: 'pending',
      __typename: 'ProjectInvitation',
    };
    const st = getState();
    st.invitations = invitations().filter((x) => !(x.email === email && x.projectId === p.id && x.status === 'pending'));
    invitations().push(inv);
    p.pendingInvitations = [
      ...(p.pendingInvitations ?? []).filter((x: any) => x.email !== email),
      { id: inv.id, email, canReview: inv.canReview, canWrite: inv.canWrite, __typename: 'ProjectInvitation' },
    ];
    const inviteUrl = `${config.appOrigin}/invitation/${encodeURIComponent(inv.id)}`;
    import('../../auth/smtp.js').then(({ sendMail }) => {
      const message = `You were invited to collaborate on project "${p.name}" on Typst. Open the invitation to accept:`;
      sendMail(email, `You're invited to collaborate on ${p.name}`,
        `${message}\n\n${inviteUrl}`,
        { link: inviteUrl, buttonText: 'Open Project', buttonUrl: inviteUrl, message, recipient: email }
      ).catch((err) => log(`  [mail] project invite send failed: ${err.message}`));
    }).catch(() => { });
    markProject?.(p);
    persistState();
    return inv;
  }

  /**
   * Takes back an invitation to a project. The record stays, marked revoked — it can no longer be
   * accepted, and the project no longer lists it as pending.
   */
  function removeProjectInvitation(p: any, id: string): boolean {
    const rec = invitations().find((x) => x.projectId === p.id && x.id === id);
    if (rec?.status !== 'pending') return false;
    rec.status = 'revoked';
    p.pendingInvitations = (p.pendingInvitations ?? []).filter((x: any) => x.id !== id);
    return true;
  }

  async function addTeamInvitation(t: any, email: string, { asAdmin, at }: { asAdmin?: boolean; at?: number } = {}) {
    const ts = at ?? Date.now();
    const inv = {
      id: inviteId(email, t.id, ts),
      email,
      teamId: t.id,
      teamName: t.name,
      asAdmin: Boolean(asAdmin),
      invited: ts,
      status: 'pending',
      __typename: 'TeamInvitation',
    };
    const st = getState();
    st.teamInvitations = teamInvitations().filter((x) => !(x.email === email && x.teamId === t.id && x.status === 'pending'));
    teamInvitations().push(inv);
    const inviteUrl = `${config.appOrigin}/invitation/${encodeURIComponent(inv.id)}`;
    persistState();
    const { sendMail } = await import('../../auth/smtp.js');
    const message = `You were invited to join team "${t.name}" on Typst. Open your dashboard to accept the invitation:`;
    const delivery = await sendMail(email, `You have been invited to team ${t.name}`,
      `${message}\n\n${inviteUrl}`,
      { link: inviteUrl, buttonText: 'Join Team Workspace', buttonUrl: inviteUrl, message, recipient: email });
    return { inv, delivery };
  }

  function myProjectInvitations(targetUserId: string | null = null): any[] {
    const st = getState();
    const uid = targetUserId || st?.user?.id;
    const u = profileFor(uid);
    const addrs = userEmails(uid).map((e: any) => (e.address || e || '').toLowerCase());
    if (u?.email?.address) addrs.push(u.email.address.toLowerCase());
    if (!addrs.length) return [];
    const projects = st?.projects ?? [];
    return invitations()
      .filter((x: any) => (x.status || 'pending') === 'pending' && addrs.includes((x.email || '').toLowerCase()))
      .filter((x: any) => {
        const p = projects.find((y: any) => y.id === x.projectId);
        if (!p) return false;
        const isMember = (p.externalMembers || []).some((m: any) => m.user?.id === uid);
        const isOwner = (p.owner?.id ?? uid) === uid;
        return !isMember && !isOwner;
      })
      .map((x: any) => {
        const p = projects.find((y: any) => y.id === x.projectId);
        return {
          id: x.id,
          projectId: x.projectId,
          projectName: p?.name ?? '(deleted project)',
          projectOwner: p?.owner ?? currentUserObj(uid),
          canWrite: x.canWrite,
          canReview: x.canReview,
          __typename: 'ProjectInvitation',
        };
      });
  }

  function myTeamInvitations(targetUserId: string | null = null, teamsFromAuthDb?: (uid: string) => any): any[] {
    const uid = targetUserId || getState()?.user?.id;
    const u = profileFor(uid);
    const addrs = userEmails(uid).map((e: any) => (e.address || e || '').toLowerCase());
    if (u?.email?.address) addrs.push(u.email.address.toLowerCase());
    if (!addrs.length) return [];
    const teams = (targetUserId && teamsFromAuthDb ? teamsFromAuthDb(targetUserId)?.mine : null) || u?.teams || [];
    return teamInvitations()
      .filter((x: any) => (x.status || 'pending') === 'pending' && addrs.includes((x.email || '').toLowerCase()))
      .filter((x: any) => {
        const t = teams.find((y: any) => y.id === x.teamId);
        return !t;
      })
      .map((x: any) => {
        const t = teams.find((y: any) => y.id === x.teamId);
        return {
          id: x.id,
          teamId: x.teamId,
          teamName: t?.name ?? x.teamName,
          teamAvatar: t?.avatar ?? null,
          invited: x.invited,
          asAdmin: x.asAdmin,
          __typename: 'TeamInvitation',
        };
      });
  }

  return {
    inviteId,
    invitations,
    teamInvitations,
    findInvitationRecord,
    addProjectInvitation,
    removeProjectInvitation,
    addTeamInvitation,
    myProjectInvitations,
    myTeamInvitations,
  };
}
