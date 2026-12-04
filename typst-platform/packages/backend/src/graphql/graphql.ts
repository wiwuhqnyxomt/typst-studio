/**
 * GraphQL for the captured Typst editor client — the compatibility layer.
 *
 * The dispatcher (dispatcher.ts) finds an operation and enforces what it declares before calling
 * it; every operation declares what it acts on next to its resolver (operation.ts, queries.ts,
 * mutations/); the answers get their type names in typenames.ts. Engine state and
 * domain operations are supplied explicitly through the runtime context.
 */
export { createGraphQLDispatcher, opNameOf } from './dispatcher.js';
export type { GraphQLContext, GraphQLDispatcher, GraphQLResult } from './dispatcher.js';
