// Where the server's processor time went while it was loaded — what the numbers of a run cannot
// say. A run.sh local --profile (or capacity.sh --profile) starts the server with a sampling
// recorder; this reads the recording three ways: by module, by the function the time was spent in,
// and under which of the backend's own functions.
//
// usage: profile-sum.mjs <run directory> [--marks <file>] [--from <s>] [--to <s>] [--count <n>] [--of <what>]
//   The recording is <run directory>/profile/*.cpuprofile. The server is started more than once in
//   a run; the recording with the most samples in the time counted is the one read.
//   --marks        run.sh's marks file: the phases of summarize.mjs. "while sessions connected and
//                  ran" is what is counted; the others are given a line each.
//   --from, --to   a window instead, in seconds since the epoch (decimals allowed). Without
//                  either, all of the recording is counted.
//   --count, --of  how many things were done in that time (keystrokes, requests), to give the cost each.
//
// A native call — sqlite, zlib, a write to a socket — has no frame of its own: its time is charged
// to the function that made it. Line numbers are those of the compiled file in the build.
// Runs under node or bun.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0];
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
if (!dir) { console.error('usage: profile-sum.mjs <run directory> [--marks <file>] [--from <s>] [--to <s>] [--count <n>] [--of <what>]'); process.exit(2); }
const profileDir = fs.existsSync(dir) && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).some((f) => f.endsWith('.cpuprofile')) ? dir : path.join(dir, 'profile');
const files = fs.existsSync(profileDir) ? fs.readdirSync(profileDir).filter((f) => f.endsWith('.cpuprofile')).sort() : [];
if (!files.length) { console.log('   processor time: no recording (start the server with --profile for one)'); process.exit(0); }

// ---- what is counted --------------------------------------------------------------------------
const read = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null);
const marksFile = opt('--marks') ?? path.join(dir, 'marks');
// the marks are in milliseconds since the kit writes them so; a file of an older run is in seconds
const inSeconds = (value) => (Number(value) > 1e11 ? String(Number(value) / 1000) : value);
const marks = fs.existsSync(marksFile) ? Object.fromEntries(fs.readFileSync(marksFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')).map(([name, value]) => [name, inSeconds(value)])) : null;
// the phases of summarize.mjs
const phase = (t) =>
  marks?.['generators-started'] && marks?.['closes-done']
    ? t < +marks['generators-started'] ? 'before the load' : t < +marks['closes-done'] - 1.5 ? 'while sessions connected and ran' : t < +marks['captures-done'] - 5.5 ? 'while they disconnected' : 'during the deferred captures'
    : 'the window';
const from = opt('--from') !== null ? +opt('--from') * 1e6 : -Infinity;
const to = opt('--to') !== null ? +opt('--to') * 1e6 : Infinity;
const counted = (t) => t >= from && t <= to;
const COUNTED = marks && opt('--from') === null && opt('--to') === null ? 'while sessions connected and ran' : phase(0);
const count = +(opt('--count') ?? genCount());
const of = opt('--of') ?? 'keystrokes';

/** run.sh's generators: the keystrokes they sent. */
function genCount() {
  if (!fs.existsSync(dir)) return NaN;
  return fs.readdirSync(dir).filter((f) => /^gen\d+\.json$/.test(f)).reduce((a, f) => a + (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).sent ?? 0), 0);
}

// ---- naming -----------------------------------------------------------------------------------
const where = (cf) => {
  const url = cf.url || '';
  const name = cf.functionName || '(anonymous)';
  if (!url) return name;
  const own = /\/dist\/(.+)$/.exec(url);
  if (own) return `${name}  ${own[1]}:${cf.lineNumber + 1}`;
  const dep = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?:dist\/|lib\/|esm\/|src\/)?(.+)$/.exec(url);
  if (dep) return `${name}  ${dep[1]}/${dep[2]}:${cf.lineNumber + 1}`;
  if (/^(node|internal):/.test(url)) return `${name}  ${url}:${cf.lineNumber + 1}`;
  return `${name}  ${url.slice(-48)}:${cf.lineNumber + 1}`;
};
/** What a frame belongs to. */
const moduleOf = (cf) => {
  const url = cf.url || '';
  const name = cf.functionName || '';
  if (name === '(garbage collector)') return 'garbage collection';
  if (name === '(program)') return 'v8 itself';
  if (!url) return 'builtins'; // Map.get, JSON.stringify, … : no file of their own
  if (/\/dist\//.test(url)) return 'backend';
  const dep = /\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url);
  if (dep) return dep[1];
  if (/^(node|internal):/.test(url)) return 'node core';
  return 'other';
};
const backendFile = (cf) => (/\/dist\/(.+)$/.exec(cf.url || '') ?? [])[1] ?? null;
/** The frames whose inclusive time is worth a line: the backend's own, and the two libraries its hot paths are made of. */
const named = (cf) => /\/dist\/|\/node_modules\/(ws|yjs|hono|@hono\/node-server)\//.test(cf.url || '');

