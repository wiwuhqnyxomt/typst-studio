import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp } from './app.js';
import { configWarnings } from './auth/config.js';
import { editorSessions, flushState, closeSessions } from './editor/engine.js';
import { MAX_UNSENT_BYTES, type EditorSession } from './modules/realtime/realtime.js';
import { initCluster, closeCluster } from './infra/cluster.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '8070', 10);
const FRONTEND_DIST = process.env.FRONTEND_DIST || join(__dirname, '../../frontend/dist');
const PRODUCTION = process.env.NODE_ENV === 'production';

// A configuration that contradicts itself is said here, once, before anything is served.
for (const warning of configWarnings()) console.warn(`[config] ${warning}`);

await initCluster();

// ---- load shedding ---------------------------------------------------------------------------
// Everything runs on one event loop, so work that arrives faster than it can be done does not
// wait in a queue of bounded length: it waits as long as the queue is — and the queue is not
// in the handlers (they finish in a fraction of a millisecond), it is in the sockets waiting
// for the loop's next turn. What shows that is the loop itself: when its own timers run late,
// everything queued behind them is that late too. So the server refuses requests while the
// loop is more than MAX_LAG_MS behind — 503, try again in a second — and keeps serving the
// ones it took: they stay fast, and the refused are the client's to retry. Slow handlers are
// the other way to pile up, so past MAX_INFLIGHT of them a request is refused as well.
const MAX_INFLIGHT = Number(process.env.MAX_INFLIGHT) || 1024;
const MAX_LAG_MS = Number(process.env.MAX_LAG_MS) || 250;
const LAG_PROBE_MS = 50;
let inFlight = 0;
let shed = 0;
let lagMs = 0;
let probeAt = performance.now();
setInterval(() => {
  const now = performance.now();
  lagMs = now - probeAt - LAG_PROBE_MS;
  probeAt = now;
}, LAG_PROBE_MS).unref();

const app = createApp(PORT, FRONTEND_DIST, {
  load: () => ({ inFlight, maxInFlight: MAX_INFLIGHT, shed, lagMs: Math.round(lagMs), maxLagMs: MAX_LAG_MS }),
});

const HEALTH = new URL(`http://localhost:${PORT}/health`).pathname;
const READY = '/ready';
const BUSY_BODY = JSON.stringify({ error: { code: 'SERVER_BUSY', message: 'The server is busy. Try again shortly.' } });
const BUSY_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '1', 'Cache-Control': 'no-store' };

function isHealthUrl(rawUrl: string): boolean {
  const scheme = rawUrl.indexOf('://');
  const pathStart = scheme >= 0 ? rawUrl.indexOf('/', scheme + 3) : 0;
  if (pathStart < 0) return false;
  const query = rawUrl.indexOf('?', pathStart);
  const path = query < 0 ? rawUrl.slice(pathStart) : rawUrl.slice(pathStart, query);
  return path === HEALTH || path === READY;
}

const handle = (request: Request, address: string | null): Response | Promise<Response> => {
  // The health check is how an orchestrator and the proxy in front tell a busy server from a
  // dead one: it costs nothing, and refusing it would read as dead.
  if (!isHealthUrl(request.url) && (inFlight >= MAX_INFLIGHT || lagMs > MAX_LAG_MS)) {
    shed++;
    return new Response(BUSY_BODY, { status: 503, headers: BUSY_HEADERS });
  }
  inFlight++;
  try {
    // the peer's address is all a route needs beyond the request itself
    const res = app.fetch(request, { ip: address }, undefined);
    if (res instanceof Promise) {
      return res.finally(() => { inFlight--; });
    }
    inFlight--;
    return res;
  } catch (e) {
    inFlight--;
    throw e;
  }
};

// ---- the server -------------------------------------------------------------------------------
// One listener for everything, by the runtime. An editor's WebSocket starts as an HTTP request
// like any other: its upgrade is decided here, before the handshake, and the runtime completes
// the handshake itself and attaches the session it was given to the socket.
const server = Bun.serve<EditorSession>({
  port: PORT,
  // In development Bun prints each request as it comes and as it is answered, and would reload
  // a page it serves here when one of its files changes. The frontend is Vite's in development,
  // so that reload has nothing to do; in production nothing is printed and none of this exists.
  development: PRODUCTION ? false : { hmr: false },
  fetch(request, server) {
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const verdict = editorSessions.accept(request);
      if (verdict instanceof Response) return verdict;
      if (server.upgrade(request, { data: verdict.data })) return;
      editorSessions.abandoned(verdict.data);
      return new Response('WebSocket upgrade failed', { status: 400 });
    }
    // an IPv4 client on a listener of both families is reported in IPv6's dress
    const peer = server.requestIP(request)?.address ?? null;
    return handle(request, peer === null ? null : peer.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, ''));
  },
  websocket: {
    // A frame may be 32 MiB, and is never compressed: a keystroke's frame is a few dozen bytes.
    perMessageDeflate: false,
    maxPayloadLength: 32 * 1024 * 1024,
    // The runtime keeps the sessions alive itself: it pings each one, and closes a session that
    // has not been heard from for 30 s (at 32 s to be exact — no timer of the app's is involved),
    // and closes one with more unsent than the protocol allows. The protocol checks that limit
    // before each send; the runtime's check is for what piles up between sends.
    idleTimeout: 30,
    sendPings: true,
    backpressureLimit: MAX_UNSENT_BYTES,
    closeOnBackpressureLimit: true,
    open: (ws) => editorSessions.opened(ws.data, ws),
    message: (ws, data) => ws.data.onMessage(Buffer.isBuffer(data) ? data : Buffer.from(data as string)),
    close: (ws) => ws.data.onDisconnect(),
    error: (_ws, error) => console.error('[websocket]', error),
  },
  error: (error) => {
    console.error('[server] a request was not answered:', error);
    return new Response('Internal Server Error', { status: 500 });
  },
});

console.log(`Typst Unified Platform running on http://localhost:${server.port} (Hono + TypeScript)`);
console.log(`  Dashboard: http://localhost:${server.port}/`);
console.log(`  Admin:     http://localhost:${server.port}/admin`);
console.log(`  WebSocket: ws://localhost:${server.port}/editing/v3`);

// ---- shutdown ----------------------------------------------------------------------------------
let shuttingDown = false;
const shutdown = async (signal: string, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  // A session that never completes its closing handshake must not hold the process open.
  setTimeout(() => process.exit(exitCode), 20_000).unref();
  try {
    await closeSessions(); // every session is told to reconnect; what is still in memory of the typing is appended right after
  } catch (e: any) {
    console.error(`Closing sessions failed: ${e.message}`);
  }
  flushState();
  await server.stop(true); // what is still connected is closed; sessions were told first
  flushState(); // sessions that closed while the server went down owe their versions still
  await closeCluster();
  console.log('Server terminated cleanly.');
  process.exit(exitCode);
};

process.on('beforeExit', () => flushState());

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// ---- crashes -----------------------------------------------------------------------------------
// One process holds every session. A promise nobody awaited must not end it; an exception
// that escaped everything has left the state of the process unknown, so everything is written
// out and the process manager (systemd, the container's restart policy) starts a fresh one.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandled rejection] the server keeps running:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[uncaught exception] writing everything out, then exiting to be restarted:', error);
  shutdown('uncaught exception', 1);
});
process.on('exit', (code) => {
  // the exit handlers of a flush still owed: the database is synchronous, so this is complete
  if (!shuttingDown) flushState();
  console.log(`Process exited with code ${code}.`);
});
