/**
 * Every query of the API, by domain, each with what it acts on declared next to it (operation.ts).
 * The dispatcher finds an operation here, enforces its declaration, and calls it with the object it
 * authorized. Two domains claiming one operation would hide one of them, so that is said at start.
 */
import type { OperationTable } from './operation.js';
import { createAccountQueries } from './queries/account.js';
import { createProjectQueries } from './queries/projects.js';
import { createTeamQueries } from './queries/teams.js';
import { createRepositoryQueries } from './queries/repositories.js';
import { createIntegrationQueries } from './queries/integrations.js';

export function createQueryRegistry(context: Record<string, any>): OperationTable {
  const table: OperationTable = {};
  const add = (domain: string, operations: OperationTable) => {
    for (const [name, operation] of Object.entries(operations)) {
      if (name in table) throw new Error(`graphql: query ${name} is declared twice (${domain})`);
      table[name] = operation;
    }
  };
  add('account', createAccountQueries(context));
  add('projects', createProjectQueries(context));
  add('teams', createTeamQueries(context));
  add('repositories', createRepositoryQueries(context));
  add('integrations', createIntegrationQueries(context));
  return table;
}
