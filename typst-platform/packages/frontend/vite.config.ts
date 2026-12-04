import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Content types for the boot assets served from public/ (see
 * serveBootAssets). Extension-keyed, matching what the backend static
 * server sends for the same files.
 */
const BOOT_MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
  '.dic': 'text/plain',
  '.aff': 'text/plain',
  // The wasm core fetches these raw and unpacks them itself; the bytes must
  // arrive exactly as stored on disk (see Content-Encoding note below).
  '.gz': 'application/gzip',
  '.mpk': 'application/octet-stream',
};

/**
 * Serve the boot assets (core wasm, workers, fonts, package bundles) from
 * public/ with the backend's response headers, bypassing vite's static
 * middleware entirely.
 *
 * Two dev-only failures this eliminates:
 * 1. sirv content-encodes `.gz` paths (`Content-Encoding: gzip`), so the
 *    browser transparently decompressed the @preview package bundles and
 *    the core's gunzip failed ("invalid gzip header") — every project
 *    importing a package silently rendered zero pages.
 * 2. sirv sends `Cache-Control: no-cache`, re-downloading the ~32MB wasm
 *    on every reload, and it only applies server.headers on some serving
 *    paths — the module workers require the response to carry
 *    Cross-Origin-Embedder-Policy itself, or they are blocked outright.
 *
 * The backend serves these trees with COOP/COEP/CORP and caches the hashed
 * assets immutably; mirror that.
 */
function serveBootAssets(): Plugin {
  return {
    name: 'serve-boot-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let url: string;
        try {
          url = decodeURIComponent((req.url || '').split('?')[0]);
        } catch {
          return next();
        }
        if (!url.startsWith('/assets/') && !url.startsWith('/preview/')) return next();
        const root = server.config.publicDir;
        const file = path.resolve(root, '.' + url);
        const notFound = () => {
          // Missing boot assets must not fall through to the SPA fallback:
          // an index.html body behind a 200 poisons everything that parses
          // these paths as bytes (worker scripts, wasm, tars, fonts).
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('not found');
        };
        // Only real files inside public/ — no traversal, no backend-only
        // sidecars (.mime) or OS noise.
        if (!file.startsWith(root + path.sep) || /\.(mime|DS_Store)$/i.test(url)) {
          notFound();
          return;
        }
        stat(file)
          .then((info) => {
            if (!info.isFile()) {
              notFound();
              return;
            }
            const type = BOOT_MIME[url.slice(url.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream';
            return readFile(file).then((data) => {
              res.writeHead(200, {
                'Content-Type': type,
                'Content-Length': data.byteLength,
                // Hashed assets, backend parity: cache immutably. The entry
                // document (index.html) is served by vite itself and stays
                // uncacheable, so new hashes are always picked up.
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Cross-Origin-Opener-Policy': 'same-origin',
                'Cross-Origin-Embedder-Policy': 'require-corp',
                'Cross-Origin-Resource-Policy': 'cross-origin',
              });
              res.end(data);
            });
          })
          .catch(async () => {
            if (url.startsWith('/assets/fonts/')) {
              try {
                const upstream = await fetch(`http://localhost:8070${req.url}`);
                if (upstream.ok) {
                  const buf = Buffer.from(await upstream.arrayBuffer());
                  res.writeHead(200, {
                    'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
                    'Content-Length': buf.byteLength,
                    'Cache-Control': 'public, max-age=31536000, immutable',
                    'Cross-Origin-Opener-Policy': 'same-origin',
                    'Cross-Origin-Embedder-Policy': 'require-corp',
                    'Cross-Origin-Resource-Policy': 'cross-origin',
                  });
                  res.end(buf);
                  return;
                }
              } catch {
                // Fall through to 404 if backend is unavailable
              }
            }
            notFound();
          });
      });
    },
  };
}

/**
 * Serve the prebuilt app (dist/) for document requests and hashed build
 * chunks, falling back to the dev transform pipeline when dist is stale.
 *
 * Why: the dev module graph is one un-bundled ES module per source file —
 * hundreds of waterfall requests that Chrome's transform cache mostly hides
 * but Safari/WebKit and Firefox pay for in full on every load (~100-300ms
 * over GT, which ships a single bundle). Serving the built app removes the
 * tax: the document is one HTML file referencing a few hashed chunks, the
 * same shape GT's server sends.
 *
 * Freshness rule: dist/index.html must be newer than every file under
 * src/ and the root index.html. Touching any source flips documents back
 * to the dev transform automatically (so edits are never shadowed by a
 * stale bundle) until the next `bun run build` — or run `bun run dev:watch` to
 * keep dist continuously rebuilt. `?dev=1` forces the dev pipeline (HMR,
 * per-module transforms) for a single load regardless.
 *
 * /assets/*: files that exist in public/assets (core wasm, workers, fonts,
 * packages) are served by serveBootAssets straight from public/ — always
 * fresh, no rebuild needed. Only the build's hashed chunks (which exist
 * solely in dist/) are served from here, immutable.
 */
