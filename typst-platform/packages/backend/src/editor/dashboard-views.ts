import path from 'node:path';
import type { ProjectIndex } from './project-index.js';

export interface DashboardViewsContext {
  DATA: string;
  emailConfirmed: (uid: string) => boolean;
  fs: typeof import('node:fs');
  getUserQuotas: (uid: string) => any;
  getUserId: () => string;
  mailConfigured: () => boolean;
  myProjectInvitations: (uid: string) => any[];
  myTeamInvitations: (uid: string) => any[];
  profileFor: (uid: string | null | undefined) => any;
  state: any;
  ensureIdentityFresh: (uid: string | null) => void;
  userEmails: (uid: string) => any[];
  /** Lookups over the project list that do not walk it (project-index.ts). */
  projectIndex: ProjectIndex;
  /** The projects a team shows right now: those it owns plus those linked to it. */
  teamProjects: (team: any) => any[];
  /** The team object of a team the editor has seen, by id. */
  teamWithId: (id: unknown) => any;
}

/**
 * Response projections used by the dashboard and project views.
 */
export function createDashboardViews(context: DashboardViewsContext) {
  const {
    DATA, emailConfirmed, fs, getUserQuotas,
    getUserId, mailConfigured, myProjectInvitations, myTeamInvitations, profileFor,
    state, ensureIdentityFresh, userEmails, projectIndex, teamProjects, teamWithId,
  } = context;

  // Every project on a dashboard probes for its thumbnail file. One directory listing
  // answers all of them; it is re-read when the directory changed (mtime) and at
  // least once a second, for filesystems whose mtime is too coarse to show a change.
  const THUMBNAIL_EXT = ['webp', 'png', 'jpg', 'jpeg'];
  const thumbsDir = path.join(DATA, 'thumbs');
  let thumbNames = new Set<string>();
  let thumbsMtime = -1;
  let thumbsListedAt = 0;
  function thumbnailNames(): Set<string> {
    const at = Date.now();
    let mtime = -1;
    try { mtime = fs.statSync(thumbsDir).mtimeMs; } catch { /* no thumbnails yet */ }
    if (mtime !== thumbsMtime || at - thumbsListedAt >= 1000) {
      thumbsMtime = mtime;
      thumbsListedAt = at;
      try { thumbNames = new Set(fs.readdirSync(thumbsDir)); } catch { thumbNames = new Set(); }
    }
    return thumbNames;
  }

  function thumbnailView(p: any) {
    const t = p.thumbnail;
    if (!t?.id) return null;
    const [pid, hash] = t.id.split('/');
    if (!pid || !hash) return null;
    const names = thumbnailNames();
    const exists = THUMBNAIL_EXT.some((ext) => names.has(`${pid}_${hash}.${ext}`));
    if (!exists && !process.env.TYPST_SESSION) return null;
    return {
      id: t.id,
      url: `/v1/projects/${pid}/thumb/${hash}`,
      __typename: 'ProjectThumbnail',
    };
  }

  function coreProjectView(p: any) {
    return {
      id: p.id, name: p.name, created: p.created, modified: p.modified,
      owner: p.owner, access: p.access,
      thumbnail: thumbnailView(p),
      packages: p.packages ?? [], folder: p.folder ? { id: p.folder.id, __typename: 'Folder' } : null,
      __typename: 'Project',
    };
  }

  // ProjectVcsFields projection
  function vcsView(v: any, pid: string | null = null, uid: string | null = null) {
    if (!v) return null;
    const targetId = pid || v.id || state.project?.id || 'project';
    const repoName = v.name?.includes('/') ? v.name : (v.repoUrl ? v.repoUrl.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '') : (v.name || 'project'));
    const subDir = v.subDir ? (v.subDir.startsWith('/') ? v.subDir : '/' + v.subDir).replace(/\/?$/, '/') : null;
    const u = profileFor(uid);
    const uName = v.backendUser?.remoteName || u?.name || 'user';
    const b = String(v.backend || 'GITHUB').toLowerCase();
    return {
      id: targetId,
      backend: v.backend,
      repoUrl: v.repoUrl,
      ref: v.ref || 'main',
      name: repoName,
      subDir,
      backendUser: {
        remoteName: uName,
        remoteUrl: v.backendUser?.remoteUrl || `https://${b}.com/${uName}`,
        id: u?.id || v.backendUser?.id || getUserId(),
        __typename: 'VcsUser',
      },
      lastPushDate: v.lastPushDate ?? null,
      __typename: 'ProjectVcs',
    };
  }

  function folderView(f: any, seen: Set<string> | null = null) {
    const _seen = seen instanceof Set ? seen : new Set([f.id]);
    let parent = null;
    if (f.parent?.id) {
      const ownerId = f.owner?.id ?? getUserId();
      const parentFolder = (teamWithId(ownerId)?.folders ?? profileFor(ownerId)?.folders ?? [])
        .find((x: any) => x.id === f.parent.id);
      parent = parentFolder && !_seen.has(parentFolder.id)
        ? folderView(parentFolder, new Set([..._seen, parentFolder.id]))
        : { id: f.parent.id, name: parentFolder?.name ?? null, __typename: 'Folder' };
    }
    return {
      id: f.id, name: f.name ?? null, created: f.created, modified: f.modified,
      parent,
      owner: { id: f.owner?.id ?? getUserId(), __typename: f.owner?.__typename ?? 'User' }, __typename: 'Folder',
    };
  }

  function userSubscriptionsView(targetUserId: string | null = null) {
    const uid = targetUserId || state.user?.id || getUserId();
    const q = getUserQuotas(uid);
    const tierShort = (q.tierName || 'Standard').split(/[\s/]/)[0];
    return [
      {
        id: `sub_${q.tierId}`,
        plan: 'PRO',
        tierId: q.tierId,
        tierName: q.tierName,
        tierShortName: tierShort,
        reason: 'COMPANY_TIER',
        active: true,
        grantPeriod: {
          startsAt: 1704067200000,
          endsAt: null,
          __typename: 'Period',
        },
        __typename: 'GrantSubscription',
      }
    ];
  }

  function dashboardUserView(targetUserId: string | null = null) {
    const uid = targetUserId || state.user?.id || getUserId();
    if (!uid) return null;
    ensureIdentityFresh(uid);
    const u = profileFor(uid);
    if (!u?.id) return null;
    const teamIds = new Set((u.teams ?? []).map((t: any) => t.id));
    // Which projects belong to a team is read from the index as it is now, so that a project
    // moved into one of the user's teams shows up there on the very next request.
    const allTeamProjectIds = new Set<string>();
    for (const t of u.teams ?? []) {
      for (const tp of teamProjects(t)) allTeamProjectIds.add(tp.id);
    }
    const listed = projectIndex.listedFor(uid);
    const mine = allTeamProjectIds.size === 0 ? listed : listed.filter((p: any) => !allTeamProjectIds.has(p.id));
    const mineViews = mine.map(coreProjectView);
    const folderViews = (u.folders ?? []).map(folderView);
    const userEmailsList = userEmails(uid).map((e: any) => String(e.address ?? '').toLowerCase());
    const sharedWithMe = ['id:' + uid, ...userEmailsList.map((mail: string) => 'mail:' + mail)];
    return {
      id: u.id, name: u.name, avatar: u.avatar ?? null, __typename: 'User',
      email: u.email ? {
        id: u.email.id, address: u.email.address,
        confirmed: u.email.confirmed ?? true, __typename: 'Email',
      } : null,
      emailOptin: u.emailOptin ?? false,
      projects: mineViews,
      externalProjects: projectIndex
        .sharedWith(sharedWithMe)
        .filter((p: any) => (p.owner?.id ?? uid) !== uid && !teamIds.has(p.owner?.id))
        .map(coreProjectView),
      teams: (u.teams ?? []).map((t: any) => ({
        id: t.id, name: t.name, avatar: t.avatar ?? null, __typename: 'Team',
        // A team object without cached views was only ever shown the projects it owns.
        projects: (t.projects ? teamProjects(t) : teamProjects(t).filter((p: any) => p.owner?.id === t.id)).map((p: any) => {
          const project = coreProjectView(p);
          return p.owner?.id === t.id ? project : { ...project, folder: null };
        }),
        folders: (t.folders ?? []).map(folderView),
        workspaceAccessError: t.workspaceAccessError ?? null,
        idps: t.idps ?? [],
      })),
      is_admin: Boolean(u.is_admin),
      role: u.is_admin ? 'admin' : 'member',
      telemetryLevel: u.telemetryLevel ?? 'ANONYMIZED',
      settings: u.settings ?? '{}',
      teamInvitations: !mailConfigured() || emailConfirmed(uid) ? myTeamInvitations(uid) : null,
      projectInvitations: !mailConfigured() || emailConfirmed(uid) ? myProjectInvitations(uid) : null,
      headsUp: u.headsUp ?? [],
      subscriptions: userSubscriptionsView(uid),
      terms: u.terms ?? { version: 0, state: 'ACCEPTED', __typename: 'TermsInfo' },
      feed: u.feed ?? [],
      folders: folderViews,
      personalWorkspace: {
        id: u.id, __typename: 'User',
        projects: mineViews,
        folders: folderViews,
      },
      personalWorkspaceAccessError: u.personalWorkspaceAccessError ?? null,
    };
  }

  return { coreProjectView, dashboardUserView, folderView, thumbnailView, userSubscriptionsView, vcsView };
}
