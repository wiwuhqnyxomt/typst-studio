/**
 * history.ts — project version history v1 (ported from the reference
 * instance's docs/VERSIONING.md design; same functionality, this app's
 * plumbing).
 *
 * Overleaf-style history mapped onto Yjs: per-file gc:false "history mirrors"
 * receive every update the live docs receive (a tap in ydocFor's update
 * handler); a VERSION pins per-file Yjs snapshots (state vector + delete set,
 * encoded ~sub-KB — a row, never a content copy). Materialization on demand:
 * createDocFromSnapshot(mirror, snapshot) IS the file as of that capture.
 * gc:false is the point — tombstones survive, so any past state stays
 * materializable and deleted files' last states remain reachable, while the
 * live docs keep gc'ing exactly as before.
 *
 * On-disk layout (under DATA, containment-guarded like the yjs files):
 *   data/history/<pid>/<fid>.hjs    sealed gc:false snapshot (seed + compactions)
 *   data/history/<pid>/<fid>.hlog   framed updates since the seal — the same
 *                                   [u32 len BE][u32 tsSec BE][update] framing
 *                                   the reference instance uses for ylogs
 *
 * The seal and the log are the document's one persisted form (loadPersisted; realtime.ts opens
 * documents with it): every update of a document is appended here, and nothing else is written
 * when it is typed in. Snapshot files (`<pid>__<fid>.yjs`), whole documents written after every
 * pause, are what an older deployment wrote; adoptSnapshots takes each into its document's
 * history at start and removes it.
 *
 * How durable that is (see HIST_FSYNC_EACH): a crash of the server process loses only what is
 * still in memory — under HIST_FLUSH_MS of frames, or HIST_MAX_WAIT_MS into a burst that never
 * pauses; a seal is flushed to the disk before it replaces the old one. A power failure can
 * lose the last few seconds of appended frames. No write of a document waits for the disk
 * unless asked to. A torn frame at the end of a log is dropped on read, never fatal.
 *
 * Versions live in the shared app database (auth/db.ts migration v11) table
 * `versions`: one row pins the whole project — snapshots JSON
 * {fid: base64 encodedSnapshot} + files manifest JSON + comment threads.
 *
 * Dependency direction: realtime.ts calls INTO this module (the tap); this
 * module never imports realtime.ts — live docs and project state arrive as
 * factory deps, so tests can drive everything with throwaway fixtures.
 *
 * Hooks (all auto captures are no-op-skipped via signature comparison):
 *   explicit label  — POST /api/projects/:id/history/labels
 *   restore         — the route captures a pre-restore row first
 *   project close   — realtime.ts: last WS connection for a pid drops
 *   burst autosave  — sweepBurstCaptures on a 5 s timer (engine.ts)
 *   idle            — sweepIdleCaptures on a 5-minute timer (engine.ts)
 *   creation        — ensureInitialVersion from CreateProject/DuplicateProject
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as Y from 'yjs';

const HIST_FLUSH_MS = 300; // debounce for mirror log appends
/**
 * A burst also ends when it has grown this long. Typing that never pauses for HIST_FLUSH_MS
 * — a paste fed in frames, a script, a very steady hand — would otherwise be held in memory
 * until it did: in a ten-minute load run with a thousand such typists the buffer alone came
 * to well over a gigabyte.
 */
const HIST_FLUSH_FRAMES = 512;
/**
 * A burst that never pauses — not for HIST_FLUSH_MS, and not long enough to reach
 * HIST_FLUSH_FRAMES — is written anyway once it is this old. The log is the document's one
 * persisted form: nothing typed is more than this from disk, whatever the typing.
 */
const HIST_MAX_WAIT_MS = 2000;
const MAX_MATERIALIZED_TEXT = 1024 * 1024; // per-file cap on version text responses
export const IDLE_CAPTURE_MS = 30 * 60 * 1000;

// Overleaf-style burst autosave: cut an automatic version when editing goes
// QUIET (BURST_QUIET_MS — a typing burst just ended, so the cut never lands
// mid-keystroke and rapid pauses don't spam rows), and bound long CONTINUOUS
// sessions (BURST_STRETCH_MS) to the first micro-pause (BURST_CAP_QUIET_MS)
// so a marathon can't grow unversioned. 10s quiet buckets bursts the way
// Overleaf's history does (its trail is dense — versions land seconds after
// a burst ends, not half a minute); 5min is the stretch ceiling.
export const BURST_QUIET_MS = 10 * 1000;
export const BURST_STRETCH_MS = 5 * 60 * 1000;
export const BURST_CAP_QUIET_MS = 3 * 1000;

// fold the update log into a fresh seal once it outgrows this
const HIST_COMPACT_BYTES = 256 * 1024;

/**
 * Whether every append waits for the disk. Off: a crash of the server process still loses only
 * what is in memory, since what was written is the operating system's to keep; a power failure
 * can lose the last few seconds of history — as it can lose the last few seconds of the
 * documents themselves, which are written without a wait, so history is exactly as durable as
 * what it describes. On (EDITOR_HISTORY_FSYNC=on): each append is flushed before the server
 * takes another step — for a disk where that is cheap and history must outlast a power cut by
 * more than the documents do.
 */
const HIST_FSYNC_EACH = /^(1|true|yes|on)$/i.test(process.env.EDITOR_HISTORY_FSYNC ?? '');

/**
 * How long a document's history mirror stays in memory after its last edit or read. A mirror
 * is a second, never-garbage-collected copy of everything ever typed into the document, there
 * to materialize past versions; held for the life of the process, mirrors would follow
 * everything ever edited instead of what is in use. Released after this long idle — the
 * documents themselves go after EDITOR_IDLE_MS — and read back from disk at the next capture
 * or view.
 */
const HISTORY_IDLE_MS = Number(process.env.EDITOR_HISTORY_IDLE_MS) || 10 * 60 * 1000;

const b64 = (u) => Buffer.from(u).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

