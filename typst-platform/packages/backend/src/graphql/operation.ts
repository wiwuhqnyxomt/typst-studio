/**
 * A GraphQL operation as the dispatcher needs to know it: what it acts on, what the caller needs
 * there, and how to find it in the variables.
 *
 * Every operation declares this next to its resolver. The dispatcher enforces the declaration and
 * hands the resolver the very object it authorized — the project, with the caller's access to it.
 * Nothing is inferred from an operation's name or from the names of its variables, as it used to be:
 * that inference skipped operations it could not place, and let a request name one project to be
 * checked and another to be changed. A resolver with no declaration is not registered: the service
 * says so when it starts.
 */
import type { Access, AccessService, Refusal, Share } from '../editor/services/access.service.js';

/** What an operation acts on. */
export type Scope =
  /** The signed-in user's own account, settings, folders, teams and invitations. */
  | 'user'
  /** A project, named by its id or a share link. */
  | 'project'
  /** A file, named by its id; what is authorized is the project holding it. */
  | 'file'
  /** A team, named by its id. */
  | 'team';

/** What the caller needs on it. `invitation`: the resolver judges, from the caller's own invitation. */
export type Grant = 'read' | 'write' | 'manage' | 'invitation' | 'admin';

export interface OperationContext {
  op: string;
  vars: any;
  /** The signed-in user. */
  userId: string;
  me: any;
  /** The names the resolvers were first written with: the same user, the project's id. */
  reqUserId: string;
  pid?: string;
  /** The project the editor opens when a request names none. */
  fallbackProject?: string;
  /** For an operation on a project or a file: the project that was found and authorized, the share
   * link it was named by, and the caller's access to it. */
  project?: any;
  share?: Share | null;
  access?: Access;
  /** For an operation on a team: the team that was found. */
  team?: any;
}

export interface Operation<R = any> {
  scope: Scope;
  /** What the caller needs on the target; a function of the variables where that depends on them. */
  grant?: Grant | ((vars: any) => Grant);
  /** The reference to the target, read from the operation's variables. */
  target?: (vars: any, ctx: OperationContext) => string | null | undefined;
  /** The answer when the target cannot be found. */
  missing?: (ctx: OperationContext) => any;
  /** The answer when the caller may not, in this operation's own words. */
  refused?: (refusal: Refusal, ctx: OperationContext) => any;
  run: (vars: any, ctx: OperationContext) => Promise<R> | R;
}

export type Policy = Omit<Operation, 'run'>;
export type OperationTable = Record<string, Operation>;

const problem = (message: string, code: string) => ({ data: null, errors: [{ message, code }] });

/** The answer to a caller who may not, as the dispatcher has always worded it. */
export function defaultRefusal(refusal: Refusal): any {
  switch (refusal.reason) {
    case 'not_found':
      return problem('Project not found.', 'PROJECT_NOT_FOUND');
    case 'denied':
      return problem('You do not have access to this project.', 'ACCESS_DENIED');
    case 'readonly':
      return refusal.grant === 'manage'
        ? problem('You do not have permission to manage this project.', 'ACCESS_DENIED')
        : problem('You do not have write access to this project.', 'ACCESS_DENIED');
    default:
      return problem('You need to sign in.', 'SIGNIN_NEEDED');
  }
}

/** The answers where there is nothing to authorize: the dispatcher has nothing to say. */
export type Clearance = { ok: true } | { ok: false; answer: any };

/**
 * Finds what an operation acts on and whether the caller may do it, and writes the finding into the
 * context the resolver will get: `project`, `share`, `access`, `pid` — or `team`.
 */
export function clear(operation: Operation, ctx: OperationContext, env: { access: AccessService; teamWithId?: (id: string) => any }): Clearance {
  const grant = typeof operation.grant === 'function' ? operation.grant(ctx.vars) : operation.grant ?? 'write';
  const reference = operation.target?.(ctx.vars, ctx);
  const missing = (): Clearance => ({ ok: false, answer: operation.missing ? operation.missing(ctx) : defaultRefusal({ reason: 'not_found' }) });

  if (operation.scope === 'user') return { ok: true };

  if (operation.scope === 'team') {
    const teamId = reference ? String(reference) : null;
    if (!teamId) return missing();
    if (grant !== 'invitation') {
      const team = env.teamWithId?.(teamId) ?? null;
      if (!team) return missing();
      if (grant === 'admin') {
        const administered = env.access.teamAdministeredBy(teamId, ctx.me);
        if ('error' in administered) return { ok: false, answer: problem('Only team administrators can perform this action.', 'ACCESS_DENIED') };
        ctx.team = administered.team;
      } else {
        ctx.team = team;
      }
    }
    return { ok: true };
  }

  // a project, or the project holding a file
  let projectId = reference ? String(reference) : null;
  if (operation.scope === 'file') {
    const holding = projectId ? env.access.ofFile(projectId) : null;
    if (!holding) {
      return { ok: false, answer: operation.missing ? operation.missing(ctx) : problem('File not found.', 'FILE_NOT_FOUND') };
    }
    projectId = holding.project.id;
  }
  if (!projectId) return missing();

  if (grant === 'invitation') {
    // the resolver judges this one, from the caller's own pending invitation
    const project = env.access.resolve(projectId)?.project;
    if (!project) return missing();
    ctx.project = project;
    ctx.pid = project.id;
    return { ok: true };
  }
  // a caller without a session is nobody to the access service, whatever the resolvers read of them
  const result = env.access.authorize(projectId, ctx.me?.id ? ctx.me : null, grant === 'read' ? 'read' : grant === 'manage' ? 'manage' : 'write');
  if ('reason' in result) {
    return { ok: false, answer: result.reason === 'not_found' ? (operation.missing ? operation.missing(ctx) : defaultRefusal(result)) : operation.refused ? operation.refused(result, ctx) : defaultRefusal(result) };
  }
  ctx.project = result.project;
  ctx.share = result.share;
  ctx.access = result.access;
  ctx.pid = result.pid;
  return { ok: true };
}

/**
 * Joins each resolver with its declaration. A resolver without one would run unchecked, and a
 * declaration without a resolver authorizes nothing: either is a fault, and is said at start.
 */
export function withPolicy<P extends Record<string, Policy>>(policies: P, resolvers: Record<keyof P, Operation['run']>): OperationTable {
  const table: OperationTable = {};
  for (const name of Object.keys(policies) as Array<keyof P>) {
    const run = resolvers[name];
    if (typeof run !== 'function') throw new Error(`graphql: ${String(name)} declares a policy and has no resolver`);
    table[String(name)] = { ...policies[name], run: run as Operation['run'] };
  }
  for (const name of Object.keys(resolvers)) {
    if (!(name in policies)) throw new Error(`graphql: ${name} has a resolver and declares no policy — it would run unchecked`);
  }
  return table;
}
