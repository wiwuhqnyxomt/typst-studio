/**
 * Every mutation of the API, by domain, each operation with what it acts on declared next to it
 * (operation.ts). The dispatcher finds an operation here, enforces its declaration, and calls it with
 * the object it authorized. Two domains claiming one operation would hide one of them, so that is
 * said at start.
 */
import type { OperationTable } from './operation.js';
import { createPackageResolvers } from './mutations/packages.js';
import { createFileResolvers } from './mutations/files.js';
import { createCommentResolvers } from './mutations/comments.js';
import { createUserResolvers } from './mutations/account.js';
import { createTeamResolvers } from './mutations/teams.js';
import { createVcsResolvers } from './mutations/repositories.js';
import { createProjectResolvers } from './mutations/projects.js';

export function createMutationRegistry(deps: Record<string, any>): OperationTable {
  const table: OperationTable = {};
  const add = (domain: string, operations: OperationTable) => {
    for (const [name, operation] of Object.entries(operations)) {
      if (name in table) throw new Error(`graphql: mutation ${name} is declared twice (${domain})`);
      table[name] = operation;
    }
  };
  add('packages', createPackageResolvers(deps));
  add('files', createFileResolvers(deps));
  add('comments', createCommentResolvers(deps));
  add('account', createUserResolvers(deps));
  add('teams', createTeamResolvers(deps));
  add('repositories', createVcsResolvers(deps));
  add('projects', createProjectResolvers(deps));
  return table;
}
