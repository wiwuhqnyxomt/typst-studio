/**
 * How the editor's routes read a request and answer it.
 *
 * A request is Hono's context: who is signed in is on it (resolved once, by requestContext), the
 * body is read whole with `c.req`. An answer is what a handler returns. Every answer carries the
 * CORS answer for its request and the isolation headers, as these routes always have.
 */
import type { Context } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { corsHeaders, ISOLATION, signedInUser } from '../engine-auth.js';

export type EditorContext = Context<AppEnv>;
type Headers = Record<string, string | string[]>;

/**
 * Who is signed in: what the app resolved for the request — a session cookie or a bearer token, the
 * same answer GraphQL and the Yjs routes get — and, where nothing resolved it, the cookie alone.
 */
export const editorUser = (c: EditorContext): string | null => signedInUser(c);

/**
 * The headers every answer of these routes carries: the isolation headers, and — unless `cors`
 * is false, for the pages a browser is navigated to — the CORS answer for the request.
 */
export function answerHeaders(c: EditorContext, headers: Headers = {}, cors = true): Headers {
  return { ...(cors ? corsHeaders(c) : {}), ...ISOLATION, ...headers };
}

export const json = (c: EditorContext, status: number, payload: unknown, headers: Headers = {}, cors = true): Response =>
  c.newResponse(JSON.stringify(payload), status as any, answerHeaders(c, { 'Content-Type': 'application/json; charset=utf-8', ...headers }, cors));

export const html = (c: EditorContext, status: number, body: string, headers: Headers = {}): Response =>
  c.newResponse(body, status as any, answerHeaders(c, { 'Content-Type': 'text/html; charset=utf-8', ...headers }));

export const text = (c: EditorContext, status: number, body: string, headers: Headers = {}, cors = true): Response =>
  c.newResponse(body, status as any, answerHeaders(c, { 'Content-Type': 'text/plain; charset=utf-8', ...headers }, cors));

export const empty = (c: EditorContext, status: number, headers: Headers = {}, cors = true): Response =>
  c.newResponse(null, status as any, answerHeaders(c, headers, cors));

export const bytes = (c: EditorContext, status: number, body: Uint8Array, headers: Headers = {}, cors = true): Response =>
  c.newResponse(body as any, status as any, answerHeaders(c, headers, cors));

/** A redirect the browser follows with a GET, whatever the request's method. */
export const redirect = (c: EditorContext, status: number, location: string, headers: Headers = {}, cors = true): Response =>
  c.newResponse(null, status as any, answerHeaders(c, { Location: location, ...headers }, cors));

/** `true` once the body is known to be over `maxBytes` from its declared length, before it is read. */
export const declaredOver = (c: EditorContext, maxBytes: number): boolean => Number(c.req.header('content-length') ?? 0) > maxBytes;

/**
 * The request's body, whole. Null when it is over `maxBytes` — the route answers that as it
 * always did once the body was in hand (the old handlers cut the connection instead).
 */
export async function readBody(c: EditorContext, maxBytes?: number): Promise<Buffer | null> {
  const body = Buffer.from(await c.req.arrayBuffer());
  return maxBytes !== undefined && body.length > maxBytes ? null : body;
}

/** The body's file too large for the route, said as the file routes say it. */
export const tooLarge = (c: EditorContext, message: string): Response => json(c, 413, { error: { code: 'FILE_TOO_LARGE', message } });
