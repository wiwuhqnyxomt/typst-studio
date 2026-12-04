// Load generator for the editor's WebSocket sessions: one process holds a slice of the
// sessions. Every session is a signed-in user with an editor tab open — subscribed to a project
// — and a given number of them (spread evenly over the generators) type into it.
//
// Runs under node (what the container has) or bun. `ws` and `yjs` are resolved from the
// backend's dependencies.
//
// usage: ws-stress.mjs <base> <users> <projects> <sockets> <typers> <seconds> <keysPerSecond>
//   env RT_OFFSET=<n>            first session index of this process
//        RT_PROCS=<n>            how many generators share the load
//        RT_PROJECT=<pid>/<fid>  every session subscribes to this one document (seed.mjs
//                                --same-project grants access and lifts the editor quota)
//        RT_FLOOD=<n>            the first n typing sessions send as fast as they can
//        RT_CLOSED=1             a typist sends its next keystroke once the last is acknowledged: the
//                                server is never given more than one of its keystrokes to hold, so what
//                                is sent is what the server can answer (its capacity) --rate is not read
//        RT_CONNECT_EVERY=<n> RT_CONNECT_GAP=<ms>   pacing of the connection burst
//        RT_ROUNDS=<n>           connect, run, close, and again (a reconnect storm)
//        RT_NO_READBACK=1        skip reading the typed documents back (shared documents)
// Prints one JSON line at the end (run.sh sums them up).
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../packages/backend/package.json'));
const WebSocket = require('ws');
const Y = require('yjs');
const [base, U, P, C, TYPERS, SECS, RATE] = [process.argv[2], +process.argv[3], +process.argv[4], +process.argv[5], +process.argv[6], +process.argv[7], +process.argv[8]];
const OFFSET = +(process.env.RT_OFFSET ?? 0);
const ROUNDS = +(process.env.RT_ROUNDS ?? 1);
const EVERY = +(process.env.RT_CONNECT_EVERY ?? 0), GAP = +(process.env.RT_CONNECT_GAP ?? 0);
const FLOOD = +(process.env.RT_FLOOD ?? 0);
const CLOSED = !!process.env.RT_CLOSED;
const SAME = process.env.RT_PROJECT ? process.env.RT_PROJECT.split('/') : null;

const enc = new TextEncoder();
const varUint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const varString = (s) => { const b = enc.encode(s); return [...varUint(b.length), ...b]; };
const frame = (kind, trace, body) => new Uint8Array([kind, trace ? 1 : 0, ...(trace ? [...varString(trace), ...varString('')] : []), ...body]);
/** The trace of a Pong that carries one: [1, 1, varString trace, varString '']. */
const traceOf = (buf) => {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b[0] !== 1 || b[1] !== 1) return null;
  let i = 2, len = 0, shift = 0;
  for (;;) { const byte = b[i++]; len |= (byte & 0x7f) << shift; if (!(byte & 0x80)) break; shift += 7; }
  return b.subarray(i, i + len).toString('utf8');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] : 0);
/** The first project a user owns: p(i) with i = u (mod U), every fifth being a team's. */
const ownProject = (u) => { for (let i = u; i < P; i += U) if (i % 5 !== 0) return [`p${i}`, `f${i}`]; return null; };
// The users with a project of their own, in order. Sessions are spread over these, so that each
// has a document of its own until they run out (then the first ones are shared, like a pair
// of collaborators).
const OWN_USERS = [];
for (let u = 0; u < U; u++) if (ownProject(u)) OWN_USERS.push(u);

const stats = { sockets: 0, subscribed: 0, sent: 0, acked: 0, relayed: 0, lost: 0, errors: 0, closedWhileOpen: 0, refused: 0, connect: [], subscribe: [], acks: [] };
const errorTexts = new Map();
const plans = [];

