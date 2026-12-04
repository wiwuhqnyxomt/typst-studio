/**
 * Client for typst.app's `editing/v3` collaborative editing protocol.
 *
 * Wire format (matches the server implementation in the backend):
 *   uint8 kind | trace-context | body
 *   trace-context: uint8 hasTrace, [varstring traceparent, varstring tracestate]
 *
 * Kinds:
 *   0 Error       (server->client)  varuint count, count*varstring issues
 *   1 Pong        (server->client)  - [acks traced messages via traceparent]
 *   2 Subscribe   (client->server)  varstring projectToken, varstring from
 *   3 Unsubscribe (client->server)  varstring projectId
 *   4 Refresh     (server->client)  uint8 domain, uint8 action, varstring[] ids
 *   5 TextUpdate  (both)            varstring fileId, varuint8array yjsUpdate
 *   6 Presence    (both)            uint8 flags, varstring peerId, optstr uid,
 *                                   optstr name, optstr activeFile
 *   7 Cursor      (both)            varstring peerId, uint8 mode, positions
 *   8 Leave       (both)            varstring peerId
 *
 * Session lifecycle: connect -> Subscribe -> Pong means "connected".
 * Every traced client message is acknowledged with a Pong carrying the same
 * traceparent; the server also sends untraced Pongs as keepalive.
 */

const Kind = {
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

/** Refresh frame domains (kept as literals matching the server). */
export const RefreshDomain = { File: 0, Project: 1, Comment: 2 } as const;

class FrameEncoder {
  private bytes: number[] = [];
  u8(b: number) { this.bytes.push(b & 0xff); return this; }
  varUint(n: number) {
    n >>>= 0;
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      this.bytes.push(b);
    } while (n);
    return this;
  }
  varString(s: string) {
    const encoded = new TextEncoder().encode(s);
    this.varUint(encoded.length);
    for (const x of encoded) this.bytes.push(x);
    return this;
  }
  varUint8Array(a: Uint8Array) {
    this.varUint(a.length);
    for (const x of a) this.bytes.push(x);
    return this;
  }
  build(): Uint8Array { return Uint8Array.from(this.bytes); }
}

class FrameDecoder {
  private pos = 0;
  constructor(private view: Uint8Array) {}
  u8() { return this.view[this.pos++]; }
  varUint() {
    // u32-safe: `<< shift` silently flips bit 31, and yjs clientIDs are
    // random 32-bit — half of them arrive negated and can never be resolved
    // against the document (the "peer cursor sometimes invisible" bug).
    let n = 0, mult = 1, b: number;
    do {
      b = this.view[this.pos++];
      n += (b & 0x7f) * mult;
      mult *= 128;
    } while (b & 0x80);
    return n;
  }
  varString() {
    const len = this.varUint();
    const s = new TextDecoder().decode(this.view.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }
  varUint8Array() {
    const len = this.varUint();
    const a = this.view.slice(this.pos, this.pos + len);
    this.pos += len;
    return a;
  }
}

export interface EditingSocketHandlers {
  /** Connection is open AND the project subscription was acknowledged. */
  onConnected?: () => void;
  /** The socket dropped; automatic reconnection is in progress. */
  onDisconnected?: () => void;
  /** A peer edited a document; `update` is a binary Yjs update to apply. */
  onDocumentUpdate?: (fileId: string, update: Uint8Array) => void;
  /** Server asks the client to refetch file/project/comment metadata. */
  onRefresh?: (domain: number, action: number, ids: string[]) => void;
  /** A peer's presence card (name/avatar/active file) changed or arrived. */
  onPresence?: (peer: { peerId: string; uid: string; name: string; activeFile: string; presenting: boolean }) => void;
  /** A peer's cursor moved (positions are y-interop relative positions). */
  onCursor?: (cursor: { peerId: string; mode: number; positions: Array<[number, number]> }) => void;
  /** A peer disconnected; drop their badges and cursors. */
  onLeave?: (peerId: string) => void;
}

export class EditingSocket {
  private ws: WebSocket | null = null;
  /** traceparent -> settle; settled when the server echoes a Pong. */
  private pendingAcks = new Map<string, () => void>();
  private traceCounter = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUser = false;

  constructor(
    private readonly projectId: string,
    private readonly handlers: EditingSocketHandlers,
  ) {}

