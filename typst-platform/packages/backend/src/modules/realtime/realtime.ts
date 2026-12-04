/**
 * Yjs document persistence and the editor/v3 collaborative WebSocket protocol.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { safeId } from '../../common/security.js';
import { publishYjsUpdate, onRemoteYjsUpdate } from '../../infra/cluster.js';
import type { Access, ProjectRef } from '../../editor/services/access.service.js';

export interface WsSocket {
  readonly readyState: number;
  getBufferedAmount(): number;
  send(data: string | Buffer | Uint8Array): number | undefined;
  close(code?: number, reason?: string): void;
  subscribe?(topic: string): void;
  unsubscribe?(topic: string): void;
  publish?(topic: string, data: string | Buffer | Uint8Array): number;
}

export interface EditorSession {
  peerId: string;
  userId: string | null;
  ws: WsSocket | null;
  projectToken: string | null;
  wsProject: string | null;
  presence: Buffer | Uint8Array | null;
  cursor: Buffer | Uint8Array | null;
  updates: number;
  updatesAt: number;
  onMessage: (buf: Buffer) => void;
  onDisconnect: () => void;
}

export const MAX_UNSENT_BYTES = Number(process.env.MAX_UNSENT_BYTES) || 8 * 1024 * 1024;
const MAX_TEXT_UPDATES_PER_SECOND = 200;

export function soleClientOf(update: Uint8Array): number | null {
  let i = 0;
  const read = (): number => {
    let n = 0;
    let m = 1;
    let b: number;
    do {
      b = update[i++];
      n += (b & 0x7f) * m;
      m *= 128;
    } while (b & 0x80);
    return n;
  };
  if (read() !== 1) return null;
  read();
  return read();
}

export interface RealtimeContext {
  CAPTURED_FILE_ID: string;
  PROJECT_ID: string;
  ROOT: string;
  access: {
    resolve: (token: string) => ProjectRef | null;
    accessOf: (ref: ProjectRef, user: any) => Access;
    mayRead: (ref: ProjectRef, user: any) => boolean;
  };
  authUserRow: (uid: string | null) => any;
  genId: (len?: number) => string;
  getEntityQuotas: (ownerId: string) => { maxConcurrentEditors: number; [key: string]: any };
  getProjectEffectiveOwner: (projectId: string) => string;
  log: (msg: string) => void;
  trace?: (msg: string) => void;
  readSeed: (pid: string, fid: string) => Buffer | null;
  findProject: (pid: string) => any;
  userFromReq: (req: Request) => string | null;
  ydocs: Map<string, Y.Doc>;
  history: any;
  onProjectClosed?: (pid: string) => void;
}

export class Dec {
  private d: Buffer | Uint8Array;
  private i = 0;

  constructor(buf: Buffer | Uint8Array) {
    this.d = buf;
  }

  get pos(): number {
    return this.i;
  }

  resume(pos: number): void {
    this.i = pos;
  }

  u8(): number {
    return this.d[this.i++];
  }

  varUint(): number {
    let n = 0;
    let m = 1;
    let b: number;
    do {
      b = this.d[this.i++];
      n += (b & 0x7f) * m;
      m *= 128;
    } while (b & 0x80);
    return n;
  }

  varString(): string {
    const len = this.varUint();
    const start = this.i;
    this.i += len;
    return Buffer.isBuffer(this.d)
      ? this.d.toString('utf8', start, start + len)
      : Buffer.from(this.d.buffer, this.d.byteOffset + start, len).toString('utf8');
  }

  varUint8Array(): Uint8Array {
    const len = this.varUint();
    const a = this.d.subarray(this.i, this.i + len);
    this.i += len;
    return a;
  }
}

export class Enc {
  private c: number[] = [];

  u8(b: number): this {
    this.c.push(b);
    return this;
  }

  varUint(n: number): this {
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      this.c.push(b);
    } while (n);
    return this;
  }

  varString(s: string): this {
    const b = Buffer.from(s, 'utf8');
    this.varUint(b.length);
    for (const x of b) this.c.push(x);
    return this;
  }

  varUint8Array(a: Uint8Array): this {
    this.varUint(a.length);
    for (const x of a) this.c.push(x);
    return this;
  }

  build(): Buffer {
    return Buffer.from(this.c);
  }
}

export const MSG = {
  Error: 0,
  Pong: 1,
  Subscribe: 2,
  Unsubscribe: 3,
  Refresh: 4,
  TextUpdate: 5,
  Presence: 6,
  Cursor: 7,
  Leave: 8,
} as const;

const KEEPALIVE_BUF = Buffer.from([MSG.Pong, 0]);

function buildPong(traceparent: string): Buffer {
  const len = Buffer.byteLength(traceparent, 'utf8');
  let vlen = 0;
  let n = len;
  do {
    vlen++;
    n >>>= 7;
  } while (n > 0);
  const out = Buffer.allocUnsafe(2 + vlen + len + 1);
  out[0] = MSG.Pong;
  out[1] = 1;
  let pos = 2;
  n = len;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out[pos++] = b;
  } while (n > 0);
  out.write(traceparent, pos, len, 'utf8');
  out[pos + len] = 0;
  return out;
}

export function createRealtimeProtocol(context: RealtimeContext) {
  const {
    CAPTURED_FILE_ID,
    PROJECT_ID,
    ROOT,
    access,
    authUserRow,
    genId,
    getEntityQuotas,
    getProjectEffectiveOwner,
    log,
    readSeed,
    findProject,
    userFromReq,
    ydocs,
    history,
    onProjectClosed = null,
  } = context;

  const maxSessions = Number(process.env.MAX_SESSIONS) || 50_000;
  const sessionsPerUser = Number(process.env.SESSIONS_PER_USER) || 32;
  const sessionsOfUser = new Map<string, number>();
  const trace: (msg: string) => void = context.trace ?? log;

  const wssAll = new Set<EditorSession>();
  const wssByProject = new Map<string, Set<EditorSession>>();

  const sendTo = (s: EditorSession, data: Buffer | Uint8Array): void => {
    const ws = s.ws;
    if (ws?.readyState !== 1) return;
    if (ws.getBufferedAmount() > MAX_UNSENT_BYTES) {
      log(`  WS closed: ${ws.getBufferedAmount()} bytes unsent, the connection has stalled`);
      ws.close(1008, 'Connection stalled');
      return;
    }
    ws.send(data);
  };

  function socketJoinsProject(s: EditorSession, pid: string) {
    if (s.wsProject === pid) return;
    socketLeavesProject(s);
    s.wsProject = pid;
    let set = wssByProject.get(pid);
    if (!set) {
      set = new Set();
      wssByProject.set(pid, set);
    }
    set.add(s);
    s.ws?.subscribe?.(pid);
  }

  function socketLeavesProject(s: EditorSession) {
    if (!s.wsProject) return;
    s.ws?.unsubscribe?.(s.wsProject);
    const set = wssByProject.get(s.wsProject);
    if (set) {
      set.delete(s);
      if (set.size === 0) wssByProject.delete(s.wsProject);
    }
    s.wsProject = null;
  }

  function broadcastRefresh(domain: number, action: number, ids: string[], projects: string[] = ids) {
    try {
      const e = new Enc().u8(MSG.Refresh).u8(0).u8(domain).u8(action).varUint(ids.length);
      for (const id of ids) e.varString(id);
      const buf = e.build();
      const targets = new Set<EditorSession>();
      for (const pid of projects) {
        const set = wssByProject.get(pid);
        if (set) for (const c of set) targets.add(c);
      }
      for (const c of targets) sendTo(c, buf);
    } catch {
      /* WS not initialized yet */
    }
  }

  function broadcastTextUpdateLocal(pid: string, fid: string, update: Uint8Array) {
    try {
      const e = new Enc().u8(MSG.TextUpdate).u8(0).varString(fid).varUint8Array(update);
      const buf = e.build();
      const set = wssByProject.get(pid);
      if (set) {
        for (const c of set) sendTo(c, buf);
      } else {
        for (const c of wssAll) {
          if (c.projectToken === pid) sendTo(c, buf);
        }
      }
    } catch {
      /* WS not initialized yet */
    }
  }

  function broadcastTextUpdate(pid: string, fid: string, update: Uint8Array) {
    broadcastTextUpdateLocal(pid, fid, update);
    publishYjsUpdate(pid, fid, update);
  }

  const unsubscribeRemoteYjs = onRemoteYjsUpdate((pid, fid, update) => {
    try {
      const doc = ydocFor(pid, fid);
      Y.applyUpdate(doc, update);
      broadcastTextUpdateLocal(pid, fid, update);
    } catch {
      /* ignore invalid remote Yjs frame */
    }
  });

  function ydocFor(pid: string, fid: string): Y.Doc {
    if (!safeId(pid) || !safeId(fid)) {
      throw new Error(`Invalid Yjs document identifier: ${pid}/${fid}`);
    }
    const key = `${pid}/${fid}`;
    if (!ydocs.has(key)) {
      let doc: Y.Doc | null = history.loadPersisted(pid, fid);
      if (!doc) {
        doc = new Y.Doc();
        const base = baseFor(pid, fid);
        if (base?.kind === 'yjs') Y.applyUpdate(doc, new Uint8Array(base.data));
        else if (base?.kind === 'text' && base.data) doc.getText('text').insert(0, base.data);
      }
      (doc as any)._contrib = new Map();
      (doc as any)._ytext = doc.getText('text');
      (doc as any)._registeredClients = new Set<number>();

      doc.on('update', (update: Uint8Array) => {
        try {
          history.recordUpdate(pid, fid, update, doc!);
        } catch {
          /* best effort */
        }
      });
      ydocs.set(key, doc);
    }
    return ydocs.get(key)!;
  }

  function baseFor(pid: string, fid: string): { kind: 'yjs' | 'text'; data: any } | null {
    const seed = readSeed(pid, fid);
    if (seed !== null) return { kind: 'text', data: seed.toString('utf8') };
    if (pid === PROJECT_ID && fid === CAPTURED_FILE_ID) {
      const snap = path.join(ROOT, 'api_yjs_snapshot.bin');
      if (fs.existsSync(snap)) return { kind: 'yjs', data: fs.readFileSync(snap) };
    }
    return null;
  }

  const framesLog =
    process.env.DEBUG_WS_FRAMES === '1'
      ? fs.createWriteStream(path.join(ROOT, 'editing_frames.log'), { flags: 'a' })
      : null;
  let connCount = 0;

  function release(s: EditorSession): void {
    wssAll.delete(s);
    if (s.userId) {
      const left = (sessionsOfUser.get(s.userId) ?? 1) - 1;
      if (left > 0) sessionsOfUser.set(s.userId, left);
      else sessionsOfUser.delete(s.userId);
    }
  }

  function accept(request: Request): Response | { data: EditorSession } {
    const raw = request.url;
    const scheme = raw.indexOf('://');
    const pathStart = scheme >= 0 ? raw.indexOf('/', scheme + 3) : 0;
    const query = pathStart >= 0 ? raw.indexOf('?', pathStart) : -1;
    const pathname = pathStart < 0 ? '' : query < 0 ? raw.slice(pathStart) : raw.slice(pathStart, query);
    if (pathname !== '/editing/v3') {
      return new Response('Not Found', { status: 404 });
    }
    const sessionUserId = userFromReq(request);
    if (!sessionUserId) {
      log('  WS rejected: no session (editing/v3)');
      return new Response('Unauthorized', { status: 401 });
    }
    if (wssAll.size >= maxSessions) {
      log(`  WS rejected: server session limit reached (${wssAll.size}/${maxSessions})`);
      return new Response('Server busy', { status: 503, headers: { 'Retry-After': '1' } });
    }
    const userCount = sessionsOfUser.get(sessionUserId) ?? 0;
    if (userCount >= sessionsPerUser) {
      log(`  WS rejected: user ${sessionUserId} session limit reached (${userCount}/${sessionsPerUser})`);
      return new Response('Too many sessions', { status: 429, headers: { 'Retry-After': '1' } });
    }

    const peerId = genId(12);
    const id = ++connCount;
    let readOnly = false;
    let lastWritableFid: string | null = null;
    let lastDoc: any = null;

    const session: EditorSession = {
      peerId,
      userId: sessionUserId,
      ws: null,
      projectToken: null,
      wsProject: null,
      presence: null,
      cursor: null,
      updates: 0,
      updatesAt: 0,
      onMessage: () => {},
      onDisconnect: () => {},
    };

    sessionsOfUser.set(sessionUserId, userCount + 1);
    wssAll.add(session);

    const sendOthers = (msg: Buffer | Uint8Array) => {
      const pid = session.wsProject;
      if (!pid) return;
      const set = wssByProject.get(pid);
      if (!set || set.size <= 1) return;
      if (session.ws?.publish) {
        session.ws.publish(pid, msg);
        return;
      }
      for (const c of set) {
        if (c !== session && c.ws?.readyState === 1) sendTo(c, msg);
      }
    };

    session.onMessage = (buf: Buffer) => {
      framesLog?.write(`[${new Date().toISOString()}] BINARY ${buf.length} b64:${buf.toString('base64')}\n`);

      const d = new Dec(buf);
      let kind = -1;
      let traceparent: string | undefined;
      try {
        kind = d.u8();
        if (d.u8() !== 0) {
          traceparent = d.varString();
          d.varString();
        }
      } catch {
        return;
      }

      if (kind === MSG.Subscribe) {
        try {
          lastWritableFid = null;
          lastDoc = null;
          const token = d.varString();
          const r = access.resolve(token);
          if (!r) {
            log(`  Subscribe denied: unknown project "${token}"`);
            session.ws?.close(4404, 'Project not found.');
            return;
          }
          if (r.share) {
            readOnly = !access.accessOf(r, null).canWrite;
          } else {
            const user = authUserRow(sessionUserId);
            if (!access.mayRead(r, user)) {
              log(`  Subscribe denied: ${sessionUserId} has no access to ${r.project.id}`);
              session.ws?.close(4403, 'You do not have access to this project.');
              return;
            }
            if (!access.accessOf(r, user).canWrite) readOnly = true;
          }
          session.projectToken = r.project.id;
          socketJoinsProject(session, r.project.id);

          const projOwner = getProjectEffectiveOwner(r.project.id);
          const quotas = getEntityQuotas(projOwner);
          if (quotas.maxConcurrentEditors !== -1) {
            const activeCount = Math.max(0, (wssByProject.get(r.project.id)?.size ?? 0) - 1);
            if (activeCount >= quotas.maxConcurrentEditors) {
              log(`  [quota] Concurrent editor limit reached for project ${r.project.id} (${activeCount}/${quotas.maxConcurrentEditors})`);
              session.ws?.close(4429, `Max concurrent document editors (${quotas.maxConcurrentEditors}) reached`);
              return;
            }
          }
          trace(`  Subscribe rid=${token} from=${d.varString()} (peer ${peerId})${readOnly ? ' [read-only]' : ''}`);
        } catch {
          session.ws?.close(4400, 'Malformed subscribe frame.');
          return;
        }
        if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
        const set = session.wsProject ? wssByProject.get(session.wsProject) : null;
        if (set && set.size > 1) {
          for (const other of set) {
            if (other !== session && other.ws?.readyState === 1) {
              if (other.presence) sendTo(session, other.presence);
              if (other.cursor) sendTo(session, other.cursor);
            }
          }
        }
        return;
      }

      if (kind === MSG.TextUpdate) {
        if (!session.projectToken) {
          session.ws?.close(4403, 'Subscribe to a project before sending updates.');
          return;
        }
        if (readOnly) {
          if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
          return;
        }
        const second = Date.now();
        if (second - session.updatesAt >= 1000) {
          session.updatesAt = second;
          session.updates = 0;
        }
        if (++session.updates > MAX_TEXT_UPDATES_PER_SECOND) {
          log(`  TextUpdate limit: session ${peerId} sent more than ${MAX_TEXT_UPDATES_PER_SECOND} updates in a second; closed`);
          session.ws?.close(4429, `Too many updates a second (at most ${MAX_TEXT_UPDATES_PER_SECOND}).`);
          return;
        }
        try {
          const fid = d.varString();
          const update = d.varUint8Array();
          const pid = session.projectToken;
          if (fid !== lastWritableFid) {
            if (!safeId(fid)) {
              log(`  TextUpdate rejected: invalid fid "${fid}"`);
              if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
              return;
            }
            const project = findProject(pid);
            if (project?.files?.find((f: any) => f.id === fid)?.magicKind) {
              log(`  TextUpdate rejected: magic file ${pid}/${fid} is read-only`);
              if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
              return;
            }
            lastWritableFid = fid;
            lastDoc = null;
          }
          if (update.length > 0) {
            try {
              const doc = lastDoc ?? (lastDoc = ydocFor(pid, fid));
              const author = sessionUserId || 'guest';
              try {
                const sole = soleClientOf(update);
                if (sole !== null) {
                  const reg = (doc as any)._registeredClients as Set<number> | undefined;
                  if (!reg?.has(sole)) {
                    reg?.add(sole);
                    history?.registerDocClients(pid, [sole], author);
                  }
                } else {
                  history?.registerDocClients(pid, [...Y.parseUpdateMeta(update).to.keys()], author);
                }
              } catch {
                /* best effort */
              }
              const ytext = ((doc as any)._ytext as ReturnType<Y.Doc['getText']> | undefined) ?? doc.getText('text');
              const before = ytext.length;
              Y.applyUpdate(doc, update);
              const net = ytext.length - before;
              const contribMap = (doc as any)._contrib as Map<string, { edits: number; net: number }>;
              const st = contribMap.get(author) ?? { edits: 0, net: 0 };
              st.edits += 1;
              st.net += net;
              contribMap.set(author, st);
            } catch (e: any) {
              log(`  TextUpdate rejected: ${e.message}`);
            }
          }
          trace(`  TextUpdate ${pid}/${fid} (${update.length} bytes) from ${peerId}`);
          sendOthers(buf);
          publishYjsUpdate(pid, fid, update);
        } catch (e: any) {
          log(`  textupdate decode failed: ${e.message}`);
        }
        if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
        return;
      }

      if (kind === MSG.Presence) {
        try {
          const flags = d.u8();
          d.varString();
          const clientUid = d.varString();
          const name = d.varString();
          const activeFile = d.varString();
          const uid = clientUid || sessionUserId || '';
          const enc = new Enc()
            .u8(MSG.Presence)
            .u8(0)
            .u8(flags)
            .varString(peerId)
            .varString(uid)
            .varString(name)
            .varString(activeFile)
            .build();
          session.presence = enc;
          trace(`  Presence ${name || '(anon)'} peer=${peerId} uid=${uid} file=${activeFile || '-'} presenting=${flags & 2 ? 'yes' : 'no'}`);
          sendOthers(enc);
          if (traceparent === undefined) sendTo(session, KEEPALIVE_BUF);
        } catch {
          /* ignore */
        }
        return;
      }

      if (kind === MSG.Cursor) {
        try {
          d.varString();
          const mode = d.u8();
          const e = new Enc().u8(MSG.Cursor).u8(0).varString(peerId).u8(mode);
          if (mode === 1) {
            e.varUint(d.varUint()).varUint(d.varUint());
          } else if (mode === 2) {
            e.varUint(d.varUint()).varUint(d.varUint());
            e.varUint(d.varUint()).varUint(d.varUint());
          }
          const enc = e.build();
          session.cursor = enc;
          sendOthers(enc);
          if (traceparent === undefined) sendTo(session, KEEPALIVE_BUF);
        } catch {
          /* ignore */
        }
        return;
      }

      if (kind === MSG.Unsubscribe) {
        lastWritableFid = null;
        lastDoc = null;
        session.projectToken = null;
        socketLeavesProject(session);
        if (traceparent !== undefined) sendTo(session, buildPong(traceparent));
        return;
      }
    };

    session.onDisconnect = () => {
      lastWritableFid = null;
      lastDoc = null;
      const pid = session.wsProject;
      socketLeavesProject(session);
      release(session);
      trace(`  WS close #${id} peer=${peerId} (${wssAll.size} active)`);
      framesLog?.write(`[${new Date().toISOString()}] close ${id} peer=${peerId}\n`);
      if (pid) {
        const leave = new Enc().u8(MSG.Leave).u8(0).varString(peerId).build();
        const set = wssByProject.get(pid);
        if (set) {
          for (const other of set) sendTo(other, leave);
        } else {
          try {
            onProjectClosed?.(pid);
          } catch {
            /* best effort */
          }
          const evictTimer = setTimeout(() => {
            if (wssByProject.has(pid)) return;
            const prefix = `${pid}/`;
            for (const [key, doc] of ydocs.entries()) {
              if (!key.startsWith(prefix)) continue;
              try {
                doc.destroy?.();
              } catch {
                /* ignore */
              }
              ydocs.delete(key);
            }
          }, 60_000);
          evictTimer.unref?.();
        }
      }
    };

    return { data: session };
  }

  function opened(session: EditorSession, ws: WsSocket): void {
    session.ws = ws;
    trace(`  WS open peer=${session.peerId} (${wssAll.size} active)`);
    framesLog?.write(`\n=== connection ${new Date().toISOString()} peer=${session.peerId} ===\n`);
  }

  function abandoned(session: EditorSession): void {
    release(session);
  }

  async function shutdown(): Promise<void> {
    unsubscribeRemoteYjs();
    for (const s of wssAll) {
      try {
        s.ws?.close(1001, 'The server is restarting. Reconnecting…');
      } catch {
        /* already gone */
      }
    }
  }

  return { broadcastRefresh, broadcastTextUpdate, ydocFor, accept, opened, abandoned, shutdown };
}
