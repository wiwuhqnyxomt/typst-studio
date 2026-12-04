/**
 * How an operation finds what it acts on, in its variables. These are the only places where a variable's
 * name is read; each operation says which of these it means, so that the project which is authorized is
 * the project the resolver is given.
 */
import type { OperationContext } from './operation.js';

const first = (...values: unknown[]): string | null => {
  const found = values.find((value) => typeof value === 'string' && value.length > 0);
  return found ? (found as string) : null;
};

/** A project named by `project` or `projectId`. */
export const projectVariable = (vars: any): string | null => first(vars?.project, vars?.projectId);

/**
 * A project named by any of the ways the editor has used: `projectId` or `project`, the first of
 * `projectIds`, `id` — or, where none is given, the project the client opens without naming.
 */
export const projectOf = (vars: any, ctx: OperationContext): string | null =>
  first(vars?.projectId, vars?.project, vars?.projectIds?.[0], vars?.id) ?? ctx.fallbackProject ?? null;

/** A project named by `projectId` or `id`. */
export const projectByIdOrId = (vars: any): string | null => first(vars?.projectId, vars?.id);

/** A file named by `id`. */
export const fileVariable = (vars: any): string | null => first(vars?.id);

/** A file named by the first of `updates`. */
export const firstUpdatedFile = (vars: any): string | null => first(vars?.updates?.[0]?.id);

/** A file named by the first of `ids`. */
export const firstListedFile = (vars: any): string | null => first(vars?.ids?.[0]);

/** A team named by `teamId` or `id`. */
export const teamVariable = (vars: any): string | null => first(vars?.teamId, vars?.id);
