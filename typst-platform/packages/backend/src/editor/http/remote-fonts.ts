import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveSafePath } from '../../common/security.js';
import { mimeFor } from '../services/file.service.js';

const SAFE_FONT_REL_PATH = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:ttf|otf|woff2|ttc)$/i;

export interface RemoteFontResult {
  data: Buffer;
  contentType: string;
}

export interface RemoteFontOptions {
  /** Extra server font bundle directory (defaults to `process.env.TYPST_FONT_BUNDLE_DIR`). */
  bundleDir?: string;
}

function readFontIfFile(baseDir: string, relPath: string): Buffer | null {
  const candidate = resolveSafePath(baseDir, relPath);
  if (!candidate) return null;
  try {
    return statSync(candidate).isFile() ? readFileSync(candidate) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves `/assets/fonts/<file>` strictly from local server font directories
 * (`TYPST_FONT_BUNDLE_DIR` / `options.bundleDir`, then `<dataDir>/fonts`) with
 * zero external network calls.
 */
export async function handleRemoteFontRequest(
  reqPath: string,
  dataDir: string,
  options: RemoteFontOptions = {},
): Promise<RemoteFontResult | null> {
  if (!reqPath.startsWith('/assets/fonts/')) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(reqPath.slice('/assets/fonts/'.length));
  } catch {
    return null;
  }
  if (!SAFE_FONT_REL_PATH.test(relPath)) return null;

  const contentType = mimeFor(relPath);
  for (const dir of [options.bundleDir ?? process.env.TYPST_FONT_BUNDLE_DIR, path.join(dataDir, 'fonts')]) {
    if (!dir) continue;
    const data = readFontIfFile(dir, relPath);
    if (data) return { data, contentType };
  }

  return null;
}
