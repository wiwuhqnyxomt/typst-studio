#!/usr/bin/env node
// Presence uid round-trip: two sockets, same session user, same project.
// After A announces presence, B must receive it carrying the SESSION's uid
// (server-side identity), not null and not a shared alias blob.
//   node test/presence-uid.mjs
import fs from 'node:fs';
import WebSocket from 'ws';

const BASE = process.env.PF_BASE || 'http://localhost:8070';
const enc = new TextEncoder();
function varUint(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; }
function varString(s) { const b = enc.encode(s); return [...varUint(b.length), ...b]; }
function frame(kind, trace, body) {
  return new Uint8Array([kind, trace ? 1 : 0, ...(trace ? [...varString(trace), ...varString('')] : []), ...body]);
}

const TOKEN = (fs.readFileSync('/tmp/parity_token', 'utf8').match(/TOKEN=(.*)/)?.[1] ?? '').trim();
// parity.mjs mints this session for the seeded owner account:
const EXPECT_UID = 'uDoGmz6Q-0KjTdOApdonN3w';
const COOKIE = `typst-session=${TOKEN}`;
const wsUrl = BASE.replace(/^http/, 'ws') + '/editing/v3?clientId=probe';

const connect = () => new Promise((resolve, reject) => {
  const ws = new WebSocket(wsUrl, { headers: { Cookie: COOKIE } });
  const frames = [];
  ws.on('message', (d) => frames.push(new Uint8Array(d)));
  ws.on('open', () => resolve({ ws, frames }));
  ws.on('error', reject);
});

/** Presence body: kind6 | trace | flags | varstring peerId | optstr uid | optstr name | optstr activeFile */
function readPresence(buf) {
  let p = 1; // past kind
  const u8 = () => buf[p++];
  const vu = () => { let n = 0, sh = 0, b; do { b = buf[p++]; n |= (b & 0x7f) << sh; sh += 7; } while (b & 0x80); return n; };
  const vs = () => { const len = vu(); const s = Buffer.from(buf.slice(p, p + len)).toString('utf8'); p += len; return s; };
  u8(); // trace flag (untraced here)
  const flags = u8();
  const peerId = vs();
  // optstr = varuint length (0 => null) + bytes
  const opt = () => { const len = vu(); return len ? Buffer.from(buf.slice(p, (p += len))).toString('utf8') : null; };
  const uid = opt();
  const name = opt();
  const activeFile = opt();
  return { flags, peerId, uid, name, activeFile };
}

const a = await connect();
a.ws.send(frame(2, 'sub-a', [...varString('pSw8KiMkHCiRUbUMUWWip0'), ...varString('')]));
await new Promise((r) => setTimeout(r, 300));
// announce presence (peerId empty -> server stamps its own)
a.ws.send(frame(6, null, [0, ...varString(''), 0, 0]));
await new Promise((r) => setTimeout(r, 300));

const b = await connect();
b.ws.send(frame(2, 'sub-b', [...varString('pSw8KiMkHCiRUbUMUWWip0'), ...varString('')]));
await new Promise((r) => setTimeout(r, 500));

// b should have caught up with a's announced presence on subscribe
const presences = b.frames.filter((f) => f[0] === 6).map(readPresence);
const found = presences.find((pr) => pr.peerId && pr.uid);
console.log(`presence frames on B: ${presences.length}`);
console.log(`found: ${found ? JSON.stringify(found) : '(none)'}`);
const ok = Boolean(found && found.uid === EXPECT_UID);
console.log(ok
  ? `PASS: presence carries the session uid (${EXPECT_UID})`
  : `FAIL: expected uid=${EXPECT_UID}`);
a.ws.close(); b.ws.close();
process.exit(ok ? 0 : 1);
