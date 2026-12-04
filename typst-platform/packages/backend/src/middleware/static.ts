import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { extname, join } from 'node:path';
import type { MiddlewareHandler } from 'hono';

/**
 * The files of the frontend's build, as the backend serves them.
 *
 * Nothing is compressed while a request waits: a big file's gzip is made once, beside it,
 * before the server listens (`.gz`, as web servers expect), and a small file's when it is first
 * read. Small files are kept in memory, within a budget of bytes; the rest are handed to the
 * runtime, which streams them from the disk. The type of a file is the runtime's guess from its
 * extension. Behind the proxy none of the compressible half is used at all: the proxy
 * compresses (deploy/Caddyfile), and the backend leaves it to.
 *
 * (Before: every file was read into memory and gzipped on its first request, on the event loop,
 * in a cache of 200 entries that dropped the oldest — so the 27.7 MB compiler, whenever it fell
 * out, was gzipped again: a third of a second during which nothing else was served.)
 */
const COMPRESSIBLE = new Set(['.wasm', '.js', '.css', '.svg', '.json', '.html']);
/** Files up to this size are kept in memory. */
const SMALL_BYTES = 64 * 1024;
/** How much the files in memory may come to, in all; the least recently read go first. */
const MEMORY_BUDGET = 4 * 1024 * 1024;
const GZIP_MIN_BYTES = 1024;
/** A file that may change is looked at again at most this often. */
const RECHECK_MS = 1000;

const SPA_PREFIXES = ['/', '/project/', '/preview/', '/folder/', '/settings', '/team', '/signin', '/signup', '/forgot', '/reset', '/invitation/'];

interface Entry {
  size: number;
  mtimeMs: number;
  type: string;
  etag: string;
  /** Under /assets/: named by its content, never changed — looked at once, then never again. */
  immutable: boolean;
  checkedAt: number;
  /** A small file, in memory. */
  body: Buffer | null;
  /** A small file's gzip, in memory. */
  gzip: Buffer | null;
  /** A big file's gzip, beside it on the disk. */
  gzipPath: string | null;
}

/**
 * The one gzip of a big file: beside it, made now if it is missing or older than the file, and
 * skipped without a word where the directory cannot be written (the file is then served as it
 * is, and the proxy in front compresses).
 */
function gzipBeside(path: string, mtimeMs: number): string | null {
  const target = `${path}.gz`;
  try {
    const gz = statSync(target);
    if (gz.size > 0 && gz.mtimeMs >= mtimeMs) return target;
  } catch {
    /* not there yet */
  }
  try {
    writeFileSync(target, gzipSync(readFileSync(path)));
    return target;
  } catch {
    return null;
  }
}

/** Before the server listens: the gzip of every big compressible file of the build, once per build. */
function precompress(dir: string): void {
  const walk = (at: string): void => {
    for (const item of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, item.name);
      if (item.isDirectory()) walk(path);
      else if (COMPRESSIBLE.has(extname(path).toLowerCase())) {
        try {
          const st = statSync(path);
          if (st.size > GZIP_MIN_BYTES) gzipBeside(path, st.mtimeMs);
        } catch {
          /* gone already */
        }
      }
    }
  };
  try {
    walk(dir);
  } catch {
    /* no build here: the proxy serves the frontend, or there is none */
  }
}

export function staticFiles(frontendDist: string): MiddlewareHandler {
  const files = new Map<string, Entry>();
  let inMemory = 0;

  /** The entry for a file that exists: read again only if it has changed. Null if there is no such file. */
  const entryFor = (path: string, immutable: boolean): Entry | null => {
    const known = files.get(path);
    const now = Date.now();
    if (known && (immutable || now - known.checkedAt < RECHECK_MS)) {
      // a file in memory that was just asked for is the last to go
      if (known.body) {
        files.delete(path);
        files.set(path, known);
      }
      return known;
    }
    let size: number;
    let mtimeMs: number;
    try {
      const st = statSync(path);
      if (!st.isFile()) throw new Error('not a file');
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      return null;
    }
    if (known && known.size === size && known.mtimeMs === mtimeMs) {
      known.checkedAt = now;
      return known;
    }
    if (known?.body) inMemory -= known.body.length; // its bytes are about to be read again
    files.delete(path);
    const compressible = COMPRESSIBLE.has(extname(path).toLowerCase()) && size > GZIP_MIN_BYTES;
    const small = size <= SMALL_BYTES;
    const entry: Entry = {
      size,
      mtimeMs,
      type: Bun.file(path).type ?? 'application/octet-stream',
      etag: `"${size.toString(16)}-${Math.round(mtimeMs).toString(16)}"`,
      immutable,
      checkedAt: now,
      body: small ? readFileSync(path) : null,
      gzip: null,
      gzipPath: !small && compressible ? gzipBeside(path, mtimeMs) : null,
    };
    if (small && compressible) entry.gzip = gzipSync(entry.body!);
    // what it brings in is given room: the files in memory that were asked for longest ago go
    const added = entry.body?.length ?? 0;
    for (const [other, held] of files) {
      if (inMemory + added <= MEMORY_BUDGET) break;
      if (held.body) {
        inMemory -= held.body.length;
        files.delete(other);
      }
    }
    inMemory += added;
    files.set(path, entry);
    return entry;
  };

  const isolate = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };

  precompress(frontendDist);

  return async (c, next) => {
    const pathname = c.req.path;
    const underAssets = pathname.startsWith('/assets/');
    let filePath = join(frontendDist, pathname === '/' ? 'index.html' : pathname);
    let entry = entryFor(filePath, underAssets);

    if (!entry) {
      if (underAssets) {
        // Missing assets fall through to dynamic asset handler
        return next();
      }
      const isSpa = pathname === '/admin' || SPA_PREFIXES.some((prefix) => (prefix === '/' ? pathname === '/' : pathname.startsWith(prefix)));
      if (isSpa) {
        filePath = join(frontendDist, 'index.html');
        entry = entryFor(filePath, false);
      } else {
        return next();
      }
    }
    if (!entry) return next();

    const headers: Record<string, string> = {
      ETag: entry.etag,
      'Cache-Control': underAssets ? 'public, max-age=31536000, immutable' : 'no-cache',
      // Origin is appended to this by the header middleware, on every response (app.ts)
      Vary: 'Accept-Encoding',
      ...isolate,
    };

    if (c.req.header('if-none-match') === entry.etag) {
      return new Response(null, { status: 304, headers });
    }

    headers['Content-Type'] = entry.type;
    // The backend compresses only what it answers itself: what goes through the proxy, the
    // proxy compresses (it says so with its mark), and compressing it twice would cost for nothing.
    const direct = !c.req.header('x-forwarded-proto');
    const gzipped = direct && entry.gzip && /\bgzip\b/.test(c.req.header('accept-encoding') || '');
    const gzippedFile = direct && entry.gzipPath && /\bgzip\b/.test(c.req.header('accept-encoding') || '');
    if (gzipped || gzippedFile) headers['Content-Encoding'] = 'gzip';
    const body = gzipped ? entry.gzip : entry.body ?? Bun.file(gzippedFile ? entry.gzipPath : filePath);
    return new Response(body as BodyInit, { status: 200, headers });
  };
}
