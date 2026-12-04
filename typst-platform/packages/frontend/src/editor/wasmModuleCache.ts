/**
 * IndexedDB cache for compiled compiler-core WebAssembly modules — migrated
 * from the local instance's boot layer, adapted to a plain helper instead of
 * a `WebAssembly.compileStreaming` monkeypatch (this app owns its boot path).
 *
 * The ~30 MB core is compiled on every page load: `compileStreaming` runs even
 * when the bytes come from the HTTP cache, costing Safari seconds of CPU per
 * load. Compiled modules are structured-cloneable, so they memoize in
 * IndexedDB keyed by the core URL: a repeat boot restores the module in ~ms
 * and the abandoned fetch body is cancelled (the 30 MB download is skipped
 * too). Cores are immutably hash-named, so a URL's cached module can never go
 * stale. Every step is guarded — private mode, no IndexedDB, clone rejection —
 * and any failure falls back to the native compile path.
 */

/** Only same-origin, fleet core URLs are cacheable. */
const CORE_RE = /^\/assets\/tw-fleet\/typst_fleet_core_bg\.wasm$/;
const DB_NAME = 'typst-wasm-modules';

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** One shared IndexedDB handle; resolves null when unavailable (private mode etc.). */
function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('modules');
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => resolve(null);
      rq.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    if (!db) return reject(new Error('wasm module cache unavailable'));
    try {
      const tx = db.transaction('modules', mode);
      const rq = run(tx.objectStore('modules'));
      tx.oncomplete = () => resolve(rq.result as T);
      tx.onerror = () => reject(tx.error ?? new Error('wasm module cache tx failed'));
      tx.onabort = () => reject(tx.error ?? new Error('wasm module cache tx aborted'));
    } catch (e) {
      reject(e instanceof Error ? e : new Error('wasm module cache failed'));
    }
  }));
}

/** Parallel boots compiling the same core share one job. */
const inflight = new Map<string, Promise<WebAssembly.Module>>();

/**
 * Compile the core fetched from the known `url` (through the promise-parked
 * or fresh `source` Response) via the IndexedDB module cache. Cache hits
 * cancel the abandoned response body; misses compile natively and store the
 * module best-effort. Anything unexpected degrades to a plain compile.
 */
export function compileCoreCached(url: string, source: Promise<Response> | Response): Promise<WebAssembly.Module> {
  let key: string | null = null;
  try {
    const parsed = new URL(url, location.href);
    if (parsed.origin === location.origin && CORE_RE.test(parsed.pathname)) key = parsed.href;
  } catch { /* unparseable — compile normally */ }
  if (!key) return WebAssembly.compileStreaming(source);
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = (async () => {
    try {
      const hit = await idb<unknown>('readonly', (s) => s.get(key));
      if (hit instanceof WebAssembly.Module) {
        try {
          const res = await source;
          await res.body?.cancel();
        } catch { /* body already consumed or source failed — the module is what matters */ }
        return hit;
      }
    } catch { /* cache unavailable — compile normally */ }
    const res = await source;
    const mod = await WebAssembly.compileStreaming(res);
    idb('readwrite', (s) => s.put(mod, key)).catch(() => { /* best effort */ });
    return mod;
  })();
  inflight.set(key, job);
  return job.finally(() => {
    if (inflight.get(key) === job) inflight.delete(key);
  });
}
