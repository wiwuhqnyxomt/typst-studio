/**
 * The parts of Bun the backend uses, declared here by hand.
 *
 * Bun's own definitions (@types/bun) re-declare the web platform's interfaces, and this project
 * is compiled with the DOM library's (the default for its target). Merged, the two disagree —
 * `FormData.values()` comes out yielding strings only. So the handful of members the server uses
 * are declared against the DOM's and node's types, which the rest of the backend is written
 * with. Checked against Bun 1.4.5; look at them again when Bun is upgraded.
 */
declare namespace Bun {
  /** A WebSocket connection the server accepted. */
  interface ServerWebSocket<T> {
    /** What `server.upgrade(request, { data })` was given for this connection. */
    readonly data: T;
    /** 0 connecting, 1 open, 2 closing, 3 closed — as the DOM's WebSocket numbers them. */
    readonly readyState: number;
    readonly remoteAddress: string;
    send(data: string | ArrayBufferView | Blob): number;
    close(code?: number, reason?: string): void;
    /** Closes the connection at once, without a close frame. */
    terminate(): void;
    ping(data?: string | ArrayBufferView | Blob): number;
    /** Bytes sent that are not yet written to the connection. */
    getBufferedAmount(): number;
  }

  interface SocketAddress {
    address: string;
    port: number;
    family: string;
  }

  interface WebSocketHandler<T> {
    /** Seconds a connection may go without a message, a ping or a pong before it is closed. */
    idleTimeout?: number;
    /** The runtime pings each connection itself at that interval. */
    sendPings?: boolean;
    perMessageDeflate?: boolean;
    maxPayloadLength?: number;
    /** Past this many bytes unsent, a connection is closed — if `closeOnBackpressureLimit` says so. */
    backpressureLimit?: number;
    closeOnBackpressureLimit?: boolean;
    open?(ws: ServerWebSocket<T>): void;
    message?(ws: ServerWebSocket<T>, message: string | Buffer): void;
    close?(ws: ServerWebSocket<T>, code: number, reason: string): void;
    error?(ws: ServerWebSocket<T>, error: unknown): void;
  }

  interface ServeOptions<T> {
    port?: number | string;
    hostname?: string;
    /**
     * In development the runtime prints each request as it comes and goes, and (unless `hmr`
     * is turned off) reloads a page it serves when one of its files changes. Off in production.
     */
    development?: boolean | { hmr?: boolean };
    /** A WebSocket upgrade is taken here (`server.upgrade`) and then returns nothing. */
    // biome-ignore lint/suspicious/noConfusingVoidType: Bun's own signature
    fetch(this: Server<T>, request: Request, server: Server<T>): Response | Promise<Response> | undefined | void;
    websocket: WebSocketHandler<T>;
    // biome-ignore lint/suspicious/noConfusingVoidType: Bun's own signature
    error?: (error: unknown) => Response | void;
  }

  interface Server<T> {
    readonly port: number;
    /** Where a request came from, as the runtime saw it. */
    requestIP(request: Request): SocketAddress | null;
    /** Completes the handshake of an upgrade request, attaching `data` to the connection; false if it cannot. */
    upgrade(request: Request, options?: { headers?: HeadersInit; data?: T }): boolean;
    /** Stops listening; with `closeActiveConnections`, closes what is still connected first. */
    stop(closeActiveConnections?: boolean): Promise<void>;
  }

  function serve<T>(options: ServeOptions<T>): Server<T>;

  /** A file, to answer a request with: the runtime streams it and names its type itself. */
  interface BunFile extends Blob {
    /** The MIME type by the file's extension, or null. */
    readonly type: string | null;
    readonly size: number;
    exists(): Promise<boolean>;
  }
  function file(path: string | URL): BunFile;
}

/** The part of `bun:sqlite` the backend uses (checked against Bun 1.4.5; see the note above). */
declare module 'bun:sqlite' {
  export interface Statement {
    get(...params: any[]): any;
    all(...params: any[]): any[];
    run(...params: any[]): { changes: number; lastInsertRowid: number | bigint };
    iterate(...params: any[]): IterableIterator<any>;
    finalize(): void;
  }
  export class Database {
    constructor(filename: string, options?: { readonly?: boolean; create?: boolean; strict?: boolean; safeIntegers?: boolean });
    prepare(sql: string): Statement;
    query(sql: string): Statement;
    exec(sql: string): void;
    close(): void;
    readonly inTransaction: boolean;
    serialize(schema?: string): Uint8Array;
  }
}
