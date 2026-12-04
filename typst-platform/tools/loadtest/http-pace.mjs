// The dashboard request mix at a chosen rate, as a cooperative client: at most RT_MAX_INFLIGHT
// (256) requests waiting, and a 503 with Retry-After is honoured, not counted as a failure.
// 70% dashboards, 20% project pages, 10% renames (RT_HTTP_MIX=dashboards,projects,renames in
// percent to change it), each request as a different user (tok-<u>,
// as seed.mjs makes them). Runs under node or bun.
//
// usage: http-pace.mjs <base> <users> <projects> <requestsPerSecond> <seconds>
const [base, U, P, RATE, SECS] = [process.argv[2], +process.argv[3], +process.argv[4], +process.argv[5], +process.argv[6]];
const own = (u) => { const out = []; for (let i = u; i < P; i += U) if (i % 5 !== 0) out.push(`p${i}`); return out; };
const ownOf = Array.from({ length: U }, (_, u) => own(u));
const post = (cookie, operationName, variables, mutation) => fetch(`${base}/v1/graphql`, {
  // as a deployment's requests arrive: through Caddy, whose mark tells the backend not to compress
  method: 'POST', headers: { Cookie: `typst-session=${cookie}`, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
  body: JSON.stringify({ operationName, variables, query: `${mutation ? 'mutation' : 'query'} ${operationName} { __typename }` }),
});
const lat = []; let completed = 0, failed = 0, inflight = 0, peakInflight = 0, busy = 0; const statuses = new Map(); const failures = new Map();
const MAX_INFLIGHT = +(process.env.RT_MAX_INFLIGHT ?? 256);
const MIX = (process.env.RT_HTTP_MIX ?? '70,20,10').split(',').map(Number); // dashboards, project pages, renames, in percent
const DASHBOARDS = MIX[0] / 100, PAGES = (MIX[0] + MIX[1]) / 100;
const interval = 1000 / RATE; const t0 = performance.now(); const deadline = t0 + SECS * 1000;
const n = { value: 0 };
const worker = async () => {
  for (;;) {
    const due = n.value * interval; n.value++;
    if (t0 + due > deadline) return;
    const wait = t0 + due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    // a cooperative client: never more than MAX_INFLIGHT of its own requests waiting, whatever the pace says
    while (inflight >= MAX_INFLIGHT) await new Promise((r) => setTimeout(r, 2));
    const i = Math.round(due / interval);
    const u = (i * 7919) % U;
    const roll = ((i * 2654435761) >>> 0) % 1000 / 1000; // spread over the mix, independently of the user
    const op = roll < DASHBOARDS ? 'dashboard' : roll < PAGES ? 'project' : 'rename';
    const mine = ownOf[u].length ? ownOf[u] : [`p${u + U}`];
    const vars = op === 'dashboard' ? {} : op === 'project' ? { id: mine[i % mine.length] } : { projectId: mine[(i >> 3) % mine.length], name: `Renamed ${i}` };
    inflight++; peakInflight = Math.max(peakInflight, inflight);
    const settle = () => { inflight--; completed++; };
    const attempt = () => {
      const t = performance.now();
      post(`tok-${u}`, op === 'dashboard' ? 'DashboardContent' : op === 'project' ? 'ProjectFiles' : 'EditProject', vars, op === 'rename')
        .then(async (res) => {
          const body = await res.json();
          statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
          if (res.status === 503 && res.headers.get('retry-after')) {
            // the server is busy and says when to come back: not a failure. The slot stays
            // taken while the request waits, as a cooperative client would keep it.
            busy++;
            setTimeout(attempt, 1000 * Number(res.headers.get('retry-after')));
            return;
          }
          if (res.status === 200 && !body.errors && body.data !== null) lat.push(performance.now() - t);
          else {
            failed++;
            const key = `${res.status} ${op} ${String(body?.errors?.[0]?.message ?? (body?.data === null ? 'data null' : JSON.stringify(body).slice(0, 80))).slice(0, 110)}`;
            failures.set(key, (failures.get(key) ?? 0) + 1);
          }
          settle();
        })
        .catch((e) => { failed++; const key = `network ${String(e?.message ?? e).slice(0, 80)}`; failures.set(key, (failures.get(key) ?? 0) + 1); settle(); });
    };
    attempt();
  }
};
const workers = [];
for (let w = 0; w < Math.max(4, Math.min(256, RATE / 4)); w++) workers.push(worker());
await Promise.all(workers);
// what is still in flight — requests waiting to be tried again included — gets its answer
const settleBy = performance.now() + 15_000;
while (inflight > 0 && performance.now() < settleBy) await new Promise((r) => setTimeout(r, 20));
const wall = (performance.now() - t0) / 1000;
const attempts = [...statuses.values()].reduce((a, b) => a + b, 0);
const ok = statuses.get(200) ?? 0;
const pct = (p) => (lat.length ? lat.slice().sort((a, b) => a - b)[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0).toFixed(0);
console.log(`      asked for ${RATE} requests a second for ${SECS} s with at most ${MAX_INFLIGHT} in flight, honouring Retry-After: ${completed.toLocaleString()} requests finished in ${wall.toFixed(0)} s (${(completed / SECS).toFixed(0)} a second), ${attempts.toLocaleString()} attempts, ${busy.toLocaleString()} of them told to come back later; answers: ${[...statuses].sort().map(([s, c]) => `${c.toLocaleString()} x ${s}`).join(', ')}; latency of the ${ok.toLocaleString()} answered 200s: p50 ${pct(0.5)} ms, p95 ${pct(0.95)} ms, p99 ${pct(0.99)} ms; ${failed} not a clean 200${failures.size ? `: ${[...failures].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, c]) => `${c.toLocaleString()}x ${k}`).join(' | ')}` : ''}`);
