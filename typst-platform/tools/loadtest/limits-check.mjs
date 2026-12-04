// The session limits, the load shedding and the backpressure of a running server, on small
// limits: what the server does, observed, one verdict per check. Every step is bounded — a
// socket that is neither accepted nor refused, or a request that never answers, costs its check
// and never the run.
//
// usage: limits-check.mjs <base> <maxSessions> <sessionsPerUser> <maxInflight> <maxUnsentBytes>
//   The server runs with MAX_SESSIONS, SESSIONS_PER_USER, MAX_INFLIGHT and MAX_UNSENT_BYTES at
//   those numbers, on a world of at least maxSessions + 2 users made by seed.mjs (user u's
//   cookie is typst-session=tok-u, and u may edit the project p<u>). prod-check.sh sets all of
//   that up.
// Prints one `ok` / `FAIL` line per check; exits with the number of failures.
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../packages/backend/package.json'));
const WebSocket = require('ws');
const Y = require('yjs');

const [, , base, maxSessions, perUser, maxInflight, maxUnsent] = process.argv;
const MAXS = +maxSessions;
const PERUSER = +perUser;
const MAXIN = +maxInflight;
const MAXUNSENT = +maxUnsent;
let failures = 0;
const ok = (text) => console.log(`ok    ${text}`);
const fail = (text) => { failures++; console.log(`FAIL  ${text}`); };
const expect = (condition, text) => (condition ? ok(text) : fail(text));
// whatever is still pending when this fires has not been answered: said, instead of a hang
setTimeout(() => { fail('the limits probe did not finish in 90 seconds'); process.exit(failures); }, 90_000);

const enc = new TextEncoder();
const varUint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const varString = (s) => { const b = enc.encode(s); return [...varUint(b.length), ...b]; };
const subscribeTo = (project) => new Uint8Array([2, 0, ...varString(project), ...varString('0')]);
const textUpdate = (trace, file, update) => new Uint8Array([5, 1, ...varString(trace), ...varString(''), ...varString(file), ...varUint(update.length), ...update]);
const wsBase = base.replace(/^http/, 'ws');
const cookie = (user) => ({ headers: { Cookie: `typst-session=tok-${user}` } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const opened = (ws) => new Promise((resolve) => { ws.on('open', resolve); ws.on('error', resolve); });
/** A client's WebSocket frame: the payload masked, as a client's must be. */
const maskedFrame = (payload) => {
  const mask = randomBytes(4);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x82, 0x80 | len]) : Buffer.alloc(4);
  if (len >= 126) { head[0] = 0x82; head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); } // a subscription is never longer
  const body = Buffer.from(payload);
  for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
};

// --- a session that stops reading its socket -------------------------------------------------------------
// Two sessions in one document; one stops reading. The server must not hold that session's
// share of every update in memory for it: past the limit of unsent bytes the session is ended,
// and an editor resynchronizes by itself when it returns. The one still reading must not notice.
// The stalled one is a plain TCP socket that shakes hands, subscribes, and then reads no more —
// what a stalled connection is — since a WebSocket client of either runtime cannot be told to.
{
  const { port, hostname } = new URL(base);
  const stalled = net.connect(port, hostname);
  const ended = new Promise((resolve) => {
    stalled.on('close', () => resolve('closed'));
    stalled.on('error', (error) => resolve(`reset (${error.code})`)); // a socket ended with data unread is reset
  });
  let handshake = Buffer.alloc(0);
  const subscribed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the stalled session was not upgraded in 10 s')), 10_000);
    stalled.on('data', (data) => {
      handshake = Buffer.concat([handshake, data]);
      if (!handshake.includes('\r\n\r\n')) return;
      clearTimeout(timer);
      const status = handshake.toString().split('\r\n')[0];
      if (!/^HTTP\/1\.1 101/.test(status)) { reject(new Error(`the stalled session was not upgraded: ${status}`)); stalled.destroy(); return; }
      stalled.removeAllListeners('data');
      stalled.write(maskedFrame(subscribeTo('p0')));
      setTimeout(resolve, 300); // long enough for the subscription to land
    });
    stalled.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
  const writer = new WebSocket(`${wsBase}/editing/v3?clientId=writer`, cookie(0));
  await opened(writer);
  stalled.write(`GET /editing/v3?clientId=stalled HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nCookie: typst-session=tok-0\r\n\r\n`);
  await subscribed;
  writer.send(subscribeTo('p0'));
  let acked = 0;
  writer.on('message', (data) => { const b = Buffer.from(data); if (b[0] === 1 && b[1] === 1) acked++; });
  await sleep(300);
  stalled.pause(); // from here on, whatever the server sends it waits in the buffers
  const doc = new Y.Doc();
  const text = doc.getText('text');
  let update = null;
  doc.on('update', (u) => { update = u; });
  const chunk = 'x'.repeat(200 * 1024);
  for (let i = 0; i < 60; i++) {
    text.insert(text.length, chunk);
    writer.send(textUpdate(`k${i}`, 'f0', update));
    await sleep(40);
  }
  // A paused socket reports the end of its connection only once it has read to that end.
  stalled.resume();
  const how = await Promise.race([ended, sleep(5000).then(() => null)]);
  writer.close();
  stalled.destroy();
  expect(how !== null && acked > 0, `a session that stopped reading is ended once more than ${MAXUNSENT / 1024} KB is unsent for it (${how ?? 'still open'}; the other session got ${acked} acknowledgements)`);
}

