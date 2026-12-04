import { compileCoreCached } from './wasmModuleCache.js';

export interface CoreEdit {
  range: { start: number; end: number };
  replacement: string;
  text?: string;
  from?: number;
  to?: number;
  insert?: string;
}

export interface OutlineEntry {
  level: number;
  title: string;
  position?: { path: string; offset: number };
  source?: { path: string; range?: { start: number; end: number }; start?: number; end?: number };
  children?: OutlineEntry[];
}

export interface CoreDiagnostic {
  start: number;
  end: number;
  severity: string;
  message: string;
  path?: string;
  package?: string;
  range?: { start: number; end: number };
  hints?: string[];
  payload?: string;
}

interface FleetLayout {
  base: number;
  slotSize: number;
  slots: number;
  stateOff: number;
  reqLenOff: number;
  reqOff: number;
  ansLenOff: number;
  ansOff: number;
}

/** One project file's spellcheck state, valid for exactly its `bytes`. */
interface SpellcheckFile {
  /** The file as held by `projectFiles`; a changed file is a new object. */
  bytes: Uint8Array;
  text: string;
  /** Flat [start, end] UTF-16 pairs of prose words, from the core. */
  offsets: number[];
  /** Words the personal dictionary does not answer: lower-cased → as written. */
  words: Map<string, string>;
  /** Of `words`, those without a dictionary answer so far. */
  pending: Set<string>;
  /** The misspellings to report, for personal-dictionary version `dict`. */
  report: { dict: number; items: CoreDiagnostic[] } | null;
}

const FONT_EXT_RE = /\.(ttf|otf|woff2|ttc)$/i;

/**
 * Deploy revision for the non-hashed fleet assets (core wasm, workers).
 *
 * `/assets/tw-fleet/*` is served `Cache-Control: immutable`, and the wasm
 * module cache in IndexedDB is keyed by URL. Without a revision in the URL a
 * rebuilt core/worker would keep serving the cached bytes/module for up to a
 * year. The value comes from `<meta name="tw-fleet-rev">` (one place to bump,
 * shared with the inline preload in index.html), so a deploy invalidates both
 * the HTTP cache and the compiled-module cache cleanly.
 */
const FLEET_REV = (() => {
  try {
    if (typeof document === 'undefined') return '';
    return document.querySelector('meta[name="tw-fleet-rev"]')?.getAttribute('content') ?? '';
  } catch {
    return '';
  }
})();
const FLEET_QS = FLEET_REV ? `?v=${encodeURIComponent(FLEET_REV)}` : '';

function uint8ToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

