// What deleting a project or an account must leave behind: nothing of it — its documents, the
// text its files began from, its uploads, its whole history — and nothing of anyone else's.
// Every step is bounded: whatever is still pending when the deadline fires has not been
// answered, and costs its check rather than the run.
//
// usage: erase-check.mjs <base> <dataDir> <password>
//   Against a running server on a world of seed.mjs (user u's cookie is typst-session=tok-u);
//   every seeded user has the first account's password. prod-check.sh runs it.
// Prints one `ok` / `FAIL` line per check; exits with the number of failures.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../packages/backend/package.json'));
const WebSocket = require('ws');
const Y = require('yjs');

const [, , base, dataDir, password] = process.argv;
let failures = 0;
const ok = (text) => console.log(`ok    ${text}`);
const fail = (text) => { failures++; console.log(`FAIL  ${text}`); };
const expect = (condition, text) => (condition ? ok(text) : fail(text));
// whatever is still pending when this fires has not been answered: said, instead of a hang
setTimeout(() => { fail('the erasure probe did not finish in 60 seconds'); process.exit(failures); }, 60_000);

const cookie = (user) => `typst-session=tok-${user}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = async (user, method, url, body, type = 'application/json') => {
  const res = await fetch(`${base}${url}`, {
    method,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    headers: { Cookie: cookie(user), ...(body !== undefined ? { 'Content-Type': type } : {}) },
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
};

const enc = new TextEncoder();
const varUint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const varString = (s) => { const b = enc.encode(s); return [...varUint(b.length), ...b]; };
const frame = (kind, trace, body) => new Uint8Array([kind, trace ? 1 : 0, ...(trace ? [...varString(trace), ...varString('')] : []), ...body]);

/** A project made by its owner, with one file whose text is known to begin on disk. */
const make = async (user, name) =>
  (await call(user, 'POST', `/v1/projects?convert=true&name=${encodeURIComponent(name)}&fileName=notes.md`, '# Title\n\nSome text.', 'text/markdown')).body.id;
const fileOf = (pid) => fs.readdirSync(path.join(dataDir, 'seeds')).find((n) => n.startsWith(`${pid}__`))?.slice(pid.length + 2, -4);

/** Types twelve characters into a document as its owner; returns how many were acknowledged. */
async function typeInto(user, pid, fid, letter) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/editing/v3?clientId=erase-${pid}`, { headers: { Cookie: cookie(user) } });
  let acked = 0;
  ws.on('message', (data) => { const b = Buffer.from(data); if (b[0] === 1 && b[1] === 1) acked++; }); // the first is the subscription's own reply
  await new Promise((resolve) => { ws.on('open', resolve); ws.on('error', resolve); });
  ws.send(frame(2, `s-${pid}`, [...varString(pid), ...varString('0')]));
  await sleep(300); // long enough for the subscription to land
  const doc = new Y.Doc();
  const text = doc.getText('text');
  let update = null;
  doc.on('update', (u) => { update = u; });
  for (let i = 0; i < 12; i++) {
    text.insert(text.length, letter);
    ws.send(frame(5, `k${i}`, [...varString(fid), ...varUint(update.length), ...update]));
    await sleep(15);
  }
  const until = performance.now() + 3000;
  while (acked < 13 && performance.now() < until) await sleep(20);
  ws.close();
  await sleep(450); // past the log's flush
  return acked - 1;
}

/** What a document reads as through the server. */
async function textOf(user, pid, fid) {
  const res = await fetch(`${base}/v1/files/${pid}/${fid}/yjs`, { headers: { Cookie: cookie(user) }, signal: AbortSignal.timeout(10_000) });
  if (res.status !== 200) return `HTTP ${res.status}`;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await res.arrayBuffer()));
  return doc.getText('text').toString();
}

/** What there is of a project on disk: its history, and how many of its text seeds. */
const onDisk = (pid) => ({
  history: fs.existsSync(path.join(dataDir, 'history', pid)),
  seeds: fs.readdirSync(path.join(dataDir, 'seeds')).filter((n) => n.startsWith(`${pid}__`)).length,
});

const A = await make(0, 'deleted as a project');
const B = await make(1, 'its owner deletes the account');
const C = await make(2, 'left alone');
const [fA, fB, fC] = [A, B, C].map(fileOf);
const typed = await Promise.all([typeInto(0, A, fA, 'a'), typeInto(1, B, fB, 'b'), typeInto(2, C, fC, 'c')]);
expect(
  typed.every((n) => n === 12) && [A, B, C].every((p) => onDisk(p).history && onDisk(p).seeds === 1),
  `three documents typed into (acknowledged ${typed.join(', ')} of 12 each), each with its history and its text on disk`,
);

// a project deleted by its owner
const deletion = await call(0, 'POST', '/v1/graphql', { operationName: 'DeleteProjectMutation', variables: { id: A }, query: 'mutation DeleteProjectMutation { __typename }' });
const a = onDisk(A);
const b = onDisk(B);
expect(deletion.status === 200 && !a.history && a.seeds === 0, `a deleted project leaves nothing behind (HTTP ${deletion.status}; history ${a.history ? 'still there' : 'gone'}, ${a.seeds} text seed left)`);
expect(b.history && b.seeds === 1, "and touches nobody else's: its neighbour's history and text are still there");

// an account deleted by its owner
const gone = await call(1, 'DELETE', '/api/me', { password });
const again = onDisk(B);
const c = onDisk(C);
const cText = await textOf(2, C, fC);
expect([200, 204].includes(gone.status) && !again.history && again.seeds === 0, `a deleted account leaves nothing of its projects behind (HTTP ${gone.status}; history ${again.history ? 'still there' : 'gone'}, ${again.seeds} text seed left)`);
expect(c.history && c.seeds === 1 && cText.length === 32 && cText.includes('c'.repeat(12)), `and touches nobody else's documents: the neighbour's still reads as typed (${cText.length} characters, the twelve among them)`);

process.exit(failures);