function serveBuiltApp(): Plugin {
  const root = process.cwd();
  const distDir = path.resolve(root, 'dist');
  const publicDir = path.resolve(root, 'public');
  let checkedAt = 0;
  let cachedFresh = false;
  /** Is dist/index.html newer than every source file? Cached briefly. */
  const distFresh = async (): Promise<boolean> => {
    if (Date.now() - checkedAt < 1200) return cachedFresh;
    checkedAt = Date.now();
    const built = await stat(path.join(distDir, 'index.html')).catch(() => null);
    if (!built?.isFile()) return (cachedFresh = false);
    let newest = built.mtimeMs;
    let stale = false;
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(p);
        else {
          const info = await stat(p).catch(() => null);
          if (!info || info.mtimeMs > newest) {
            stale = true;
            return;
          }
        }
      }
    };
    await Promise.all([
      walk(path.resolve(root, 'src')),
      stat(path.resolve(root, 'index.html'))
        .then((info) => {
          if (info.mtimeMs > newest) stale = true;
        })
        .catch(() => {}),
    ]);
    return (cachedFresh = !stale);
  };
  return {
    name: 'serve-built-app',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' || !req.url) return next();
        const query = new URLSearchParams(req.url.split('?')[1] ?? '');
        let url: string;
        try {
          url = decodeURIComponent(req.url.split('?')[0]);
        } catch {
          return next();
        }
        if (url === '/setup' || url === '/reset' || url.startsWith('/invitation/')) return next();
        // `?dev=1`: an explicit single-load escape hatch to the dev pipeline.
        if (query.get('dev') === '1') return next();
        if (url.startsWith('/assets/')) {
          // Hashed build chunks only: anything public/assets owns goes to
          // serveBootAssets (next), so boot assets never depend on a rebuild.
          const publicTwin = path.resolve(publicDir, '.' + url);
          const distFile = path.resolve(distDir, '.' + url);
          if (!distFile.startsWith(distDir + path.sep)) return next();
          // Is public/assets the owner of this path? (ENOENT = no, check
          // dist; any other stat error = fall through conservatively.)
          stat(publicTwin)
            .then(
              (info) => info.isFile(),
              () => false,
            )
            .then((inPublic) => {
              if (inPublic) return next();
              return stat(distFile).then((chunk) => {
                if (!chunk.isFile()) return next();
                const type = BOOT_MIME[url.slice(url.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream';
                return readFile(distFile).then((data) => {
                  res.writeHead(200, {
                    'Content-Type': type,
                    'Content-Length': data.byteLength,
                    'Cache-Control': 'public, max-age=31536000, immutable',
                    'Cross-Origin-Opener-Policy': 'same-origin',
                    'Cross-Origin-Embedder-Policy': 'require-corp',
                    'Cross-Origin-Resource-Policy': 'cross-origin',
                  });
                  res.end(data);
                });
              });
            })
            .catch(() => next());
          return;
        }
        // Document request (SPA route): the built index.html when fresh.
        const accepts = String(req.headers.accept ?? '');
        if (!accepts.includes('text/html')) return next();
        distFresh()
          .then((fresh) => {
            if (!fresh) return next();
            return readFile(path.join(distDir, 'index.html')).then((data) => {
              res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                // Un-cacheable so the next build is always picked up.
                'Cache-Control': 'no-cache',
                'Cross-Origin-Opener-Policy': 'same-origin',
                'Cross-Origin-Embedder-Policy': 'require-corp',
                'Cross-Origin-Resource-Policy': 'cross-origin',
              });
              res.end(data);
            });
          })
          .catch(() => next());
      });
    },
  };
}

export default defineConfig({
  plugins: [serveBuiltApp(), react(), serveBootAssets()],
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('@codemirror') || id.includes('@lezer') || id.includes('@replit/codemirror-vim')) {
              return 'vendor-codemirror';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-lucide';
            }
            if (id.includes('yjs') || id.includes('lib0')) {
              return 'vendor-yjs';
            }
            if (id.includes('react') || id.includes('react-dom')) {
              return 'vendor-react';
            }
          }
        },
      },
    },
  },
  server: {
    port: 3000,
    // Pre-transform the app's modules when the dev server starts: the first
    // navigation then serves warm transforms instead of paying the
    // on-demand transform latency per module.
    warmup: {
      clientFiles: [
        './index.html',
        './src/main.tsx',
        './src/boot.ts',
        './src/App.tsx',
        './src/editor/**/*.{ts,tsx}',
        './src/**/*.css',
      ],
    },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
    proxy: {
      '/setup': {
        target: 'http://localhost:8070',
        changeOrigin: true,
      },
      '/reset': {
        target: 'http://localhost:8070',
        changeOrigin: true,
      },
      '/invitation': {
        target: 'http://localhost:8070',
        changeOrigin: true,
      },
      '/v1': {
        target: 'http://localhost:8070',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://localhost:8070',
        changeOrigin: true,
      },
      '/editing': {
        target: 'ws://localhost:8070',
        ws: true,
      },
      // NOTE: /assets and /preview are intentionally NOT proxied — the wasm,
      // worker, fonts and packages all live in public/ and vite serves them
      // straight from disk (the proxy hop cost ~100-300ms per big payload).
    },
  },
});
