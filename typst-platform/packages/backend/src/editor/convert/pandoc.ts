/**
 * pandoc-backed conversion.
 *
 * The real typst.app converts "Start from a file" uploads server-side, and the
 * client's format table names the readers exactly like pandoc does
 * (`latex`, `markdown`, `docx`, `odt` -> `conversionName`), so the reference
 * implementation is:
 *
 *     pandoc -f <format> -t typst --wrap=none
 *
 * We do the same when a pandoc binary is available; `convert/index.ts` falls
 * back to the bundled converters otherwise.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

// pandoc reader name per file extension (mirrors the client's conversionName).
export const PANDOC_READERS: Record<string, string> = {
  md: 'markdown', markdown: 'markdown',
  tex: 'latex', latex: 'latex',
  docx: 'docx',
  odt: 'odt',
};

const CANDIDATES = [
  process.env.PANDOC_PATH,
  'pandoc',
  '/opt/homebrew/bin/pandoc',
  '/usr/local/bin/pandoc',
  '/usr/bin/pandoc',
  '/snap/bin/pandoc',
].filter(Boolean) as string[];

let cached: string | null | undefined;

/** Absolute path of a usable pandoc, or null. Result is memoized. */
export function findPandoc(): string | null {
  if (cached !== undefined) return cached;
  for (const candidate of CANDIDATES) {
    if (candidate.includes('/')) {
      if (fs.existsSync(candidate)) { cached = candidate; return cached; }
      continue;
    }
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) { cached = candidate; return cached; }
  }
  cached = null;
  return cached;
}

export function pandocVersion(): string | null {
  const bin = findPandoc();
  if (!bin) return null;
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? String(r.stdout).split('\n')[0].trim() : null;
}

export interface ConvertWithPandocResult {
  ok: boolean;
  text?: string;
  error?: string;
}

/**
 * Convert a file to Typst source with pandoc.
 */
export function convertWithPandoc(buffer: Buffer, ext: string): ConvertWithPandocResult {
  const bin = findPandoc();
  if (!bin) return { ok: false, error: 'pandoc not found' };
  const reader = PANDOC_READERS[ext];
  if (!reader) return { ok: false, error: `no pandoc reader for .${ext}` };

  const args = ['-f', reader, '-t', 'typst', '--wrap=none', '--quiet'];
  const r = spawnSync(bin, args, {
    input: buffer,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });

  if (r.error) {
    return { ok: false, error: (r.error as any).code === 'ETIMEDOUT' ? 'pandoc timed out' : String(r.error.message) };
  }
  if (r.status !== 0) {
    const stderr = String(r.stderr ?? '').trim().split('\n').slice(0, 4).join(' ');
    return { ok: false, error: `pandoc exited with ${r.status}${stderr ? `: ${stderr}` : ''}` };
  }
  const text = String(r.stdout ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) return { ok: false, error: 'pandoc produced no output' };
  return { ok: true, text };
}

export interface PandocStatus {
  available: boolean;
  binary: string | null;
  version: string | null;
}

/** True when `pandoc` can be used (used by the /v1/convert status route). */
export function pandocStatus(): PandocStatus {
  const bin = findPandoc();
  return { available: Boolean(bin), binary: bin, version: bin ? pandocVersion() : null };
}
