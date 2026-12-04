/**
 * Queries of the signed-in user's own account: subscriptions, features, multi-factor authentication,
 * storage, emails, the answers a native sign-in flow needs.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';

const own = { scope: 'user' } as const;

/** What these operations act on: the caller. */
const POLICY = {
  SubscriptionDetailsWithTransactions: own,
  SubscriptionDetails: own,
  Subscription: own,
  CheckSubscription: own,
  Features: own,
  UserMfa: own,
  UserStorageQuery: own,
  CheckEmailVerification: own,
  UserForNativeAuthSetup: own,
  UserForNativeElevation: own,
  GetCountryCode: own,
} satisfies Record<string, Policy>;

export function createAccountQueries(context: Record<string, any>): OperationTable {
  const { state, mfaView, now, authUserRow, emailView, getUserQuotas, getUserStorageUsage, userEmails, userSubscriptionsView } = context;

  /** The caller's subscriptions, as their account page reads them. */
  function subscriptionsOf({ me, userId }: OperationContext) {
    return {
      data: {
        user: { id: userId, name: me?.name || 'User', subscriptions: userSubscriptionsView(userId), transactions: [], __typename: 'User' },
      },
    };
  }

  return withPolicy(POLICY, {
    SubscriptionDetailsWithTransactions: async (_vars, ctx) => subscriptionsOf(ctx),
    SubscriptionDetails: async (_vars, ctx) => subscriptionsOf(ctx),
    Subscription: async (_vars, ctx) => subscriptionsOf(ctx),
    CheckSubscription: async (_vars, ctx) => subscriptionsOf(ctx),
    Features: async (_vars, { me }) => ({
      data: {
        user: { id: me.id, telemetryLevel: me.telemetryLevel, features: me.features, __typename: 'User' },
        features: state.features,
      },
    }),
    UserMfa: async (_vars, ctx) => ({ data: { user: { id: ctx.me.id, mfa: mfaView(authUserRow(ctx.userId)) } } }),
    UserStorageQuery: async (_vars, ctx) => {
      const { me: u, userId } = ctx;
      return {
        data: {
          user: {
            id: u.id,
            name: u.name,
            storageUsage: {
              used: Math.ceil(getUserStorageUsage(userId) / 1024),
              available: Math.floor(getUserQuotas(userId).totalStorageBytes / 1024),
              __typename: 'StorageUsage',
            },
            emails: userEmails(userId).filter(Boolean).map(emailView),
            vcsProjects: u.vcsProjects ?? [],
            occupations: u.occupations ?? [],
            hasPassword: u.hasPassword ?? true,
            allowNonNativePersonalAccess: u.allowNonNativePersonalAccess ?? true,
            userInfoSource: u.userInfoSource ?? null,
            ssoConnections: u.ssoConnections ?? [],
          },
          session: { started: state.sessionStarted ?? now(), native: true, sso: [] },
        },
      };
    },
    CheckEmailVerification: async (_vars, ctx) => {
      const primary = userEmails(ctx.userId).find((e: any) => e.primary) ?? userEmails(ctx.userId)[0];
      return { data: { user: { id: ctx.me.id, email: primary ? emailView(primary) : null, __typename: 'User' } } };
    },
    UserForNativeAuthSetup: async (_vars, { me: u, userId }) => ({
      data: {
        user: {
          id: u.id,
          hasPassword: u.hasPassword ?? true,
          emails: userEmails(userId)
            .filter(Boolean)
            .map((e: any) => ({ id: e.id, address: e.address, confirmed: Boolean(e.confirmed), sso: e.sso ?? null, __typename: 'Email' })),
          __typename: 'User',
        },
      },
    }),
    UserForNativeElevation: async (_vars, ctx) => ({ data: { user: { id: ctx.me.id, mfa: mfaView(authUserRow(ctx.userId)), __typename: 'User' } } }),
    GetCountryCode: async () => ({ data: { countryCode: null } }),
  });
}
