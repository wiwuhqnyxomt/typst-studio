// A change made to one project is told to the sessions that have that project open, and to nobody
// else. An editor acts on a Refresh by reloading the project it has open — so a Refresh sent to a
// session on another project makes it fetch a project that did not change. (Refreshes used to go
// to every session on the server whenever none had the project open, which is the usual case for
// a change made from a dashboard; and always for a file or a comment, whose ids are no
// project's. One frame and one project fetch per online editor, per change.)
//
// usage: refresh-check.mjs <base>
//   Against a running server on a world of seed.mjs (user u's cookie is typst-session=tok-u, and
//   u may edit the project p<u>). prod-check.sh runs it.
// Prints one `ok` / `FAIL` line per check; exits with the number of failures.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../packages/backend/package.json'));
const WebSocket = require('ws');

const [, , base] = process.argv;
let failures = 0;
const ok = (text) => console.log(`ok    ${text}`);
const fail = (text) => { failures++; console.log(`FAIL  ${text}`); };
const expect = (condition, text) => (condition ? ok(text) : fail(text));
// whatever is still pending when this fires has not been answered: said, instead of a hang
setTimeout(() => { fail('the refresh probe did not finish in 30 seconds'); process.exit(failures); }, 30_000);

const enc = new TextEncoder();
const varUint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const varString = (s) => { const b = enc.encode(s); return [...varUint(b.length), ...b]; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gql = (user, operationName, variables) =>
  fetch(`${base}/v1/graphql`, {
    method: 'POST',
    body: JSON.stringify({ operationName, variables, query: `mutation ${operationName} { __typename }` }),
    headers: { Cookie: `typst-session=tok-${user}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
  }).then((res) => res.status);

/** An editor session on a project; `refreshes` collects the Refresh frames it is sent. */
async function session(user, project) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/editing/v3?clientId=refresh-${project}`, { headers: { Cookie: `typst-session=tok-${user}` } });
  const refreshes = [];
  ws.on('message', (data) => { const b = Buffer.from(data); if (b[0] === 4) refreshes.push([b[2], b[3]]); });
  await new Promise((resolve) => { ws.on('open', resolve); ws.on('error', resolve); });
  ws.send(new Uint8Array([2, 0, ...varString(project), ...varString('0')]));
  await sleep(300); // long enough for the subscription to land
  return { ws, refreshes };
}

const onOther = await session(1, 'p1');
const onThird = await session(2, 'p2');

// a project renamed by its owner, who is on a dashboard: nobody has the project open — the case
// in which every session on the server used to be told
const renamed = await gql(0, 'EditProject', { projectId: 'p0', name: 'Renamed from the dashboard' });
await sleep(600);
expect(
  renamed === 200 && onOther.refreshes.length === 0 && onThird.refreshes.length === 0,
  `a project renamed with nobody in it: told to no session (${onOther.refreshes.length + onThird.refreshes.length} frames to sessions on other projects)`,
);

// a comment on a project one session has open: a comment's id is no project's, so this one never
// found its sessions before — every session was told instead
const noted = await gql(1, 'CreateCommentMutation', { projectId: 'p1', content: 'A note', from: 0, to: 1 });
await sleep(600);
expect(
  noted === 200 && onOther.refreshes.length === 1 && onOther.refreshes[0][0] === 2 && onThird.refreshes.length === 0,
  `a comment added: told to the session of its project (${onOther.refreshes.length} frame), to the session on another project ${onThird.refreshes.length} frames`,
);

for (const { ws } of [onOther, onThird]) ws.close();
process.exit(failures);
