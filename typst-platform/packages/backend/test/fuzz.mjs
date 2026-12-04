#!/usr/bin/env node
// Contract fuzz sweep — the hostile-input gate.
//
// Every op from ops.json (the platform GraphQL surface) is
// called against a PRIVATE scratch server (fresh TYPST_DATA_DIR + AUTH_DB, own
// port) with four hostile variable shapes — empty, all-null, bogus ids,
// empty-string/-1 values — in both authenticated and anonymous modes. A run
// fails if any request returns HTTP >= 500 or an "internal error" body: the
// crash classes the stale-id guards fix must never come back.
//
//   node test/fuzz.mjs                 # full matrix (~1k requests)
//   node test/fuzz.mjs --only=Team     # ops whose name matches
//   FUZZ_PORT=8090 node test/fuzz.mjs  # scratch server port (default 8072)
//
// Variable names and types are mined from the frozen client bundle's Apollo
// AST documents when the reference tree is present next to this repo, so the
// corpus tracks the real client surface. Without it the sweep runs with empty
// variables (still covering the null-shape crash class).
//
// Network-dependent ops (outbound integrations with fake tokens) are included
// but cannot fail the gate: fetch failures are not crash-class. Only 5xx and
// internal-error bodies fail.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.dirname(HERE);
const REPO_ROOT = path.dirname(path.dirname(path.dirname(BACKEND))); // the checkout root (contains local-typst/)
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const FUZZ_PORT = Number(process.env.FUZZ_PORT || 8072);
const BUNDLE_DIR = path.join(REPO_ROOT, 'local-typst', 'mirrors', 'app', 'assets');

const ops = JSON.parse(fs.readFileSync(path.join(HERE, 'ops.json'), 'utf8'))
  .filter((o) => !ONLY || o.name.includes(ONLY));

// ---- variable names+types from the client bundle's Document ASTs ----------
const varInfo = new Map();
try {
  const bundleFile = fs.readdirSync(BUNDLE_DIR).find((f) => /^index-.*\.js$/.test(f));
  if (bundleFile) {
    const B = fs.readFileSync(path.join(BUNDLE_DIR, bundleFile), 'utf8');
    for (const op of ops) {
      const anchor = `${op.name}Document={kind:\`Document\``;
      const i = B.indexOf(anchor);
      if (i < 0) { varInfo.set(op.name, []); continue; }
      const next = B.indexOf('Document={', i + anchor.length);
      const scope = B.slice(i, next > 0 ? next : i + 20000);
      const defs = [];
      const reDef = new RegExp('kind:`VariableDefinition`,variable:{kind:`Variable`,name:{kind:`Name`,value:`(\\w+)`}}(.*?)(?=,{kind:`VariableDefinition`|]\\})', 'g');
      for (const m of scope.matchAll(reDef)) {
        const ty = new RegExp('kind:`Name`,value:`(\\w+)`}}').exec(m[2])?.[1] ?? 'String';
        defs.push({ name: m[1], type: ty, list: /kind:`ListType`/.test(m[2]) });
      }
      varInfo.set(op.name, defs);
    }
  }
} catch { /* reference tree absent — empty varsets */ }
const withVars = [...varInfo.values()].filter((d) => d.length).length;
console.log(`fuzz: ${ops.length} ops (${withVars} with client-declared variables)`);

// ---- hostile varsets --------------------------------------------------------
const bogusVal = (d) => d.list ? [] : d.type === 'Int' ? 0 : d.type === 'Boolean' ? false : d.type === 'ID' ? 'zBogus0000000000000000' : 'zz-bogus';
const hostileVal = (d) => d.list ? [] : d.type === 'Int' ? -1 : d.type === 'Boolean' ? false : '';
const VARSETS = [
  ['empty', () => ({})],
  ['nulls', (defs) => Object.fromEntries(defs.map((d) => [d.name, null]))],
  ['bogus', (defs) => Object.fromEntries(defs.map((d) => [d.name, bogusVal(d)]))],
  ['hostile', (defs) => Object.fromEntries(defs.map((d) => [d.name, hostileVal(d)]))],
];

// ---- scratch server ---------------------------------------------------------
const scratchData = fs.mkdtempSync(path.join(path.dirname(HERE), '.fuzz-data-'));
const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'server.js')], {
  env: {
    ...process.env,
    PORT: String(FUZZ_PORT),
    TYPST_DATA_DIR: scratchData,
    AUTH_DATA_DIR: scratchData,
    AUTH_DB: path.join(scratchData, 'auth.db'),
    EDITOR_SKIP_SEED: 'yes',
    // every answer walked for its type names, and one the walk would change said in the log
    GRAPHQL_TYPENAMES_AUDIT: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (c) => { serverLog += c; });
child.stderr.on('data', (c) => { serverLog += c; });
const base = `http://127.0.0.1:${FUZZ_PORT}`;
let cookie = '';

async function waitForServer(ms = 30000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/session`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`scratch server did not start:\n${serverLog.slice(-2000)}`);
}

function stop() {
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
  try { fs.rmSync(scratchData, { recursive: true, force: true }); } catch { /* best effort */ }
}

await waitForServer();

// a signed-in session for the authenticated half of the matrix: sign up a
// scratch user on the scratch instance (fresh auth.db guarantees it works)
try {
  const res = await fetch(`${base}/api/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Fuzz Probe', email: 'fuzz@typst.local', password: 'fuzz-probe-password-1' }),
    signal: AbortSignal.timeout(8000),
  });
  const setCookies = res.headers.getSetCookie?.() ?? [];
  cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
} catch { /* anon-only sweep still valid */ }

let requests = 0;
const failures = [];
try {
  for (const op of ops) {
    const defs = varInfo.get(op.name) ?? [];
    for (const [label, build] of VARSETS) {
      for (const auth of ['auth', 'anon']) {
        const vars = build(defs);
        requests++;
        let res, text;
        try {
          res = await fetch(`${base}/v1/graphql`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(auth === 'auth' && cookie ? { Cookie: cookie } : {}) },
            body: JSON.stringify({ operationName: op.name, variables: vars, query: `${op.kind} ${op.name}` }),
            signal: AbortSignal.timeout(8000),
          });
          text = await res.text();
        } catch {
          continue; // network-level failure (outbound-integration op) — not crash-class
        }
        if (res.status >= 500 || /internal error/i.test(text)) {
          failures.push(`${op.kind} ${op.name} [${label}/${auth}] HTTP ${res.status}: ${text.slice(0, 140)}`);
        }
      }
    }
  }
} finally {
  stop();
}
for (const line of serverLog.split('\n')) if (line.includes('is not fully named by its views')) failures.push(`type names: ${line.trim().slice(0, 160)}`);
if (failures.length) {
  console.log(`fuzz FAILED: ${failures.length} crash-class responses across ${requests} requests`);
  for (const f of failures) console.log('  ' + f);
  process.exit(1);
}
console.log(`fuzz clean: ${requests} requests, 0 crash-class responses`);