async function untarGz(gzBytes: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([gzBytes]).stream().pipeThrough(ds);
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  const dec = new TextDecoder();
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = dec.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
    const rawPrefix = dec.decode(header.subarray(345, 500)).replace(/\0.*$/, '');
    const fullName = (rawPrefix ? `${rawPrefix}/${rawName}` : rawName).replace(/^\.\//, '');
    const sizeStr = dec.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const typeFlag = header[156];
    offset += 512;
    if (fullName && (typeFlag === 0 || typeFlag === 48)) {
      files.set(fullName, buf.slice(offset, offset + size));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * Every file of a package as one answer for the core (a package query it
 * sends with `all`): a magic no UTF-8 source can start with, then
 * little-endian `u32` counts — the files, and per file its path length,
 * path (relative to the package root), length and bytes.
 */
const PACKAGE_TREE_MAGIC = [0, ...new TextEncoder().encode('fleettree')];
function packageTree(files: Map<string, Uint8Array>): ArrayBuffer {
  const enc = new TextEncoder();
  const entries = [...files].map(([path, bytes]) => ({ path: enc.encode(path.replace(/^\.\//, '')), bytes }));
  let at = PACKAGE_TREE_MAGIC.length + 4;
  for (const { path, bytes } of entries) at += 8 + path.length + bytes.length;
  const out = new ArrayBuffer(at);
  const u8 = new Uint8Array(out);
  const dv = new DataView(out);
  u8.set(PACKAGE_TREE_MAGIC, 0);
  dv.setUint32(PACKAGE_TREE_MAGIC.length, entries.length, true);
  at = PACKAGE_TREE_MAGIC.length + 4;
  for (const { path, bytes } of entries) {
    dv.setUint32(at, path.length, true);
    u8.set(path, at + 4);
    at += 4 + path.length;
    dv.setUint32(at, bytes.length, true);
    u8.set(bytes, at + 4);
    at += 4 + bytes.length;
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const sum = crc32(entry.data);
    const local = new Uint8Array(30 + nameBytes.length + entry.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(entry.data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }

  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const l of locals) {
    out.set(l, pos);
    pos += l.length;
  }
  for (const c of centrals) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Client for the `../typst-fleet` multi-worker shared-memory Typst engine.
 *
 * Topology:
 *  - one shared `WebAssembly.Memory` imported by all engine workers;
 *  - one `acceptor.js` worker that writes host-query answers into the shared
 *    slot arena and wakes parked engine threads via `Atomics.notify`;
 *  - a pool of `engine-worker.js` workers executing synchronous `handle()`,
 *    `render_page()`, `exportBytes()`, and `state_add_font()`.
 */
const TYPST_TAG_NAMES = [
  'typ-comment',
  'typ-punct',
  'typ-escape',
  'typ-strong',
  'typ-emph',
  'typ-link',
  'typ-raw',
  'typ-label',
  'typ-ref',
  'typ-heading',
  'typ-marker',
  'typ-term',
  'typ-math-delim',
  'typ-math-op',
  'typ-key',
  'typ-op',
  'typ-num',
  'typ-str',
  'typ-func',
  'typ-pol',
  'typ-error',
];

export class TypstWasmCompiler {
  static readonly DEFAULT_COMPILER_VERSION = '0.15.1';
  static readonly COMPILER_VERSIONS = [
    '0.15.1',
    '0.15.0',
    '0.14.2',
    '0.14.1',
    '0.14.0',
    '0.13.1',
    '0.13.0',
    '0.12.0',
    '0.11.1',
    '0.11.0',
    '0.10.0',
  ];

  static resolveCompilerVersion(v?: string): string {
    return v && TypstWasmCompiler.COMPILER_VERSIONS.includes(v)
      ? v
      : TypstWasmCompiler.DEFAULT_COMPILER_VERSION;
  }

  /**
   * Aborts of a core in a row that are recovered from before the client
   * gives up and reports `crashed`. The mainline engine's JSPI backend
   * allows the same number.
   */
  private static readonly MAX_CONSECUTIVE_CRASHES = 3;
  /**
   * The main engine's memory is rebuilt once it has grown this far past
   * its footprint after a project load — or past an absolute mark, for a
   * document whose footprint alone is large. The core trims typst's caches
   * itself; this is what keeps any other growth (garbage a trim cannot
   * free, a heap that never compacts) from reaching the memory's ceiling,
   * where the engine dies. A rebuild costs a pause of a few hundred
   * milliseconds and nothing the editor shows.
   */
  private static readonly REBUILD_GROWTH = 384 * 1024 * 1024;
  private static readonly REBUILD_AT_MOST = 768 * 1024 * 1024;

  /**
   * Shared-memory sizes, in 64 KiB pages. `maximum` is a growth cap, not
   * a reservation (`initial` is what is committed): the main engine may
   * grow to the 4 GiB its wasm links with (`--max-memory=4294967296`),
   * the IDE engine to 1 GiB. Capping the runtime below what the wasm was
   * linked with would only turn a large document's out-of-memory abort
   * earlier than it has to.
   */
  private static readonly MAIN_MEMORY_MAX_PAGES = 65536; // 4 GiB
  private static readonly IDE_MEMORY_MAX_PAGES = 16384; // 1 GiB

  private static readonly CORE_URL = `/assets/tw-fleet/typst_fleet_core_bg.wasm${FLEET_QS}`;
  private static coreUrlFor(version: string): string {
    return version === TypstWasmCompiler.DEFAULT_COMPILER_VERSION
      ? TypstWasmCompiler.CORE_URL
      : `/assets/tw-fleet/versions/${encodeURIComponent(version)}/typst_fleet_core_bg.wasm${FLEET_QS}`;
  }
  private static glueUrlFor(version: string): string {
    return version === TypstWasmCompiler.DEFAULT_COMPILER_VERSION
      ? `./typst_fleet_core.js`
      : `./versions/${encodeURIComponent(version)}/typst_fleet_core.js`;
  }
  private static readonly ENGINE_WORKER_URL = `/assets/tw-fleet/engine-worker.js${FLEET_QS}`;
  private static readonly ACCEPTOR_URL = `/assets/tw-fleet/acceptor.js${FLEET_QS}`;
  private static readonly FONT_SCAN_URL = '/assets/tw-fleet/scan.bin';

  private static readonly UNIVERSE_ORIGIN = 'https://packages.typst.org';
  private static readonly PACKAGE_INDEX_URL = `${TypstWasmCompiler.UNIVERSE_ORIGIN}/preview/index.json`;
  private static readonly LOCAL_PACKAGE_INDEX_URL = '/v1/package/local/index.json';

  private engineWorkers: Worker[] = [];
  private acceptor: Worker | null = null;
  private ideAcceptor: Worker | null = null;
  private memory: WebAssembly.Memory | null = null;
  private ideMemory: WebAssembly.Memory | null = null;
  private layout: FleetLayout | null = null;
  private ideLayout: FleetLayout | null = null;
  private stateId: number | null = null;
  private ideStateId: number | null = null;
  private ideHighlightCache = new Map<string, { text: string; data: any[] }>();
  private ideChain: Promise<any> = Promise.resolve();
  private ideHighPending = 0;
  private pending = new Map<
    number,
    { workerIndex: number; resolve: (value: any) => void; reject: (error: Error) => void }
  >();
  private nextId = 1;
  private ready: Promise<void>;
  private ideReady: Promise<void> = Promise.resolve();
  private resolveIdeReady: (() => void) | null = null;
  private listeners = new Map<string, Set<(value: any) => void>>();
  private destroyed = false;
  private dead: string | null = null;

  /** Total worker count (0/1 are the main + IDE engines); >=2 are the render
   * pool, booted lazily on the first batched PNG export. */
  private poolTarget = 0;
  private bootWorkerFn: ((index: number) => Promise<void>) | null = null;
  /** For each engine, aborts in a row without one of its calls answering
   * in between. A rebuild does not start the count over — only a call that
   * answers does — so a document that aborts the core every time it is
   * compiled is given up on, not rebuilt for ever. */
  private crashes = [0, 0];
  /** For each engine, its rebuilding while it is recovered (see `engineFailed`). */
  private reviving: Array<Promise<void> | null> = [null, null];
  /** The font scan the main engine was given, to give a rebuilt one. */
  private fontScanB64 = '';
  /** The warm-up's wait for idleness after boot (see `warmUp`). */
  private warmUpTimer: ReturnType<typeof setTimeout> | null = null;
  /** The main engine's memory: after its last load or rebuild, then
   * raised once by the first compile after that which laid something out
   * (see `checkMemory`). 0 until a load has settled it. */
  private footprint = 0;
  private settled = false;
  private poolBoot: Promise<number> | null = null;

  /** One decoder for every offset/bookkeeping path (TextDecoder is stateless). */
  private readonly decoder = new TextDecoder();

  /** Decoded text of a file's bytes, remembered per bytes object: a file
   * that did not change is never decoded twice (spellcheck used to decode
   * every `.typ` file in the project on each keystroke). */
  private decoded = new Map<string, { bytes: Uint8Array; text: string }>();

  /** Project files whose text changed since the last compile. They travel
   * with the next compile as `sync`, so the core's mirror is as current as
   * this one: it never asks the host for a file it can be handed, and never
   * re-reads a stale copy. */
  private dirty = new Set<string>();

  /** Compile coalescing. Compiles are queued in epochs; an epoch ends as
   * soon as a task that is not a compile is queued (an export, a
   * completion request: anything that must see the newest layout). Within
   * an epoch only the newest compile runs — it starts from the latest text
   * anyway — so fast typing on a slow document compiles the newest state
   * once, instead of every intermediate keystroke in turn. */
  private epoch: { newest: number } = { newest: 0 };
  private gen = 0;

  /** Last outline announced, serialized: it is only news when it changed. */
  private outlineJson = '';

  /** Spellcheck is debounced to idle (typing bursts would otherwise compile +
   * tokenize every file per keystroke) and its two expensive stages are
   * cached: per-file token offsets (keyed by path + text) and per-word
   * dictionary answers. */
  private spellcheckTimer: ReturnType<typeof setTimeout> | null = null;
  /** The outline is refreshed on a short debounce instead of riding every
   * compile: a heading-heavy document paid the outline query on each
   * keystroke (2 ms and more at a few hundred headings) for a pane that
   * needs no such freshness. */
  private outlineTimer: ReturnType<typeof setTimeout> | null = null;
  /** Spellcheck is kept per file, by its text: the core's word ranges,
   * the words that need a dictionary answer, and the report. A keystroke
   * then costs its own file's words — the pass used to re-scan every word
   * of every project file, twice, on the main thread, per keystroke. */
  private spellcheckTokenized = new Map<string, SpellcheckFile>();
  /** Dictionary answers for the session: lower-cased word → spelled right. */
  private spellcheckWords = new Map<string, boolean>();
  /** Bumped whenever the personal dictionary changes: every file's report
   * depends on it. */
  private spellcheckDictVersion = 0;

  private projectFiles = new Map<string, Uint8Array>();
  private mainPath: string | null = null;
  private packageCache = new Map<string, Promise<Map<string, Uint8Array>>>();
  private packagesPayload: Promise<Array<{ namespace: string; name: string; version: string; description?: string }>> | null =
    null;
  private resourcesReady = false;
  /**
   * The project being compiled for. A private package's name is its owner's to give — two owners
   * may each hold an `astro-blog` — so `@local/name:version` resolves against what the server says
   * this project may use (`/v1/package/local/index.json?context=<project>`), and a tarball is asked
   * for in the same context.
   */
  private contextProjectId: string | null = null;
  /** The owner whose release each private package of the catalog is: the tarball cache is kept per owner. */
  private localPackageOwners = new Map<string, string>();

  private pages: Array<any> = [];
  private pagesSeq = 0;
  private contentRevN = 0;
  private compileStarted = false;
  private diagnostics: CoreDiagnostic[] = [];
  private coreDiagnostics: CoreDiagnostic[] = [];
  private spellDiagnostics: CoreDiagnostic[] = [];
  private outline: OutlineEntry[] = [];
  private latestHtml: string | null = null;
  private previewMode: 'paged' | 'html' = 'paged';
  private activeFeatures = new Set<string>();
  private spellcheckConfig: { enabled: boolean; personalDictionary: string[] } | null = null;
  private spellcheckAsk: ((word: string, lang: string, region: string) => Promise<boolean> | boolean) | null = null;
  private spellcheckSeq = 0;
  private busy = false;
  private chain: Promise<any> = Promise.resolve();

  constructor(readonly version: string = TypstWasmCompiler.DEFAULT_COMPILER_VERSION) {
    this.ideReady = new Promise<void>((resolve) => {
      this.resolveIdeReady = resolve;
    });
    this.ready = this.initialize();
  }

  get compilerVersion(): string {
    return this.version;
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  private async initialize() {
    const started = performance.now();
    try {
      const coreUrl = TypstWasmCompiler.coreUrlFor(this.version);
      const glueUrl = TypstWasmCompiler.glueUrlFor(this.version);
      const preflight = coreUrl === TypstWasmCompiler.CORE_URL
        ? ((window as any).__typstWasmFetch as Promise<Response> | undefined)
        : undefined;
      if (preflight) delete (window as any).__typstWasmFetch;
      const corePromise = compileCoreCached(
        coreUrl,
        preflight ?? fetch(coreUrl),
      );
      const scanPromise = fetch('/v1/fonts/scan.bin')
        .then((r) => (r.ok ? r : fetch(TypstWasmCompiler.FONT_SCAN_URL)))
        .then(async (r) => {
          if (!r.ok) throw new Error(`Font scan request failed (${r.status})`);
          return new Uint8Array(await r.arrayBuffer());
        });

      const coreModule = await corePromise;
      if (this.destroyed) return;

      this.memory = new WebAssembly.Memory({ shared: true, initial: 512, maximum: TypstWasmCompiler.MAIN_MEMORY_MAX_PAGES });
      this.ideMemory = new WebAssembly.Memory({ shared: true, initial: 256, maximum: TypstWasmCompiler.IDE_MEMORY_MAX_PAGES });
      this.acceptor = new Worker(TypstWasmCompiler.ACCEPTOR_URL, { type: 'module', name: 'fleet-acceptor' });
      this.acceptor.onerror = (e) => this.engineFailed(`acceptor: ${e.message ?? e}`, 0);
      this.ideAcceptor = new Worker(TypstWasmCompiler.ACCEPTOR_URL, { type: 'module', name: 'fleet-ide-acceptor' });
      this.ideAcceptor.onerror = (e) => this.engineFailed(`ide acceptor: ${e.message ?? e}`, 1);

      const cores = navigator.hardwareConcurrency ?? 4;
      // Old topology booted every pool worker at startup even though only a
      // batched PNG export uses them: N wasm instances (each with its own
      // thread stack in the shared heap) and N JS realms for nothing. Boot
      // only the main + IDE engines now; `ensurePool` spawns the render pool
      // on first use and keeps it warm afterwards.
      this.poolTarget = Math.max(2, 3 + Math.min(cores, 16) - 2);

      const bootWorker = (i: number) => {
        const isIde = i === 1;
        const mem = isIde ? this.ideMemory! : this.memory!;
        const acc = isIde ? this.ideAcceptor : this.acceptor;
        const worker = new Worker(TypstWasmCompiler.ENGINE_WORKER_URL, {
          type: 'module',
          name: `fleet-engine-${i}`,
        });
        worker.onmessage = (event) => this.onEngineMessage(event, i);
        this.engineWorkers[i] = worker;
        return new Promise<void>((resolve, reject) => {
          const onReady = (event: MessageEvent) => {
            const d = event.data;
            if (d?.type === 'initError') {
              worker.removeEventListener('message', onReady);
              reject(new Error(`engine worker ${i} init: ${d.error}`));
              return;
            }
            if (d?.type !== 'ready') return;
            worker.removeEventListener('message', onReady);
            if (isIde) {
              if (!this.ideLayout) {
                this.ideLayout = d.layout as FleetLayout;
                acc?.postMessage({
                  type: 'init',
                  memory: mem.buffer,
                  layout: this.ideLayout,
                });
              }
            } else if (!this.layout) {
              this.layout = d.layout as FleetLayout;
              acc?.postMessage({
                type: 'init',
                memory: mem.buffer,
                layout: this.layout,
              });
            }
            resolve();
          };
          worker.addEventListener('message', onReady);
          worker.addEventListener('error', (e) => reject(new Error(`engine worker ${i} errored: ${e.message ?? e}`)));
          worker.postMessage({ type: 'init', module: coreModule, memory: mem, glueUrl });
        });
      };

      this.bootWorkerFn = bootWorker;
      const w0Ready = bootWorker(0);
      void bootWorker(1)
        .then(async () => {
          if (this.destroyed) return;
          this.ideStateId = await this.roundtrip({ type: 'createState', fontScanB64: '' }, undefined, 1);
        })
        .catch(() => {})
        .finally(() => {
          this.resolveIdeReady?.();
        });

      const [, scanBytes] = await Promise.all([w0Ready, scanPromise]);
      if (this.destroyed) return;

      const fontScanB64 = uint8ToBase64(scanBytes);
      this.fontScanB64 = fontScanB64;
      this.stateId = await this.roundtrip({ type: 'createState', fontScanB64 }, undefined, 0);
      // The warm-up (see `warmUp`) waits for a moment of idleness: a
      // document that arrives at once is the engine's first compile
      // anyway, and must not queue behind a throwaway one.
      this.warmUpTimer = setTimeout(() => {
        this.warmUpTimer = null;
        if (this.mainPath === null) void this.warmUp();
      }, 300);
      this.emit('status', { ready: true, version: this.version, elapsedMs: performance.now() - started });
    } catch (error) {
      this.dead = error instanceof Error ? error.message : String(error);
      this.resolveIdeReady?.();
      this.emit('status', { ready: false, error: this.dead });
      throw error;
    }
  }

  /**
   * The first compile in an engine pays for loading its fonts and for its
   * first run through typst's code: 3.5 ms whatever the document, where
   * the same document's next compile takes 1.3 — three quarters of what
   * the engine spends on opening a one-page document. A document nobody
   * sees pays that once the engine has been idle a moment after boot,
   * which in the app is during the page load, long before a document
   * arrives; one that arrives at once is the engine's first compile
   * instead. It changes nothing the editor shows: the next load replaces
   * it. It loads typst's default fonts and the family this platform's
   * documents start with; a document that sets another loads it on its
   * first compile, as it would have.
   */
  private async warmUp() {
    // typst's default fonts, then the family this platform's own
    // documents start with.
    const text = [
      '= Warm-up',
      '',
      '*Bold* and _italic_ prose, $x^2 + y_1$ and `code`.',
      '',
      '- A list.',
      '',
      '#set text(font: "New Computer Modern")',
      '',
      'The same in New Computer Modern: *bold*, _italic_, $y = x^2$ and `code`.',
      '',
    ].join('\n');
    await this.callEngine('compile', { path: 'main.typ', sync: [{ path: 'main.typ', text }] }).catch(() => {});
    await this.ideReady;
    if (!this.destroyed && !this.dead) {
      await this.callEngine('highlight', { path: 'main.typ', doc: text }, 1).catch(() => {});
    }
  }

  /**
   * Boot the render pool on demand (first multi-page PNG export). Returns the
   * number of pool workers available; each boot failure is non-fatal — the
   * batch still completes on the dispatch worker alone, exactly like a pool
   * of zero. The pool stays warm after the first export.
   */
  private ensurePool(): Promise<number> {
    if (this.poolBoot) return this.poolBoot;
    const boot = this.bootWorkerFn;
    if (!boot || this.poolTarget <= 2 || this.destroyed) {
      this.poolBoot = Promise.resolve(0);
      return this.poolBoot;
    }
    const tasks: Promise<unknown>[] = [];
    for (let i = 2; i < this.poolTarget; i++) {
      if (!this.engineWorkers[i]) tasks.push(boot(i).catch(() => undefined));
    }
    this.poolBoot = Promise.all(tasks).then(() => {
      let count = 0;
      for (let i = 2; i < this.poolTarget; i++) if (this.engineWorkers[i]) count++;
      return count;
    });
    return this.poolBoot;
  }

  private onEngineMessage(event: MessageEvent, workerIndex = 0) {
    let data = event.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== 'object') return;

    if (data.type === 'hostQuery') {
      void this.answerQuery(data.slot, workerIndex);
      return;
    }

    const pending = data.id !== undefined ? this.pending.get(data.id) : undefined;
    if (!pending) return;

    switch (data.type) {
      case 'done':
        this.pending.delete(data.id);
        pending.resolve(data.response);
        break;
      case 'stateReady':
        this.pending.delete(data.id);
        pending.resolve(data.state);
        break;
      case 'fontAdded':
        this.pending.delete(data.id);
        pending.resolve(data.count);
        break;
      case 'rendered':
      case 'exported':
        this.pending.delete(data.id);
        pending.resolve(data.buffer);
        break;
      case 'exportedBatch':
        this.pending.delete(data.id);
        pending.resolve(data);
        break;
      case 'stateError':
      case 'fontError':
      case 'renderError':
      case 'exportError':
      case 'exportBatchError':
        this.pending.delete(data.id);
        pending.reject(new Error(data.error || 'Typst fleet worker error'));
        break;
    }
  }

  private roundtrip(message: Record<string, any>, transfer?: Transferable[], workerIndex = 0): Promise<any> {
    if (this.destroyed) return Promise.reject(new Error('Typst compiler has been destroyed.'));
    if (this.dead) return Promise.reject(new Error(this.dead));
    const worker = this.engineWorkers[workerIndex];
    if (!worker) return Promise.reject(new Error('Typst fleet worker not initialized.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { workerIndex, resolve, reject });
      worker.postMessage({ ...message, id }, transfer ?? []);
    });
  }

  private async callEngine(
    op: string,
    extra: Record<string, any> = {},
    workerIndex = 0,
    text: Uint8Array[] = [],
  ): Promise<any> {
    // An engine being recovered answers nothing; its new state answers
    // for it, so the state is read once it is back.
    await this.awaitRevive(workerIndex);
    const sid = workerIndex === 1 ? this.ideStateId : this.stateId;
    if (sid === null) throw new Error('Typst fleet state not initialized.');
    // `text` is file text as this object holds it, UTF-8, transferred;
    // where the request would take that text it takes `{ staged: i }`.
    const raw = await this.roundtrip(
      {
        type: 'run',
        state: sid,
        request: JSON.stringify({ op, ...extra }),
        text,
      },
      text.map((bytes) => bytes.buffer as ArrayBuffer),
      workerIndex,
    );
    const parsed = JSON.parse(raw);
    if (parsed?.crashed) {
      throw new Error(this.engineFailed(String(parsed.error || 'Typst fleet core crashed'), workerIndex));
    }
    this.crashes[workerIndex] = 0;
    return parsed;
  }

  /**
   * A core answered `crashed`, or its acceptor died. This build aborts on
   * panic, so the state the core ran is gone — and every engine on a memory
   * shares one allocator, which the abort may have interrupted, so nothing
   * else on that memory is trusted either. The engine is recovered: a new
   * memory, acceptor, worker and state, and the project is handed to it
   * again from what the client holds — no network, no page reload.
   *
   * Like the mainline engine's JSPI backend, this gives up after a few
   * aborts in a row (`crashed`); a call that answers starts the count over,
   * a rebuild does not.
   * Returns the engine's reason, for the call that found the crash to fail
   * with.
   */
  private engineFailed(message: string, workerIndex: number): string {
    if (this.destroyed || this.dead) return message;
    this.crashes[workerIndex]++;
    if (this.crashes[workerIndex] > TypstWasmCompiler.MAX_CONSECUTIVE_CRASHES) {
      console.error(`[fleet] engine ${workerIndex} aborted ${this.crashes[workerIndex]} times in a row:`, message);
      this.crash(message);
      return message;
    }
    console.warn(
      `[fleet] engine ${workerIndex} aborted, recovering (${this.crashes[workerIndex]}/${TypstWasmCompiler.MAX_CONSECUTIVE_CRASHES}):`,
      message,
    );
    this.rebuild(workerIndex, message);
    return message;
  }

  /** Rebuilds an engine and gives it back what it was doing — the
   * project, then its document. `message` is why, for `recovered`. */
  private rebuild(workerIndex: number, message: string): Promise<void> {
    const recovered = this.revive(workerIndex)
      .then(() => {
        this.emit('recovered', { workerIndex, message });
      })
      .catch((error) => {
        this.crash(error instanceof Error ? error.message : String(error));
        throw error;
      })
      .finally(() => {
        this.reviving[workerIndex] = null;
        // What the rebuilt main engine is given settles its new footprint.
        if (workerIndex === 0) {
          this.footprint = 0;
          this.settled = false;
        }
      });
    this.reviving[workerIndex] = recovered;
    if (workerIndex === 0) {
      // What the old state was doing for the editor: its document.
      void recovered
        .then(() => this.queue(async () => {
          void this.ensureResources().catch(() => {});
          await this.compileCurrent();
        }))
        .catch(() => {});
    }
    return recovered;
  }

  /**
   * The memory backstop, asked after every compile: a main engine whose
   * memory has outgrown its footprint is rebuilt before the growth can
   * reach the ceiling. The compile that finds it finishes; the next one
   * waits for the rebuild.
   */
  private checkMemory(laidOut: boolean) {
    const size = this.memory?.buffer.byteLength ?? 0;
    if (!size) return;
    if (this.footprint === 0) {
      // The first compile after a load or a rebuild: its heap is the
      // baseline. (The memory never shrinks, so it stays the lowest.)
      this.footprint = size;
      return;
    }
    if (laidOut && !this.settled) {
      // A document's first edit adds its second layout: what the document
      // is, not growth worth a rebuild for — and on a large one it is
      // most of what there is.
      this.settled = true;
      this.footprint = size;
    }
    const limit = Math.min(
      this.footprint + TypstWasmCompiler.REBUILD_GROWTH,
      TypstWasmCompiler.REBUILD_AT_MOST,
    );
    if (size <= limit || this.reviving[0] || this.destroyed || this.dead) return;
    console.warn(
      `[fleet] engine memory grew to ${(size / 1048576).toFixed(0)} MiB past its limit of ${(limit / 1048576).toFixed(0)}: rebuilding`,
    );
    void this.rebuild(0, 'memory').catch(() => {});
  }

  /** Resolves once the engine's recovery, if one is under way, is over. */
  private async awaitRevive(workerIndex: number) {
    while (this.reviving[workerIndex]) await this.reviving[workerIndex]!.catch(() => {});
  }

  /** Rebuilds one engine and what it was given. The main engine's memory
   * carries the render pool too, so that goes with it and boots again on
   * demand. */
  private async revive(workerIndex: number): Promise<void> {
    const isIde = workerIndex === 1;
    // A call the old engine never answered would wait for ever.
    const error = new Error(`Typst fleet engine ${workerIndex} was rebuilt after it aborted.`);
    for (const [id, pending] of this.pending) {
      if (pending.workerIndex === workerIndex) {
        this.pending.delete(id);
        pending.reject(error);
      }
    }
    this.engineWorkers[workerIndex]?.terminate();
    if (!isIde) {
      for (let i = 2; i < this.engineWorkers.length; i++) this.engineWorkers[i]?.terminate();
      this.engineWorkers.length = 2;
      this.poolBoot = null;
      this.acceptor?.terminate();
      this.memory = new WebAssembly.Memory({ shared: true, initial: 512, maximum: TypstWasmCompiler.MAIN_MEMORY_MAX_PAGES });
      this.acceptor = new Worker(TypstWasmCompiler.ACCEPTOR_URL, { type: 'module', name: 'fleet-acceptor' });
      this.acceptor.onerror = (e) => this.engineFailed(`acceptor: ${e.message ?? e}`, 0);
      this.layout = null;
    } else {
      this.ideAcceptor?.terminate();
      this.ideMemory = new WebAssembly.Memory({ shared: true, initial: 256, maximum: TypstWasmCompiler.IDE_MEMORY_MAX_PAGES });
      this.ideAcceptor = new Worker(TypstWasmCompiler.ACCEPTOR_URL, {
        type: 'module',
        name: 'fleet-ide-acceptor',
      });
      this.ideAcceptor.onerror = (e) => this.engineFailed(`ide acceptor: ${e.message ?? e}`, 1);
      this.ideLayout = null;
    }
    await this.bootWorkerFn!(workerIndex);
    if (this.destroyed) return;
    if (isIde) {
      this.ideStateId = await this.roundtrip({ type: 'createState', fontScanB64: '' }, undefined, 1);
      return;
    }
    this.stateId = await this.roundtrip({ type: 'createState', fontScanB64: this.fontScanB64 }, undefined, 0);
    // The project as the client holds it: the fonts it registered, and
    // every file for the new state's mirror (the next compile lands them).
    for (const [name, bytes] of this.projectFiles) {
      if (FONT_EXT_RE.test(name)) {
        await this.roundtrip({ type: 'addFont', state: this.stateId, data: bytes }).catch(() => {});
      }
    }
    for (const path of this.projectFiles.keys()) this.dirty.add(path);
    this.resourcesReady = false;
  }

  /** Marks the core dead once, with the engine's reason: later calls fail
   * fast with it, and the host gets a `crashed` event to offer a restart. */
  private crash(message: string) {
    if (this.dead) return;
    this.dead = message;
    this.emit('crashed', { message, version: this.version });
  }

  private queueIde<T>(task: () => Promise<T>, priority = false): Promise<T> {
    if (priority) this.ideHighPending++;
    const run = this.ideChain.then(task, task).finally(() => {
      if (priority) this.ideHighPending = Math.max(0, this.ideHighPending - 1);
    });
    this.ideChain = run.catch(() => {});
    return run;
  }

  /** A file's text for its current bytes, decoded once per bytes object. */
  private textOf(path: string, bytes: Uint8Array): string {
    const hit = this.decoded.get(path);
    if (hit && hit.bytes === bytes) return hit.text;
    const text = this.decoder.decode(bytes);
    this.decoded.set(path, { bytes, text });
    return text;
  }

  private async answerQuery(slot: number, workerIndex = 0) {
    const isIde = workerIndex === 1;
    const memory = isIde ? this.ideMemory : this.memory;
    const layout = isIde ? this.ideLayout : this.layout;
    const acceptor = isIde ? this.ideAcceptor : this.acceptor;
    if (!memory || !layout || !acceptor) return;
    const base = layout.base + slot * layout.slotSize;
    const u8 = new Uint8Array(memory.buffer);
    const dv = new DataView(memory.buffer);
    const reqLen = dv.getUint32(base + layout.reqLenOff, true);
    const reqBytes = new Uint8Array(reqLen);
    reqBytes.set(u8.subarray(base + layout.reqOff, base + layout.reqOff + reqLen));
    const request = new TextDecoder().decode(reqBytes);

    try {
      const query = JSON.parse(request);
      let payload: ArrayBuffer;

      switch (query.kind) {
        case 'font': {
          if (workerIndex === 1) throw new Error(`not found: ${query.file}`);
          const encoded = String(query.file ?? '')
            .split('/')
            .map(encodeURIComponent)
            .join('/');
          const response = await fetch(`/assets/fonts/${encoded}`);
          if (!response.ok) throw new Error(`not found: ${query.file}`);
          payload = await response.arrayBuffer();
          break;
        }
        case 'file': {
          const rawPath = String(query.path ?? '').replace(/^\/+/, '');
          const bytes = this.projectFiles.get(rawPath);
          if (!bytes) throw new Error(`not found: ${query.path}`);
          payload = bytes.slice().buffer;
          break;
        }
        case 'package': {
          if (workerIndex === 1) throw new Error(`not found: ${query.path}`);
          const m = /^@([^/]+)\/([^:]+):([^/]+)\/(.*)$/.exec(String(query.path ?? ''));
          if (!m) throw new Error(`not found: ${query.path}`);
          const [, ns, name, version, filePath] = m;
          // a private package is its owner's release: asked for in the project's context, and kept
          // in the cache under that owner, so another owner's release of the same name is another entry
          const local = ns === 'local';
          const owner = local ? this.localPackageOwners.get(`${name}@${version}`) : undefined;
          const context = local && this.contextProjectId ? `?context=${encodeURIComponent(this.contextProjectId)}` : '';
          const pkgKey = `@${ns}/${name}:${version}${local ? `@${owner ?? ''}` : ''}`;
          let pkgPromise = this.packageCache.get(pkgKey);
          if (!pkgPromise) {
            const url =
              ns === 'preview'
                ? `${TypstWasmCompiler.UNIVERSE_ORIGIN}/preview/${encodeURIComponent(name)}-${encodeURIComponent(version)}.tar.gz`
                : `/v1/package/${encodeURIComponent(ns)}/${encodeURIComponent(name)}-${encodeURIComponent(version)}.tar.gz${context}`;
            pkgPromise = fetch(url).then(async (r) => {
              if (!r.ok) throw new Error(`not found: ${pkgKey}`);
              return untarGz(await r.arrayBuffer());
            });
            this.packageCache.set(pkgKey, pkgPromise);
          }
          const files = await pkgPromise.catch((err) => {
            this.packageCache.delete(pkgKey);
            throw err;
          });
          // Asked for the whole package (`all`): send all of it in one
          // answer. The core mirrors the rest, so its other files cost no
          // blocking round trip each.
          if (query.all) {
            payload = packageTree(files);
            break;
          }
          const entry = files.get(filePath.replace(/^\.\//, ''));
          if (!entry) throw new Error(`not found: ${query.path}`);
          payload = entry.slice().buffer;
          break;
        }
        case 'now': {
          payload = new TextEncoder().encode(String(Date.now())).buffer;
          break;
        }
        case 'date': {
          const d = new Date(Date.now() + (query.offset ?? 0) * 1000);
          payload = new TextEncoder().encode(JSON.stringify([d.getFullYear(), d.getMonth() + 1, d.getDate()])).buffer;
          break;
        }
        default:
          throw new Error(`unknown host query kind ${query.kind}`);
      }

      acceptor.postMessage({ type: 'accept', slot, ok: true, payload }, [payload]);
    } catch (error) {
      const payload = new TextEncoder().encode(String(error instanceof Error ? error.message : error)).buffer;
      acceptor.postMessage({ type: 'accept', slot, ok: false, payload }, [payload]);
    }
  }

  private emit(name: string, value: any) {
    this.listeners.get(name)?.forEach((listener) => {
      listener(value);
    });
  }

  on(name: string, listener: (value: any) => void) {
    const listeners = this.listeners.get(name) ?? new Set();
    listeners.add(listener);
    this.listeners.set(name, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(name);
    };
  }

  /**
   * Runs `task` once everything queued before it has run. A `coalescable`
   * task — the compile an edit asked for — is skipped when a newer one was
   * queued in its epoch (see `epoch`): the newer one compiles the latest
   * text, which is what this one would have wanted to compile.
   */
  private queue<T>(task: () => Promise<T>, coalescable = false): Promise<T> {
    const epoch = this.epoch;
    const mine = coalescable ? ++this.gen : 0;
    if (coalescable) epoch.newest = mine;
    else this.epoch = { newest: 0 };
    const run = this.chain.catch(() => {}).then(async () => {
      if (mine !== 0 && mine !== epoch.newest) return undefined as T;
      this.busy = true;
      this.emit('status', { busy: true, ready: true, version: this.version });
      try {
        return await task();
      } finally {
        this.busy = false;
        this.emit('status', { busy: false, ready: true, version: this.version });
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  /**
   * Names the project the next compiles are for. A change of project may be a change of owner, so
   * the private-package catalog is fetched again and pushed to the core again; tarballs already
   * fetched are kept per owner (`localPackageOwners`), so switching between projects of one owner
   * fetches nothing again.
   */
  setProjectContext(projectId: string | null): void {
    if (this.contextProjectId === projectId) return;
    this.contextProjectId = projectId;
    this.packagesPayload = null;
    this.resourcesReady = false;
  }

  private loadPackageCatalog() {
    if (!this.packagesPayload) {
      const parseIndex = async (r: Response, ns: string) => {
        if (!r.ok) return [];
        const list = await r.json();
        if (!Array.isArray(list)) return [];
        return list
          .filter((x: any) => x?.name && x?.version)
          .map((x: any) => {
            const name = String(x.name);
            const version = String(x.version);
            // whose release of the name this is, for the tarball that goes with it
            if (ns === 'local') this.localPackageOwners.set(`${name}@${version}`, String(x._ownerId ?? ''));
            return { namespace: ns, name, version, description: x.description ? String(x.description) : undefined };
          });
      };
      const localIndexUrl = TypstWasmCompiler.LOCAL_PACKAGE_INDEX_URL + (this.contextProjectId ? `?context=${encodeURIComponent(this.contextProjectId)}` : '');
      this.packagesPayload = Promise.all([
        fetch(TypstWasmCompiler.PACKAGE_INDEX_URL)
          .then((r) => parseIndex(r, 'preview'))
          .catch(() => []),
        fetch(localIndexUrl)
          .then((r) => parseIndex(r, 'local'))
          .catch(() => []),
      ]).then(([pub, loc]) => [...loc, ...pub]);
    }
    return this.packagesPayload;
  }

  private async ensureResources() {
    if (this.resourcesReady) return;
    const packages = await this.loadPackageCatalog();
    await this.callEngine('set-packages', { packages });
    performance.mark('typst:resources-pushed');
    this.resourcesReady = true;
  }

  warmResources(): Promise<void> {
    return this.queue(async () => {
      try {
        await this.ready;
        await this.ensureResources();
      } catch {
        // loadProject retries on its own
      }
    }).catch(() => {});
  }

  resetProjectCaches() {
    this.pages = [];
    this.latestHtml = null;
    this.diagnostics = [];
    this.coreDiagnostics = [];
    this.spellDiagnostics = [];
    this.outline = [];
    this.outlineJson = '[]';
    void this.ready
      .then(() =>
        this.queue(async () => {
          this.projectFiles.clear();
          this.decoded.clear();
          this.dirty.clear();
          this.ideHighlightCache.clear();
          this.mainPath = null;
          await this.callEngine('clear');
        }),
      )
      .catch(() => {});
  }

  private mapDiagnostics(raw: any[]): CoreDiagnostic[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((d) => {
      const start = typeof d.start === 'number' ? d.start : (d.range?.start ?? 0);
      const end = typeof d.end === 'number' ? d.end : (d.range?.end ?? start);
      const hasRange = typeof d.start === 'number' && typeof d.end === 'number';
      return {
        start,
        end,
        severity: String(d.severity ?? 'error'),
        message: String(d.message ?? ''),
        path: d.file ?? d.path ?? undefined,
        package: d.package ?? undefined,
        range: hasRange ? { start, end } : d.range,
        hints: Array.isArray(d.hints) ? d.hints : undefined,
      };
    });
  }

  private mergeDiagnostics() {
    this.diagnostics = [...this.coreDiagnostics, ...this.spellDiagnostics];
    this.emit('diagnostics', this.diagnostics);
  }

  /** Debounce spellcheck to an idle pause: a typing burst used to start a
   * full tokenize+ask pass per keystroke (and each pass compiled every .typ
   * file on the IDE engine). */
  private scheduleSpellcheck(delayMs = 350) {
    if (!this.spellcheckConfig?.enabled || !this.spellcheckAsk) {
      this.cancelSpellcheck();
      return;
    }
    if (this.spellcheckTimer !== null) clearTimeout(this.spellcheckTimer);
    this.spellcheckTimer = setTimeout(() => {
      this.spellcheckTimer = null;
      void this.runSpellcheck();
    }, delayMs);
  }

  private cancelSpellcheck() {
    if (this.spellcheckTimer !== null) {
      clearTimeout(this.spellcheckTimer);
      this.spellcheckTimer = null;
    }
    this.spellcheckSeq++;
    if (this.spellDiagnostics.length > 0) {
      this.spellDiagnostics = [];
      this.mergeDiagnostics();
    }
  }

  private async runSpellcheck() {
    const seq = ++this.spellcheckSeq;
    const config = this.spellcheckConfig;
    if (!config?.enabled || !this.spellcheckAsk) {
      if (this.spellDiagnostics.length > 0) {
        this.spellDiagnostics = [];
        this.mergeDiagnostics();
      }
      return;
    }
    await this.ideReady;
    if (seq !== this.spellcheckSeq || this.destroyed) return;
    const askFn = this.spellcheckAsk;
    const dict = new Set(config.personalDictionary.map((w) => w.toLowerCase()));
    const dictVersion = this.spellcheckDictVersion;

    // Forget files that no longer exist.
    for (const path of [...this.spellcheckTokenized.keys()]) {
      if (!this.projectFiles.has(path)) this.spellcheckTokenized.delete(path);
    }
    // Cap the session's dictionary answers so long sessions with many
    // documents do not grow without bound; what is dropped is asked again.
    if (this.spellcheckWords.size > 50000) {
      this.spellcheckWords.clear();
      for (const file of this.spellcheckTokenized.values()) file.pending = new Set(file.words.keys());
    }

    // Tokenize only what changed; ask only what no run has answered.
    const missing: Array<[string, string]> = [];
    const waiting = new Set<SpellcheckFile>();
    for (const [path, bytes] of this.projectFiles) {
      if (!path.endsWith('.typ')) continue;
      let file = this.spellcheckTokenized.get(path);
      if (!file || file.bytes !== bytes) {
        const text = this.textOf(path, bytes);
        while (this.ideHighPending > 0 && seq === this.spellcheckSeq && !this.destroyed) {
          await this.ideChain;
        }
        if (seq !== this.spellcheckSeq || this.destroyed) return;
        // The file's text rides along — as the bytes held, transferred —
        // and the core parses it, incrementally. (This used to lay the
        // whole file out on the IDE engine first — a full compile per
        // file per keystroke, just to find its words.)
        const staged = [new Uint8Array(bytes)];
        const res =
          this.ideStateId !== null
            ? await this.queueIde(() =>
                this.callEngine('spellcheck-tokenize', { path, doc: { staged: 0 } }, 1, staged),
              ).catch(() => null)
            : await this.callEngine('spellcheck-tokenize', { path, doc: { staged: 0 } }, 0, staged).catch(() => null);
        if (seq !== this.spellcheckSeq) return;
        // Not answered (engine busy, state gone): the next pass asks again.
        if (!Array.isArray(res?.data)) continue;
        const offsets: number[] = res.data;
        const words = new Map<string, string>();
        for (let i = 0; i + 1 < offsets.length; i += 2) {
          const word = text.slice(offsets[i], offsets[i + 1]);
          const lower = word.toLowerCase();
          if (word && !dict.has(lower)) words.set(lower, word);
        }
        // A file without prose words is recorded (empty) like any other:
        // its bytes are known, so no pass needs to ask for it again.
        file = { bytes, text, offsets, words, pending: new Set(words.keys()), report: null };
        this.spellcheckTokenized.set(path, file);
      }
      for (const lower of file.pending) {
        // A run interrupted mid-way may have answered some already.
        if (this.spellcheckWords.has(lower)) file.pending.delete(lower);
        else missing.push([lower, file.words.get(lower)!]);
      }
      if (file.pending.size > 0) waiting.add(file);
    }

    if (missing.length > 0) {
      let cursor = 0;
      const lanes = Math.min(8, missing.length);
      await Promise.all(
        Array.from({ length: lanes }, async () => {
          while (seq === this.spellcheckSeq && !this.destroyed) {
            const index = cursor++;
            if (index >= missing.length) return;
            const [lower, word] = missing[index];
            this.spellcheckWords.set(lower, Boolean(await askFn(word, 'en', 'US')));
          }
        }),
      );
      // Every file that was waiting now has all its answers.
      if (seq === this.spellcheckSeq && !this.destroyed) for (const file of waiting) file.pending.clear();
    }
    if (seq !== this.spellcheckSeq || this.destroyed) return;

    // Reports of unchanged files under an unchanged personal dictionary stand.
    const next: CoreDiagnostic[] = [];
    for (const [path, file] of this.spellcheckTokenized) {
      if (!file.report || file.report.dict !== dictVersion) {
        const { text, offsets } = file;
        const items: CoreDiagnostic[] = [];
        for (let i = 0; i + 1 < offsets.length; i += 2) {
          const word = text.slice(offsets[i], offsets[i + 1]);
          const lower = word.toLowerCase();
          if (word && !dict.has(lower) && this.spellcheckWords.get(lower) === false) {
            items.push({
              start: offsets[i],
              end: offsets[i + 1],
              severity: 'misspelling',
              message: word,
              payload: 'en-US',
              path,
              range: { start: offsets[i], end: offsets[i + 1] },
              hints: [],
            });
          }
        }
        file.report = { dict: dictVersion, items };
      }
      next.push(...file.report.items);
    }
    this.spellDiagnostics = next;
    this.mergeDiagnostics();
  }

  /**
   * Compiles the main file, handing the core every file that changed since
   * the last compile in the same request (`sync`), the main one included.
   * That makes an edit one round trip: no invalidate, no host query for a
   * file the core can be given. (A main file this object holds no bytes
   * for is left to the core: it asks the host for it.)
   */
  private async compileCurrent() {
    const path = this.mainPath;
    if (!path) return;
    const sync: Array<{ path: string; text: { staged: number } }> = [];
    // Each file as this object holds it — bytes, not a string to escape
    // into JSON and parse back out — in a copy of its own, since it is
    // transferred.
    const text: Uint8Array[] = [];
    for (const file of this.dirty) {
      const bytes = this.projectFiles.get(file);
      if (bytes) {
        sync.push({ path: file, text: { staged: text.length } });
        text.push(new Uint8Array(bytes));
      }
    }
    this.dirty.clear();
    const request: Record<string, any> = { path, ...(sync.length > 0 ? { sync } : {}), outline: false };
    const isHtml = this.activeFeatures.has('html') && this.previewMode === 'html';
    if (isHtml) {
      const res = await this.callEngine('compile-html', request, 0, text);
      this.coreDiagnostics = this.mapDiagnostics(res.diagnostics);
      this.mergeDiagnostics();
      if (typeof res.html === 'string') {
        this.latestHtml = res.html;
        this.emit('html', res.html);
      }
    } else {
      const res = await this.callEngine('compile', request, 0, text);
      this.coreDiagnostics = this.mapDiagnostics(res.diagnostics);
      this.mergeDiagnostics();
      if (Array.isArray(res.pageDims)) {
        this.pages = res.pageDims.map((dim: any, index: number) => ({
          index,
          width: dim.width,
          height: dim.height,
        }));
        this.pagesSeq++;
        this.emit('pages', this.pages);
      }
      this.checkMemory(res.same === false);
      // The outline no longer rides with the compile (see `outline: false`
      // above); it is fetched on a debounce so typing does not pay it and
      // the pane lags only by that much.
      this.scheduleOutline();
    }
  }

  /** Reschedules the debounced outline refresh: the compile answer skipped
   * the outline, so this is what keeps the outline pane current, one short
   * idle away from the keystroke that changed it. */
  private scheduleOutline() {
    if (this.outlineTimer !== null) clearTimeout(this.outlineTimer);
    this.outlineTimer = setTimeout(() => {
      this.outlineTimer = null;
      if (this.destroyed || this.mainPath === null) return;
      void this.callEngine('outline')
        .then((res: any) => this.setOutline(res?.entries))
        .catch(() => {});
    }, 150);
  }

  /** Announces the outline when it changed (it is only news then). */
  private setOutline(entries: any) {
    if (!Array.isArray(entries)) return;
    const json = JSON.stringify(entries);
    if (json === this.outlineJson) return;
    this.outlineJson = json;
    this.outline = entries;
    this.emit('outline', this.outline);
  }

  private async prewarmIdeHighlight(path: string): Promise<void> {
    await this.ideReady;
    if (this.destroyed || this.ideStateId === null) return;
    const bytes = this.projectFiles.get(path);
    if (!bytes) return;
    const text = this.textOf(path, bytes);
    const cached = this.ideHighlightCache.get(path);
    if (cached && cached.text === text) return;
    const res = await this.queueIde(
      () => this.callEngine('highlight', { path, doc: text }, 1),
      true,
    ).catch(() => null);
    if (Array.isArray(res?.data)) {
      this.ideHighlightCache.set(path, { text, data: res.data });
    }
  }

  async loadProject(files: Array<{ name: string; content: string | Uint8Array; mime?: string }>, mainName: string) {
    const enc = new TextEncoder();
    for (const file of files) {
      this.projectFiles.set(file.name, typeof file.content === 'string' ? enc.encode(file.content) : file.content);
    }
    this.mainPath = mainName;
    this.ideHighlightCache.clear();
    this.spellcheckTokenized.clear();
    this.cancelSpellcheck();
    // Prewarm IDE highlighting on worker 1 simultaneously with worker 0's
    // compileCurrent(); worker 1 has its own isolated WASM memory.
    void this.prewarmIdeHighlight(mainName);
    this.emit('projectFiles', undefined);
    this.scheduleSpellcheck(250);
    await this.ready;
    if (!this.compileStarted) {
      this.compileStarted = true;
      performance.mark('typst:compile-start');
    }
    this.contentRevN++;
    return this.queue(async () => {
      await this.callEngine('clear');
      void this.ensureResources().catch(() => {});
      this.projectFiles.clear();
      for (const file of files) {
        const bytes = typeof file.content === 'string' ? enc.encode(file.content) : file.content;
        this.projectFiles.set(file.name, bytes);
        if (FONT_EXT_RE.test(file.name) && this.stateId !== null) {
          await this.roundtrip({ type: 'addFont', state: this.stateId, data: bytes }).catch(() => {});
        }
      }
      this.mainPath = mainName;
      // Every text file is handed to the core with the first compile
      // (`sync`): it then asks the host only for what is binary, packaged
      // or a font — not once per file in the project.
      this.dirty.clear();
      for (const file of files) {
        if (typeof file.content === 'string') this.dirty.add(file.name);
      }
      // A loaded document's working set is the baseline the memory
      // backstop measures growth from.
      this.footprint = 0;
      this.settled = false;
      await this.compileCurrent();
      performance.mark('typst:project-loaded');
    });
  }

  async syncFile(path: string, content: string, options?: { setMain?: boolean }) {
    const normalized = content.replace(/\r\n?/g, '\n');
    this.projectFiles.set(path, new TextEncoder().encode(normalized));
    this.dirty.add(path);
    if (options?.setMain) this.mainPath = path;
    void this.runSpellcheck();
    await this.ready;
    if (!this.compileStarted) {
      this.compileStarted = true;
      performance.mark('typst:compile-start');
    }
    this.contentRevN++;
    return this.queue(async () => {
      await this.compileCurrent();
      this.emit('synced', { path });
    }, true);
  }

  async deleteFile(path: string) {
    await this.ready;
    return this.queue(async () => {
      if (!this.projectFiles.has(path)) return;
      this.projectFiles.delete(path);
      await this.callEngine('invalidate', { path });
      if (this.mainPath && this.mainPath !== path) {
        await this.compileCurrent();
      }
    });
  }

  async applyEdits(path: string, edits: CoreEdit[]) {
    const existing = this.projectFiles.get(path);
    let text = existing ? this.textOf(path, existing) : '';
    const norm = edits.map((e) => ({
      from: e.from ?? e.range.start,
      to: e.to ?? e.range.end,
      insert: e.insert ?? e.replacement ?? e.text ?? '',
    }));
    const sorted = [...norm].sort((a, b) => b.from - a.from);
    for (const e of sorted) {
      text = text.slice(0, e.from) + e.insert + text.slice(e.to);
    }
    this.projectFiles.set(path, new TextEncoder().encode(text));
    // Marked before the compile is queued, so that a compile this one is
    // coalesced into still hands the core this file.
    this.dirty.add(path);
    void this.runSpellcheck();
    await this.ready;
    if (!this.compileStarted) {
      this.compileStarted = true;
      performance.mark('typst:compile-start');
    }
    this.contentRevN++;
    return this.queue(async () => {
      await this.compileCurrent();
      this.emit('edited', { path, edits });
    }, true);
  }

  async request(name: string, args: any = {}) {
    await this.ready;
    return this.queue(() => this.callEngine(name, args));
  }

  async autocomplete(path: string, cursor: number, explicit: boolean) {
    const res = await this.request('autocomplete', { path, cursor, explicit });
    return res?.result ?? null;
  }

  async tooltip(path: string, cursor: number, side = 1) {
    const res = await this.request('tooltip', { path, cursor, side });
    return res?.html ? { html: String(res.html) } : null;
  }

  async highlight(path: string, docText?: string) {
    await this.ideReady;
    const bytes = docText === undefined ? this.projectFiles.get(path) : undefined;
    const text = docText ?? (bytes ? this.textOf(path, bytes) : undefined);
    if (this.ideStateId !== null && text !== undefined) {
      const cached = this.ideHighlightCache.get(path);
      if (cached && cached.text === text) {
        return { data: cached.data };
      }
      const res = await this.queueIde(async () => {
        const hit = this.ideHighlightCache.get(path);
        if (hit && hit.text === text) return { data: hit.data };
        // The text rides along; the core parses it. No compile is involved.
        return this.callEngine('highlight', { path, doc: text }, 1);
      }, true).catch(() => null);
      if (Array.isArray(res?.data)) {
        this.ideHighlightCache.set(path, { text, data: res.data });
        return { data: res.data };
      }
    }
    // No IDE engine (or its answer was lost): the main state parses it.
    const res = await this.request('highlight', text === undefined ? { path } : { path, doc: text });
    return { data: Array.isArray(res?.data) ? res.data : [] };
  }

  async tags() {
    return { names: TYPST_TAG_NAMES };
  }

  setSpellcheckAsk(fn: ((word: string, lang: string, region: string) => Promise<boolean> | boolean) | null) {
    this.spellcheckAsk = fn;
  }

  setEditorFile(_path: string | null) {
    // Kept for API compatibility
  }

  hasCoreFile(path: string): boolean {
    return this.projectFiles.has(path);
  }

  configureSpellCheckEarly(enabled: boolean, personalDictionary: string[]) {
    this.setSpellcheckConfig(enabled, personalDictionary);
  }

  async configureSpellCheck(enabled: boolean, personalDictionary: string[]) {
    this.setSpellcheckConfig(enabled, personalDictionary);
    return this.runSpellcheck();
  }

  private setSpellcheckConfig(enabled: boolean, personalDictionary: string[]) {
    if (this.spellcheckConfig?.personalDictionary.join('\n') !== personalDictionary.join('\n')) {
      this.spellcheckDictVersion++;
    }
    this.spellcheckConfig = { enabled, personalDictionary };
  }

  private mapJumpTarget(target: any) {
    if (!target) return null;
    if (target.tag === 'file' && target.val) {
      return { kind: 'source' as const, path: String(target.val.path), pos: Number(target.val.pos) };
    }
    if (target.tag === 'url' && target.val) {
      return { kind: 'url' as const, url: String(target.val) };
    }
    if (target.tag === 'position' && target.val) {
      return {
        kind: 'position' as const,
        index: Number(target.val.index ?? target.val.page ?? 0),
        ...target.val,
      };
    }
    return target;
  }

  async definition(path: string, cursor: number, side = 1) {
    const res = await this.request('definition', { path, cursor, side });
    return this.mapJumpTarget(res?.target);
  }

  async references() {
    const res = await this.request('references', {});
    return res ?? { list: [], split: null };
  }

  async jumpFromCursor(path: string, cursor: number): Promise<Array<any>> {
    const normalize = (positions: any[]) =>
      positions.map((pos: any) =>
        pos && typeof pos === 'object' && !pos.kind && typeof pos.page === 'number'
          ? { kind: 'paged', index: pos.page, x: pos.x, y: pos.y }
          : pos,
      );

    const res = await this.request('jump-from-cursor', { path, cursor });
    if (Array.isArray(res?.positions) && res.positions.length > 0) {
      return normalize(res.positions);
    }

    // Fallback when cursor sits on a code expression like `#lorem(40)` whose
    // AST leaf span doesn't match the laid-out frame span: probe nearby
    // anchors on the current line (e.g. `#`, `(`, end of call) and then the
    // nearest preceding non-empty lines (e.g. `= Conclusion`).
    const raw = this.projectFiles.get(path.replace(/^\/+/, ''));
    const text = raw ? new TextDecoder().decode(raw) : null;
    if (!text) return [];

    const lineStart = text.lastIndexOf('\n', Math.max(0, cursor - 1)) + 1;
    const rawLineEnd = text.indexOf('\n', cursor);
    const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
    const candidates: number[] = [];

    const line = text.slice(lineStart, lineEnd);
    const hashIdx = line.indexOf('#');
    if (hashIdx >= 0) candidates.push(lineStart + hashIdx);
    const parenIdx = line.indexOf('(');
    if (parenIdx >= 0) candidates.push(lineStart + parenIdx);
    if (lineEnd > lineStart) candidates.push(lineEnd - 1);

    let prevEnd = lineStart - 1;
    for (let step = 0; step < 3 && prevEnd > 0; step++) {
      const prevStart = text.lastIndexOf('\n', prevEnd - 1) + 1;
      const prevLine = text.slice(prevStart, prevEnd).trimEnd();
      if (prevLine.trim().length > 0) {
        candidates.push(prevStart + Math.max(0, prevLine.length - 1));
        break;
      }
      prevEnd = prevStart - 1;
    }

    for (const pos of candidates) {
      if (pos === cursor || pos < 0 || pos > text.length) continue;
      const retry = await this.request('jump-from-cursor', { path, cursor: pos });
      if (Array.isArray(retry?.positions) && retry.positions.length > 0) {
        return normalize(retry.positions);
      }
    }
    return [];
  }

  async jumpFromClick(payload: any) {
    if (payload?.kind === 'html') return null;
    const res = await this.request('jump-from-click', {
      page: payload?.index ?? payload?.page ?? 0,
      x: payload?.x ?? 0,
      y: payload?.y ?? 0,
    });
    return this.mapJumpTarget(res?.target);
  }

  async eval(expr: string) {
    const res = await this.request('evaluate', { expr });
    return res?.value ?? null;
  }

  getPages() {
    return this.pages;
  }

  /** Counts the page lists published: equal values mean the same list. */
  getPagesRevision(): number {
    return this.pagesSeq;
  }

  /**
   * Fingerprints of what a raster of the given pages draws, in the latest
   * document (zero-indexed; `null` for a page it does not have). While a
   * page's fingerprint is unchanged, its pixels cannot have moved. The
   * core hashes a page when it is first asked for, once per document: a
   * compile itself hashes nothing, so ask about the pages on screen, not
   * all of them. `null` altogether when there is no document.
   */
  async pageFingerprints(pages: number[]): Promise<Array<string | null> | null> {
    const res = await this.callEngine('fingerprints', { pages });
    return Array.isArray(res?.hashes) ? res.hashes : null;
  }

  getContentRevision() {
    return this.contentRevN;
  }

  getContentRev() {
    return this.contentRevN;
  }

  getPreviewHtml() {
    return this.latestHtml;
  }

  getPreviewMode() {
    return this.previewMode;
  }

  isBusy() {
    return this.busy;
  }

  getDiagnostics() {
    return this.diagnostics;
  }

  getMisspellings(path?: string): Array<{ start: number; end: number; payload?: string; severity: string; message: string }> {
    return this.diagnostics
      .filter((d) => d.severity === 'misspelling' && d.range && (!path || d.path === path))
      .map((d) => ({
        start: d.range!.start,
        end: d.range!.end,
        payload: d.payload,
        severity: d.severity,
        message: d.message,
      }));
  }

  getLintDiagnostics(path?: string): CoreDiagnostic[] {
    return this.diagnostics.filter((d) => d.severity !== 'misspelling' && d.range && (!path || d.path === path));
  }

  getErrorDiagnostics(): CoreDiagnostic[] {
    return this.diagnostics.filter(
      (d) => d.severity !== 'misspelling' && d.severity !== 'warning' && d.severity !== 'hint',
    );
  }

  getOutline() {
    return this.outline;
  }

  getLatestHtml() {
    return this.latestHtml;
  }

  getSpellcheckConfig() {
    return this.spellcheckConfig;
  }

  async setPreviewMode(mode: 'paged' | 'html'): Promise<void> {
    this.previewMode = mode;
    await this.ready;
    return this.queue(() => this.compileCurrent());
  }

  async setFeatures(features: string[]): Promise<void> {
    this.activeFeatures = new Set(features);
    await this.ready;
    if (this.mainPath) {
      return this.queue(() => this.compileCurrent());
    }
  }

  async forceRecompile(path?: string, content?: string): Promise<void> {
    await this.ready;
    return this.queue(async () => {
      if (path !== undefined && content !== undefined) {
        const normalized = content.replace(/\r\n?/g, '\n');
        this.projectFiles.set(path, new TextEncoder().encode(normalized));
        this.dirty.add(path);
        this.mainPath = path;
      }
      await this.compileCurrent();
    });
  }

  async renderPage(index: number, zoom: number): Promise<{ data: Uint8Array; width: number; height: number }> {
    await this.ready;
    await this.awaitRevive(0);
    if (this.stateId === null) throw new Error('Typst fleet state not initialized.');
    const buffer: ArrayBuffer = await this.roundtrip({
      type: 'render',
      state: this.stateId,
      index,
      ppi: Math.max(18, Math.round(72 * zoom)),
    });
    const dv = new DataView(buffer);
    const width = dv.getUint32(4, true);
    const height = dv.getUint32(8, true);
    return { data: new Uint8Array(buffer, 24), width, height };
  }

  async exportDocument(args: {
    format: 'pdf' | 'png' | 'svg' | 'html';
    basename?: string;
    standards?: string[];
    tagged?: boolean;
    pretty?: boolean;
    ranges?: Array<{ start: number; end: number }>;
    ppi?: number;
  }): Promise<{ data: Uint8Array; mime: string }> {
    await this.ready;
    return this.queue(async () => {
      await this.ensureResources();
      if (args.format === 'html') {
        const res = await this.callEngine('compile-html', { path: this.mainPath ?? 'main.typ' });
        if (typeof res?.html === 'string') {
          return { data: new TextEncoder().encode(res.html), mime: 'text/html' };
        }
        if (this.latestHtml) {
          return { data: new TextEncoder().encode(this.latestHtml), mime: 'text/html' };
        }
        throw new Error('Failed to export HTML');
      }
      await this.awaitRevive(0);
    if (this.stateId === null) throw new Error('Typst fleet state not initialized.');
      if (args.format === 'pdf') {
        const buf: ArrayBuffer = await this.roundtrip({
          type: 'export',
          state: this.stateId,
          request: JSON.stringify({
            op: 'export-pdf',
            standards: args.standards ?? [],
            tagged: args.tagged ?? true,
          }),
        });
        return { data: new Uint8Array(buf), mime: 'application/pdf' };
      }
      const totalPages = Math.max(this.pages.length, 1);
      const pageNumbers: number[] = [];
      for (const r of args.ranges ?? [{ start: 1, end: totalPages }]) {
        const start = Math.max(1, r.start);
        const end = Math.min(totalPages, r.end);
        for (let p = start; p <= end; p++) pageNumbers.push(p);
      }
      if (pageNumbers.length === 0) pageNumbers.push(1);

      // The pool boots on the first multi-page export and stays warm.
      const pool = args.format === 'png' && pageNumbers.length > 1 ? await this.ensurePool() : 0;
      if (pool > 0) {
        for (let i = 2; i < this.engineWorkers.length; i++) {
          this.engineWorkers[i].postMessage({ type: 'pool' });
        }
        try {
          const entries: Array<{ page: number; buffer: ArrayBuffer }> = await this.roundtrip({
            type: 'exportBatch',
            state: this.stateId,
            request: JSON.stringify({ pages: pageNumbers, ppi: args.ppi ?? 144 }),
          });
          const base = args.basename ?? 'document';
          const zip = buildStoredZip(
            entries.map((e) => ({ name: `${base}-${e.page}.png`, data: new Uint8Array(e.buffer) })),
          );
          return { data: zip, mime: 'application/zip' };
        } finally {
          try {
            this.engineWorkers[0]?.postMessage({ type: 'poolRelease' });
          } catch {}
        }
      }

      const op = args.format === 'svg' ? 'export-svg' : 'export-png';
      if (pageNumbers.length === 1) {
        const buf: ArrayBuffer = await this.roundtrip({
          type: 'export',
          state: this.stateId,
          request: JSON.stringify({
            op,
            page: pageNumbers[0],
            ppi: args.ppi ?? 144,
            pretty: args.pretty ?? false,
          }),
        });
        return {
          data: new Uint8Array(buf),
          mime: args.format === 'svg' ? 'image/svg+xml' : 'image/png',
        };
      }

      const base = args.basename ?? 'document';
      const ext = args.format === 'svg' ? 'svg' : 'png';
      const zipEntries: Array<{ name: string; data: Uint8Array }> = [];
      for (const page of pageNumbers) {
        const buf: ArrayBuffer = await this.roundtrip({
          type: 'export',
          state: this.stateId,
          request: JSON.stringify({
            op,
            page,
            ppi: args.ppi ?? 144,
            pretty: args.pretty ?? false,
          }),
        });
        zipEntries.push({ name: `${base}-${page}.${ext}`, data: new Uint8Array(buf) });
      }
      return { data: buildStoredZip(zipEntries), mime: 'application/zip' };
    });
  }

  destroy() {
    this.destroyed = true;
    if (this.warmUpTimer !== null) clearTimeout(this.warmUpTimer);
    if (this.outlineTimer !== null) clearTimeout(this.outlineTimer);
    if (this.stateId !== null && this.engineWorkers[0]) {
      try {
        this.engineWorkers[0].postMessage({ type: 'drop', state: this.stateId });
      } catch {}
    }
    if (this.ideStateId !== null && this.engineWorkers[1]) {
      try {
        this.engineWorkers[1].postMessage({ type: 'drop', state: this.ideStateId });
      } catch {}
    }
    this.engineWorkers.forEach((w) => {
      w.terminate();
    });
    this.acceptor?.terminate();
    this.ideAcceptor?.terminate();
    this.engineWorkers = [];
    this.acceptor = null;
    this.ideAcceptor = null;
    this.memory = null;
    this.ideMemory = null;
    const error = new Error('Typst compiler was destroyed.');
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.listeners.clear();
  }
}

let sharedCompiler: TypstWasmCompiler | null = null;
let sharedVersion: string | undefined;

export function bootSharedCompiler(version?: string): TypstWasmCompiler {
  if (!sharedCompiler || (version && sharedVersion && version !== sharedVersion)) {
    sharedCompiler?.destroy();
    sharedVersion = version;
    sharedCompiler = new TypstWasmCompiler(version);
  }
  return sharedCompiler;
}

export function restartSharedCompiler(version?: string): TypstWasmCompiler {
  sharedCompiler?.destroy();
  sharedVersion = version;
  sharedCompiler = new TypstWasmCompiler(version);
  return sharedCompiler;
}
