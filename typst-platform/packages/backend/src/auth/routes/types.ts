import type { Context } from 'hono';
import type { AppEnv } from '../../types/context.js';

/**
 * A handler of one account route: reads the request off the context, and returns its answer. A
 * refusal is thrown (`bad`), and answered for the whole app by app.onError.
 */
export type RouteHandler = (c: Context<AppEnv>) => Response | Promise<Response>;

export interface Route {
  method: string;
  pattern: string;
  handler: RouteHandler;
}
