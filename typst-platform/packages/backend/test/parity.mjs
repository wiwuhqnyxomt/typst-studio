#!/usr/bin/env node
// Live API parity harness: compares the platform (:3000 dev / :8070 unified
// backend) against the reference API (:8060).
//
//   node test/parity.mjs [--gt http://localhost:8060] [--pf http://localhost:3000]
//
// Requires a session valid on BOTH instances (same auth.db lineage). A
// `parity-probe` session row minted for user uDoGmz6Q-0KjTdOApdonN3w works for
// the default local pair; see the token in /tmp/parity_token.
//
// Structural comparison only: status, content-type, top-level JSON shape and
// error codes. Instances hold different project data, so exact values are
// expected to differ.

import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const GT = opt('--gt', 'http://localhost:8060');
const PF = opt('--pf', 'http://localhost:3000');

let TOKEN = '';
try { TOKEN = fs.readFileSync('/tmp/parity_token', 'utf8').match(/TOKEN=(.*)/)[1].trim(); } catch {}
TOKEN = process.env.PARITY_TOKEN || TOKEN;
if (!TOKEN) {
  console.error('No parity token. Mint one in both auth DBs and set PARITY_TOKEN.');
  process.exit(2);
}
const COOKIE = `typst-session=${TOKEN}`;

// ---------- probes ----------------------------------------------------------

// Small representative GraphQL queries: [operationName, query, variables]
const GQL = [
  ['DashboardContent', `query DashboardContent { user { id name avatar email { id address confirmed } emailOptin projects { id name created modified owner { id name avatar } access { canWrite canReview canManage } thumbnail { id url } packages folder } externalProjects { id name } folders { id name } teams { id name } } }`, {}],
  ['Features', `query Features { features { flag } }`, {}],
  ['ProjectFileIds', `query ProjectFileIds($projectIds: [ID!]!) { projectFileIds(projectIds: $projectIds) { projectId fileIds isMultiplayable } }`, { projectIds: ['pSw8KiMkHCiRUbUMUWWip0'] }],
  ['ProjectFiles', `query ProjectFiles($projectId: ID!) { project(id: $projectId) { ... on Project { id name files { id name path isMultiplayable entrypoint } comments { id } access { canWrite canReview canManage } } } user { id name } }`, { projectId: 'pSw8KiMkHCiRUbUMUWWip0' }],
  ['UserMfa', `query UserMfa { user { mfa { enabled } } }`, {}],
  ['UserStorageQuery', `query UserStorageQuery { user { storageUsage { used bytes } hasPassword emails { id address confirmed primary } } }`, {}],
  ['UserForNativeAuthSetup', `query UserForNativeAuthSetup { user { hasPassword emails { id address confirmed primary } } }`, {}],
  ['CheckEmailVerification', `query CheckEmailVerification { user { email { id address confirmed } } }`, {}],
  ['Subscription', `query Subscription { user { subscription { periodEnd } } }`, {}],
  ['TeamMemberQuery', `query TeamMemberQuery($teamId: ID!) { team(id: $teamId) { ... on Team { id name } } }`, { teamId: 'nonexistent-team' }],
  ['GetCountryCode', `query GetCountryCode { user { countryCode } }`, {}],
  ['PendingOidcProvidersQuery', `query PendingOidcProvidersQuery($teamId: ID!) { team(id: $teamId) { ... on Team { pendingOidcProvider { id } } } }`, { teamId: 'x' }],
  // billing stubs must answer the same "unsupported" way
  ['GetBillingInfo', `query GetBillingInfo { user { billingInfo { name } } }`, {}],
  ['CollectNps', `mutation CollectNps($score: Int!) { collectNps(score: $score) }`, { score: 5 }],
  // a garbage op must behave the same on both
  ['NotARealOperation', `query NotARealOperation { user { notARealField } }`, {}],
];