const roundStats = [];
const snapshot = () => ({ sockets: stats.sockets, subscribed: stats.subscribed, refused: stats.refused, errors: stats.errors, connectN: stats.connect.length, connectMax: stats.connect.reduce((m, x) => (x > m ? x : m), 0) | 0, subscribeMax: stats.subscribe.reduce((m, x) => (x > m ? x : m), 0) | 0, relayed: stats.relayed });
async function oneRound(round) {
  const deadline = performance.now() + SECS * 1000;
  const before = snapshot(); const roundStarted = performance.now();
  const connections = [];
  const worker = async (w) => {
    const g = OFFSET + w;
    const u = OWN_USERS.length ? OWN_USERS[g % OWN_USERS.length] : g % U;
    const [pid, fid] = SAME ?? ownProject(u);
    if (!pid) return;
    // typers are spread evenly over the generators, so that no generator's own load hides the server's
    const PROCS = +(process.env.RT_PROCS ?? 1);
    const rank = (g % PROCS) * Math.floor(C) + Math.floor(g / PROCS);
    const typing = rank < TYPERS;
    const count = { sent: 0, acked: 0 };
    if (typing && !SAME && !process.env.RT_NO_READBACK && round === ROUNDS - 1) plans.push({ pid, fid, user: u, count });
    if (EVERY) await sleep(Math.floor(w / EVERY) * GAP); // paced within this generator; the generators share the rate
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/editing/v3?clientId=${g + 1}`, { headers: { Cookie: `typst-session=tok-${u}` } });
    const t0 = performance.now();
    let open = true, typingNow = false;
    const pending = new Map();
    /** closed loop: what waits for the acknowledgement of the keystroke `k-…` */
    const waiters = new Map();
    const heard = (data) => {
      const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (b[0] === 5) { stats.relayed++; return; }
      if (b[0] !== 1) return;
      const trace = traceOf(b);
      if (!trace?.startsWith('k-')) return;
      const t = pending.get(trace);
      if (t !== undefined) {
        stats.acks.push(performance.now() - t); pending.delete(trace); stats.acked++; count.acked++;
        const wake = waiters.get(trace);
        if (wake) { waiters.delete(trace); wake(); }
      }
    };
    ws.on('message', heard);
    ws.on('error', (e) => { if (open && !typingNow) stats.refused++; if (open) stats.errors++; const k = `${e.message} (${e.code ?? '-'})`; if (errorTexts.size < 5) errorTexts.set(k, (errorTexts.get(k) ?? 0) + 1); });
    ws.on('close', (code) => { if (open && !typingNow && code === 4401) stats.refused++; if (open && typingNow) stats.closedWhileOpen++; open = false; });
    await new Promise((resolve) => { ws.on('open', resolve); ws.on('error', resolve); });
    if (ws.readyState !== 1) return;
    stats.sockets++;
    stats.connect.push(performance.now() - t0);
    ws.send(frame(2, `s-${g}-${round}`, [...varString(pid), ...varString('0')]));
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 10000);
      const onMessage = (data) => { if (traceOf(data) === `s-${g}-${round}`) { clearTimeout(timer); ws.off('message', onMessage); resolve(); } };
      ws.on('message', onMessage);
    });
    stats.subscribe.push(performance.now() - t0);
    stats.subscribed++;
    if (!typing) {
      // an open tab nobody types in: held until the deadline, then closed with all the others
      while (performance.now() < deadline && ws.readyState === 1) await sleep(Math.max(1, Math.min(500, deadline - performance.now())));
      ws.close();
      return;
    }
    typingNow = true;
    const doc = new Y.Doc();
    const text = doc.getText('text');
    const flood = rank < FLOOD;
    let sequence = 0;
    while (performance.now() < deadline && ws.readyState === 1) {
      let update = null;
      const onUpdate = (u2) => { update = u2; };
      doc.on('update', onUpdate);
      text.insert(text.length, 'x');
      doc.off('update', onUpdate);
      if (update) {
        const trace = `k-${g}-${sequence++}`;
        pending.set(trace, performance.now());
        ws.send(frame(5, trace, [...varString(fid), ...varUint(update.length), ...update]));
        stats.sent++; count.sent++;
        if (CLOSED) {
          // the next keystroke waits for this one's acknowledgement — three seconds at most, so a
          // session that was closed or lost its answer is left, not waited for
          await new Promise((resolve) => { waiters.set(trace, resolve); setTimeout(resolve, 3000); });
          waiters.delete(trace);
          if (ws.readyState !== 1) break;
        }
      }
      // closed loop: sent at the pace the server answers. Otherwise a flooder sends again as soon as
      // its event loop turns: as fast as a real client could
      if (CLOSED) continue;
      if (!flood) await sleep(Math.round(1000 / RATE));
      else await new Promise((resolve) => setImmediate(resolve));
    }
    typingNow = false;
    const drainUntil = performance.now() + 3000;
    while (pending.size && performance.now() < drainUntil) await sleep(20);
    stats.lost += pending.size;
    ws.close();
  };
  await Promise.all(Array.from({ length: C }, (_, w) => worker(w)));
  await sleep(500);
  for (const ws of connections) ws.close();
  const after = snapshot();
  roundStats.push({ round, seconds: +((performance.now() - roundStarted) / 1000).toFixed(1), sockets: after.sockets - before.sockets, refused: after.refused - before.refused, errors: after.errors - before.errors, connectP50: +pct(stats.connect.slice(before.connectN), 0.5).toFixed(0), connectMax: after.connectMax, subscribeMax: after.subscribeMax });
}

const t0 = performance.now();
for (let round = 0; round < ROUNDS; round++) await oneRound(round);
const wall = (performance.now() - t0) / 1000;

let persisted = 0, notPersisted = 0;
for (const plan of plans.slice(0, Math.min(40, plans.length))) {
  const res = await fetch(`${base}/v1/files/${plan.pid}/${plan.fid}/yjs`, { headers: { Cookie: `typst-session=tok-${plan.user}` } });
  const doc = new Y.Doc();
  if (res.status === 200) Y.applyUpdate(doc, new Uint8Array(await res.arrayBuffer()));
  if (res.status === 200 && doc.getText('text').toString().length >= plan.count.acked) persisted++; else notPersisted++;
}
const out = {
  offset: OFFSET, rounds: ROUNDS, wall: +wall.toFixed(1), sockets: stats.sockets, subscribed: stats.subscribed, refused: stats.refused,
  sent: stats.sent, acked: stats.acked, lost: stats.lost, relayed: stats.relayed, errors: stats.errors, closedWhileOpen: stats.closedWhileOpen,
  errorTexts: [...errorTexts.keys()],
  ackP50: +pct(stats.acks, 0.5).toFixed(1), ackP95: +pct(stats.acks, 0.95).toFixed(1), ackP99: +pct(stats.acks, 0.99).toFixed(1), ackMax: stats.acks.reduce((m, x) => (x > m ? x : m), 0) | 0,
  connectP50: +pct(stats.connect, 0.5).toFixed(0), connectP99: +pct(stats.connect, 0.99).toFixed(0), connectMax: stats.connect.reduce((m, x) => (x > m ? x : m), 0) | 0,
  subscribeP99: +pct(stats.subscribe, 0.99).toFixed(0), subscribeMax: stats.subscribe.reduce((m, x) => (x > m ? x : m), 0) | 0,
  persisted, notPersisted, rounds: roundStats,
};
console.log(JSON.stringify(out));
process.exit(0);
