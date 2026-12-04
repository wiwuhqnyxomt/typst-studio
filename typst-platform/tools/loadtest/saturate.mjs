// saturate.mjs <base> <in flight> <seconds> <health|dashboard|project|rename>: one process keeping
// that many requests going at once for that long — a closed loop: as many as it can, never more
// than <in flight> of its own waiting — on its own users (SAT_USERS=first-last, each process a
// different range). Requests go as a deployment's do: with the proxy's mark. Prints one JSON
// line: how many were answered with 200, how many were not, and the latency of the answered.
// Runs under node or bun.
const [base, INFLIGHT, SECS, OP] = process.argv.slice(2);
const users = (process.env.SAT_USERS ?? '1-625').split('-').map(Number);
const headers = { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' };
const deadline = performance.now() + +SECS * 1000;
let done = 0;
let failed = 0;
let u = 0;
let renames = 0;
const lat = [];

// one request of the kind, as its user would make it
const requestFor = (user) => {
  if (OP === 'project') return { operationName: 'ProjectFiles', variables: { id: `p${user}` }, mutation: false };
  if (OP === 'rename') return { operationName: 'EditProject', variables: { projectId: `p${user}`, name: `Renamed ${renames++}` }, mutation: true };
  return { operationName: 'DashboardContent', variables: {}, mutation: false };
};

const worker = async () => {
  for (;;) {
    if (performance.now() > deadline) return;
    const user = users[0] + ((u++) % (users[1] - users[0] + 1));
    const began = performance.now();
    try {
      const res =
        OP === 'health'
          ? await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) })
          : await (async () => {
              const q = requestFor(user);
              return fetch(`${base}/v1/graphql`, {
                method: 'POST',
                body: JSON.stringify({ operationName: q.operationName, variables: q.variables, query: `${q.mutation ? 'mutation' : 'query'} ${q.operationName} { __typename }` }),
                headers: { ...headers, Cookie: `typst-session=tok-${user}` },
                signal: AbortSignal.timeout(10_000),
              });
            })();
      await res.arrayBuffer();
      if (res.status === 200) {
        done++;
        lat.push(performance.now() - began);
      } else failed++;
    } catch {
      failed++;
    }
  }
};
await Promise.all(Array.from({ length: +INFLIGHT }, worker));
lat.sort((a, b) => a - b);
const at = (q) => (lat.length ? +lat[Math.min(lat.length - 1, Math.floor(lat.length * q))].toFixed(1) : null);
console.log(JSON.stringify({ done, failed, p50: at(0.5), p99: at(0.99) }));
