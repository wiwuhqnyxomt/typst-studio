#!/usr/bin/env node
/**
 * Unit tests for src/history/history.mjs — the project version-history
 * engine: gc:false mirrors fed by the recordUpdate tap, capture/materialize
 * equivalence, no-op skip, tombstone retention of old versions,
 * restore-as-replacement, torn hlog tails, idle/burst sweeps, purge, and the
 * "Project created" initial row. DATA is pointed at a temp dir via the
 * factory; the versions table is a standalone in-memory SQLite so nothing
 * here touches the real auth database.
 *   bun test test/history-unit.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import * as Y from 'yjs';
import { createHistoryService } from '../dist/history/history.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'history-unit-'));

const VERSIONS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS versions (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    label      TEXT,
    author_id  TEXT,
    auto       INTEGER NOT NULL DEFAULT 0,
    created    INTEGER NOT NULL,
    snapshots  TEXT NOT NULL,
    files      TEXT NOT NULL,
    comments   TEXT,
    contributors TEXT
  );
  CREATE INDEX IF NOT EXISTS versions_project ON versions(project_id, created);
  CREATE TABLE IF NOT EXISTS doc_clients (
    project_id TEXT NOT NULL,
    client     INTEGER NOT NULL,
    author     TEXT NOT NULL,
    last_seen  INTEGER NOT NULL,
    PRIMARY KEY (project_id, client)
  );
`;
const db = new Database(':memory:');
db.exec(VERSIONS_SCHEMA);

let seq = 0;
const genId = (n = 22) => `t${(++seq).toString(36)}${'x'.repeat(Math.max(0, n - 1))}`.slice(0, n);

// the app context resolves projects/docs at call time — stub both so the
// engine is exercised without dragging the whole server in
const projects = new Map([
  ['p1', { id: 'p1', files: [{ id: 'f1', name: 'main.typ' }, { id: 'f2', name: 'bib.yaml' }] }],
  ['p2', { id: 'p2', files: [{ id: 'g1', name: 'a.typ' }] }],
]);
const ydocs = new Map();

const history = createHistoryService({
  DATA: tmp,
  Y,
  genId,
  log: () => { },
  projectById: (pid) => projects.get(pid) ?? null,
  ydocs,
  getAuthDb: () => db,
  getProjectEffectiveOwner: (pid) => (pid === 'p1' ? 'owner1' : null),
});
const {
  captureVersion, listVersions, materializeVersion, recordUpdate,
  applyRestoredText, sweepIdleCaptures, sweepBurstCaptures, ensureMirror, historyDir,
  dropProjectHistory, dropVersionsForProjects, ensureInitialVersion, IDLE_CAPTURE_MS, _resetHistory,
  registerDocClients, clientAuthor, authorshipRanges, versionDoc, flushClosingCaptures, sweepIdleMirrors, _mirrorsInMemory,
  loadPersisted, persistedText, adoptSnapshots, _sealing,
} = history;
const quiet = async () => { for (let i = 0; i < 300 && _sealing() > 0; i++) await new Promise((r) => setTimeout(r, 10)); return _sealing(); };

const text = (doc) => doc.getText('text').toString();

test('historyDir guards against ids escaping data/history', () => {
  assert.equal(historyDir('p1'), path.join(tmp, 'history', 'p1'));
  assert.equal(historyDir('..'), null);
  assert.equal(historyDir('../../etc'), null);
  // a fid with separators cannot escape the project's history dir either
  assert.equal(ensureMirror('p1', '../victim', null), null);
});

test('capture + materialize round-trip; never-edited files materialize empty', () => {
  const d1 = new Y.Doc();
  d1.getText('text').insert(0, 'hello v1');
  ydocs.set('p1/f1', d1);

  const row = captureVersion(db, 'p1', { label: 'first', authorId: 'u1', auto: false });
  assert.ok(row?.id, 'labeled capture returns a row');
  assert.equal(row.label, 'first');
  assert.equal(row.author_id, 'u1');
  assert.equal(row.auto, 0);
  const snapshots = JSON.parse(row.snapshots);
  assert.ok(snapshots.f1, 'edited file pinned by snapshot');
  assert.ok(snapshots.f2, 'never-edited file pinned too (empty state)');
  assert.ok(snapshots.f1.length < 4096, 'a pinned snapshot is sub-KB metadata, not a content copy');

  const m = materializeVersion(db, 'p1', row.id);
  assert.equal(m.files.find((f) => f.fid === 'f1').text, 'hello v1');
  assert.equal(m.files.find((f) => f.fid === 'f2').text, '', 'empty file materializes empty');
  assert.ok(m.files.every((f) => !f.degraded), 'nothing degraded when mirrors exist');
});

test('the tap records edits; new capture sees them, old versions stay frozen', () => {
  const d1 = ydocs.get('p1/f1');
  d1.on('update', (u) => recordUpdate('p1', 'f1', u, d1)); // the ydocFor tap
  d1.getText('text').insert(8, ' v2 edited');

  const row2 = captureVersion(db, 'p1', { auto: true });
  assert.ok(row2, 'changed state is captured');
  assert.equal(materializeVersion(db, 'p1', row2.id).files.find((f) => f.fid === 'f1').text, 'hello v1 v2 edited');
  const rows = listVersions(db, 'p1');
  assert.equal(rows.length, 2);
  const first = materializeVersion(db, 'p1', rows[1].id); // oldest in rowid terms
  assert.equal(first.files.find((f) => f.fid === 'f1').text, 'hello v1', 'v1 materializes exactly as captured');
});

test('auto captures skip identical state; labeled captures always record', () => {
  assert.equal(captureVersion(db, 'p1', { auto: true }), null, 'no-op auto capture skipped');
  const row = captureVersion(db, 'p1', { label: 'same but labeled', auto: false });
  assert.ok(row, 'explicit labels capture even when nothing changed');
  assert.equal(listVersions(db, 'p1').length, 3);
});

test('file deletion: old versions keep the deleted file (mirror retention)', () => {
  projects.get('p1').files = [{ id: 'f1', name: 'main.typ' }]; // f2 removed from the project
  const row = captureVersion(db, 'p1', { auto: true });
  assert.ok(row, 'manifest change alone makes the capture worthwhile');
  const m = materializeVersion(db, 'p1', row.id);
  assert.equal(m.files.length, 1, 'the new manifest has only f1');

  const rows = listVersions(db, 'p1');
  const oldest = rows[rows.length - 1];
  const mOld = materializeVersion(db, 'p1', oldest.id);
  assert.equal(mOld.files.length, 2, 'the old version still manifests f1 + f2');
  assert.equal(mOld.files.find((f) => f.fid === 'f2').text, '', 'f2 materializes from its retained mirror');
});

test('restore = replacement transaction on the live doc + relayable diff', () => {
  const d1 = ydocs.get('p1/f1');
  d1.getText('text').insert(0, 'later edits happened'); // current state drifted

  const rows = listVersions(db, 'p1');
  const oldText = materializeVersion(db, 'p1', rows[rows.length - 1].id).files.find((f) => f.fid === 'f1').text;
  // the diff is MINIMAL (only the changed middle) and targets clients IN SYNC
  // with the pre-restore state — the exact situation of every open editor.
  const preState = Y.encodeStateAsUpdate(d1);
  const diff = applyRestoredText(d1, oldText);
  assert.equal(text(d1), oldText, 'live doc now carries the old content');

  const peer = new Y.Doc(); // a connected client applying the relayed diff
  Y.applyUpdate(peer, preState);
  Y.applyUpdate(peer, diff);
  assert.equal(text(peer), oldText, 'the diff alone converges an in-sync peer doc');

  // the restore edit itself flowed into the mirror (next capture differs)
  const row = captureVersion(db, 'p1', { auto: true });
  assert.ok(row, 'the restore edit is itself captured');
  assert.equal(materializeVersion(db, 'p1', row.id).files.find((f) => f.fid === 'f1').text, oldText);
});

test('deletions are versioned: pre-deletion text survives in the old version', () => {
  const d1 = ydocs.get('p1/f1');
  d1.getText('text').insert(0, 'keep this. ');
  const before = captureVersion(db, 'p1', { label: 'before-delete', auto: false });
  const idx = text(d1).indexOf('hello v1');
  d1.getText('text').delete(idx, 8); // delete 'hello v1' — the delete set changes
  const after = captureVersion(db, 'p1', { label: 'after-delete', auto: false });
  assert.equal(materializeVersion(db, 'p1', after.id).files.find((f) => f.fid === 'f1').text, 'keep this. ');
  assert.equal(
    materializeVersion(db, 'p1', before.id).files.find((f) => f.fid === 'f1').text,
    'keep this. hello v1',
    'the deleted range is still visible in the pre-deletion version',
  );
});

test('a torn hlog tail is dropped, not fatal, on reload', () => {
  const hlog = path.join(tmp, 'history', 'p1', 'f1.hlog');
  assert.ok(fs.existsSync(hlog), 'mirror log exists after edits');
  const garbage = Buffer.alloc(8);
  garbage.writeUInt32BE(500, 0); // claims 500 bytes, provides none
  fs.appendFileSync(hlog, Buffer.concat([garbage, Buffer.from('torn tail')]));
  _resetHistory(); // force a fresh disk load

  const d1 = ydocs.get('p1/f1');
  const row = captureVersion(db, 'p1', { label: 'after torn tail', auto: false });
  assert.equal(materializeVersion(db, 'p1', row.id).files.find((f) => f.fid === 'f1').text, text(d1));
});

test('materialize degrades to the live state when a mirror is lost', () => {
  fs.rmSync(path.join(tmp, 'history', 'p1', 'f2.hjs'), { force: true });
  fs.rmSync(path.join(tmp, 'history', 'p1', 'f2.hlog'), { force: true });
  _resetHistory();
  const rows = listVersions(db, 'p1');
  const withF2 = rows.map((r) => r.id).find((vid) => materializeVersion(db, 'p1', vid).files.some((f) => f.fid === 'f2'));
  const m = materializeVersion(db, 'p1', withF2);
  const f2 = m.files.find((f) => f.fid === 'f2');
  assert.ok(f2.degraded, 'lost mirror flagged degraded');
  assert.equal(f2.text, '', 'empty live fallback for the lost file');
});

test('idle sweep captures quiet projects once, then disarms', () => {
  const d3 = new Y.Doc();
  d3.getText('text').insert(0, 'idle doc');
  ydocs.set('p2/g1', d3);
  d3.on('update', (u) => recordUpdate('p2', 'g1', u, d3));
  d3.getText('text').insert(8, '!');
  assert.equal(sweepIdleCaptures(db, IDLE_CAPTURE_MS, Date.now()), 0, 'too recent to capture');
  const future = Date.now() + IDLE_CAPTURE_MS + 1;
  assert.equal(sweepIdleCaptures(db, IDLE_CAPTURE_MS, future), 1, 'quiet project captured');
  assert.equal(sweepIdleCaptures(db, IDLE_CAPTURE_MS, future), 0, 'disarmed until the next edit');
  assert.equal(listVersions(db, 'p2').length, 1);
});

test('burst autosave: quiet cuts, mid-burst does not, stretch caps marathons', () => {
  _resetHistory(); // a clean burst state — earlier tests' edits must not count
  projects.set('p3', { id: 'p3', files: [{ id: 'h1', name: 'a.typ' }] });
  const d4 = new Y.Doc();
  d4.getText('text').insert(0, 'burst doc');
  ydocs.set('p3/h1', d4);
  d4.on('update', (u) => recordUpdate('p3', 'h1', u, d4));
  const t0 = Date.now();
  d4.getText('text').insert(9, ' burst-edit');
  // mid-burst (5s after the last keystroke): never cut while typing
  assert.equal(sweepBurstCaptures(db, { now: t0 + 5_000 }), 0, 'typing burst not interrupted');
  // the burst went quiet (>= 20s): one version, then disarmed
  assert.equal(sweepBurstCaptures(db, { now: t0 + 21_000 }), 1, 'quiet burst captured');
  assert.equal(sweepBurstCaptures(db, { now: t0 + 30_000 }), 0, 'disarmed until the next edit');
  // marathon bound, branch-isolated: with the quiet rule disabled (huge
  // quietMs), a stretch since the last capture is cut only at a micro-pause
  const t1 = Date.now();
  d4.getText('text').insert(21, ' more');
  const marathon = { quietMs: Number.MAX_SAFE_INTEGER, stretchMs: 1000, capQuietMs: 3_000 };
  assert.equal(sweepBurstCaptures(db, { ...marathon, now: t1 + 1_000 }), 0, 'stretch alone never cuts mid-keystroke');
  assert.equal(sweepBurstCaptures(db, { ...marathon, now: t1 + 4_000 }), 1, 'stretch cap cuts at the micro-pause');
  assert.equal(sweepBurstCaptures(db, { ...marathon, now: t1 + 5_000 }), 0, 'disarmed after the stretch cut');
  // any capture consumes the burst: a labeled save disarms the autosave too
  const t2 = Date.now();
  d4.getText('text').insert(27, ' x');
  captureVersion(db, 'p3', { label: 'manual', auto: false });
  assert.equal(sweepBurstCaptures(db, { now: t2 + 60_000 }), 0, 'manual capture consumed the pending burst');
});

test('project purge removes the history dir and the version rows', () => {
  assert.ok(fs.existsSync(path.join(tmp, 'history', 'p1')), 'history dir exists');
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM versions WHERE project_id = ?').get('p1').c > 0, 'rows exist before purge');
  dropProjectHistory('p1');
  dropVersionsForProjects(db, ['p1']);
  assert.equal(fs.existsSync(path.join(tmp, 'history', 'p1')), false, 'history mirrors purged with the project');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM versions WHERE project_id = ?').get('p1').c, 0, 'version rows purged with the project');
});

test('dropProjectHistory takes the mirrors with a deleted project', async () => {
  _resetHistory();
  projects.set('p9', { id: 'p9', files: [{ id: 'z1', name: 'a.typ' }] });
  const d = new Y.Doc();
  d.getText('text').insert(0, 'alpha');
  recordUpdate('p9', 'z1', Y.encodeStateAsUpdate(d), d); // seeds the mirror + buffers the update
  await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS — hlog hits disk
  assert.ok(fs.existsSync(path.join(tmp, 'history', 'p9')), 'mirror persisted for p9');
  dropProjectHistory('p9');
  assert.equal(fs.existsSync(path.join(tmp, 'history', 'p9')), false, 'history dir removed with the project');
  const fresh = ensureMirror('p9', 'z1', null); // in-memory mirror was dropped…
  assert.equal(text(fresh), '', '…so the next mirror starts empty (no deleted content survives)');
  _resetHistory(); // leave the shared maps clean for the remaining tests
});

test('a log that outgrows the limit is folded into a seal written off the event loop, and goes on from empty', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p7', 'k1', u, d));
  for (let round = 0; round < 3; round++) {
    d.getText('text').insert(0, 'x'.repeat(100 * 1024));
    await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS — the frames reach the log
  }
  // The third flush found the log over the limit, and the seal is written off the event loop:
  // typed right after it, these frames must end up after the seal — were they appended to the
  // log the seal then removes, they would be lost, and the document would not read whole below.
  d.getText('text').insert(0, 'x'.repeat(100 * 1024));
  assert.equal(await quiet(), 0, 'the seal landed');
  await new Promise((r) => setTimeout(r, 400));
  await quiet();
  const logFile = path.join(historyDir('p7'), 'k1.hlog');
  const dir = historyDir('p7');
  const sealed = fs.existsSync(path.join(dir, 'k1.hjs')) ? fs.statSync(path.join(dir, 'k1.hjs')).size : 0;
  const logged = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  assert.ok(sealed > 200 * 1024, `the seal holds what the log folded (${sealed} bytes)`);
  assert.ok(logged < 256 * 1024, `and the log went on from empty (${logged} bytes)`);
  _resetHistory(); // a fresh service reads it all back from disk
  assert.equal(text(ensureMirror('p7', 'k1', null)), text(d), 'seal and log together are the whole document');
  _resetHistory();
});

test('the first edit of a document is on disk as the first frame of its log, and no seal is written for it', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.getText('text').insert(0, 'what the document began with');
  d.on('update', (u) => recordUpdate('p18', 'n1', u, d));
  d.getText('text').insert(d.getText('text').length, ' and then this');
  await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS
  const dir = historyDir('p18');
  assert.equal(fs.existsSync(path.join(dir, 'n1.hjs')), false, 'no seal: the disk was not waited for');
  assert.ok(fs.statSync(path.join(dir, 'n1.hlog')).size > 40, 'the log holds the document as it stood, and the edit');
  _resetHistory();
  assert.equal(text(loadPersisted('p18', 'n1')), text(d), 'and reads back whole from the log alone');
  _resetHistory();
});

test('a shutdown writes the history frames still waiting in memory', () => {
  _resetHistory();
  const d = new Y.Doc();
  d.getText('text').insert(0, 'typed a moment before the stop');
  recordUpdate('p8', 'm1', Y.encodeStateAsUpdate(d), d); // seeds the mirror + buffers the update
  flushClosingCaptures(); // at once: no HIST_FLUSH_MS has passed
  const logged = fs.statSync(path.join(historyDir('p8'), 'm1.hlog')).size;
  assert.ok(logged > 8, `the frame is on disk (${logged} bytes)`);
  _resetHistory();
});

test('a mirror is current whenever it is read, though a burst is applied in one go', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p10', 'a1', u, d));
  for (const word of ['alpha ', 'beta ', 'gamma ', 'delta ']) d.getText('text').insert(d.getText('text').length, word); // a burst
  assert.equal(text(ensureMirror('p10', 'a1', null)), text(d), 'read in the middle of the burst, the mirror is current');
  await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS — the burst reaches the log
  _resetHistory(); // a fresh service: from disk
  assert.equal(text(ensureMirror('p10', 'a1', null)), text(d), 'and whole after the flush');
  _resetHistory();
});

test('mirrors idle for ten minutes are let go of, and read back whole when needed', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p11', 'b1', u, d));
  d.getText('text').insert(0, 'typed, then left alone');
  await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS
  const held = _mirrorsInMemory();
  assert.ok(held > 0, 'the mirror is in memory while its document is in use');
  assert.equal(sweepIdleMirrors(Date.now()), 0, 'nothing is idle yet');
  assert.equal(sweepIdleMirrors(Date.now() + 10 * 60 * 1000 + 1000), held, 'every mirror, ten idle minutes later');
  assert.equal(_mirrorsInMemory(), 0, 'memory follows the documents in use');
  assert.equal(text(ensureMirror('p11', 'b1', null)), text(d), 'the next read brings it back from disk, whole');
  d.getText('text').insert(0, 'and ');
  await new Promise((r) => setTimeout(r, 400)); // an edit after it came back is recorded and written
  _resetHistory();
  assert.equal(text(ensureMirror('p11', 'b1', null)), text(d), 'and its history goes on from where it left off');
  _resetHistory();
});

test('a document is read back from its history as it was last written', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p12', 'c1', u, d));
  d.getText('text').insert(0, 'first, ');
  d.getText('text').insert(d.getText('text').length, 'then second');
  await new Promise((r) => setTimeout(r, 400)); // past HIST_FLUSH_MS
  _resetHistory(); // nothing of it in memory
  assert.equal(text(loadPersisted('p12', 'c1')), text(d), 'the document, from the seal and the log');
  assert.equal(persistedText('p12', 'c1'), text(d), 'its text, for one not in memory');
  assert.equal(loadPersisted('p12', 'none'), null, 'nothing on disk: null, and the caller tries a text seed');
  _resetHistory();
});

test('a snapshot of an older deployment is taken into its history: created, completed, or put in place of one it had parted from', async () => {
  const snapshotOf = (pid, fid, doc) => { fs.writeFileSync(path.join(tmp, `${pid}__${fid}.yjs`), Buffer.from(Y.encodeStateAsUpdate(doc))); return path.join(tmp, `${pid}__${fid}.yjs`); };
  const historyText = (pid, fid) => persistedText(pid, fid); // read from disk, as a document not in memory is

  // 1. no history yet: one is created from the snapshot
  _resetHistory();
  const fresh = new Y.Doc(); fresh.getText('text').insert(0, 'only the snapshot ever held this. ');
  const f1 = snapshotOf('p16', 'k1', fresh);
  assert.equal(historyText('p16', 'k1'), null);
  assert.equal(adoptSnapshots(), 1, 'one taken in');
  assert.equal(fs.existsSync(f1), false, 'the snapshot is gone');
  assert.equal(historyText('p16', 'k1'), text(fresh), 'and its history reads as it');
  assert.equal(adoptSnapshots(), 0, 'idempotent');

  // 2. a history the snapshot had run ahead of: completed by it
  _resetHistory();
  projects.set('p13', { id: 'p13', files: [{ id: 'd1', name: 'a.typ' }] });
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p13', 'd1', u, d));
  d.getText('text').insert(0, 'what the history has. ');
  await new Promise((r) => setTimeout(r, 400));
  d.getText('text').insert(d.getText('text').length, 'And what only the snapshot has.');
  snapshotOf('p13', 'd1', d); // written before its frame could be
  _resetHistory();
  assert.equal(historyText('p13', 'd1'), 'what the history has. ', 'the history on disk is behind');
  assert.equal(adoptSnapshots(), 1);
  assert.equal(historyText('p13', 'd1'), text(d), 'completed by the snapshot, which is gone with its file');

  // 3. parted: the same opening text as different items — a document a conversion had rewritten
  _resetHistory();
  projects.set('p14', { id: 'p14', files: [{ id: 'e1', name: 'a.typ' }] });
  const old = new Y.Doc();
  old.getText('text').insert(0, '= Converted Document\n\n');
  recordUpdate('p14', 'e1', Y.encodeStateAsUpdate(old), old); // the history's content
  await new Promise((r) => setTimeout(r, 400));
  const pinned = captureVersion(db, 'p14', { label: 'the conversion', auto: false }); // a version on it
  const rewritten = new Y.Doc();
  rewritten.getText('text').insert(0, '= Converted Document\n\n');
  rewritten.getText('text').insert(rewritten.getText('text').length, 'typed afterwards.');
  snapshotOf('p14', 'e1', rewritten);
  _resetHistory();
  assert.equal(adoptSnapshots(), 1);
  assert.equal(historyText('p14', 'e1'), text(rewritten), 'parted: the snapshot is the history now, not both at once');
  assert.equal(materializeVersion(db, 'p14', pinned.id).files.find((f) => f.fid === 'e1').text, '= Converted Document\n\n', 'and the version pinned on the old content still reads as it was');

  // 4. one that cannot be read is kept, and said
  _resetHistory();
  const bad = path.join(tmp, 'p17__m1.yjs');
  fs.writeFileSync(bad, 'not a document');
  const said = [];
  const watching = createHistoryService({ DATA: tmp, Y, genId, log: (m) => said.push(m), projectById: () => null, ydocs, getAuthDb: () => db, getProjectEffectiveOwner: () => null });
  assert.equal(watching.adoptSnapshots(), 0, 'not taken in');
  assert.equal(fs.existsSync(bad), true, 'kept for the next start, and for a person to look at');
  assert.ok(said.some((m) => m.includes('p17__m1.yjs') && /not taken/.test(m)), `and said in the log: ${said.join(' | ')}`);
  watching._resetHistory();
  fs.rmSync(bad, { force: true });
});

test('a burst that never pauses is written anyway once it is two seconds old', async () => {
  _resetHistory();
  const d = new Y.Doc();
  d.on('update', (u) => recordUpdate('p15', 'g1', u, d));
  for (let i = 0; i < 46; i++) {
    d.getText('text').insert(d.getText('text').length, 'x');
    await new Promise((r) => setTimeout(r, 50)); // 2.3 s of typing, never a pause of HIST_FLUSH_MS
  }
  const hlog = path.join(historyDir('p15'), 'g1.hlog');
  assert.ok(fs.existsSync(hlog) && fs.statSync(hlog).size > 0, 'on disk while the burst is still going');
  _resetHistory();
});

test('versions pin comment threads (capture → list → materialize)', () => {
  const threads = [{
    id: 'c1', fileId: 'h1', createdBy: { id: 'u9', name: 'Reviewer' },
    created: 1, modified: 1, content: 'Fix this', resolved: false,
    from: 2, to: 9,
    replies: [{ id: 'r1', createdBy: { id: 'u1', name: 'Author' }, created: 2, modified: 2, content: 'Done', __typename: 'CommentReply' }],
    __typename: 'Comment',
  }];
  projects.set('p3', { id: 'p3', files: [{ id: 'h1', name: 'a.typ' }], comments: threads });
  const d = new Y.Doc();
  d.getText('text').insert(0, 'hello comments');
  ydocs.set('p3/h1', d);

  const row = captureVersion(db, 'p3', { label: 'with comments', auto: false });
  assert.ok(row?.id, 'capture returns a row');
  assert.deepEqual(JSON.parse(row.comments), threads, 'threads pinned verbatim on the row');
  assert.equal(listVersions(db, 'p3').find((v) => v.id === row.id).comments, 1, 'list carries the thread count');
  assert.deepEqual(materializeVersion(db, 'p3', row.id).comments, threads, 'materialize returns the pinned threads');
  // a no-op auto capture still skips when text AND comments are unchanged
  assert.equal(captureVersion(db, 'p3', { auto: true }), null);
  // changing only the comments makes the next auto capture a real version
  threads[0].resolved = true;
  const row2 = captureVersion(db, 'p3', { auto: true });
  assert.ok(row2?.id, 'comment-only change captured');
  assert.equal(JSON.parse(row2.comments)[0].resolved, true);
});

test('applyRestoredText replaces minimally — anchors in shared regions survive', () => {
  // the client anchors comment ranges with Yjs relative positions (base64
  // strings in proj.comments.from/to) and resolves them against the live
  // doc, falling back to position 0 when the referenced item is gone. A
  // wholesale delete-all + re-insert destroys every item — every restored
  // comment would paint at line 1. The minimal replacement must keep the
  // shared prefix/suffix items (and thus their clocks) alive.
  const d = new Y.Doc();
  const t = d.getText('text');
  t.insert(0, 'aa TARGET bb');
  const head = Y.createRelativePositionFromTypeIndex(t, 3); // inside the shared prefix
  const tail = Y.createRelativePositionFromTypeIndex(t, 10); // inside the shared suffix
  applyRestoredText(d, 'aa TARGETx bb'); // middle change, one char longer
  assert.equal(t.toString(), 'aa TARGETx bb');
  assert.equal(Y.createAbsolutePositionFromRelativePosition(head, d)?.index, 3, 'prefix anchor kept its item identity');
  // the suffix anchor FOLLOWS its content — it sits one char later because
  // the restored middle inserted a char before it (never collapses)
  assert.equal(Y.createAbsolutePositionFromRelativePosition(tail, d)?.index, 11, 'suffix anchor followed its content');
  // a text that is already current restores as a no-op and disturbs nothing
  applyRestoredText(d, 'aa TARGETx bb');
  assert.equal(Y.createAbsolutePositionFromRelativePosition(head, d)?.index, 3);
  // the relayed diff must replay EXACTLY on a client holding the pre-restore
  // state. The diff must be computed against a state vector taken BEFORE the
  // edit: passing an update binary where the state vector belongs makes yjs
  // misparse it into garbage clocks and emit a corrupt diff (this exact bug
  // shipped once — restores garbled open editors instead of updating them).
  const peer = new Y.Doc();
  peer.getText('text').insert(0, 'zz');
  const live = new Y.Doc();               // the server-side doc
  live.getText('text').insert(0, 'aa TARG bb');
  Y.applyUpdate(live, Y.encodeStateAsUpdate(peer));
  const preLive = Y.encodeStateAsUpdate(live);
  const diff = applyRestoredText(live, 'aa TARGET bb');
  const expected = live.getText('text').toString();
  assert.ok(expected.includes('aa TARGET'), 'restore landed');
  const client = new Y.Doc();             // the open editor, pre-restore
  Y.applyUpdate(client, preLive);
  Y.applyUpdate(client, diff);            // what the TextUpdate relay does
  assert.equal(client.getText('text').toString(), expected, 'diff replays exactly — the editor updates without a reload');
  // the old wholesale replacement — the bug this guards against
  const d2 = new Y.Doc();
  const t2 = d2.getText('text');
  t2.insert(0, 'aa TARGET bb');
  const anchor2 = Y.createRelativePositionFromTypeIndex(t2, 3);
  d2.transact(() => { t2.delete(0, t2.length); t2.insert(0, 'aa TARGETx bb'); });
  assert.equal(
    Y.createAbsolutePositionFromRelativePosition(anchor2, d2)?.index ?? 0, 0,
    'wholesale replace collapses the anchor to 0 — the client-side ?? 0 fallback',
  );
});

test('binary uploads pin content-addressed copies; materialize reports them', () => {
  const blobDir = path.join(tmp, 'blobs', 'pBin');
  fs.mkdirSync(blobDir, { recursive: true });
  fs.writeFileSync(path.join(blobDir, 'bf1'), Buffer.from('PNGDATA-1'));
  projects.set('pBin', {
    id: 'pBin',
    files: [
      { id: 'bf1', name: 'fig.png', isMultiplayable: false, size: 9 },
      { id: 'tf1', name: 'main.typ', isMultiplayable: true },
    ],
  });
  const dt = new Y.Doc();
  dt.getText('text').insert(0, 'bin doc');
  ydocs.set('pBin/tf1', dt);

  const row = captureVersion(db, 'pBin', { label: 'with upload', auto: false });
  assert.ok(row?.id, 'capture returns a row');
  const manifest = JSON.parse(row.files);
  const binEntry = manifest.find((f) => f.fid === 'bf1');
  assert.equal(binEntry.binary, true, 'upload marked binary on the manifest');
  assert.match(binEntry.sha, /^[0-9a-f]{64}$/, 'sha256 of the pinned bytes present');
  assert.equal(binEntry.size, 9);
  const snapshots = JSON.parse(row.snapshots);
  assert.match(snapshots.bf1, /^blob:[0-9a-f]{64}$/, 'snapshot pins the content-addressed copy');
  assert.ok(fs.existsSync(path.join(tmp, 'history', 'pBin', 'blobs', snapshots.bf1.slice(5))), 'pinned bytes on disk');
  const m = materializeVersion(db, 'pBin', row.id);
  const mBin = m.files.find((f) => f.fid === 'bf1');
  assert.equal(mBin.binary, true);
  assert.equal(mBin.sha, snapshots.bf1.slice(5));
  assert.ok(!mBin.degraded, 'pinned copy is not degraded');
  assert.equal(m.files.find((f) => f.fid === 'tf1').text, 'bin doc');
  // losing the pinned copy: materialize still reports the sha (identity is
  // known); serving it 404s at the blob route, where the client flags it
  fs.rmSync(path.join(tmp, 'history', 'pBin', 'blobs'), { recursive: true, force: true });
  const m2 = materializeVersion(db, 'pBin', row.id);
  const mBin2 = m2.files.find((f) => f.fid === 'bf1');
  assert.equal(mBin2.sha, snapshots.bf1.slice(5), 'sha still reported without the bytes');
  assert.equal(m2.files.find((f) => f.fid === 'tf1').text, 'bin doc', 'other files unaffected');
});

test('ensureInitialVersion: one "Project created" row per project, backdated, idempotent', () => {
  projects.set('pInit', { id: 'pInit', files: [{ id: 'fi1', name: 'main.typ' }] });
  const created = Date.now() - 86_400_000;
  const row = ensureInitialVersion(db, 'pInit', 'u1', created);
  assert.ok(row?.id, 'a version-less project gets its initial version');
  assert.equal(row.label, 'Project created');
  assert.equal(row.author_id, 'u1');
  assert.equal(row.auto, 0, 'labeled row (renders as the card pill, not "auto")');
  const rows = listVersions(db, 'pInit');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].created, created, 'row is backdated to the project creation moment');
  // idempotent: creation paths can call it unconditionally
  assert.equal(ensureInitialVersion(db, 'pInit', 'u1', Date.now()), null);
  // the lazy backfill must not touch projects that already have versions
  captureVersion(db, 'pInit', { label: 'manual', authorId: 'u1', auto: false });
  assert.equal(ensureInitialVersion(db, 'pInit', 'u1', created), null);
  const after = listVersions(db, 'pInit');
  assert.equal(after.length, 2, 'only the manual capture was added');
  assert.deepEqual(after.map((r) => r.label), ['manual', 'Project created']);
  // unknown projects are a silent no-op (never breaks a request path)
  assert.equal(ensureInitialVersion(db, 'pNope', 'u1', created), null);
});

// ---- who-edited-what (docs/VERSIONING.md §11) -------------------------------

test('doc_clients registry: first-wins mapping, guest, unknown fallback', () => {
  registerDocClients('p1', [101, 102], 'u1');
  registerDocClients('p1', [102, 103], 'u9'); // 102 is taken — first-wins keeps u1
  assert.equal(clientAuthor('p1', 101), 'u1');
  assert.equal(clientAuthor('p1', 102), 'u1', 'a stolen re-registration never rewrites history');
  assert.equal(clientAuthor('p1', 103), 'u9');
  assert.equal(clientAuthor('p1', 999), null, 'unmapped clients degrade to null (Unknown)');
  registerDocClients('p1', [104], 'guest');
  assert.equal(clientAuthor('p1', 104), 'guest');
});

test('authorshipRanges: per-client attribution, merged runs, deletions skipped', () => {
  const a = new Y.Doc(); a.getText('text').insert(0, 'alpha ');
  const b = new Y.Doc(); Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  b.getText('text').insert(6, 'beta');
  registerDocClients('p1', [a.clientID], 'ua');
  registerDocClients('p1', [b.clientID], 'ub');
  let ranges = authorshipRanges('p1', b);
  assert.deepEqual(ranges, [
    { start: 0, len: 6, author: 'ua' },
    { start: 6, len: 4, author: 'ub' },
  ], 'offsets index the current text; items keep their origin client');
  // deletion: the removed item is skipped, the ranges still partition the text
  b.getText('text').delete(0, 6);
  ranges = authorshipRanges('p1', b);
  assert.deepEqual(ranges, [{ start: 0, len: 4, author: 'ub' }]);
  // consecutive same-author items re-merge across an intervening deletion
  b.getText('text').insert(4, 'gamma');
  ranges = authorshipRanges('p1', b);
  assert.deepEqual(ranges, [{ start: 0, len: 9, author: 'ub' }]);
  // unmapped text (pre-registry) carries author null
  const c = new Y.Doc(); c.getText('text').insert(0, 'legacy');
  assert.deepEqual(authorshipRanges('p1', c), [{ start: 0, len: 6, author: null }]);
});

test('versionDoc reconstructs a captured version with client ids intact', () => {
  const d = ydocs.get('p1/f1');
  d.on('update', (u) => recordUpdate('p1', 'f1', u, d)); // the tap, if not yet wired
  registerDocClients('p1', [d.clientID], 'owner1');
  const before = authorshipRanges('p1', d);
  const row = captureVersion(db, 'p1', { label: 'attributed', auto: false });
  const vdoc = versionDoc(db, 'p1', 'f1', row.id);
  assert.ok(vdoc, 'the pinned snapshot replays into a doc');
  assert.equal(text(vdoc), text(d), 'same content as the live doc');
  assert.deepEqual(authorshipRanges('p1', vdoc), before, 'per-item client ids survive materialization');
  // binary/legacy pins and bogus pairs are null, never a phantom doc
  assert.equal(versionDoc(db, 'p1', 'f2', row.id), null, 'never-edited file pins an empty snapshot — fine, but p2 has no mirror');
  assert.equal(versionDoc(db, 'p1', 'fNope', row.id), null);
  assert.equal(versionDoc(db, 'p1', 'f1', 'no-such-vid'), null);
});

test('contributors fold: pending stats join the next REAL capture, skips do not consume', () => {
  const d = ydocs.get('p1/f1');
  d._contrib = new Map([['u9', { edits: 2, net: 5 }]]);
  // a no-change auto cut must NOT consume the pending stats
  const skipped = captureVersion(db, 'p1', { auto: true });
  const list0 = listVersions(db, 'p1');
  const top0 = list0[0];
  const d2 = ydocs.get('p1/f1');
  d2.getText('text').insert(text(d2).length, ' +stats');
  d2._contrib.set('u9', { edits: 3, net: 8 });
  d2._contrib.set('guest', { edits: 1, net: -2 });
  const row = captureVersion(db, 'p1', { auto: true });
  assert.ok(row, 'a real capture lands');
  const contrib = JSON.parse(row.contributors);
  assert.deepEqual(contrib.u9, { edits: 3, net: 8 }, 'the window since the last capture, not the skipped one');
  assert.deepEqual(contrib.guest, { edits: 1, net: -2 });
  assert.equal(d2._contrib.size, 0, 'the window clears on capture');
  // the list endpoint carries contributors through (name resolution is the route's job)
  const listed = listVersions(db, 'p1').find((v) => v.id === row.id);
  assert.equal(listed.contributors.u9.edits, 3);
});