// ---- reading ----------------------------------------------------------------------------------
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
const profiles = files
  .map((file) => {
    const p = JSON.parse(fs.readFileSync(path.join(profileDir, file), 'utf8'));
    let inWindow = 0;
    let t = p.startTime;
    for (let i = 0; i < p.samples.length; i++) { t += p.timeDeltas[i]; if (p.timeDeltas[i] > 0 && counted(t)) inWindow++; }
    return { file, p, inWindow };
  })
  .sort((a, b) => b.inWindow - a.inWindow);
const { p } = profiles[0];
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parentOf = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parentOf.set(c, n.id);

const self = new Map(), byModule = new Map(), byFile = new Map(), incl = new Map(), phases = new Map();
let busy = 0, wall = 0;
let t = p.startTime;
for (let i = 0; i < p.samples.length; i++) {
  const dt = p.timeDeltas[i];
  t += dt;
  if (!(dt > 0) || !counted(t)) continue;
  wall += dt;
  const leaf = byId.get(p.samples[i]).callFrame;
  const bucket = phases.get(phase(t / 1e6)) ?? { wall: 0, busy: 0 };
  bucket.wall += dt;
  if (leaf.functionName !== '(idle)') {
    busy += dt;
    bucket.busy += dt;
    add(self, where(leaf), dt);
    add(byModule, moduleOf(leaf), dt);
    const file = backendFile(leaf);
    if (file) add(byFile, file, dt);
  }
  const seen = new Set();
  for (let id = p.samples[i]; id !== undefined; id = parentOf.get(id)) {
    const cf = byId.get(id).callFrame;
    if (!named(cf)) continue;
    const key = where(cf);
    if (seen.has(key)) continue;
    seen.add(key);
    add(incl, key, dt);
  }
}

// ---- saying it --------------------------------------------------------------------------------
const pct = (v) => `${(100 * v / busy).toFixed(1)}%`;
const sec = (v) => `${(v / 1e6).toFixed(2)} s`;
const table = (m, n, note) => {
  const rows = [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  return rows.map(([k, v]) => `      ${sec(v).padStart(9)}  ${pct(v).padStart(6)}  ${k}${note?.(k) ?? ''}`);
};
const each = count > 0 ? `; ${count.toLocaleString()} ${of} → ${(busy / count / 1e3).toFixed(1)} µs each` : '';
console.log(`   processor time, ${COUNTED} (${profiles[0].file}): busy ${sec(busy)} of ${sec(wall)} = ${Math.round(100 * busy / Math.max(1, wall))}% of a core${each}`);
if (phases.size > 1) console.log(`      over the run: ${[...phases].map(([k, b]) => `${k}: busy ${sec(b.busy)} of ${sec(b.wall)}`).join('; ')}`);
console.log(`      by module: ${[...byModule].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v)}`).join(', ')}`);
if (byFile.size) {
  console.log('      the backend\'s files, self time:');
  for (const line of table(byFile, 10)) console.log(line);
}
console.log('      functions, self time:');
for (const line of table(self, 22)) console.log(line);
console.log('      under the backend\'s functions and those of ws, yjs and hono, inclusive:');
for (const line of table(incl, 26)) console.log(line);