const kept = []; // the sessions the server accepted, closed at the end
let clientId = 0;

// One editor session as a seeded user, subscribed to that user's own project. Answers 'open',
// 'refused <status>' (what the server said at the door), 'closed', or 'no answer'.
const open = (user) => new Promise((resolve) => {
  let done = false;
  const settle = (result) => { if (done) return; done = true; clearTimeout(timer); resolve(result); };
  const timer = setTimeout(() => settle('no answer'), 10_000);
  const ws = new WebSocket(`${wsBase}/editing/v3?clientId=${clientId++}`, cookie(user));
  ws.on('open', () => {
    kept.push(ws);
    ws.send(subscribeTo(`p${user}`));
    setTimeout(() => settle('open'), 50); // long enough for the subscription to land
  });
  ws.on('unexpected-response', (_request, response) => settle(`refused ${response.statusCode}`));
  ws.on('error', () => settle('closed'));
  ws.on('close', (code) => settle(`closed ${code}`));
});

// one account, one more session than it is allowed
const one = [];
for (let i = 0; i < PERUSER + 1; i++) one.push(await open(0));
expect(one.slice(0, PERUSER).every((r) => r === 'open') && one[PERUSER] === 'refused 429',
  `${PERUSER + 1} sessions as one account (at most ${PERUSER}): ${one.join(', ')}`);

// one session each from other accounts up to the server's limit. The loop is bounded by the limit
// itself: an attempt that is refused adds nothing, and cannot keep it going.
for (let u = 1; u < MAXS && kept.length < MAXS; u++) await open(u);
const beyond = await open(MAXS); // an account with no session yet: only the server-wide limit can refuse it
expect(kept.length === MAXS && beyond === 'refused 503',
  `${kept.length} sessions in all (at most ${MAXS}), then one more from a free account: ${beyond}`);

// slow requests — real conversions — more at once than may be in flight
const section = '# Title\n\nSome *emphasis*, **strong text**, a list:\n\n- one\n- two\n\n```typ\n#rect(width: 100%)\n```\n\nA paragraph of prose that goes on for a while. '.repeat(4) + '\n\n';
const body = section.repeat(Math.ceil((400 * 1024) / section.length));
let retryAfter = null;
const convert = async (i) => {
  const res = await fetch(`${base}/v1/projects?convert=true&name=Shed%20${i}&fileName=notes.md`, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(60_000),
    headers: { Cookie: 'typst-session=tok-0', 'Content-Type': 'text/markdown' },
  });
  if (res.status === 503 && retryAfter === null) retryAfter = res.headers.get('retry-after');
  await res.arrayBuffer();
  return res.status;
};
let statuses = [];
try {
  statuses = await Promise.all(Array.from({ length: MAXIN * 3 }, (_, i) => convert(i)));
} catch (error) {
  fail(`the conversions did not all answer: ${error.message}`);
}
const count = {};
for (const status of statuses) count[status] = (count[status] ?? 0) + 1;
expect(statuses.filter((s) => s !== 503).length === MAXIN && count[503] === MAXIN * 2 && statuses.every((s) => s === 201 || s === 503),
  `${MAXIN * 3} conversions at once (at most ${MAXIN} in flight): ${JSON.stringify(count)}`);
expect(retryAfter === '1', 'a request refused for load says when to come back (Retry-After: 1)');

const health = await (await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) })).json();
const load = health.load ?? {};
expect(load.maxInFlight === MAXIN && load.shed === MAXIN * 2, `/health reports the limit and the refusals: load ${JSON.stringify(load)}`);

for (const ws of kept) ws.close();
process.exit(failures);
