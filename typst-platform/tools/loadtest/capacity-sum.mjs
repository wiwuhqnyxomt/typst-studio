// Sums up a capacity run for people: what the generators answered, how fast, what the server
// used. usage: capacity-sum.mjs <run directory> <request kind> <seconds counted> <cputime before> <cputime after>
import fs from 'node:fs';
const [run, op, seconds, c0, c1] = process.argv.slice(2);
const gens = fs.readdirSync(run)
  .filter((f) => /^gen\d+\.json$/.test(f))
  .map((f) => JSON.parse(fs.readFileSync(`${run}/${f}`, 'utf8')));
const done = gens.reduce((a, g) => a + g.done, 0);
const failed = gens.reduce((a, g) => a + g.failed, 0);
const p50s = gens.map((g) => g.p50).filter((x) => x !== null).sort((a, b) => a - b);
const p50 = p50s.length ? p50s[Math.floor(p50s.length / 2)] : null;
const worstP99 = Math.max(0, ...gens.map((g) => g.p99 ?? 0));
const health = fs.existsSync(`${run}/health.log`) ? fs.readFileSync(`${run}/health.log`, 'utf8') : '';
const rss = [...health.matchAll(/^(\d+) (\d+) (\d+)$/gm)].map((m) => +m[2]);
// ps reports processor time as [[dd:]hh:]mm:ss with hundredths in the last field
const cpu = (t) => {
  const f = String(t).trim().split(/[:.]/).map(Number);
  return f.length === 3 ? f[0] * 60 + f[1] + f[2] / 100 : f.length === 2 ? f[0] + f[1] / 100 : 0;
};
const kind = { health: 'a health check', dashboard: 'a dashboard', project: 'a project page', rename: 'a rename' }[op] ?? op;
const used = cpu(c1) - cpu(c0);
console.log(
  `   ${kind.padEnd(16)} ${(done / +seconds).toFixed(0).padStart(7)} answered a second` +
    `   p50 ${p50 ?? '?'} ms, worst p99 ${worstP99} ms` +
    `   ${String(failed).padStart(5)} shed or failed` +
    (rss.length ? `   resident at most ${Math.max(...rss)} MB` : '') +
    (used > 0 ? `   ${((used * 1e6) / (done + failed)).toFixed(0).padStart(4)} µs of processor time each (all threads)` : ''),
);