export function createHistoryService(deps) {
  const {
    DATA,
    Y: yjs = Y,
    genId,
    log = () => {},
    projectById, // pid -> project state | null
    ydocs = null, // Map `pid/fid` -> live Y.Doc | null
    getAuthDb, // () -> shared Database | null
    getProjectEffectiveOwner = null, // pid -> userId (close-hook attribution)
  } = deps;
  const Ylib = yjs;

  // ---- who-edited-what: yjs client ids -> author (docs/VERSIONING.md §11) ----
  // Every item a browser inserts into a shared doc is stamped with that
  // session's Y.Doc client id, and the id survives every later edit by anyone
  // else — permanent per-character authorship, exactly Overleaf's model. The
  // WS layer reports which client ids each incoming TextUpdate introduces;
  // first-wins mapping to the socket's user ('guest' for anonymous share-link
  // editors, their choice) turns those ids into ranges the panel can color.
  // Frames can embed causal knowledge of a peer's structs after a reconnect
  // resync; single-transaction frames (the norm) attribute exactly, and
  // first-wins keeps the registry stable even when they don't.
  const clientCache = new Map(); // pid -> Map(client -> author)
  function clientMap(pid) {
    let m = clientCache.get(pid);
    if (!m) {
      m = new Map();
      try {
        const db = getAuthDb?.();
        if (db)
          for (const r of db.prepare('SELECT client, author FROM doc_clients WHERE project_id = ?').all(pid))
            m.set(r.client, r.author);
      } catch {
        /* registry is best-effort — coloring degrades to Unknown */
      }
      clientCache.set(pid, m);
    }
    return m;
  }
  function registerDocClients(pid, clients, author) {
    if (!pid || !clients?.length) return;
    const m = clientMap(pid);
    const fresh = [];
    for (const c of clients) {
      const key = Number(c);
      if (!Number.isFinite(key) || m.has(key)) continue;
      m.set(key, author);
      fresh.push(key);
    }
    if (!fresh.length) return;
    try {
      const db = getAuthDb?.();
      if (!db) return;
      const ts = Date.now();
      const ins = db.prepare(
        'INSERT OR IGNORE INTO doc_clients (project_id, client, author, last_seen) VALUES (?, ?, ?, ?)',
      );
      for (const c of fresh) ins.run(pid, c, author, ts);
    } catch (e) {
      log(`  history: client registry write failed ${pid}: ${e.message}`);
    }
  }
  function clientAuthor(pid, client) {
    return clientMap(pid).get(Number(client)) ?? null;
  }

  // ---- authorship: who wrote which range of a document -----------------------
  // Walks the Y.Text insertion list — each item carries its creating client —
  // and groups consecutive items into ranges by mapped author. Deleted items
  // are skipped, so ranges index the doc's CURRENT text exactly (start/len are
  // character offsets into getText('text').toString()). `author` is a user id,
  // 'guest', or null (pre-registry / unmapped text renders as "Unknown").
  function authorshipRanges(pid, doc) {
    const ranges = [];
    let item = doc.getText('text')._start;
    let pos = 0;
    while (item) {
      const str = item.deleted ? null : item.content?.str;
      if (str?.length) {
        const len = str.length;
        const author = clientAuthor(pid, item.id.client);
        const last = ranges[ranges.length - 1];
        if (last && last.author === author) last.len += len;
        else ranges.push({ start: pos, len, author });
        pos += len;
      }
      item = item.right;
    }
    return ranges;
  }

  // The document AS OF a captured version: the pinned yjs snapshot replayed
  // from the gc:false mirror (the same exact path materializeVersion uses),
  // returned as a Y.Doc so per-item client ids survive — a plain text copy
  // would carry no authorship. Null when the version/file pair has no usable
  // snapshot (binary files, legacy rows, missing mirror).
  function versionDoc(adb, pid, fid, vid) {
    const row = getVersionRow(adb, pid, vid);
    if (!row) return null;
    let pin: unknown;
    try {
      pin = JSON.parse(row.snapshots)?.[fid];
    } catch {
      return null;
    }
    if (typeof pin !== 'string' || !pin || pin.startsWith('blob:') || pin === 'none') return null;
    const mirror = mirrorForRead(pid, fid);
    if (!mirror) return null;
    try {
      return Ylib.createDocFromSnapshot(mirror, Ylib.decodeSnapshot(unb64(pin)));
    } catch (e) {
      log(`  history: authorship doc failed ${pid}/${fid} @ ${vid}: ${e.message}`);
      return null;
    }
  }

  // ---- filesystem (containment-guarded; ids can arrive from WS frames) ----

  /** data/history/<pid> — null unless it stays inside data/history. */
  function historyDir(pid) {
    const root = path.resolve(DATA, 'history');
    const p = path.resolve(root, String(pid));
    return p === root || p.startsWith(root + path.sep) ? path.join(DATA, 'history', String(pid)) : null;
  }

  /** Per-file mirror paths — null for anything escaping the history dir. */
  function mirrorPaths(pid, fid) {
    const dir = historyDir(pid);
    if (!dir) return null;
    const p = path.resolve(dir, `${String(fid)}.hjs`);
    if (!p.startsWith(path.resolve(dir) + path.sep)) return null;
    return { dir, hjs: path.join(dir, `${String(fid)}.hjs`), hlog: path.join(dir, `${String(fid)}.hlog`) };
  }

  // framed updates — [u32 len BE][u32 tsSec BE][update]
  function readFrames(lpath) {
    const buf = fs.readFileSync(lpath);
    const frames = [];
    let i = 0;
    while (i + 8 <= buf.length) {
      const len = buf.readUInt32BE(i);
      if (len === 0 || i + 8 + len > buf.length) break; // torn tail (crash mid-append): dropped
      frames.push({ u: new Uint8Array(buf.subarray(i + 8, i + 8 + len)), ts: buf.readUInt32BE(i + 4) });
      i += 8 + len;
    }
    return frames;
  }

  function frameBytes(frames) {
    const parts = [];
    for (const { u, ts } of frames) {
      const h = Buffer.alloc(8);
      h.writeUInt32BE(u.length, 0);
      h.writeUInt32BE(ts, 4);
      parts.push(h, u);
    }
    return Buffer.concat(parts);
  }

  /** Durable gc:false seal: tmp + fsync + rename (same pattern as yjs snapshots). */
  function writeHjs(doc, hpath) {
    const state = Buffer.from(Ylib.encodeStateAsUpdate(doc));
    const tmp = `${hpath}.tmp.${process.pid}.${Date.now()}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, state);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, hpath);
  }

  // ---- mirror registry ------------------------------------------------------

  const mirrors = new Map(); // `pid/fid` -> gc:false Y.Doc
  const pending = new Map(); // `pid/fid` -> [{u, ts}] not yet appended
  const since = new Map(); // `pid/fid` -> epoch ms when the frames waiting to be written began
  const grew = new Map(); // `pid/fid` -> epoch ms when they last grew (not `last`: the idle sweep has one of its own)
  const sealing = new Set(); // `pid/fid` whose seal is being written off the event loop
  const madeDirs = new Set(); // project ids whose history directory exists
  const touched = new Map(); // `pid/fid` -> epoch ms of the mirror's last edit or load
  const lastEdit = new Map(); // pid -> epoch ms of the last recorded edit (idle + burst hooks)
  const lastCaptured = new Map(); // pid -> epoch ms of the last capture (burst stretch clock)

  // ---- open logs --------------------------------------------------------------
  // An append used to open the log, look it up, write, flush and close it: five or six system
  // calls and — with the flush — the wait for the disk, on the event loop, once per document
  // per pause in its typing. Thousands a second with a few thousand people typing, and on a
  // cloud machine's volume seconds of waiting per second of typing. A log is now kept open
  // while its document is in use, and an append is one write.
  const openLogs = new Map(); // `pid/fid` -> { fd, bytes, used }
  let logClock = 0; // which open log was used last, for the eviction of the least recently used
  let openLogCap = null;

  /** How many logs may stay open: an eighth of the descriptors this process may have. */
  function openLogLimit() {
    if (openLogCap !== null) return openLogCap;
    let soft = 0;
    try {
      const reported = execFileSync('/bin/sh', ['-c', 'ulimit -n'], { encoding: 'utf8', timeout: 2000 }).trim();
      if (/^\d+$/.test(reported)) soft = +reported;
    } catch {
      /* not known: the default below */
    }
    openLogCap = soft > 0 ? Math.max(64, Math.min(8192, Math.floor(soft / 8))) : 1024;
    return openLogCap;
  }

  function closeLog(key) {
    const held = openLogs.get(key);
    if (!held) return;
    openLogs.delete(key);
    try {
      fs.closeSync(held.fd);
    } catch {
      /* already closed */
    }
  }

  /**
   * Appends `data` to a document's log and returns the log's size afterwards — or null when
   * that log is not one of those kept open, its size being the caller's to read. Throws when
   * the write fails; the caller says so.
   */
  function appendLog(key, paths, data) {
    let held = openLogs.get(key);
    if (!held) {
      if (!madeDirs.has(paths.dir)) {
        fs.mkdirSync(paths.dir, { recursive: true });
        madeDirs.add(paths.dir);
      }
      const fd = fs.openSync(paths.hlog, 'a');
      const limit = openLogLimit();
      if (openLogs.size >= limit) {
        let oldest = null;
        for (const [k, v] of openLogs) if (!oldest || v.used < oldest[1].used) oldest = [k, v];
        if (oldest) closeLog(oldest[0]);
      }
      if (openLogs.size < limit) {
        held = { fd, bytes: fs.fstatSync(fd).size, used: 0 };
        openLogs.set(key, held);
      } else {
        try {
          writeAll(fd, data);
        } finally {
          fs.closeSync(fd);
        }
        return null;
      }
    }
    writeAll(held.fd, data);
    held.bytes += data.length;
    held.used = ++logClock;
    return held.bytes;
  }

  /** The whole buffer, should the system take it in pieces. */
  function writeAll(fd, data) {
    let off = 0;
    while (off < data.length) off += fs.writeSync(fd, data, off);
    if (HIST_FSYNC_EACH) fs.fsyncSync(fd);
  }

  /**
   * Lets go of the mirrors idle for HISTORY_IDLE_MS. Whatever a released mirror still holds
   * goes to its log first; the next capture or view of that document reads it all back from
   * disk. Returns how many were released.
   */
  function sweepIdleMirrors(now = Date.now()) {
    let released = 0;
    for (const key of [...mirrors.keys()]) {
      const last = touched.get(key);
      if (last === undefined || now - last < HISTORY_IDLE_MS || sealing.has(key)) continue;
      const at = key.indexOf('/');
      flushMirror(key.slice(0, at), key.slice(at + 1));
      for (const m of [pending, since, grew, touched, mirrors]) m.delete(key);
      closeLog(key);
      released++;
    }
    return released;
  }

  /** What a document has, and lacks: its state vector, and its deletions read off its store. */
  const stateOf = (doc) => ({ vector: Buffer.from(Ylib.encodeStateVector(doc)).toString('hex'), deletions: Ylib.createDeleteSetFromStructStore(doc.store) });
  const sameState = (a, b) => a.vector === b.vector && Ylib.equalDeleteSets(a.deletions, b.deletions);

  /**
   * The end of the snapshot files. An older deployment wrote each document whole, as
   * `<pid>__<fid>.yjs`, after every pause; a document's log is its one persisted form now.
   * Every snapshot under DATA is taken into its document's history — a history is created from
   * it where there is none — and, once that history reads as the snapshot, the snapshot is
   * removed. Run once at start; idempotent. A snapshot that cannot be read, or whose history
   * does not come out as it, is kept and said in the log: the next start tries again. Returns
   * how many were taken in. Works on disk alone: nothing is loaded into memory for it.
   *
   * Snapshot and history are of one document, so one covers the other: where the history
   * already holds the snapshot's updates nothing is written; where it fell behind, the snapshot
   * completes it. They can also have parted — the same text as different items, in a document a
   * conversion had rewritten before its history was kept (two such were found on real data):
   * merged, the document would read twice over. Then the snapshot is the history's new content,
   * what was last shown as the document, and the old gives way to it — deleted, not dropped, so
   * that versions pinned on it still read as they were.
   */
  function adoptSnapshots() {
    let taken = 0;
    let names: string[] = [];
    try {
      names = fs.readdirSync(DATA);
    } catch {
      return 0;
    }
    for (const name of names) {
      const match = /^([A-Za-z0-9_-]+)__([A-Za-z0-9_-]+)\.yjs$/.exec(name);
      if (!match) continue;
      const [, pid, fid] = match;
      const key = `${pid}/${fid}`;
      const file = path.join(DATA, name);
      const paths = mirrorPaths(pid, fid);
      if (!paths) continue;
      try {
        const snapshot = new Ylib.Doc();
        Ylib.applyUpdate(snapshot, new Uint8Array(fs.readFileSync(file)));
        const state = Ylib.encodeStateAsUpdate(snapshot);
        const snapshotText = snapshot.getText('text').toString();
        let mirror = new Ylib.Doc({ gc: false });
        let changed = true;
        fs.mkdirSync(paths.dir, { recursive: true });
        if (replayInto(pid, fid, mirror)) {
          const before = stateOf(mirror);
          Ylib.applyUpdate(mirror, state);
          changed = !sameState(before, stateOf(mirror));
          if (changed && mirror.getText('text').toString() !== snapshotText) {
            // parted: once more from the disk, the old content deleted and the snapshot's put in its place
            const again = new Ylib.Doc({ gc: false });
            replayInto(pid, fid, again);
            Ylib.transact(again, () => {
              const text = again.getText('text');
              text.delete(0, text.length);
              Ylib.applyUpdate(again, state);
            });
            mirror = again;
          }
        } else {
          Ylib.applyUpdate(mirror, state);
        }
        if (mirror.getText('text').toString() !== snapshotText) {
          log(`  history: snapshot ${name} does not read as its history; kept`);
          continue;
        }
        if (changed) compactMirror(key, paths, mirror); // the seal durable first, then the log started over
        fs.rmSync(file);
        taken++;
      } catch (e) {
        log(`  history: snapshot ${name} was not taken into its history: ${e.message}`);
      }
    }
    return taken;
  }

  /**
   * A document's history as it is on disk — the seal, and every whole frame of the log after
   * it — applied to `doc`. Returns whether there was anything: a document with no history yet
   * is not an error, only not there yet. A frame that cannot be read is skipped, a torn tail
   * dropped. Takes no transaction of its own: the caller's is used.
   */
  function replayFrom(paths, doc) {
    let seeded = false;
    if (fs.existsSync(paths.hjs)) {
      try {
        Ylib.applyUpdate(doc, new Uint8Array(fs.readFileSync(paths.hjs)));
        seeded = true;
      } catch (e) {
        log(`  history: unreadable hjs ${paths.hjs}: ${e.message}`);
      }
    }
    if (fs.existsSync(paths.hlog)) {
      for (const { u } of readFrames(paths.hlog)) {
        try {
          Ylib.applyUpdate(doc, u);
          seeded = true;
        } catch {
          /* skip corrupt frame */
        }
      }
    }
    return seeded;
  }

  /**
   * The document as it was last written: every update of it, from the seal and the log, applied
   * to `doc` — in one transaction, so that a log of a few thousand frames replays in a fraction
   * of the time it takes to give each frame a transaction of its own. Returns false when the
   * document has no history yet; nothing is applied to `doc` then. Throws when the history is
   * there and cannot be read: a document is not opened on less than all of it.
   *
   * This is the document's one persisted form: nothing else is written when it is typed in. A
   * snapshot file (.yjs) is what an older deployment wrote; it is merged into the document
   * where that is loaded (realtime.ts), so that nothing it holds is lost.
   */
  function replayInto(pid, fid, doc) {
    const paths = mirrorPaths(pid, fid);
    if (!paths || (!fs.existsSync(paths.hjs) && !fs.existsSync(paths.hlog))) return false;
    let seeded = false;
    Ylib.transact(doc, () => {
      seeded = replayFrom(paths, doc);
    });
    return seeded;
  }

  /**
   * A document as it was last written, as a fresh document: every update of it, from the seal
   * and the log — its one persisted form on disk. Null when it has no history yet, and so was
   * never typed in: the text it was created with is then the caller's to try.
   */
  function loadPersisted(pid, fid) {
    const doc = new Ylib.Doc();
    return replayInto(pid, fid, doc) ? doc : null;
  }

  /** The text of a document as it was last written, for one not in memory (loadPersisted). */
  function persistedText(pid, fid) {
    return loadPersisted(pid, fid)?.getText('text').toString() ?? null;
  }


  /**
   * The mirror's whole state sealed to disk, in place, and its log started over — for the start
   * of the server, where a snapshot is removed only once its history is sealed. While serving,
   * a seal is written off the event loop (sealLater).
   */
  function compactMirror(key, paths, doc) {
    writeHjs(doc, paths.hjs);
    const held = openLogs.get(key);
    if (held) {
      fs.ftruncateSync(held.fd, 0); // kept open: the next append goes on in the emptied file
      held.bytes = 0;
    } else {
      try {
        fs.rmSync(paths.hlog, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * The mirror for pid/fid, creating it if needed. With a history on disk it is read from
   * there. Without one — a document's first edit ever — it begins as the live document stands,
   * which becomes the first frame of its log. Empty stays empty: a brand-new file's history
   * begins empty, which is correct.
   *
   * Returns null when the paths would escape DATA (bad ids) or IO fails hard.
   */
  function ensureMirror(pid, fid, liveDoc = null) {
    const key = `${pid}/${fid}`;
    const existing = mirrors.get(key);
    if (existing) return existing;
    const paths = mirrorPaths(pid, fid);
    if (!paths) return null;
    const doc = new Ylib.Doc({ gc: false });
    try {
      if (!replayInto(pid, fid, doc)) {
        // A document's first edit ever. The mirror begins as the document stands, and that is
        // the first frame of its log, written as every frame is — with no wait for the disk. A
        // document never typed in has no files at all.
        if (liveDoc) {
          const seed = Ylib.encodeStateAsUpdate(liveDoc);
          Ylib.applyUpdate(doc, seed);
          pending.set(key, [{ u: Buffer.from(seed), ts: Math.floor(Date.now() / 1000) }]);
        }
      }
    } catch (e) {
      log(`  history: mirror init failed ${pid}/${fid}: ${e.message}`);
      return null;
    }
    mirrors.set(key, doc);
    touched.set(key, Date.now());
    return doc;
  }

  /** The persisted mirror for reading history — NEVER seeds from live state. */
  function mirrorForRead(pid, fid) {
    const key = `${pid}/${fid}`;
    if (mirrors.has(key)) return mirrors.get(key);
    const paths = mirrorPaths(pid, fid);
    if (!paths || (!fs.existsSync(paths.hjs) && !fs.existsSync(paths.hlog))) return null;
    return ensureMirror(pid, fid, null);
  }

  /**
   * Seals the mirror where the disk is worked on, not where requests are served: the state is
   * written, flushed and renamed into place on the pool, and only then is the log started
   * over — so a reader at any moment finds the old seal with the old log, or the new seal with
   * either, never less. Nothing is appended to that log meanwhile (flushMirror holds it back);
   * what gathers is written right after. Should the seal fail, the burst comes back to be
   * written to the log as it would have been.
   */
  function sealLater(pid, fid, key, paths, doc, buf) {
    const state = Buffer.from(Ylib.encodeStateAsUpdate(doc));
    const tmp = `${paths.hjs}.tmp.${process.pid}.${Date.now()}`;
    fs.promises
      .open(tmp, 'w')
      .then((handle) => handle.writeFile(state).then(() => handle.sync()).finally(() => handle.close()))
      .then(() => fs.promises.rename(tmp, paths.hjs))
      .then(() => fs.promises.rm(paths.hlog, { force: true }))
      .catch((e) => {
        log(`  history: seal failed ${pid}/${fid}: ${e.message}`);
        pending.set(key, [...buf, ...(pending.get(key) ?? [])]);
      })
      .finally(() => {
        sealing.delete(key);
        flushMirror(pid, fid);
      });
  }

  function flushMirror(pid, fid) {
    const key = `${pid}/${fid}`;
    if (sealing.has(key)) return; // a seal is being written: what gathers now is written after it
    const buf = pending.get(key);
    if (!buf?.length) return;
    const paths = mirrorPaths(pid, fid);
    const doc = mirrors.get(key);
    if (!paths || !doc) return;
    try {
      const frames = frameBytes(buf);
      const held = openLogs.get(key);
      const logBytes = held ? held.bytes : fs.existsSync(paths.hlog) ? fs.statSync(paths.hlog).size : 0;
      if (logBytes + frames.length > HIST_COMPACT_BYTES) {
        // The seal takes everything the mirror has, this burst included, and the log starts
        // over: nothing of this burst is owed any more. The log's handle goes with the log.
        for (const m of [pending, since, grew]) m.delete(key);
        closeLog(key);
        sealing.add(key);
        sealLater(pid, fid, key, paths, doc, buf);
        return;
      }
      appendLog(key, paths, frames);
      // written: nothing of this burst is owed any more. (A failed write keeps its frames for
      // the next flush, which the next edit, the idle sweep or a shutdown brings.)
      for (const m of [pending, since, grew]) m.delete(key);
    } catch (e) {
      log(`  history: flush failed ${pid}/${fid}: ${e.message}`);
    }
  }

  // The logs are written by a sweep, not by a timer per document. A timer set and cleared on
  // every keystroke was a fair part of the history tap's work, and a live Timeout per document;
  // a sweep over the documents with frames waiting (the only ones in `pending`) is a few
  // microseconds each. It runs several times as often as the shortest wait, so that a document
  // is written well within HIST_FLUSH_MS + HIST_SWEEP_MS of its last keystroke.
  const HIST_SWEEP_MS = 50;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const key of pending.keys()) {
      const buf = pending.get(key);
      if (!buf?.length) continue;
      const grewAt = grew.get(key) ?? now;
      if (buf.length >= HIST_FLUSH_FRAMES || now - (since.get(key) ?? now) >= HIST_MAX_WAIT_MS || now - grewAt >= HIST_FLUSH_MS) {
        const at = key.indexOf('/');
        flushMirror(key.slice(0, at), key.slice(at + 1));
      }
    }
  }, HIST_SWEEP_MS);
  sweep.unref?.();

  /**
   * The tap: record one live-doc update for the mirror. Called from ydocFor's update handler
   * with the same bytes the live doc applied. Seeding from the live doc makes re-applying
   * `update` a no-op — updates are idempotent, so ordering never matters.
   *
   * Applied at once. Deferring the apply to the flush was tried twice — unbounded, and then at
   * most sixty-four frames to a transaction, which an isolated benchmark put at a fourth of the
   * cost — and both times the whole server measured no better, or a little worse: a burst is
   * written every two seconds at most, twenty frames or so, so there is seldom anything to
   * batch. The whole of history, flushes included, is about 3 µs of the 27 a keystroke costs.
   */
  function recordUpdate(pid, fid, update, liveDoc = null) {
    try {
      const doc = ensureMirror(pid, fid, liveDoc);
      if (!doc) return;
      Ylib.applyUpdate(doc, update);
      const now = Date.now();
      const key = `${pid}/${fid}`;
      const buf = pending.get(key) ?? [];
      buf.push({ u: Buffer.from(update), ts: Math.floor(now / 1000) });
      pending.set(key, buf);
      if (!since.has(key)) since.set(key, now); // when the burst waiting began
      grew.set(key, now); // when they last grew: the sweep writes them once they have been quiet for HIST_FLUSH_MS
      touched.set(key, now);
      lastEdit.set(pid, now);
    } catch (e) {
      log(`  history: record failed ${pid}/${fid}: ${e.message}`);
    }
  }

  /**
   * Resolves once no seal is being written. A shutdown waits for this: a seal in flight holds a
   * burst that is on disk only once the seal is in place. Resolves with how many are still in
   * flight should the limit pass first.
   */
  function whenQuiet(limitMs = 5000) {
    if (sealing.size === 0) return Promise.resolve(0);
    return new Promise((resolve) => {
      const began = Date.now();
      const poll = () => (sealing.size === 0 || Date.now() - began > limitMs ? resolve(sealing.size) : setTimeout(poll, 10));
      poll();
    });
  }

  // ---- capture --------------------------------------------------------------

  /**
   * Pin a binary file's bytes (uploads: png, dat, …) into the history dir,
   * content-addressed by sha256 — data/history/<pid>/blobs/<sha>. The yjs
   * mirrors never hold binary content, so a version's copy of an upload must
   * be pinned as a real file. Deduped by hash: unchanged blobs cost one
   * read + hash + stat per capture. Returns {sha, size} or null (no bytes /
   * IO failure — the version then lists the file without a pinned copy).
   */
  function pinBlob(pid, fid) {
    try {
      const dir = historyDir(pid);
      if (!dir) return null;
      const bp = path.join(DATA, 'blobs', String(pid), String(fid));
      const root = path.resolve(DATA);
      if (!path.resolve(bp).startsWith(root + path.sep) || !fs.existsSync(bp)) return null;
      const buf = fs.readFileSync(bp);
      const sha = createHash('sha256').update(buf).digest('hex');
      const bdir = path.join(dir, 'blobs');
      fs.mkdirSync(bdir, { recursive: true });
      const dest = path.join(bdir, sha);
      if (!fs.existsSync(dest)) {
        const tmp = `${dest}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, dest);
      }
      return { sha, size: buf.length };
    } catch (e) {
      log(`  history: blob pin failed ${pid}/${fid}: ${e.message}`);
      return null;
    }
  }

  /**
   * Capture one version of `pid`. Auto captures are skipped when the
   * project's snapshots + manifest + comments are identical to the latest
   * row (so idle/close hooks are free when nothing happened); labeled
   * captures always record. Returns the inserted row, or null when skipped /
   * project unknown / no database.
   *
   * A version pins per-file Yjs SNAPSHOTS (state vector + delete set, encoded
   * ~sub-KB) — not a content copy. Y.snapshot(doc) takes no time argument,
   * and createDocFromSnapshot applies the snapshot's delete set verbatim, so
   * the snapshot must be taken from the mirror AS OF the capture.
   */
  function captureVersion(adb, pid, { label = null, authorId = null, auto = true, created = null } = {}) {
    if (!adb) return null;
    const proj = projectById?.(pid);
    if (!proj) return null;
    const snapshots = {};
    const files = [];
    for (const f of proj.files ?? []) {
      // binary uploads (isMultiplayable false — png, dat, …) never flow
      // through the yjs mirrors: their bytes live in data/blobs and are
      // pinned here, content-addressed, so a version carries its own copy
      if (f.isMultiplayable === false) {
        const pinned = pinBlob(pid, f.id);
        if (pinned) {
          snapshots[f.id] = `blob:${pinned.sha}`;
          files.push({
            fid: f.id,
            name: f.name ?? '',
            present: true,
            binary: true,
            sha: pinned.sha,
            size: pinned.size,
          });
        } else {
          // bytes unavailable right now: still list the file, but the
          // version has no pinned copy (the client flags it and falls back
          // to live)
          snapshots[f.id] = 'blob:none';
          files.push({ fid: f.id, name: f.name ?? '', present: true, binary: true, sha: null, size: f.size ?? null });
        }
        continue;
      }
      const key = `${pid}/${f.id}`;
      const live = ydocs?.get(key) ?? null;
      const doc = ensureMirror(pid, f.id, live);
      if (!doc) continue;
      flushMirror(pid, f.id); // the disk must cover every snapshot we are about to pin
      snapshots[f.id] = b64(Ylib.encodeSnapshot(Ylib.snapshot(doc)));
      files.push({ fid: f.id, name: f.name ?? '', present: true });
    }
    // comment threads are pinned alongside the text: they live in project
    // state, not in the per-file ydocs, so a plain deep copy is the exact
    // state as of this capture
    const comments = JSON.parse(JSON.stringify(proj.comments ?? []));
    const signature = JSON.stringify({ snapshots, files, comments });
    if (auto) {
      const latest = adb
        .prepare(
          'SELECT snapshots, files, comments FROM versions WHERE project_id = ? ORDER BY created DESC, rowid DESC LIMIT 1',
        )
        .get(pid);
      if (
        latest &&
        JSON.stringify({
          snapshots: JSON.parse(latest.snapshots),
          files: JSON.parse(latest.files),
          comments: JSON.parse(latest.comments ?? '[]'),
        }) === signature
      )
        return null;
    }
    // who-edited-what: fold each file's pending contributor counters (kept
    // live by the WS layer) into this version, then start a fresh window.
    // Runs AFTER the auto-skip check — a no-change cut must not consume
    // pending stats that belong to the NEXT real capture.
    const contribMap = new Map();
    for (const f of proj.files ?? []) {
      if (f.isMultiplayable === false) continue;
      const contrib = ydocs?.get(`${pid}/${f.id}`)?._contrib;
      if (!contrib?.size) continue;
      for (const [author, st] of contrib) {
        const acc = contribMap.get(author) ?? { edits: 0, net: 0 };
        acc.edits += st.edits;
        acc.net += st.net;
        contribMap.set(author, acc);
      }
      contrib.clear();
    }
    const row = {
      id: genId(12),
      project_id: pid,
      label,
      author_id: authorId,
      auto: auto ? 1 : 0,
      created: created ?? Date.now(),
      snapshots: JSON.stringify(snapshots),
      files: JSON.stringify(files),
      comments: JSON.stringify(comments),
      contributors: contribMap.size ? JSON.stringify(Object.fromEntries(contribMap)) : null,
    };
    adb
      .prepare(
        'INSERT INTO versions (id, project_id, label, author_id, auto, created, snapshots, files, comments, contributors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        row.id,
        row.project_id,
        row.label,
        row.author_id,
        row.auto,
        row.created,
        row.snapshots,
        row.files,
        row.comments,
        row.contributors,
      );
    // any capture (auto, label, restore, initial) consumes the pending burst:
    // the burst autosave's stretch clock restarts here and the quiet timer
    // disarms until the next edit re-arms it
    lastCaptured.set(pid, Date.now());
    lastEdit.delete(pid);
    log(
      `  history: captured version ${row.id}${label ? ` "${label}"` : ' (auto)'} of ${pid} (${files.length} file(s), ${comments.length} comment thread(s))`,
    );
    return row;
  }

  /**
   * Every project starts with one labeled "Project created" version.
   * Idempotent by design: it captures ONLY when the project has zero
   * versions, so wiring it into every creation path (and the history list's
   * lazy backfill for projects that predate it) is free and can never
   * duplicate. `created` (epoch ms) backdates the row to the project's
   * truthful creation moment; the CONTENT captured is whatever the mirrors
   * hold now (for legacy projects the current state — there is nothing
   * older to restore to). Returns the row, or null when the project already
   * has versions (or is unknown).
   */
  function ensureInitialVersion(adb, pid, authorId = null, created = null) {
    try {
      if (!adb) return null;
      const has = adb.prepare('SELECT 1 FROM versions WHERE project_id = ? LIMIT 1').get(pid);
      if (has) return null;
      return captureVersion(adb, pid, { label: 'Project created', authorId, auto: false, created });
    } catch (e) {
      log(`  history: initial version failed for ${pid}: ${e.message}`);
      return null;
    }
  }

  /** Version rows for the list endpoint (vectors stripped — rows only, with precomputed modified files). */
  function listVersions(adb, pid, limit = 200) {
    if (!adb) return [];
    const rows = adb
      .prepare(
        'SELECT id, label, author_id, auto, created, snapshots, files, comments, contributors FROM versions WHERE project_id = ? ORDER BY created DESC, rowid DESC LIMIT ?',
      )
      .all(pid, limit + 1);

    const parsed = rows.map((r) => {
      let files = [];
      let snapshots = {};
      try {
        files = JSON.parse(r.files);
      } catch {
        /* ignore */
      }
      try {
        snapshots = JSON.parse(r.snapshots);
      } catch {
        /* ignore */
      }
      return { r, files, snapshots };
    });

    const count = Math.min(rows.length, limit);
    const out = [];
    for (let i = 0; i < count; i++) {
      const cur = parsed[i];
      const prev = parsed[i + 1];
      let modified = [];
      if (!prev) {
        modified = cur.files.map((f) => f.name || (f.fid ? f.fid.slice(0, 8) : ''));
      } else {
        const prevFids = new Set(prev.files.map((f) => f.fid));
        const prevNames = new Map(prev.files.map((f) => [f.fid, f.name]));
        const curFids = new Set(cur.files.map((f) => f.fid));
        for (const f of cur.files) {
          const isNew = !prevFids.has(f.fid);
          const snapDiff = cur.snapshots[f.fid] !== prev.snapshots[f.fid];
          const renamed = prevNames.has(f.fid) && prevNames.get(f.fid) !== f.name;
          if (isNew || snapDiff || renamed) {
            modified.push(f.name || (f.fid ? f.fid.slice(0, 8) : ''));
          }
        }
        for (const f of prev.files) {
          if (!curFids.has(f.fid)) {
            modified.push(f.name || (f.fid ? f.fid.slice(0, 8) : ''));
          }
        }
      }
      out.push({
        id: cur.r.id,
        label: cur.r.label,
        authorId: cur.r.author_id,
        auto: !!cur.r.auto,
        created: cur.r.created,
        files: cur.files,
        comments: JSON.parse(cur.r.comments ?? '[]').length,
        contributors: cur.r.contributors ? JSON.parse(cur.r.contributors) : null,
        modified,
      });
    }
    return out;
  }

  function getVersionRow(adb, pid, vid) {
    if (!adb) return null;
    return adb.prepare('SELECT * FROM versions WHERE id = ? AND project_id = ?').get(vid, pid) ?? null;
  }

  // ---- materialization cache ---------------------------------------------------

  // MaterializeVersion replays every file's mirror forward
  // (createDocFromSnapshot + toString) — pure synchronous CPU on the event
  // loop — and the panel re-requests the same versions constantly (prefetch +
  // every revisit). Captured rows are IMMUTABLE and a pinned snapshot
  // reconstructs the same text no matter how far the mirror has advanced
  // since, so the cache key is just pid/vid and nothing invalidates
  // mid-session. Degraded bodies are NEVER cached: their text fell back to
  // the LIVE state (or failed), which is time-dependent — a lost mirror
  // repaired later must not stay lost in the cache. Budgeted by materialized
  // BYTES (not rows) with insertion-order LRU eviction; dropProjectHistory
  // drops the project's entries.
  const matCache = new Map(); // `${pid}/${vid}` -> { body, bytes }
  const MAT_CACHE_BYTES = 32 * 1024 * 1024;
  const matBytes = (body) =>
    (body.files ?? []).reduce((n, f) => n + (f.text?.length ?? 0) + (f.sha?.length ?? 0) + 64, 0);
  function cachedMaterialized(pid, vid) {
    const key = `${pid}/${vid}`;
    const hit = matCache.get(key);
    if (!hit) return null;
    matCache.delete(key); // re-insert below = move-to-back (LRU refresh)
    matCache.set(key, hit);
    return hit.body;
  }
  function cacheMaterialized(pid, vid, body) {
    if ((body.files ?? []).some((f) => f.degraded)) return body; // time-dependent — never cache
    const key = `${pid}/${vid}`;
    matCache.delete(key);
    matCache.set(key, { body, bytes: matBytes(body) });
    let total = 0;
    for (const v of matCache.values()) total += v.bytes;
    for (const [k, v] of matCache) {
      if (total <= MAT_CACHE_BYTES) break;
      matCache.delete(k);
      total -= v.bytes;
    }
    return body;
  }

  /**
   * Materialize a version: per manifest file, replay the mirror forward from
   * the pinned state vector into a throwaway doc and extract the text. A
   * file whose mirror is gone (or was never seeded) degrades to the LIVE
   * state and is flagged, rather than failing the whole version view.
   * Cached LRU by bytes for immutable (non-degraded) bodies — the panel's
   * prefetch and revisits would otherwise replay the same mirrors over and
   * over.
   */
  function materializeVersion(adb, pid, vid) {
    const cached = cachedMaterialized(pid, vid);
    if (cached) return cached;
    const row = getVersionRow(adb, pid, vid);
    if (!row) return null;
    const snapshots = JSON.parse(row.snapshots);
    const files = [];
    for (const m of JSON.parse(row.files)) {
      const out: Record<string, any> = { fid: m.fid, name: m.name ?? '', degraded: false, truncated: false };
      // binary entries: rows pin a content-addressed copy (snapshots[fid] =
      // "blob:<sha>"); rows without one are detected from the live manifest
      // and degrade to the live file like unavailable text
      if (m.binary || (typeof snapshots[m.fid] === 'string' && snapshots[m.fid].startsWith('blob:'))) {
        out.binary = true;
        out.sha =
          typeof snapshots[m.fid] === 'string' && snapshots[m.fid].startsWith('blob:')
            ? snapshots[m.fid].slice(5)
            : (m.sha ?? null);
        out.size = m.size ?? null;
        if (!out.sha || out.sha === 'none') {
          out.sha = null;
          out.degraded = true;
        }
        files.push(out);
        continue;
      }
      const liveFile = (projectById?.(pid)?.files ?? []).find((x) => x.id === m.fid);
      if (liveFile && liveFile.isMultiplayable === false) {
        // row for an upload without a pinned copy: degrade to live
        out.binary = true;
        out.sha = null;
        out.degraded = true;
        files.push(out);
        continue;
      }
      const mirror = snapshots[m.fid] ? mirrorForRead(pid, m.fid) : null;
      if (mirror) {
        try {
          // exact state as of the capture: the snapshot (sv + delete set as
          // it was then) replayed from the gc:false mirror into a throwaway
          // doc
          const d = Ylib.createDocFromSnapshot(mirror, Ylib.decodeSnapshot(unb64(snapshots[m.fid])));
          out.text = d.getText('text').toString();
          if (out.text.length > MAX_MATERIALIZED_TEXT) {
            out.text = out.text.slice(0, MAX_MATERIALIZED_TEXT);
            out.truncated = true;
          }
        } catch (e) {
          out.degraded = true;
          out.text = '';
          log(`  history: materialize failed ${pid}/${m.fid} @ ${vid}: ${e.message}`);
        }
      } else {
        out.degraded = true;
        const live = ydocs?.get(`${pid}/${m.fid}`);
        out.text = live ? live.getText('text').toString() : '';
      }
      files.push(out);
    }
    return cacheMaterialized(pid, vid, {
      id: row.id,
      label: row.label,
      authorId: row.author_id,
      auto: !!row.auto,
      created: row.created,
      files,
      comments: JSON.parse(row.comments ?? '[]'),
    });
  }

  /**
   * Apply a materialized text to a LIVE doc as a replacement transaction, so
   * the edit flows through the normal pipeline (persistence, mirror tap,
   * peers). Returns the update diff for relaying to connected WS clients.
   *
   * The replacement is MINIMAL: the common prefix/suffix are left untouched
   * and only the differing middle is deleted + re-inserted, in one
   * transaction. Comment ranges are anchored with Yjs RELATIVE positions, so
   * a wholesale delete(0, len) + insert(0, text) would destroy every Yjs
   * item in the doc and leave every anchor unresolvable (painted at
   * position 0). Keeping unchanged regions byte-identical keeps their Yjs
   * items (and thus their anchors) alive.
   */
  function applyRestoredText(doc, text) {
    const t = doc.getText('text');
    const cur = t.toString();
    let p = 0;
    const min = Math.min(cur.length, text.length);
    while (p < min && cur[p] === text[p]) p++;
    let s = 0;
    while (s < min - p && cur[cur.length - 1 - s] === text[text.length - 1 - s]) s++;
    // the relayed diff needs a REAL state vector taken BEFORE the edit. An
    // encodeStateAsUpdate(doc) binary is an UPDATE, not a state vector —
    // feeding it back as one makes yjs misparse it into garbage clocks and
    // emit a corrupt diff that garbles every connected client's doc.
    const sv = Ylib.encodeStateVector(doc);
    doc.transact(() => {
      if (cur.length - p - s > 0) t.delete(p, cur.length - p - s);
      if (text.length - p - s > 0) t.insert(p, text.slice(p, text.length - s));
    });
    return Ylib.encodeStateAsUpdate(doc, sv);
  }

  /** Idle hook: capture projects quiet for >= idleMs (no-op skip makes it free). */
  function sweepIdleCaptures(adb, idleMs = IDLE_CAPTURE_MS, now = Date.now()) {
    let captured = 0;
    for (const [pid, at] of [...lastEdit]) {
      if (now - at < idleMs) continue;
      lastEdit.delete(pid); // the next edit re-arms it
      try {
        if (captureVersion(adb, pid, { auto: true })) captured++;
      } catch (e) {
        log(`  history: idle capture failed ${pid}: ${e.message}`);
      }
    }
    return captured;
  }

  /**
   * Overleaf-style burst autosave: run on a SHORT timer (engine.ts, 5 s).
   * A project is due when its last edit is >= quietMs old (the burst ended —
   * the cut lands in a pause, never mid-keystroke), or when a continuous
   * session has gone >= stretchMs without a capture and the typist takes
   * even a micro-pause (>= capQuietMs) — a bound so a marathon can't grow
   * unversioned. Every candidate still goes through captureVersion's no-op
   * skip (identical state costs one row read), and a consumed burst disarms
   * until the next edit, so the steady-state tick is a map iteration with no
   * DB work.
   */
  function sweepBurstCaptures(
    adb,
    { quietMs = BURST_QUIET_MS, stretchMs = BURST_STRETCH_MS, capQuietMs = BURST_CAP_QUIET_MS, now = Date.now() } = {},
  ) {
    let captured = 0;
    for (const [pid, at] of [...lastEdit]) {
      const quiet = now - at;
      // no capture yet -> no stretch debt: the FIRST burst always ends as a
      // quiet cut (the close hook still bounds a project that never pauses)
      const sinceCapture = lastCaptured.has(pid) ? now - lastCaptured.get(pid) : 0;
      const due = quiet >= quietMs || (sinceCapture >= stretchMs && quiet >= capQuietMs);
      if (!due) continue;
      lastEdit.delete(pid);
      try {
        if (captureVersion(adb, pid, { auto: true })) captured++;
      } catch (e) {
        log(`  history: burst capture failed ${pid}: ${e.message}`);
      }
    }
    return captured;
  }

  /**
   * Project-close hook (wired from realtime.ts): the last WS connection for
   * a project dropped. Attribute the auto capture to the owner, exactly like
   * the other un-attributed autosaves; the no-op skip makes this free when
   * the burst sweep already captured the final state.
   *
   * The capture does not run inside the close. Ten thousand sessions closing
   * together — a restart, a network blip — would run ten thousand captures back
   * to back on the event loop, each reading the project and its files. The
   * project is noted instead and captured a moment later, a few at a time. A
   * session that comes back at once (a refresh) is captured once, not twice.
   */
  const closing = new Set<string>();
  let closingTimer = null;
  // A second, so that a session that comes back at once (a refresh) is captured once, not twice; a test
  // asks for less, and waits less.
  const CLOSE_CAPTURE_DELAY_MS = deps.closeCaptureDelayMs ?? 1000;
  const CLOSE_CAPTURE_SLICE = 25;

  function captureClosed(adb, pid) {
    try {
      captureVersion(adb, pid, { auto: true, authorId: getProjectEffectiveOwner?.(pid) ?? null });
    } catch (e) {
      log(`  history: close capture failed ${pid}: ${e.message}`);
    }
  }

  /** One bounded stretch of the waiting captures; comes back while any are waiting. */
  function captureClosing() {
    closingTimer = null;
    const adb = getAuthDb?.();
    if (!adb) {
      closing.clear();
      return;
    }
    let taken = 0;
    for (const pid of closing) {
      closing.delete(pid);
      captureClosed(adb, pid);
      if (++taken >= CLOSE_CAPTURE_SLICE && closing.size) {
        closingTimer = setImmediate(captureClosing);
        closingTimer?.unref?.();
        break;
      }
    }
  }

  function onProjectClosed(pid) {
    if (!pid) return;
    closing.add(pid);
    if (closingTimer) return;
    closingTimer = setTimeout(captureClosing, CLOSE_CAPTURE_DELAY_MS);
    closingTimer?.unref?.();
  }

  /**
   * The closing captures still waiting, taken now — and every history frame still in memory,
   * written: a shutdown must not lose either.
   */
  function flushClosingCaptures() {
    if (closingTimer) {
      clearTimeout(closingTimer);
      closingTimer = null;
    }
    for (const key of [...pending.keys()]) {
      const at = key.indexOf('/');
      if (at > 0) flushMirror(key.slice(0, at), key.slice(at + 1));
    }
    const adb = getAuthDb?.();
    if (!adb) return;
    for (const pid of closing) {
      closing.delete(pid);
      captureClosed(adb, pid);
    }
  }

  /**
   * Project deletion takes its history with it: the gc:false mirrors hold
   * the full update stream (every past state's content), so letting them
   * survive deletion would keep deleted material on disk and in memory.
   * Drops the in-memory mirror state for `pid` and removes data/history/<pid>.
   */
  function dropProjectHistory(pid) {
    const prefix = `${pid}/`;
    for (const m of [mirrors, pending, since, grew, touched]) {
      for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
    }
    for (const k of [...openLogs.keys()]) if (k.startsWith(prefix)) closeLog(k);
    for (const k of [...matCache.keys()]) if (k.startsWith(prefix)) matCache.delete(k);
    lastEdit.delete(pid);
    lastCaptured.delete(pid);
    closing.delete(pid);
    clientCache.delete(pid); // the registry rows are purged with the project's db rows
    const dir = historyDir(pid);
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /** Delete the version rows of specific projects (purge plumbing). */
  function dropVersionsForProjects(adb, pids) {
    if (!adb) return;
    for (const pid of pids) {
      try {
        adb.prepare('DELETE FROM versions WHERE project_id = ?').run(pid);
      } catch {
        /* ignore */
      }
      try {
        adb.prepare('DELETE FROM doc_clients WHERE project_id = ?').run(pid);
      } catch {
        /* ignore */
      }
      clientCache.delete(pid);
    }
  }

  /** Test isolation only: forget mirrors, buffers and the burst maps. */
  function _resetHistory() {
    mirrors.clear();
    pending.clear();
    matCache.clear();
    for (const k of [...openLogs.keys()]) closeLog(k);
    since.clear();
    grew.clear();
    touched.clear();
    sealing.clear();
    lastEdit.clear();
    lastCaptured.clear();
    clientCache.clear();
  }

  openLogLimit(); // settled at start, not on the first keystroke

  return {
    historyDir,
    mirrorPaths,
    ensureMirror,
    replayInto,
    adoptSnapshots,
    loadPersisted,
    persistedText,
    recordUpdate,
    captureVersion,
    ensureInitialVersion,
    listVersions,
    getVersionRow,
    materializeVersion,
    applyRestoredText,
    sweepIdleCaptures,
    sweepBurstCaptures,
    onProjectClosed,
    flushClosingCaptures,
    sweepIdleMirrors,
    registerDocClients,
    clientAuthor,
    authorshipRanges,
    versionDoc,
    dropProjectHistory,
    dropVersionsForProjects,
    whenQuiet,
    _resetHistory,
    _mirrorsInMemory: () => mirrors.size,
    _sealing: () => sealing.size,
    _state: { mirrors, lastEdit, lastCaptured },
  };
}
