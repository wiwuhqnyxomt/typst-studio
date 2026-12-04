#!/usr/bin/env node
// Live test of the editing/v3 client protocol against :8070.
//   node test/ws-protocol.mjs
import fs from 'node:fs';
import WebSocket from 'ws';

const BASE = process.env.PF_BASE || 'http://localhost:8070';
let TOKEN = '';
try { TOKEN = fs.readFileSync('/tmp/parity_token', 'utf8').match(/TOKEN=(.*)/)[1].trim(); } catch {}
if (process.env.PARITY_TOKEN) TOKEN = process.env.PARITY_TOKEN;

const enc = new TextEncoder();
function varUint(n) { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; }
function varString(s) { const b = enc.encode(s); return [...varUint(b.length), ...b]; }
function frame(kind, trace, body) {
  return new Uint8Array([kind, trace ? 1 : 0, ...(trace ? [...varString(trace), ...varString('')] : []), ...body]);
}

/** Minimal Yjs state update containing `text` (lib0 encoding of a full snapshot is complex;
 *  instead we craft an update through the server's own yjs module). */
async function yjsUpdateFor(text) {
  const Y = (await import('yjs')).default ?? (await import('yjs'));
  const doc = new Y.Doc();
  doc.getText('text').insert(0, text);
  return { update: Y.encodeStateAsUpdate(doc), doc };
}

const wsUrl = BASE.replace(/^http/, 'ws') + '/editing/v3?clientId=42';

// ---- 1. anonymous must be rejected -----------------------------------------
{
  const ws = new WebSocket(wsUrl);
  const result = await new Promise((resolve) => {
    let seen = null;
    const t = setTimeout(() => resolve(`timeout (seen=${seen})`), 3000);
    ws.on('close', (code) => { clearTimeout(t); seen = `close code=${code}`; resolve(seen); });
    ws.on('error', (err) => { if (!seen) { clearTimeout(t); seen = 'error'; resolve(`error (${err.message})`); } });
  });
  console.log('anonymous upgrade ->', result);
  const ok = /error|closed/.test(result) && !/code=1000/.test(result);
  console.log(ok ? 'PASS: anonymous rejected' : 'FAIL: anonymous got through');
}

// ---- 2. authenticated subscribe + TextUpdate + persistence ------------------
{
  const res = await fetch(`${BASE}/v1/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `typst-session=${TOKEN}` },
    body: JSON.stringify({
      operationName: 'ProjectFiles',
      query: `query ProjectFiles($projectId: ID!) { project(id: $projectId) { ... on Project { id files { id name } } } }`,
      variables: { projectId: 'pSw8KiMkHCiRUbUMUWWip0' },
    }),
  });
  const json = await res.json();
  const project = json?.data?.project;
  if (!project) { console.log('FAIL: parity user cannot open the probe project'); process.exit(1); }
  const file = project.files?.[0];
  if (!file) { console.log('FAIL: project has no files'); process.exit(1); }
  console.log(`using project ${project.id} file ${file.id} (${file.name})`);

  const ws = new WebSocket(wsUrl, { headers: { Cookie: `typst-session=${TOKEN}` } });
  const messages = [];
  ws.on('message', (data) => messages.push(Buffer.from(data)));

  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', (e) => reject(new Error(`ws error: ${e.message}`)));
  });

  // Subscribe with a traceparent; expect a Pong echoing it.
  ws.send(frame(2, '00-testtrace-sub-0000000000000001-01', [...varString(project.id), ...varString('0')]));
  await new Promise((r) => setTimeout(r, 400));
  const pong = messages.find((m) => m[0] === 1 && m.toString('utf8').includes('00-testtrace-sub'));
  console.log(pong ? 'PASS: Pong acks Subscribe (connected)' : 'FAIL: no Pong for Subscribe');

  // Send a TextUpdate: "hello persistence" through a real yjs update.
  const text = `hello persistence ${Date.now()}`;
  const { update } = await yjsUpdateFor(text);
  ws.send(frame(5, '00-testtrace-tu-0000000000000002-01', [...varString(file.id), ...varUint(update.length), ...update]));
  await new Promise((r) => setTimeout(r, 700)); // server persists after 300ms debounce

  const tuAck = messages.find((m) => m[0] === 1 && m.toString('utf8').includes('00-testtrace-tu'));
  console.log(tuAck ? 'PASS: Pong acks TextUpdate' : 'FAIL: no Pong for TextUpdate');

  // Fetch the doc state back over HTTP: it must contain the written text.
  const state = await fetch(`${BASE}/v1/files/${project.id}/${file.id}/yjs`, { headers: { Cookie: `typst-session=${TOKEN}` } });
  const Y = (await import('yjs')).default ?? (await import('yjs'));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await state.arrayBuffer()));
  const persisted = doc.getText('text').toString();
  if (persisted.includes(text)) {
    console.log('PASS: TextUpdate persisted and served back over yjs HTTP');
  } else {
    console.log(`FAIL: persisted text not found\n  sent: ${text}\n  got: ${JSON.stringify(persisted.slice(0, 160))}`);
  }

  // Anonymous HTTP write attempt must 401 (already covered by earlier parity tests).
  ws.close();
}

console.log('done');
