/**
 * A project's link to a repository (GitHub, GitLab): connecting it, pushing the project to it and
 * pulling it back, and the caller's own connections to those services. Connecting, pushing and
 * pulling change the project, under write access to it; the connections are the caller's own.
 */
import { withPolicy, type OperationContext, type Policy } from '../operation.js';
import { projectOf, projectVariable } from '../targets.js';

const onProject = { scope: 'project', grant: 'write' } as const;
const own = { scope: 'user' } as const;

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  ConnectVcs: { ...onProject, target: projectOf },
  ConnectVcsMutation: { ...onProject, target: projectOf },
  DisconnectVcs: { ...onProject, target: projectOf },
  DisconnectVcsMutation: { ...onProject, target: projectOf },
  ReconnectVcs: { ...onProject, target: projectVariable },
  VcsPushMutation: { ...onProject, target: projectVariable },
  VcsPullMutation: { ...onProject, target: projectVariable },
  DisconnectOAuth: own,
  AuthorizeOAuth: own,
} satisfies Record<string, Policy>;

export function createVcsResolvers(deps: Record<string, any>) {
  const {
      DATA, LOCAL_ORIGIN, docText, genId, getAuthDb, getAuthDbConnection,
      handleRevokedConnection, integrations, log, now, path, persistState,
      vcsConnectionFor, vcsConnections, vcsView
  } = deps;

  async function connect(vars: any, ctx: OperationContext) {
      // real capture shape: { project, config: { ref, repository:"owner/repo", subdir, vcs } }
      const { me } = ctx;
      const p = ctx.project;
      const cfg = vars.config ?? vars.vcs ?? {};
      const [owner, name] = String(cfg.repository ?? '').split('/');
      // ensure the account exists (the wizard only shows accounts already connected)
      if (!vcsConnectionFor(cfg.vcs, ctx.userId)) {
        vcsConnections(ctx.userId).push({
          id: genId(11), backend: cfg.vcs, userName: me?.name || 'Demo User',
          repositories: [{ id: genId(11), owner: owner ?? 'owner', name: name ?? 'repo', defaultRef: cfg.ref ?? 'main' }],
        });
      }
      const repoFullName = cfg.repository?.includes('/') ? cfg.repository : `${owner || me?.name || 'demo'}/${name || 'repo'}`;
      const subDirFormatted = cfg.subdir ? (cfg.subdir.startsWith('/') ? cfg.subdir : '/' + cfg.subdir).replace(/\/?$/, '/') : null;
      p.vcs = {
        id: p.id,
        backend: cfg.vcs,
        repoUrl: `https://${String(cfg.vcs).toLowerCase()}.com/${repoFullName}`,
        ref: cfg.ref ?? 'main',
        name: repoFullName,
        subDir: subDirFormatted,
        backendUser: {
          remoteName: me?.name || 'Demo User',
          remoteUrl: `https://${String(cfg.vcs).toLowerCase()}.com/${owner || me?.name || 'demo'}`,
          id: ctx.userId,
          __typename: 'VcsUser',
        },
        // Only VcsPushMutation sets this, after the provider confirms a commit.
        lastPushDate: null,
        __typename: 'ProjectVcs',
      };
      persistState();
      log(`  vcs connected: ${p.id} -> ${cfg.repository} (${cfg.vcs})`);
      return { data: { connectVcs: vcsView(p.vcs, p.id, ctx.userId) } };
  }

  async function disconnect(_vars: any, ctx: OperationContext) {
      ctx.project.vcs = null;
      persistState();
      return { data: { disconnectVcs: true } };
  }

  return withPolicy(POLICY, {
  "ConnectVcs":   connect,
  "ConnectVcsMutation":   connect,
  "DisconnectVcs":   disconnect,
  "DisconnectVcsMutation":   disconnect,
  "ReconnectVcs":   async (_vars, ctx) => {

          const { me } = ctx;
          const p = ctx.project;
          if (p?.vcs) {
            const owner = p.vcs.name?.includes('/') ? p.vcs.name.split('/')[0] : (me?.name || 'demo');
            p.vcs.backendUser = {
              remoteName: me?.name || 'Demo User',
              remoteUrl: `https://${String(p.vcs.backend || 'github').toLowerCase()}.com/${owner}`,
              id: ctx.userId,
              __typename: 'VcsUser',
            };
          }
          persistState();
          return { data: { reconnectVcs: p.vcs?.backendUser ?? null } };
  },
  "VcsPushMutation":   async (vars, { userId: reqUserId, project: p }) => {

          if (!p.vcs) {
            return { data: null, errors: [{ message: '', extensions: { code: ['VCS_NOT_FOUND'] } }] };
          }
          const backend = p.vcs.backend;
          const connRow = getAuthDbConnection(reqUserId, backend);
          if (!connRow) {
            return { data: null, errors: [{ message: '', extensions: { code: ['VCS_NO_ACCOUNT'] } }] };
          }
          try {
            const pushRes = await integrations.pushVcsCommit(backend, connRow, p, {
              message: vars.message || 'Update from Typst',
              email: vars.email,
              files: p.files.map((f) => ({
                ...f,
                // Editable Typst/text files live in the Yjs document; they are not
                // necessarily present in the binary blob directory.
                _seed: f.isMultiplayable ? docText(p.id, f.id) : f._seed,
              })),
              blobsDir: path.join(DATA, 'blobs', p.id),
            });
            p.vcs.lastPushDate = now();
            persistState();
            log(`  vcs push success: ${p.id} "${vars.message ?? ''}" (${pushRes.sha})`);
          } catch (err) {
            if (integrations.isAuthRevokedError(err)) {
              handleRevokedConnection(reqUserId, backend);
              return { data: null, errors: [{ message: `Your ${backend} authorization was revoked on the provider. Please reconnect in Settings.` }] };
            }
            if (err.code === 'VCS_NO_CHANGES' || /nothing to push/i.test(err.message) || /no changes/i.test(err.message) || /already exists/i.test(err.message) || /same content/i.test(err.message)) {
              return { data: null, errors: [{ message: '', extensions: { code: ['VCS_NO_CHANGES'] } }] };
            }
            if (err.code === 'VCS_OUT_OF_SYNC' || /fast forward/i.test(err.message)) {
              return { data: null, errors: [{ message: '', extensions: { code: ['VCS_OUT_OF_SYNC'] } }] };
            }
            log(`  vcs push error: ${err.message}`);
            return { data: null, errors: [{ message: err.message, extensions: { code: [err.code || 'UNKNOWN_ERROR'] } }] };
          }
          return { data: { vcsPush: true } };
  },
  "VcsPullMutation":   async (_vars, { userId: reqUserId, project: p }) => {

          const backend = p?.vcs?.backend;
          const connRow = getAuthDbConnection(reqUserId, backend);
          let pullResult = { deletedFiles: [], updatedBlobs: [], createdTwice: [], __typename: 'VcsPullResult' };
          if (p.vcs && connRow) {
            try {
              pullResult = await integrations.pullVcsCommit(backend, connRow, p, {
                blobsDir: path.join(DATA, 'blobs', p.id),
              });
            } catch (err) {
              if (integrations.isAuthRevokedError(err)) {
                handleRevokedConnection(reqUserId, backend);
                throw new Error(`Your ${backend} authorization was revoked on the provider. Please reconnect in Settings.`);
              }
              log(`  vcs pull error: ${err.message}`);
            }
          }
          return { data: { vcsPull: pullResult } };
  },
  "DisconnectOAuth":   async (vars, { me, userId: reqUserId }) => {

          // Zotero / Mendeley / GitHub / GitLab account disconnect
          const svc = String(vars.service ?? '').toLowerCase();
          if (svc === 'zotero') me.zotero = null;
          else if (svc === 'mendeley') me.mendeley = null;
          else me.vcsConnections = vcsConnections(reqUserId).filter((c) => (c.backend || '').toLowerCase() !== svc);
          const adb = getAuthDb();
          if (adb) {
            try {
              adb.prepare('DELETE FROM connections WHERE user_id = ? AND provider = ?').run(reqUserId, svc);
            } catch (e) {
              log(`oauth db disconnect error: ${e.message}`);
            }
          }
          persistState();
          return { data: { disconnectOAuth: true } };
  },
  "AuthorizeOAuth":   async (vars) => {

          // The client does `window.open(result, '_blank')` and expects the OAuth
          // consent page. We serve a local stand-in that connects the service and
          // bounces back to where the user came from.
          const svc = String(vars.service ?? '').toUpperCase();
          const url = `${LOCAL_ORIGIN}/oauth/authorize?service=${encodeURIComponent(svc)}`;
          log(`  authorizeOAuth ${svc} -> ${url}`);
          return { data: { authorizeOAuth: url } };
  },
  });
}
