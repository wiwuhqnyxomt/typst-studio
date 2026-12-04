/**
 * The GraphQL dispatcher.
 *
 * It does three things, in order: finds the operation by name among the declared ones (queries.ts and
 * mutations/); has what the operation declared enforced — the project, file or team it acts on is
 * found from its variables, and the caller's grant on it is checked; and calls the operation with
 * the very object that was authorized. An operation that is not declared is not run.
 *
 * It used to infer an operation's target from the operation's name and the names of its variables,
 * and to skip the check when it could not. That is gone: what is checked is what is changed, and
 * there is no path to an operation that was not authorized.
 */
import { clear, type Operation, type OperationContext } from './operation.js';
import { createMutationRegistry } from './mutations.js';
import { createQueryRegistry } from './queries.js';
import { normalizeResult } from './typenames.js';
import { isRefusal, type AccessService } from '../editor/services/access.service.js';

export interface GraphQLContext {
  PROJECT_ID: string;
  syncCurrentUser: (userId: string) => void;
  ensureIdentityFresh: (userId: string) => void;
  /** Who may do what to a project (services/access.service.ts). */
  access: AccessService;
  teamWithId?: (id: string) => any;
  [key: string]: any;
}

export interface GraphQLResult {
  data?: any;
  errors?: Array<{ message: string; extensions?: Record<string, any>; [key: string]: any }>;
}

export interface GraphQLDispatcher {
  opNameOf: (bodyOrObj: any) => string;
  handleGraphQL: (op: string, vars: any, query: string, reqUserId?: string | null) => Promise<GraphQLResult>;
  normalizeResult: (result: any, op?: string) => any;
}

// Operations that belong to typst.app's cloud build (billing, subscriptions)
// or to infrastructure this instance does not have (DNS, SSO providers). The
// client still renders the controls, so answer with a clear message instead of
// an internal-looking error.
const UNSUPPORTED_HINTS: Array<[RegExp, string]> = [
  [/^(GetBillingInfo|GetInvoiceUrl|ChangeBillingCycle|PreviewBillingCycleChange|ChangePaymentMethod|ResumeSubscription|UndoCancelSubscription|IssueSubscription|UpdateBillingInfo|SubmitCancellationSurvey|CollectNps|CollectMarketResponse)/,
    'Billing and subscriptions are not part of this local instance.'],
  [/^(UpdateOidcProvider|SetPendingOidcProvider|StartPendingOidcProvider|DeletePendingOidcProvider|PromotePendingOidcProvider|RediscoverOidcProvider|DeleteOidcProvider|StartOidcTestAuthentication|DisassociateUserFromOidcProvider|GetOidcUpgradeUrl|SetPendingOidcProviderClaims)/,
    'SSO provider management is not available on this instance.'],
];

function unsupportedMessage(op: string): string {
  for (const [re, message] of UNSUPPORTED_HINTS) if (re.test(op)) return message;
  return `This action (${op}) is not implemented on this local instance yet.`;
}

/** The operation a request asks for: its `operationName`, else the name in its document. */
export function opNameOf(bodyOrObj: any): string {
  try {
    const j = typeof bodyOrObj === 'object' && bodyOrObj !== null ? bodyOrObj : JSON.parse(bodyOrObj);
    if (j.operationName) return j.operationName;
    if (j.query) {
      const match = j.query.match(/(?:mutation|query)\s+([A-Za-z0-9_]+)/);
      if (match) return match[1];
    }
    return 'Unknown';
  } catch { return 'Unknown'; }
}

/** A caller without a session, as the resolvers read the caller: nobody — with none of an account's. */
const NOBODY = Object.freeze({
  id: null, name: null, avatar: null, email: null, emails: [], teams: [], folders: [], subscriptions: [],
  telemetryLevel: 'ANONYMOUS', settings: '{}', personalWorkspaceAccessError: null,
});

export function createGraphQLDispatcher(context: GraphQLContext): GraphQLDispatcher {
  const { PROJECT_ID, ensureIdentityFresh, profileFor, log, access, teamWithId, noteMutation } = context;
  const queries = createQueryRegistry(context);
  const mutations = createMutationRegistry(context);

  async function handleGraphQL(op: string, vars: any, query: string, reqUserId: string | null = null): Promise<GraphQLResult> {
    const isMutation = /^[\s\n]*mutation\b/.test(query || '');
    const operation: Operation | undefined = (isMutation ? mutations : queries)[op];
    if (!reqUserId) {
      // Anonymous callers never receive user data without a session.
      // Previously an anonymous request could fall back to a persisted user, which leaked
      // the account of whoever signed in last to anonymous callers. The one thing a
      // caller without a session may read is a project reached through a share link
      // for viewing: the access service judges the link, and gives nobody anything
      // without one. A mutation, a dashboard, anything named by its plain id: refused.
      const asked = operation && operation.scope === 'project' && operation.grant === 'read' ? operation.target?.(vars, { op, vars, userId: null, reqUserId: null, me: null, fallbackProject: PROJECT_ID }) : null;
      const reached = asked != null && asked !== undefined ? access.authorize(String(asked), null, 'read') : null;
      if (!reached || isRefusal(reached)) {
        return {
          data: null,
          errors: [{ message: 'Please sign in to continue.', extensions: { code: 'UNAUTHENTICATED' } }],
        };
      }
    } else {
      ensureIdentityFresh(reqUserId);
    }
    if (isMutation) log(`  mutation: ${op}`);
    if (!operation) {
      if (!isMutation) log(`  graphql stub(query): ${op}`);
      return { data: null, errors: [{ message: unsupportedMessage(op), code: 'NOT_IMPLEMENTED' }] };
    }

    const ctx: OperationContext = {
      op, vars, userId: reqUserId, reqUserId, me: reqUserId ? profileFor(reqUserId) : { ...NOBODY }, fallbackProject: PROJECT_ID,
    };
    const clearance = clear(operation, ctx, { access, teamWithId });
    if (clearance.ok === false) return clearance.answer;

    // What this mutation may change is known here, before it runs — the user, the project it
    // targets, the teams it names — so no resolver has to report it (engine.ts keeps the marks).
    if (isMutation && noteMutation) noteMutation({ userId: reqUserId, vars, project: ctx.project ?? null });
    return operation.run(vars, ctx);
  }

  return { opNameOf, handleGraphQL, normalizeResult };
}
