/**
 * GraphQL over HTTP: `POST /v1/graphql`. The request names an operation; the dispatcher enforces what
 * that operation declares and runs it; the answer is given its type names.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../types/context.js';
import { getGraphQLRuntime, signedInUser, clearedAuthCookies, log } from '../editor/engine.js';

export const graphqlRoutes: Hono<AppEnv> = new Hono<AppEnv>()
  .options('/', (c) => {
    return c.body(null, 204);
  })
  .post('/', async (c) => {
    const gql = getGraphQLRuntime();
    let body: any = null;
    let rawText = '';
    try {
      body = await c.req.json();
    } catch {
      rawText = await c.req.text().catch(() => '');
    }

    const op = gql.opNameOf(body || rawText);
    const vars = body?.variables ?? null;
    const query = body?.query ?? '';
    const reqUserId = signedInUser(c);

    try {
      const result = await gql.handleGraphQL(op, vars, query, reqUserId);
      const normalized = gql.normalizeResult(result, op);
      if (op === 'DeleteUserMutation' && result?.data?.deleteUser) {
        const cookies = clearedAuthCookies(c);
        for (const cookie of cookies) {
          c.header('Set-Cookie', cookie, { append: true });
        }
      }
      return c.json(normalized);
    } catch (e: any) {
      log(`  graphql handler error (${op}): ${e.message}`);
      return c.json({ data: null, errors: [{ message: `[local-mimic] internal error: ${e.message}` }] });
    }
  });
