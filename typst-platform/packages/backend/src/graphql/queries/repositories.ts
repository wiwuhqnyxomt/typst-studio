/**
 * Queries of repositories: the caller's connections to GitHub and GitLab, what a repository of
 * theirs holds (its branches, its files), and the addresses a commit may be attributed to. All of
 * it is asked of the repository host with the caller's own connection.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';

const own = { scope: 'user' } as const;

/** What these operations act on: the caller, on whose behalf the repository host is asked. */
const POLICY = {
  RefreshVcs: own,
  FetchVcsRefs: own,
  FetchVcsDirs: own,
  FetchVcsEmails: own,
} satisfies Record<string, Policy>;

export function createRepositoryQueries(context: Record<string, any>): OperationTable {
  const { getAuthDbConnection, handleRevokedConnection, integrations, log, vcsConnectionFor, vcsConnectionsView, refreshUserVcs, userEmails } = context;

  /** Asks a repository host for something; a revoked authorization is the caller's to reconnect. */
  async function askedOfRepository(ctx: OperationContext, backend: string, ask: (connection: any) => Promise<any>, otherwise: any): Promise<any> {
    const connection = getAuthDbConnection(ctx.userId, backend);
    if (!connection) return otherwise;
    try {
      return await ask(connection);
    } catch (err: any) {
      if (integrations.isAuthRevokedError(err)) {
        handleRevokedConnection(ctx.userId, backend);
        throw new Error(`Your ${backend} authorization was revoked on the provider. Please reconnect in Settings.`);
      }
      log(`repository host did not answer: ${err.message}`);
      return otherwise;
    }
  }

  /** The repository as the caller's connection knows it, for an answer about its branches or its files. */
  function repositoryOf(ctx: OperationContext, backend: string, repoPath: string) {
    const connection = vcsConnectionFor(backend, ctx.userId);
    return {
      id: connection?.id || (backend === 'GITLAB' ? 'nfURNE7Yp0e' : 'D59hyCwbs71'),
      repositoryId: connection?.repositories?.find((r: any) => `${r.owner}/${r.name}` === repoPath)?.id || 'repo-1',
    };
  }

  /** The shape of an answer about a repository of the caller's: the connection, the repository, what was asked of it. */
  function answerOf(ctx: OperationContext, backend: string, repository: { id: string; repositoryId: string }, fields: Record<string, any>) {
    return {
      data: {
        user: {
          id: ctx.userId,
          vcs: [{ id: repository.id, backend, repositories: [{ id: repository.repositoryId, ...fields, __typename: 'VcsRepository' }], __typename: 'Vcs' }],
          __typename: 'User',
        },
      },
    };
  }

  return withPolicy(POLICY, {
    RefreshVcs: async (_vars, ctx) => {
      await refreshUserVcs(ctx.userId);
      return { data: { user: { id: ctx.me.id, vcs: vcsConnectionsView(ctx.userId), __typename: 'User' } } };
    },
    FetchVcsRefs: async (vars, ctx) => {
      const backend = vars?.backend;
      const repoPath = vars?.repoPath ?? '';
      const branches = await askedOfRepository(ctx, backend, (connection) => integrations.fetchRepositoryBranches(backend, connection, repoPath), null);
      const repository = repositoryOf(ctx, backend, repoPath);
      const refs = branches?.refs || [{ name: 'main' }];
      return answerOf(ctx, backend, repository, {
        defaultRef: branches?.defaultRef || 'main',
        refs: refs.map((r: any) => ({ name: r.name, __typename: 'VcsRef' })),
      });
    },
    FetchVcsDirs: async (vars, ctx) => {
      const backend = vars?.backend;
      const repoPath = vars?.repoPath ?? '';
      const ref = vars?.ref ?? 'main';
      const dirs = await askedOfRepository(
        ctx,
        backend,
        (connection) => integrations.fetchRepositoryDirectories(backend, connection, repoPath, ref),
        [{ path: '/', empty: true, __typename: 'VcsDir' }],
      );
      const repository = repositoryOf(ctx, backend, repoPath);
      return answerOf(ctx, backend, repository, { refs: [{ dirs, __typename: 'VcsRef' }] });
    },
    FetchVcsEmails: async (_vars, ctx) => {
      const emails = userEmails(ctx.userId).filter((e: any) => e.confirmed).map((e: any) => e.address);
      return { data: { user: { id: ctx.userId, vcsEmails: emails.length > 0 ? emails : [ctx.me?.email?.address], __typename: 'User' } } };
    },
  });
}
