/**
 * Multi-user identity isolation test for the per-user profile store.
 *
 * Reproduces the old race: two users' GraphQL requests interleaved used to
 * share one mutable `state.user`. Now each request resolves its own profile,
 * so A's folders/emails/teams must never appear in B's responses.
 *
 * Run: node test/profile-isolation.mjs
 */
import fs from 'node:fs';

const BASE = 'http://localhost:8070';
const TOKEN_PATH = '/tmp/parity_token';

const cookieOf = (res) => {
  const set = res.headers.getSetCookie?.() ?? [];
  const sess = set.find((c) => c.startsWith('typst-editor-session='));
  return sess ? sess.split(';')[0] : null;
};

async function signupOrSignin(email, password, name) {
  const res = await fetch(`${BASE}/api/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name }),
  });
  if (!res.ok) {
    const si = await fetch(`${BASE}/api/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!si.ok) throw new Error(`cannot sign in ${email}: ${si.status}`);
    return cookieOf(si);
  }
  return cookieOf(res);
}

async function gql(cookie, operationName, query, variables) {
  const res = await fetch(`${BASE}/v1/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ operationName, query, variables }),
  });
  return res.json();
}

const PROJECT_FILES = `query ProjectFiles($id: ID!) {
  project(id: $id) { ... on Project { id name files { id } } }
  user { id name email { address } folders { id name } }
}`;

const CREATE_FOLDER = `mutation createFolder($name: String!, $parent: ID) {
  createFolder(name: $name, parent: $parent) { id name }
}`;

const DEL_FOLDER = `mutation deleteFolder($id: ID!) { deleteFolder(id: $id) }`;

// each user works in their OWN project (created below) — the `user` field is
// global either way, so interleaved ProjectFiles reads exercise identity + folders

// user A: the parity probe (exists in both auth dbs)
let aCookie = null;
{
  const si = await fetch(`${BASE}/api/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'migration-probe@test.local', password: 'probe-test-1234' }),
  });
  aCookie = cookieOf(si);
  if (!aCookie) throw new Error('probe sign-in failed');
}
// user B: fresh account
const bCookie = await signupOrSignin('race-probe@test.local', 'race-probe-1234', 'Race Probe');

const CREATE_PROJECT = `mutation CreateProjectMutation($name: String!) { createProject(name: $name) { id name } }`;
const [pa, pb] = await Promise.all([
  gql(aCookie, 'CreateProjectMutation', CREATE_PROJECT, { name: 'isolation-probe-A' }),
  gql(bCookie, 'CreateProjectMutation', CREATE_PROJECT, { name: 'isolation-probe-B' }),
]);
const pidA = pa.data?.createProject?.id;
const pidB = pb.data?.createProject?.id;
if (!pidA) throw new Error(`A project creation failed: ${JSON.stringify(pa.errors ?? pa)}`);
if (!pidB) throw new Error(`B project creation failed: ${JSON.stringify(pb.errors ?? pb)}`);
console.log(`project A: ${pidA}`);
console.log(`project B: ${pidB}`);

const nameOf = {
  A: () => gql(aCookie, 'ProjectFiles', PROJECT_FILES, { id: pidA }).then((j) => j.data?.user),
  B: () => gql(bCookie, 'ProjectFiles', PROJECT_FILES, { id: pidB }).then((j) => j.data?.user),
};
const A = await nameOf.A();
const B = await nameOf.B();
console.log(`A: ${A.id} (${A.name}) folders=${A.folders.length}`);
console.log(`B: ${B.id} (${B.name}) folders=${B.folders.length}`);
if (A.id === B.id) throw new Error('users are not distinct!');

// create a private folder for each, with interleaved requests to provoke the race
const [fa, fb] = await Promise.all([
  gql(aCookie, 'createFolder', CREATE_FOLDER, { name: 'A-private' }),
  gql(bCookie, 'createFolder', CREATE_FOLDER, { name: 'B-private' }),
]);
const faId = fa.data?.createFolder?.id;
const fbId = fb.data?.createFolder?.id;
console.log(`folder A: ${faId}, folder B: ${fbId}`);

// interleave a burst of reads
const reads = await Promise.all(
  Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? nameOf.A() : nameOf.B())),
);

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`); if (!ok) failures++; };

check('A folder create returned', Boolean(faId));
check('B folder create returned', Boolean(fbId));
for (const [i, u] of reads.entries()) {
  const who = i % 2 === 0 ? 'A' : 'B';
  const hasForeign = u.folders.some((f) => f.id === (who === 'A' ? fbId : faId));
  check(`read#${i} (${who}) sees no foreign folder`, !hasForeign);
  check(`read#${i} (${who}) sees own folder`, u.folders.some((f) => f.id === (who === 'A' ? faId : fbId)));
  const other = who === 'A' ? B : A;
  check(`read#${i} (${who}) identity stable`, u.id === (who === 'A' ? A.id : B.id) && u.id !== other.id);
}

// cleanup
await Promise.all([
  faId && gql(aCookie, 'deleteFolder', DEL_FOLDER, { id: faId }),
  fbId && gql(bCookie, 'deleteFolder', DEL_FOLDER, { id: fbId }),
]);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
