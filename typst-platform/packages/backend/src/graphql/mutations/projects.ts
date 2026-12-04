/**
 * Projects: making them (from a template, from files, or as a copy), moving them between workspaces,
 * their share links and members, their invitations, and folders of the caller's own and of a team's.
 *
 * What is authorized is the project each operation acts on — the same object the resolver then
 * changes. Managing a project's sharing takes `manage`; changing its content takes `write`; an
 * invitation is accepted or declined by the one it was sent to, which the resolver judges.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';
import { fileVariable, projectByIdOrId, projectVariable } from '../targets.js';
import { projectFilePathsError } from '../../editor/file-paths.js';
import { emailAddressOf } from '../../auth/users.js';
import type { AccessService } from '../../editor/services/access.service.js';
import type { FileService } from '../../editor/services/file.service.js';

const problem = (message: string) => ({ data: null, errors: [{ message }] });
const notFound = () => ({ data: null, errors: [{ message: 'Project not found.', extensions: { code: 'PROJECT_NOT_FOUND' } }] });

const projectId = (vars: any): string | null => (typeof vars?.projectId === 'string' ? vars.projectId : null);

/** Whether an edit to a project is to who may reach it: its share links, its shared packages. */
const touchesSharing = (vars: any): boolean =>
  vars.read !== undefined || vars.review !== undefined || vars.write !== undefined || vars.sharedPackages !== undefined;

const managed = { scope: 'project', grant: 'manage', target: projectId, missing: () => problem('Project not found.') } as const;

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  ProjectJoin: { scope: 'project', grant: 'write', target: projectVariable },
  EditProject: { scope: 'project', grant: (vars: any) => (touchesSharing(vars) ? 'manage' : 'write'), target: projectByIdOrId },
  EditProjectMember: managed,
  createFolder: { scope: 'user' },
  updateFolder: { scope: 'user' },
  deleteFolder: { scope: 'user' },
  createProject: { scope: 'user' },
  CreateProjectMutation: { scope: 'user' },
  DuplicateProjectMutation: {
    scope: 'project',
    grant: 'write',
    target: fileVariable,
    missing: () => ({ data: { duplicateProject: null }, errors: [{ message: 'project not found' }] }),
  },
  deleteProject: { scope: 'project', grant: 'manage', target: fileVariable, missing: ({ vars }: OperationContext) => ({ data: { deleteProject: vars.id } }) },
  DeleteProjectMutation: { scope: 'project', grant: 'manage', target: fileVariable, missing: ({ vars }: OperationContext) => ({ data: { deleteProject: vars.id } }) },
  InviteProjectMember: { scope: 'project', grant: 'manage', target: projectId, missing: () => problem('Project not found.') },
  ProjectInvitationAcceptMutation: { scope: 'project', grant: 'invitation', target: projectId, missing: notFound },
  ProjectInvitationDeclineMutation: { scope: 'project', grant: 'invitation', target: projectId, missing: notFound },
  ProjectRevokeInvitationMutation: managed,
  DeleteProjectMember: managed,
  UpdateProjectMember: managed,
  DeleteProjectInvitation: managed,
  ReportProject: { scope: 'user' },
} satisfies Record<string, Policy>;