  connect() {
    this.closedByUser = false;
    const clientId = Math.floor(Math.random() * 1e9);
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/editing/v3?clientId=${clientId}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      // typst.app subscribes with an incremental revision in `from`; a fresh
      // client starts from "0" (full state via the yjs HTTP transport).
      this.send(new FrameEncoder().u8(Kind.Subscribe).u8(1).varString(this.traceparent()).varString('').varString(this.projectId).varString('0').build(), {
        ack: () => this.onUp(),
      });
    };
    ws.onmessage = (event) => this.handleFrame(event.data as ArrayBuffer);
    ws.onclose = () => {
      // Unacknowledged writes can't be confirmed anymore: fail them so
      // callers can flip the UI back to a retryable state.
      for (const settle of this.pendingAcks.values()) settle();
      this.pendingAcks.clear();
      if (this.closedByUser) return;
      this.handlers.onDisconnected?.();
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  close() {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    if (ws.readyState === WebSocket.CONNECTING) {
      // Closing a CONNECTING socket makes browsers log "WebSocket is closed
      // before the connection is established". React StrictMode mounts every
      // effect twice in dev, so this fired on every editor load. Let the
      // handshake finish, then close without subscribing.
      ws.onopen = () => ws.close();
      ws.onmessage = null;
    } else {
      ws.close();
    }
  }

  /** True while the socket is open and every sent update is acknowledged. */
  get isConnected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Send a local document edit as a binary Yjs update. Resolves once the
   * server acknowledges the frame (the persisted state includes this edit).
   */
  sendDocumentUpdate(fileId: string, update: Uint8Array): Promise<void> {
    return new Promise<void>((resolve) => {
      this.send(
        new FrameEncoder().u8(Kind.TextUpdate).u8(1).varString(this.traceparent()).varString('').varString(fileId).varUint8Array(update).build(),
        { ack: resolve },
      );
    });
  }

  /** Publish this client's presence card. */
  sendPresence(name: string, activeFile: string, presenting = false) {
    const flags = (name ? 1 : 0) | (presenting ? 2 : 0);
    this.send(new FrameEncoder()
      .u8(Kind.Presence).u8(0)
      .u8(flags)
      .varString('')      // server assigns the real peerId
      .varString('')      // server identifies the account
      .varString(name)
      .varString(activeFile)
      .build());
  }

  /**
   * Publish the caret position. Positions are yjs relative positions encoded
   * as [clientID, clock] pairs, so they keep pointing at the same text while
   * concurrent edits shift indices. Mode: 0 none, 1 collapsed, 2 range
   * ([anchor, head]).
   */
  sendCursor(mode: 0 | 1 | 2, positions: Array<[number, number]>) {
    const body = new FrameEncoder().u8(Kind.Cursor).u8(0).varString('').u8(mode);
    for (const [client, clock] of positions) body.varUint(client).varUint(clock);
    this.send(body.build());
  }

  closeDocument() {
    if (this.isConnected) {
      this.send(new FrameEncoder().u8(Kind.Unsubscribe).u8(0).varString(this.projectId).build());
    }
  }

  // ---- internals ----------------------------------------------------------

  private traceparent(): string {
    const id = (this.traceCounter++).toString(16).padStart(16, '0');
    return `00-${id}-${Math.floor(Math.random() * 0xffffffff).toString(16).padStart(16, '0')}-01`;
  }

  private send(payload: Uint8Array, opts: { ack?: () => void } = {}) {
    if (!this.isConnected) {
      // Not connected: settle immediately so callers don't hang; the UI stays
      // in the offline/syncing state until the reconnect succeeds.
      opts.ack?.();
      return;
    }
    if (opts.ack) {
      // The Pong echoes our traceparent; decode it back out of the frame.
      const view = new FrameDecoder(payload);
      view.u8(); view.u8(); // kind, hasTrace
      const trace = view.varString();
      this.pendingAcks.set(trace, opts.ack);
    }
    this.ws!.send(payload);
  }

  private onUp() {
    this.reconnectAttempt = 0;
    this.handlers.onConnected?.();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.closedByUser) return;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt++, 15000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private handleFrame(data: ArrayBuffer) {
    const d = new FrameDecoder(new Uint8Array(data));
    const kind = d.u8();
    const hasTrace = d.u8();
    let traceparent: string | undefined;
    if (hasTrace) {
      traceparent = d.varString();
      d.varString(); // tracestate
    }

    switch (kind) {
      case Kind.Pong: {
        if (traceparent !== undefined) {
          const ack = this.pendingAcks.get(traceparent);
          if (ack) {
            this.pendingAcks.delete(traceparent);
            ack();
          }
        }
        break;
      }
      case Kind.TextUpdate: {
        const fileId = d.varString();
        const update = d.varUint8Array();
        this.handlers.onDocumentUpdate?.(fileId, update);
        break;
      }
      case Kind.Refresh: {
        const domain = d.u8();
        const action = d.u8();
        const count = d.varUint();
        const ids: string[] = [];
        for (let i = 0; i < count; i++) ids.push(d.varString());
        this.handlers.onRefresh?.(domain, action, ids);
        break;
      }
      case Kind.Presence: {
        const flags = d.u8();
        const peerId = d.varString();
        const uid = d.varString();
        const name = d.varString();
        const activeFile = d.varString();
        this.handlers.onPresence?.({ peerId, uid, name, activeFile, presenting: (flags & 2) !== 0 });
        break;
      }
      case Kind.Cursor: {
        const peerId = d.varString();
        const mode = d.u8();
        const positions: Array<[number, number]> = [];
        for (let i = 0; i < (mode === 1 ? 1 : mode === 2 ? 2 : 0); i++) {
          positions.push([d.varUint(), d.varUint()]);
        }
        this.handlers.onCursor?.({ peerId, mode, positions });
        break;
      }
      case Kind.Leave: {
        this.handlers.onLeave?.(d.varString());
        break;
      }
      default:
        break; // unknown server frames are ignored
    }
  }
}
