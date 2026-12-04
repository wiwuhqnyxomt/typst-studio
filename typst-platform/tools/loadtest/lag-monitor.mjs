// How long the server's event loop is held up: a 50 ms timer that fires late says by how much.
// run.sh prepends this to a copy of the built server (local mode only) and summarize.mjs reads
// the file named by LAG_OUT.
import fs from 'node:fs';
const out = fs.createWriteStream(process.env.LAG_OUT, { flags: 'w' });
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  const lag = now - last - 50;
  last = now;
  // the time of a stall in seconds since the epoch: the clock run.sh's phase marks use
  if (lag > 25) out.write(`${(Date.now() / 1000).toFixed(3)} ${lag.toFixed(1)}\n`);
}, 50);