export function createProjectResolvers(deps: Record<string, any>): OperationTable {
  const access: AccessService = deps.access;
  const files: FileService = deps.files;
  const {
    addProjectInvitation,
    removeProjectInvitation,
    applySharedPackages,
    broadcastRefresh,
    coreProjectView,
    userRef,
    docText,
    editorDefaults,
    eraseProjects,
    folderView,
    genId,
    getAuthDb,
    getEntityActiveProjectsCount,
    getEntityQuotas,
    getEntityStorageUsage,
    history,
    invitations,
    loadPackageIndex,
    log,
    markProject,
    markProjectGone,
    metaView,
    createProject,
    now,
    persistState,
    projectIndex,
    teamWithId,
    savePackageIndex,
    removeFiles,
    seedDocText,
    sharedPackagesView,
    state,
    templateFiles,
    thumbnailView,
    touchProject,
    userEmails,
    integrations,
    getAuthDbConnection,
    vcsConnectionFor,
  } = deps;

  const unpublishProjectPackages = (pid: string) => {
    const pkgIndex = loadPackageIndex();
    const own = pkgIndex.filter((x) => x._projectId === pid);
    if (!own.length) return;
    savePackageIndex(pkgIndex.filter((x) => x._projectId !== pid));
    // each release's own files, under its owner — another owner's release of the same name is not touched
    for (const x of own) removeFiles(x);
  };

  function teamFolders(ownerId: string, me: any): any[] | null {
    if (!(me.teams ?? []).some((team) => team.id === ownerId)) return null;
    const team = teamWithId(ownerId);
    if (!team) return null;
    return team.folders ?? (team.folders = []);
  }

  /** The workspace a new project or folder is made in: the caller's own, or a team the caller is of. */
  function workspaceOf(owner: unknown, ctx: OperationContext): { team: any | null } | { error: any } {
    const team = typeof owner === 'string' && owner !== ctx.userId ? (ctx.me.teams ?? []).find((t: any) => t.id === owner) ?? null : null;
    if (typeof owner === 'string' && owner !== ctx.userId && !team) {
      return { error: problem('You do not have access to this workspace.') };
    }
    return { team };
  }

  function limitReached(ownerId: string, field: string) {
    const quotas = getEntityQuotas(ownerId);
    if (quotas.maxActiveProjects === -1 || getEntityActiveProjectsCount(ownerId) < quotas.maxActiveProjects) return null;
    return {
      data: { [field]: null },
      errors: [
        {
          message: `Active project limit reached (${quotas.maxActiveProjects} projects max for ${quotas.tierName}). Please archive or delete projects to create more.`,
        },
      ],
    };
  }

  function ownerRef(team: any | null, me: any, userId: string) {
    return team
      ? { id: team.id, name: team.name, avatar: team.avatar ?? null, __typename: 'Team' }
      : { id: userId, name: me?.name ?? 'User', avatar: me?.avatar ?? null, __typename: 'User' };
  }

  async function createProjectFrom(vars: any, ctx: OperationContext) {
      const workspace = workspaceOf(vars.owner, ctx);
      if ('error' in workspace) return workspace.error;
      const team = workspace.team;
      if (team && vars.folder && !teamFolders(team.id, ctx.me)?.some((f) => f.id === vars.folder)) {
        return problem('Folder not found in this team.');
      }
      // Enforce active project quota
      const projectOwnerId = vars.owner ?? ctx.userId;
      const limit = limitReached(projectOwnerId, 'createProject');
      if (limit) return limit;

      // real capture: { name, owner:null|teamId, pinnedVersion:"0.15.1" }
      const nowTs = now();
      const ownerAgent = ownerRef(team, ctx.me, projectOwnerId);
      const p = createProject(editorDefaults(
        {
          id: genId(22),
          name: vars.name,
          created: nowTs,
          modified: nowTs,
          owner: ownerAgent,
          access: { canReview: true, canWrite: true, canManage: true, __typename: 'Access' },
          thumbnail: null,
          packages: [],
          folder: vars.folder ? { id: vars.folder } : null,
        },
        state.features,
      ));
      p.pinnedVersion = vars.pinnedVersion ?? '0.15.1';

      // File sources, in priority order:
      //   template  -> the package's `template/` directory (server-side, as on typst.app)
      //   files[]   -> inline NewTypstFile list
      //   vcs       -> cloned repo: its text files, asked of the host with the caller's connection
      //   nothing   -> a single empty main.typ
      let wanted = [];
      if (vars.template?.name) {
        wanted = await templateFiles(vars.template, projectOwnerId);
        if (!wanted.length) {
          log(`  template ${vars.template.name}:${vars.template.version} produced no files, falling back to empty`);
        }
      }
      if (!wanted.length && vars.files?.length) {
        wanted = vars.files.map((f) => ({ name: f.name, text: f.text ?? '' }));
      }
      if (!wanted.length && vars.vcs) {
        const cfg = vars.vcs ?? {};
        const backend = String(cfg.vcs ?? 'GITHUB').toUpperCase();
        const conn = getAuthDbConnection(ctx.userId, backend.toLowerCase());
        const repoPath = String(cfg.repository ?? '');
        const cloned = await integrations.downloadRepositoryFiles(backend, conn ?? {}, repoPath, cfg.ref ?? 'main', cfg.subdir ?? null);
        if (cloned.length) {
          wanted = cloned;
          log(`  project cloned: ${p.id} -> ${repoPath} (${backend}) with ${cloned.length} file(s)`);
        }
      }
      if (!wanted.length) wanted.push({ name: 'main.typ', text: '' });
      if (wanted.length === 1 && !vars.template && !vars.files?.length) wanted[0].name = 'main.typ';
      const pathError = projectFilePathsError(wanted);
      if (pathError) return problem(pathError);

      const made = wanted.map((w) => {
        const id = genId();
        if (w.blob) {
          // binary template asset (image/font) -> blob file
          return files.record({ id, name: w.name, kind: 'blob', size: w.blob.length, at: nowTs });
        }
        return files.record({ id, name: w.name, kind: 'document', size: (w.text ?? '').length, text: w.text ?? '', at: nowTs });
      });
      try {
        await Promise.all(wanted.map((w, i) => (w.blob ? files.writeBlob(p.id, made[i].id, w.blob) : Promise.resolve())));
      } catch (e: any) {
        log(`  a template file of ${p.id} was not stored: ${e.message}`);
        return problem('The project could not be created: a template file could not be stored.');
      }
      p.files = made;

      // A cloned project is also connected: push/pull/sync-status tools act on it like any other.
      if (vars.vcs && wanted.length) {
        const cfg = vars.vcs;
        const backend = String(cfg.vcs ?? 'GITHUB').toUpperCase();
        const repoPath = String(cfg.repository ?? '');
        const subDirFormatted = cfg.subdir
          ? (cfg.subdir.startsWith('/') ? cfg.subdir : '/' + cfg.subdir).replace(/\/?$/, '/')
          : null;
        const vconn = vcsConnectionFor(backend, ctx.userId);
        const [ownerPart] = repoPath.split('/');
        p.vcs = {
          id: p.id,
          backend,
          repoUrl: `https://${backend.toLowerCase()}.com/${repoPath}`,
          ref: cfg.ref ?? 'main',
          name: repoPath,
          subDir: subDirFormatted,
          backendUser: {
            remoteName: vconn?.userName ?? ctx.me?.name ?? 'User',
            remoteUrl: `https://${backend.toLowerCase()}.com/${ownerPart ?? ''}`,
            id: ctx.userId,
            __typename: 'VcsUser',
          },
          lastPushDate: null,
          __typename: 'ProjectVcs',
        };
      }

      // the template's entrypoint becomes the previewed file (never a binary)
      const entry = vars.template?.entrypoint ?? 'main.typ';
      p.previewed =
        (
          p.files.find((f) => f.name === entry && f.isMultiplayable) ??
          p.files.find((f) => f.name.endsWith('.typ') && !f.name.includes('/')) ??
          p.files.find((f) => f.name.endsWith('.typ')) ??
          p.files[0]
        )?.id ?? null;
      for (const f of p.files) if (f.isMultiplayable) seedDocText(p.id, f.id, f._seed ?? '');
      state.projects.push(p);
      markProject(p);
      if (team) {
        try {
          getAuthDb()
            ?.prepare('INSERT OR IGNORE INTO team_projects (team_id, project_id, created) VALUES (?, ?, ?)')
            .run(team.id, p.id, nowTs);
        } catch {}
      }
      persistState();
      log(`  project created: ${p.id} "${p.name}"`);
      // pin the creation moment as version #1 ("Project created",
      // backdated, idempotent)
      try {
        history?.ensureInitialVersion(getAuthDb(), p.id, projectOwnerId ?? p.owner?.id ?? null, nowTs);
      } catch {
        /* history never breaks creation */
      }
      return { data: { createProject: coreProjectView(p) } };
  }

  /** Takes a project out altogether: its row, its packages, its files and their history. */
  function erase(id: string, field: 'deleteProject') {
      state.projects = state.projects.filter((x) => x.id !== id);
      markProjectGone(id);
      unpublishProjectPackages(id);
      // the project goes from the disk and from memory whole (eraseProjects): its documents,
      // the text its files were created from, its uploads and thumbnails, and its history
      eraseProjects([{ id }]);
      persistState();
      log(`  project deleted: ${id}`);
      return { data: { [field]: id } };
  }

  return withPolicy(POLICY, {
    ProjectJoin: async (_vars, ctx) => {
      // opening a share link as an external member
      const p = ctx.project;
      p.externalMembers = p.externalMembers ?? [];
      if (!p.externalMembers.some((m) => m.user?.id === ctx.userId)) {
        p.externalMembers.push({
          user: userRef(ctx.userId),
          canWrite: ctx.share === 'write',
          canReview: ctx.share !== 'read',
          __typename: 'ProjectMember',
        });
        persistState();
      }
      return { data: { joinProject: { id: p.id, __typename: 'Project' } } };
    },
    EditProject: async (vars, { me, userId, project: p, access }) => {
      if (vars.owner !== undefined) {
        const currentOwnerId = p.owner?.id ?? userId;
        const canMove =
          me?.is_admin ||
          currentOwnerId === userId ||
          (p.owner?.__typename === 'Team' && (me?.teams ?? []).some((t: any) => t.id === currentOwnerId));
        if (!canMove) {
          return problem('Only the project owner or a team member can move this project.');
        }
        let nextOwner: any;
        if (vars.owner === null || vars.owner === userId) {
          nextOwner = userRef(userId);
        } else {
          const targetTeam =
            (me?.teams ?? []).find((t: any) => t.id === vars.owner) ||
            (me?.is_admin ? (state.teams ?? []).find((t: any) => t.id === vars.owner) : null);
          if (!targetTeam) {
            return problem('Team not found or you do not have access.');
          }
          nextOwner = {
            id: targetTeam.id,
            name: targetTeam.name,
            avatar: targetTeam.avatar ?? null,
            __typename: 'Team',
          };
        }
        if (p.owner?.id !== nextOwner.id) {
          p.owner = nextOwner;
          if (vars.folder === undefined) p.folder = null;
          if (typeof loadPackageIndex === 'function' && typeof savePackageIndex === 'function') {
            const pkgIndex = loadPackageIndex();
            let pkgChanged = false;
            for (const entry of pkgIndex) {
              if (entry._projectId === p.id && entry._ownerId !== nextOwner.id) {
                entry._ownerId = nextOwner.id;
                pkgChanged = true;
              }
            }
            if (pkgChanged) savePackageIndex(pkgIndex);
          }
        }
      }
      if (vars.folder && p.owner?.__typename === 'Team') {
        const folders = teamFolders(p.owner.id, me);
        if (!folders?.some((folder) => folder.id === vars.folder)) {
          return problem('Folder not found in this team.');
        }
      } else if (vars.folder && (state.teams ?? []).some((team) => (team.folders ?? []).some((folder) => folder.id === vars.folder))) {
        return problem('Only team-owned projects can be moved into team folders.');
      }
      if (vars.name !== undefined) p.name = vars.name;
      if (vars.previewed !== undefined) p.previewed = vars.previewed;
      if (vars.pinnedVersion !== undefined) p.pinnedVersion = vars.pinnedVersion;
      if (vars.folder !== undefined) p.folder = vars.folder === null ? null : { id: vars.folder };
      if (vars.settings !== undefined) p.settings = vars.settings;
      if (vars.sharedPackages !== undefined) applySharedPackages(p, vars.sharedPackages);
      // read/review/write enable/disable share links (undefined = no change)
      // Share links are project ids prefixed by the access level:
      //   r... read-only, R... review-only, w... read-write  (observed on typst.app)
      const token = (prefix) => `${prefix}${genId(21)}`;
      // A link is made where there is none — a project that never had the field gets one as well.
      if (vars.read === true && p.shareLinkReadOnly == null) p.shareLinkReadOnly = token('r');
      if (vars.read === false) p.shareLinkReadOnly = null;
      if (vars.review === true && p.shareLinkReviewOnly == null) p.shareLinkReviewOnly = token('R');
      if (vars.review === false) p.shareLinkReviewOnly = null;
      if (vars.write === true && p.shareLinkReadWrite == null) p.shareLinkReadWrite = token('w');
      if (vars.write === false) p.shareLinkReadWrite = null;
      touchProject(p);
      persistState();
      broadcastRefresh(1 /* Project */, 1 /* Update */, [p.id]);
      return { data: { updateProject: metaView(p, access.canManage) } };
    },
    EditProjectMember: async (vars, { project: p }) => {
      {
        // Project → Share → per-member permissions
        const member = (p.externalMembers ?? []).find((m) => m.user?.id === vars.userId);
        if (!member) return { data: { updateProjectMember: null }, errors: [{ message: 'Member not found.' }] };
        const memberAccess = member.access ?? member;
        if (vars.canWrite !== undefined) memberAccess.canWrite = Boolean(vars.canWrite);
        if (vars.canReview !== undefined) memberAccess.canReview = Boolean(vars.canReview);
        persistState();
        broadcastRefresh(1 /* Project */, 1 /* Update */, [p.id]);
        return { data: { updateProjectMember: { user: { id: member.user.id }, __typename: 'ProjectMember' } } };
      }

      // ---- team members ----------------------------------------------------
    },
    createFolder: async (vars, ctx) => {
      // real capture: { name, parent: null, owner: null } -> FolderFields
      const { me, userId } = ctx;
      const workspace = workspaceOf(vars.owner, ctx);
      if ('error' in workspace) return workspace.error;
      const team = workspace.team ? teamFolders(workspace.team.id, me) : null;
      if (team && vars.parent && !team.some((item) => item.id === vars.parent)) {
        return problem('Parent folder not found in this team.');
      }
      const folder = {
        id: genId(),
        name: vars.name,
        created: now(),
        modified: now(),
        parent: vars.parent ? { id: vars.parent, __typename: 'Folder' } : null,
        owner: { id: vars.owner ?? userId, __typename: team ? 'Team' : 'User' },
        __typename: 'Folder',
      };
      (team ?? me.folders).push(folder);
      persistState();
      log(`  folder created: ${folder.id} "${folder.name}"`);
      return { data: { createFolder: folderView(folder) } };
    },
    updateFolder: async (vars, ctx) => {
      const { me } = ctx;
      const workspace = workspaceOf(vars.owner, ctx);
      if ('error' in workspace) return workspace.error;
      const team = workspace.team ? teamFolders(workspace.team.id, me) : null;
      const list = team ?? me.folders;
      const folder = list.find((x) => x.id === vars.id);
      if (folder) {
        if (team && vars.parent) {
          let parent = list.find((item) => item.id === vars.parent);
          if (!parent) return problem('Parent folder not found in this team.');
          const seen = new Set([folder.id]);
          while (parent) {
            if (seen.has(parent.id)) return problem('Cannot move a folder into itself.');
            seen.add(parent.id);
            parent = list.find((item) => item.id === parent.parent?.id);
          }
        }
        if (vars.name !== undefined) folder.name = vars.name;
        if (vars.parent !== undefined) folder.parent = vars.parent ? { id: vars.parent, __typename: 'Folder' } : null;
        folder.modified = now();
        persistState();
      }
      return { data: { updateFolder: folder ? folderView(folder) : null } };
    },
    deleteFolder: async (vars, ctx) => {
      // real capture: { id } -> { deleteFolder: true }
      const { me, userId } = ctx;
      const workspace = workspaceOf(vars.owner, ctx);
      if ('error' in workspace) return workspace.error;
      const team = workspace.team ? teamFolders(workspace.team.id, me) : null;
      if (team) {
        const index = team.findIndex((folder) => folder.id === vars.id);
        if (index < 0) return problem('Folder not found.');
        team.splice(index, 1);
        for (const folder of team) if (folder.parent?.id === vars.id) folder.parent = null;
      } else {
        if (!me.folders.some((folder) => folder.id === vars.id)) {
          return problem('Folder not found.');
        }
        me.folders = me.folders.filter((x) => x.id !== vars.id);
      }
      // projects inside the folder move back to the root (client does the same)
      const ownerId = vars.owner || userId;
      for (const p of projectIndex.ownedBy(ownerId)) {
        if (p.owner?.id === ownerId && p.folder?.id === vars.id) {
          p.folder = null;
          markProject(p);
        }
      }
      persistState();
      return { data: { deleteFolder: true } };
    },
    createProject: createProjectFrom,
    CreateProjectMutation: createProjectFrom,
    DuplicateProjectMutation: async (vars, ctx) => {
      // The copy is made in the caller's own workspace, or in a team the caller is of.
      const workspace = workspaceOf(vars.owner, ctx);
      if ('error' in workspace) return workspace.error;
      const { me, userId, project: src } = ctx;
      // Enforce active project quota & storage quota — of whoever will own the copy
      const projectOwnerId = vars.owner ?? userId;
      const limit = limitReached(projectOwnerId, 'duplicateProject');
      if (limit) return limit;
      const quotas = getEntityQuotas(projectOwnerId);
      const projSize = (src.files || []).reduce((sum, f) => sum + (f.size || 0), 0);
      const currentUsed = getEntityStorageUsage(projectOwnerId);
      if (currentUsed + projSize > quotas.totalStorageBytes) {
        return {
          data: { duplicateProject: null },
          errors: [
            {
              message: `Storage quota exceeded (${quotas.totalStorageMb} MB max for ${quotas.tierName}). Not enough space to duplicate project.`,
            },
          ],
        };
      }
      // The copy is assembled whole first — its own id, its own file ids — and becomes a project
      // of the list only then.
      const draft = JSON.parse(JSON.stringify(src));
      draft.id = genId(22);
      draft.name = vars.name ?? `${src.name} (copy)`;
      draft.created = now();
      draft.modified = now();
      draft.owner = ownerRef(workspace.team, me, userId);
      draft.thumbnail = null;
      draft.shareLinkReadOnly = null;
      draft.shareLinkReviewOnly = null;
      draft.shareLinkReadWrite = null;
      draft.pendingInvitations = [];
      draft.externalMembers = [];
      // new file ids + copy the CRDT content of each file
      const idMap = new Map();
      for (const f of draft.files) {
        const nid = genId();
        idMap.set(f.id, nid);
        const text = docText(src.id, f.id);
        f.id = nid;
        f._seed = text;
        seedDocText(draft.id, nid, text);
      }
      draft.previewed = idMap.get(src.previewed) ?? draft.files[0]?.id ?? null;
      draft.comments = [];
      const copy = createProject(draft);
      state.projects.push(copy);
      markProject(copy);
      persistState();
      log(`  project duplicated: ${src.id} -> ${copy.id}`);
      try {
        history?.ensureInitialVersion(getAuthDb(), copy.id, projectOwnerId ?? copy.owner?.id ?? null, copy.created);
      } catch {
        /* history never breaks duplication */
      }
      return { data: { duplicateProject: coreProjectView(copy) } };
    },
    deleteProject: async (_vars, { project }) => erase(project.id, 'deleteProject'),
    DeleteProjectMutation: async (_vars, { project }) => erase(project.id, 'deleteProject'),
    InviteProjectMember: async (vars, { userId, project: p }) => {
      // real capture: inviteProjectMember + updateProject(sharedPackages)
      // Same guardrails as team invitations: the share dialog only checks the
      // shape of the address. typst.app rejects inviting yourself
      // (PROJECT_CANNOT_ADD_SELF) and re-inviting an existing member.
      const inviteEmail = String(vars.email ?? '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail)) {
        return problem('The email address is invalid.');
      }
      const isSelf = userEmails(userId).some((e) => String(e.address ?? '').toLowerCase() === inviteEmail);
      if (
        isSelf ||
        (p.externalMembers ?? []).some((m) => emailAddressOf(m.user).toLowerCase() === inviteEmail)
      ) {
        return {
          data: null,
          errors: [
            {
              message: isSelf
                ? 'You cannot add yourself to a project you own.'
                : 'The user is already a member of the project.',
              code: isSelf ? 'PROJECT_CANNOT_ADD_SELF' : 'PROJECT_EXTERNAL_MEMBER_ALREADY_REGISTERED',
            },
          ],
        };
      }
      if ((p.pendingInvitations ?? []).some((x) => String(x.email).toLowerCase() === inviteEmail)) {
        return {
          data: null,
          errors: [
            { message: 'The user is already invited to the project.', code: 'PROJECT_EXTERNAL_MEMBER_ALREADY_INVITED' },
          ],
        };
      }
      const record = addProjectInvitation(p, inviteEmail, { canWrite: vars.canWrite, canReview: vars.canReview });
      const inv = {
        id: record.id,
        email: record.email,
        canReview: record.canReview,
        canWrite: record.canWrite,
        __typename: 'ProjectInvitation',
      };
      if (vars.sharedPackages) applySharedPackages(p, vars.sharedPackages);
      touchProject(p);
      persistState();
      broadcastRefresh(1, 1, [p.id]);
      log(`  invited ${vars.email} to ${p.id} (write=${inv.canWrite}, review=${inv.canReview})`);
      return {
        data: {
          inviteProjectMember: inv,
          updateProject: { id: p.id, sharedPackages: sharedPackagesView(p, true), __typename: 'Project' },
        },
      };
    },
    ProjectInvitationAcceptMutation: async (_vars, ctx) => {
      // accepting an email invite turns it into an external membership
      const { userId, me, project: p } = ctx;
      const myEmails = userEmails(userId).map((e) => (e.address || e || '').toLowerCase());
      if (me?.email?.address) myEmails.push(me.email.address.toLowerCase());
      // An invitation is addressed to an address: it is the caller's if one of the caller's
      // addresses is the one it was sent to.
      const mine = (address: unknown) => myEmails.includes(String(address || '').toLowerCase());
      const rec = invitations().find((x) => x.projectId === p.id && x.status === 'pending' && mine(x.email));
      const pending = (p.pendingInvitations ?? []).find((x) => mine(x.email));
      // Nobody is made a member of a project they were not invited to.
      if (!rec && !pending) {
        return { data: null, errors: [{ message: 'No pending invitation found.', extensions: { code: 'INVITATION_NOT_FOUND' } }] };
      }
      if (rec) rec.status = 'accepted';
      const canWrite = Boolean(pending ? pending.canWrite : rec ? rec.canWrite : false);
      const canReview = Boolean(pending ? pending.canReview : rec ? rec.canReview : false);
      p.externalMembers = [
        ...(p.externalMembers ?? []).filter((m) => m.user?.id !== userId),
        {
          user: { id: userId, name: me?.name ?? 'User', avatar: me?.avatar ?? null, __typename: 'User' },
          canWrite,
          canReview,
          __typename: 'ProjectMember',
        },
      ];
      p.pendingInvitations = (p.pendingInvitations ?? []).filter(
        (x) => !myEmails.includes((x.email || '').toLowerCase()) && x !== pending,
      );
      persistState(true);
      log(`  project invitation accepted: ${p.id}`);
      return {
        data: {
          acceptProjectInvitation: {
            id: p.id,
            name: p.name,
            created: p.created ?? null,
            modified: p.modified,
            owner: p.owner,
            // the access the membership just gave the caller
            access: access.accessOf({ project: p, share: null }, me),
            thumbnail: p.thumbnail
              ? { id: p.thumbnail.id, url: thumbnailView(p)?.url ?? null, __typename: 'ProjectThumbnail' }
              : null,
            packages: p.packages ?? [],
            folder: p.folder ?? null,
            __typename: 'Project',
          },
        },
      };
    },
    ProjectInvitationDeclineMutation: async (_vars, ctx) => {
      const { userId, me, project: p } = ctx;
      const myEmails = userEmails(userId).map((e) => (e.address || e || '').toLowerCase());
      if (me?.email?.address) myEmails.push(me.email.address.toLowerCase());
      const mine = (address: unknown) => myEmails.includes(String(address || '').toLowerCase());
      for (const rec of invitations()) {
        if (rec.projectId === p.id && rec.status === 'pending' && mine(rec.email)) rec.status = 'declined';
      }
      p.pendingInvitations = (p.pendingInvitations ?? []).filter((x) => !mine(x.email));
      persistState(true);
      log(`  project invitation declined: ${p.id}`);
      return { data: { declineProjectInvitation: true } };
    },
    ProjectRevokeInvitationMutation: async (vars, { project: p }) => {
      // The schema returns the *invitation id* (a scalar ID), and the client's
      // cache update does `evict(ProjectInvitation:{id})` with it. Returning
      // `true` left the invitation visible in the UI.
      const email = (vars.email || '').toLowerCase();
      const inv = (p.pendingInvitations ?? []).find((x) => (x.email || '').toLowerCase() === email);
      p.pendingInvitations = (p.pendingInvitations ?? []).filter((x) => (x.email || '').toLowerCase() !== email);
      state.invitations = (invitations() || []).filter(
        (x) => !(x.projectId === p.id && (x.email || '').toLowerCase() === email),
      );
      persistState(true);
      broadcastRefresh(1 /* Project */, 1 /* Update */, [p.id]);
      log(`  invitation revoked: ${vars.email} from ${p.id}`);
      return { data: { revokeProjectInvitation: inv?.id ?? null } };
    },
    DeleteProjectMember: async (vars, { project: p }) => {
      // client filters externalMembers by userId, then evicts the project
      p.externalMembers = (p.externalMembers ?? []).filter((m) => m.user?.id !== vars.userId);
      persistState();
      broadcastRefresh(1, 1, [p.id]);
      return { data: { deleteProjectMember: true } };
    },
    // what a member may do: read, review (comment), or write — the levels of an invitation
    UpdateProjectMember: async (vars, { project: p }) => {
      const member = (p.externalMembers ?? []).find((m) => m.user?.id === vars.userId);
      if (!member) return problem('The user is not a member of the project.');
      if (vars.canWrite !== undefined) member.canWrite = Boolean(vars.canWrite);
      if (vars.canReview !== undefined) member.canReview = Boolean(vars.canReview);
      touchProject(p);
      persistState();
      broadcastRefresh(1, 1, [p.id]);
      return { data: { updateProjectMember: true } };
    },
    // an invitation taken back: it can no longer be accepted, and the project stops listing it
    DeleteProjectInvitation: async (vars, { project: p }) => {
      const removed = removeProjectInvitation(p, String(vars.id ?? ''));
      if (!removed) return problem('The invitation is no longer pending.');
      touchProject(p);
      persistState();
      broadcastRefresh(1, 1, [p.id]);
      return { data: { deleteProjectInvitation: true } };
    },

    ReportProject: async () => {
      return { data: { reportProject: true } };
    },
  });
}
