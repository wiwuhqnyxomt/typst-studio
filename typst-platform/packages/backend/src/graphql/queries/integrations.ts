/**
 * Queries of the caller's reference managers (Zotero, Mendeley): what is connected, refreshed from
 * the service when asked.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';

const own = { scope: 'user' } as const;

/** What these operations act on: the caller. */
const POLICY = {
  UserIntegrationsQuery: own,
  RefreshZotero: own,
  RefreshMendeley: own,
  ReferenceManagerMeta: own,
} satisfies Record<string, Policy>;

export function createIntegrationQueries(context: Record<string, any>): OperationTable {
  const { vcsConnectionsView, refreshMendeleyIntegration, refreshUserIntegrations, refreshZoteroIntegration } = context;

  /** The caller as the answer names them, with whichever of their reference managers are asked for. */
  const userWith = ({ me }: OperationContext, managers: Record<string, any>) => ({
    data: { user: { id: me.id, ...managers, __typename: 'User' } },
  });

  return withPolicy(POLICY, {
    UserIntegrationsQuery: async (_vars, ctx) => {
      await refreshUserIntegrations(ctx.userId, false);
      return {
        data: { user: { id: ctx.me.id, zotero: ctx.me.zotero ?? null, mendeley: ctx.me.mendeley ?? null, vcs: vcsConnectionsView(ctx.userId) } },
      };
    },
    RefreshZotero: async (_vars, ctx) => {
      await refreshZoteroIntegration(ctx.userId);
      return userWith(ctx, { zotero: ctx.me.zotero ?? null });
    },
    RefreshMendeley: async (_vars, ctx) => {
      await refreshMendeleyIntegration(ctx.userId);
      return userWith(ctx, { mendeley: ctx.me.mendeley ?? null });
    },
    ReferenceManagerMeta: async (_vars, ctx) => {
      await refreshZoteroIntegration(ctx.userId);
      await refreshMendeleyIntegration(ctx.userId);
      return userWith(ctx, { zotero: ctx.me.zotero ?? null, mendeley: ctx.me.mendeley ?? null });
    },
  });
}
