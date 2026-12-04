/**
 * Queries of projects: the caller's dashboard, a project as its page reads it, and the refreshes of
 * part of one. A project query names its project by the first of its variables that does, or — where
 * none does — by the project the editor opens without naming; what it then shows is bounded by the
 * access the dispatcher authorized.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';
import { projectOf } from '../targets.js';
import { SHARE_LINKS, listed, refreshed } from './common.js';

const own = { scope: 'user' } as const;

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  DashboardContent: own,
  ProjectFiles: listed,
  ProjectRefresh: listed,
  FileRefresh: refreshed,
  CommentRefresh: refreshed,
  // the projects are each judged as they are named: by id, or by a share link
  ProjectFileIds: own,
  // whether a project has revisions is the project's to tell whoever may read it
  NewRevisions: { scope: 'project', grant: 'read', target: projectOf, missing: () => ({ data: { project: null } }), refused: () => ({ data: { project: null } }) },
} satisfies Record<string, Policy>;

export function createProjectQueries(context: Record<string, any>): OperationTable {
  const { dashboardUserView, docText, readSeed, emailView, fileView, folderView, commentView, vcsView, sharedPackagesView, userEmails, userSubscriptionsView } = context;
  // the service that decides access (a context's `access` field is one caller's access record)
  const accessService: import('../../editor/services/access.service.js').AccessService = context.access;

  /** A project as its page reads it — and, for whoever may manage it, its share links. */
  async function projectFiles(_vars: any, ctx: OperationContext) {
    const { me, userId, project: p, access } = ctx;
    const filesWithSeed = (p.files || []).map((f: any) => {
      let seed = f._seed;
      if (!seed && f.isMultiplayable && typeof docText === 'function') {
        try {
          seed = docText(p.id, f.id);
        } catch {}
      }
      if (!seed && typeof readSeed === 'function') {
        try {
          // A file's seed is its text. The seed file is read as bytes, and bytes sent as
          // JSON are an object — which the editor, finding the document empty, would insert
          // into it: a character that is not one, in every blank document.
          seed = readSeed(p.id, f.id)?.toString('utf8') ?? '';
        } catch {}
      }
      // A file is named here whatever its record came with: this answer is held as named by its
      // view, so the walk that would name it is not run. A record that brought its own name keeps it.
      const named: any = { ...f, _seed: seed || '' };
      if (!named.__typename) named.__typename = 'File';
      return named;
    });
    const project: any = {
      created: p.created,
      ...p,
      files: filesWithSeed,
      vcs: vcsView(p.vcs, p.id, userId),
      access,
      sharedPackages: sharedPackagesView(p, access.canManage),
      pendingInvitations: access.canManage ? (p.pendingInvitations ?? []) : [],
    };
    // A share link lets its holder in: it is for whoever may manage the project to hand out.
    if (!access.canManage) for (const link of SHARE_LINKS) delete project[link];
    const user: any = {
      telemetryLevel: me.telemetryLevel ?? 'ANONYMIZED',
      ...me,
      settings: me.settings ?? '{}',
      personalWorkspaceAccessError: me.personalWorkspaceAccessError ?? null,
      folders: (me.folders ?? []).map(folderView),
      subscriptions: userSubscriptionsView(userId),
      email: emailView(me.email),
      emails: userEmails(userId).map(emailView),
    };
    // The user and their teams are named here whatever the stored profile came with: a profile
    // kept without type names would reach the client's cache unnamed, which cannot file it.
    if (!user.__typename) user.__typename = 'User';
    if (Array.isArray(user.teams)) user.teams = user.teams.map((team: any) => (team && typeof team === 'object' && !team.__typename ? { ...team, __typename: 'Team' } : team));
    return { data: { project, user } };
  }

  return withPolicy(POLICY, {
    DashboardContent: async (_vars, ctx) => ({ data: { user: dashboardUserView(ctx.userId) } }),
    ProjectFiles: projectFiles,
    ProjectRefresh: projectFiles,
    FileRefresh: async (vars, { project: p }) => {
      const ids = new Set(vars?.ids ?? []);
      return { data: { project: { __typename: 'Project', files: (p.files || []).filter((f: any) => ids.has(f.id)).map(fileView) } } };
    },
    CommentRefresh: async (vars, { project: p }) => {
      const ids = new Set(vars?.ids ?? []);
      return { data: { project: { __typename: 'Project', comments: (p.comments || []).filter((c: any) => ids.has(c.id)).map(commentView) } } };
    },
    ProjectFileIds: async (vars, ctx) => ({
      data: {
        // only the projects the caller may read, each by the id or share link it was named by
        projectFiles: (vars?.projectIds ?? [])
          .map((id: string) => accessService.resolve(String(id))?.project)
          .filter((p: any) => p && accessService.mayRead({ project: p, share: null }, ctx.me))
          .map((p: any) => ({
            id: p.id,
            files: p.files.map((f: any) => ({ id: f.id, isMultiplayable: f.isMultiplayable, __typename: 'File' })),
            __typename: 'ProjectFiles',
          })),
      },
    }),
    NewRevisions: async (_vars, { project: p }) => ({
      data: {
        project: { id: p.id, vcs: p.vcs ? { id: p.id, newRevisions: [], __typename: 'ProjectVcs' } : null, __typename: 'Project' },
      },
    }),
  });
}
