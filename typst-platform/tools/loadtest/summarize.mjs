// Sums up a load run for people: what the generators report, what the server said of itself
// while it ran, and how long its event loop was held up, by phase.
// usage: summarize.mjs <run directory> <sockets asked for> [httpLabel]
import fs from 'node:fs';
import path from 'node:path';
const [dir, socketsAsked, httpLabel] = process.argv.slice(2);
const read = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null);
const gens = fs.readdirSync(dir).filter((f) => /^gen\d+\.json$/.test(f)).sort((a, b) => +a.slice(3) - +b.slice(3)).map((f) => JSON.parse(read(f)));
if (!gens.length) { console.log('   no generator reported a result'); process.exit(1); }
const sum = (k) => gens.reduce((a, g) => a + (g[k] ?? 0), 0);
const max = (k) => Math.max(0, ...gens.map((g) => g[k] ?? 0));
const best = (k) => Math.min(...gens.map((g) => g[k] ?? Infinity));
const mb = (n) => Math.round(n / 1048576);

console.log(`   sessions: ${sum('sockets').toLocaleString()} of ${socketsAsked} asked for were subscribed; refused at the door ${sum('refused')}; socket errors ${sum('errors')}${sum('errors') ? ` (${[...new Set(gens.flatMap((g) => g.errorTexts))].join('; ')})` : ''}`);
if (sum('sockets')) console.log(`   connecting: p50 ${best('connectP50')} ms, worst p99 ${max('connectP99')} ms, slowest ${max('connectMax')} ms; subscribed within ${max('subscribeMax')} ms at worst`);
if (max('rounds') > 1 && gens[0].rounds) {
  for (let r = 0; r < gens[0].rounds.length; r++) {
    const col = (k) => gens.map((g) => g.rounds[r]?.[k] ?? 0);
    console.log(`   round ${r + 1}: ${col('sockets').reduce((a, b) => a + b, 0).toLocaleString()} sessions back, refused ${col('refused').reduce((a, b) => a + b, 0)}, slowest to connect ${Math.max(...col('connectMax'))} ms, subscribed within ${Math.max(...col('subscribeMax'))} ms`);
  }
}
if (sum('sent')) {
  const wall = max('wall');
  const answered = sum('acked') + sum('lost');
  console.log(`   typing: ${sum('sent').toLocaleString()} keystrokes in ${wall} s (${(sum('sent') / wall).toFixed(0)} a second); acknowledged ${(100 * sum('acked') / Math.max(1, answered)).toFixed(2)}%, ${sum('lost')} never answered`);
  console.log(`   acknowledgement latency: p50 ${best('ackP50')} ms, worst p95 ${max('ackP95')} ms, worst p99 ${max('ackP99')} ms, slowest ${max('ackMax')} ms`);
  if (sum('persisted') + sum('notPersisted')) console.log(`   persisted: ${sum('persisted')}/${sum('persisted') + sum('notPersisted')} sampled documents hold every acknowledged keystroke`);
}
const http = read('http.log');
if (http) for (const line of http.trim().split('\n').slice(-1)) console.log(`   HTTP${httpLabel ? ` (${httpLabel})` : ''}: ${line.trim()}`);
const health = (read('health.log') ?? '').trim().split('\n').map((l) => l.trim().split(/\s+/).slice(1).map(Number)).filter((a) => a.length === 3 && a.every(Number.isFinite));
if (health.length > 2) {
  const first = health[0], last = health[health.length - 1];
  const peakHeap = Math.max(...health.map((h) => h[0]));
  console.log(`   server memory: heap ${first[0]} MB before, ${last[0]} MB after, at most ${peakHeap} MB; documents in memory at most ${Math.max(...health.map((h) => h[2])).toLocaleString()}`);
  if (health.length > 24) console.log(`      heap MB, every 30 s: ${health.filter((_, i) => i % 6 === 0).map((h) => h[0]).join('  ')}`);
}
const lag = (read('lag.txt') ?? '').trim().split('\n').filter(Boolean).map((l) => l.split(' ').map(Number));
// the marks are in milliseconds since the kit writes them so; a file of an older run is in seconds
const inSeconds = (value) => (Number(value) > 1e11 ? String(Number(value) / 1000) : value);
const marks = Object.fromEntries((read('marks') ?? '').trim().split('\n').filter(Boolean).map((l) => l.split(' ')).map(([name, value]) => [name, inSeconds(value)]));
if (lag.length) {
  const stalls = lag.map(([, ms]) => ms);
  console.log(`   server event loop: ${stalls.length} stalls longer than 25 ms, longest ${Math.max(...stalls).toFixed(0)} ms, held up ${(stalls.reduce((a, b) => a + b, 0) / 1000).toFixed(2)} s in total`);
  if (marks['generators-started'] && marks['closes-done']) {
    // A hold counts for the phase it was in for the longer part. The block of a server's start ends
    // just after the generators begin — the loop answers the first probe before an overdue timer
    // fires — and belongs to what went before them, not to the sessions.
    const phase = (t, ms) => {
      const start = +marks['generators-started'];
      const began = t - ms / 1000;
      if (t < start || (began < start && start - began >= ms / 2000)) return 'before the load';
      return t < +marks['closes-done'] - 1.5 ? 'while sessions connected and ran' : t < +marks['captures-done'] - 5.5 ? 'while they disconnected' : 'during the deferred captures';
    };
    const by = new Map();
    for (const [t, ms] of lag) { const k = phase(t, ms); by.set(k, (by.get(k) ?? { n: 0, ms: 0, max: 0 })); const e = by.get(k); e.n++; e.ms += ms; e.max = Math.max(e.max, ms); }
    for (const [k, e] of by) console.log(`      ${String(e.n).padStart(4)} ${k}: longest ${e.max.toFixed(0)} ms, ${(e.ms / 1000).toFixed(2)} s`);
  }
} else if (read('lag.txt') !== null) console.log('   server event loop: no stall longer than 25 ms');
const serverLog = read('server.log');
if (serverLog !== null) {
  const lines = serverLog.split('\n');
  const errors = lines.filter((l) => /error|unhandled|TypeError|persist failed/i.test(l)).length;
  const closing = lines.filter((l) => /WS close/.test(l)).length;
  console.log(`   server log: ${errors} error lines${sum('sockets') ? `; ${closing.toLocaleString()} closes handled` : ''}`);
  for (const [text, n] of [...lines.filter((l) => /refused|limit reached|WS refused|Too many/.test(l)).map((l) => l.replace(/#\d+ peer=\w+/, '…').replace(/[A-Za-z0-9]{20,}/g, '<id>')).reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 3)) console.log(`      ${n}x ${text.trim().slice(0, 120)}`);
}