// REST probes: [method, path, body, note]
const REST = [
  ['GET', '/api/user/quotas', null],
  ['GET', '/v1/package/local/index.json', null],
  ['GET', '/v1/dictionary/en/dictionary', null],
  ['GET', '/v1/dictionary/en/affixes', null],
  ['GET', '/v1/data_takeout', null],
  ['GET', '/v1/avatar/nonexistent-user-id', null],
  ['GET', '/v1/package/local/does-not-exist-0.1.0.tar.gz', null],
  ['GET', '/v1/files/pSw8KiMkHCiRUbUMUWWip0/nonexistent-fid', null],
  ['GET', '/v1/files/pSw8KiMkHCiRUbUMUWWip0/nonexistent-fid/yjs', null],
  ['GET', '/assets/typst-app.css', null],
  ['GET', '/assets/icons/16-chevron-left.svg', null],
  ['GET', '/reset', null],
  ['GET', '/definitely-not-a-page-xyz', null],
  ['POST', '/v1/graphql', { operationName: 'DashboardContent', query: 'query DashboardContent { user { id name } }' }],
  ['POST', '/api/password/forgot', { email: 'parity-probe-missing@example.com' }],
];

// ---------- runner ----------------------------------------------------------

async function probe(base, method, path, body, isGql = false) {
  const res = await fetch(base + path, {
    method,
    headers: {
      Cookie: COOKIE,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const ctype = (res.headers.get('content-type') || '').split(';')[0];
  const ratelimit = res.headers.get('x-ratelimit-limit');
  const coop = res.headers.get('cross-origin-opener-policy');
  const out = { status: res.status, ctype, ratelimit: !!ratelimit, coop: coop || null };
  if (ctype === 'application/json' && buf.length) {
    try {
      const j = JSON.parse(buf.toString('utf8'));
      out.jsonKeys = Array.isArray(j) ? ['[array]'] : Object.keys(j).sort();
      const err = j.errors?.[0];
      if (err) out.errCode = err.extensions?.code ?? err.message?.slice(0, 60);
      if (j.error?.code) out.errCode = j.error.code;
      if (j.data?.user) out.userKeys = Object.keys(j.data.user).sort();
    } catch { /* non-JSON body */ }
  }
  return out;
}

function keyOf(r) {
  return JSON.stringify([r.status, r.ctype, r.ratelimit, r.jsonKeys ?? null, r.errCode ?? null, r.coop]);
}

function classify(gt, pf) {
  const a = keyOf(gt), b = keyOf(pf);
  if (a === b) return 'MATCH';
  // tolerable class differences (different instance data)
  const soft = ['v1/data_takeout', 'v1/package/local/index.json'];
  return 'DIFF';
}

let match = 0, diff = 0;
const rows = [];

for (const [op, query, variables] of GQL) {
  const body = { operationName: op, query, variables };
  const [a, b] = await Promise.all([
    probe(GT, 'POST', '/v1/graphql', body, true),
    probe(PF, 'POST', '/v1/graphql', body, true),
  ]);
  rows.push(['GQL', op, a, b]);
}

for (const [method, path, body] of REST) {
  const [a, b] = await Promise.all([probe(GT, method, path, body), probe(PF, method, path, body)]);
  rows.push([method, path, a, b]);
}

console.log('kind'.padEnd(6), 'probe'.padEnd(46), 'GT'.padEnd(58), 'PF'.padEnd(58), 'verdict');
for (const [kind, name, a, b] of rows) {
  const verdict = keyOf(a) === keyOf(b) ? 'MATCH' : 'DIFF';
  if (verdict === 'MATCH') match++; else diff++;
  const fmt = (r) => `${r.status} ${r.ctype}${r.ratelimit ? ' rl' : ''}${r.errCode ? ' err:' + r.errCode : ''}${r.jsonKeys ? ' {' + r.jsonKeys.join(',') + '}' : ''}`;
  console.log(kind.padEnd(6), name.slice(0, 46).padEnd(46), fmt(a).slice(0, 58).padEnd(58), fmt(b).slice(0, 58).padEnd(58), verdict);
  if (verdict === 'DIFF' && (a.jsonKeys || b.jsonKeys)) {
    if (a.userKeys || b.userKeys) {
      const onlyA = (a.userKeys ?? []).filter((k) => !(b.userKeys ?? []).includes(k));
      const onlyB = (b.userKeys ?? []).filter((k) => !(a.userKeys ?? []).includes(k));
      if (onlyA.length || onlyB.length) console.log('       user fields  GT-only:', onlyA.join(','), ' PF-only:', onlyB.join(','));
    }
  }
}
console.log(`\n${match} MATCH, ${diff} DIFF`);
process.exit(diff && process.env.STRICT ? 1 : 0);
