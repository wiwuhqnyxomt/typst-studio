import type { Context } from 'hono';

/**
 * Of a request, whichever of the two web-standard forms it takes: Hono's context, or the
 * `Request` itself (a WebSocket upgrade is handed that, before there is a context). The helpers
 * that decide a cookie's scope, a client's address or a session read a request through this.
 */
export interface RequestView {
  method: string;
  url: string;
  header(name: string): string | undefined;
  /** Where it came from, as the server saw it; null when that is not known. */
  ip: string | null;
}

export function requestView(target: Context | Request | any): RequestView {
  if (typeof target?.req?.header === 'function') {
    return {
      method: target.req.method,
      url: target.req.url,
      header: (name) => target.req.header(name) ?? undefined,
      ip: target.env?.ip ?? null,
    };
  }
  const request = target as Request;
  return {
    method: request.method,
    url: request.url,
    header: (name) => request.headers.get(name) ?? undefined,
    ip: null,
  };
}

/** The two headers a cookie's scope is decided from. */
export interface RequestHost {
  forwardedHost?: string | null;
  host?: string | null;
}

export function hostInfoOf(target: Context | Request | any): RequestHost {
  const view = requestView(target);
  return { forwardedHost: view.header('x-forwarded-host') ?? null, host: view.header('host') ?? null };
}
