import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveSafePath } from '../../common/security.js';

const FONT_EXT_RE = /\.(ttf|otf|ttc)$/i;

export interface ScannedFontEntry {
  family: string;
  style: number; // 0 = normal, 1 = italic, 2 = oblique
  weight: number; // 100..900
  stretch: number; // 1000 = normal (100%)
  flags: number;
  coverage: number[]; // alternating [gap, run, ...] codepoint ranges
  file: string;
  index: number;
}

function readVarint(buf: Buffer, state: { pos: number }): number {
  const b = buf[state.pos++];
  if (b < 251) return b;
  if (b === 251) {
    const v = buf.readUInt16LE(state.pos);
    state.pos += 2;
    return v;
  }
  if (b === 252) {
    const v = buf.readUInt32LE(state.pos);
    state.pos += 4;
    return v;
  }
  throw new Error(`Unsupported bincode varint tag: ${b}`);
}

function writeVarint(out: number[], value: number): void {
  const v = Math.max(0, Math.floor(value));
  if (v < 251) {
    out.push(v);
  } else if (v <= 0xffff) {
    out.push(251, v & 0xff, (v >> 8) & 0xff);
  } else {
    out.push(252, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  }
}

function writeStr(out: number[], str: string): void {
  const bytes = Buffer.from(str, 'utf8');
  writeVarint(out, bytes.length);
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
}

export function decodeScanBin(buf: Buffer): ScannedFontEntry[] {
  const state = { pos: 0 };
  const readStr = () => {
    const len = readVarint(buf, state);
    const s = buf.subarray(state.pos, state.pos + len).toString('utf8');
    state.pos += len;
    return s;
  };
  const count = readVarint(buf, state);
  const entries: ScannedFontEntry[] = [];
  for (let i = 0; i < count; i++) {
    const family = readStr();
    const style = readVarint(buf, state);
    const weight = readVarint(buf, state);
    const stretch = readVarint(buf, state);
    const flags = readVarint(buf, state);
    readVarint(buf, state); // reserved 0
    const covLen = readVarint(buf, state);
    const coverage: number[] = [];
    for (let k = 0; k < covLen; k++) coverage.push(readVarint(buf, state));
    const file = readStr();
    const index = readVarint(buf, state);
    entries.push({ family, style, weight, stretch, flags, coverage, file, index });
  }
  return entries;
}

export function encodeScanBin(entries: ScannedFontEntry[]): Buffer {
  const out: number[] = [];
  writeVarint(out, entries.length);
  for (const e of entries) {
    writeStr(out, e.family);
    writeVarint(out, e.style);
    writeVarint(out, e.weight);
    writeVarint(out, e.stretch);
    writeVarint(out, e.flags);
    writeVarint(out, 0);
    writeVarint(out, e.coverage.length);
    for (const v of e.coverage) writeVarint(out, v);
    writeStr(out, e.file);
    writeVarint(out, e.index);
  }
  return Buffer.from(out);
}

function encodeCoverage(sortedUniqueCps: number[]): number[] {
  if (sortedUniqueCps.length === 0) return [];
  const cov: number[] = [];
  let prev = 0;
  let i = 0;
  while (i < sortedUniqueCps.length) {
    const start = sortedUniqueCps[i];
    let end = start + 1;
    while (i + 1 < sortedUniqueCps.length && sortedUniqueCps[i + 1] <= end) {
      i++;
      if (sortedUniqueCps[i] === end) end++;
    }
    cov.push(start - prev, end - start);
    prev = end;
    i++;
  }
  return cov;
}

const WIDTH_CLASS_STRETCH: Record<number, number> = {
  1: 500,
  2: 625,
  3: 750,
  4: 875,
  5: 1000,
  6: 1125,
  7: 1250,
  8: 1500,
  9: 2000,
};

function parseCmapTable(buf: Buffer, offset: number, length: number): number[] {
  if (offset + 4 > buf.length || length < 4) return [];
  const numTables = buf.readUInt16BE(offset + 2);
  let bestSubOffset = -1;
  let bestFormat = -1;

  for (let i = 0; i < numTables; i++) {
    const rec = offset + 4 + i * 8;
    if (rec + 8 > buf.length) break;
    const platformId = buf.readUInt16BE(rec);
    const encodingId = buf.readUInt16BE(rec + 2);
    const subOffset = offset + buf.readUInt32BE(rec + 4);
    if (subOffset + 4 > buf.length) continue;
    const format = buf.readUInt16BE(subOffset);
    const isUnicode = platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;
    if (format === 12) {
      bestSubOffset = subOffset;
      bestFormat = 12;
      break;
    }
    if (format === 4 && bestFormat !== 12) {
      bestSubOffset = subOffset;
      bestFormat = 4;
    }
  }

  const cps: number[] = [];
  if (bestFormat === 12 && bestSubOffset + 16 <= buf.length) {
    const numGroups = buf.readUInt32BE(bestSubOffset + 12);
    for (let g = 0; g < numGroups; g++) {
      const p = bestSubOffset + 16 + g * 12;
      if (p + 12 > buf.length) break;
      const start = buf.readUInt32BE(p);
      const end = Math.min(buf.readUInt32BE(p + 4), 0x10ffff);
      for (let cp = start; cp <= end; cp++) cps.push(cp);
    }
  } else if (bestFormat === 4 && bestSubOffset + 14 <= buf.length) {
    const segCount = buf.readUInt16BE(bestSubOffset + 6) >> 1;
    const endCodesOff = bestSubOffset + 14;
    const startCodesOff = endCodesOff + segCount * 2 + 2;
    if (startCodesOff + segCount * 2 <= buf.length) {
      for (let s = 0; s < segCount; s++) {
        const end = buf.readUInt16BE(endCodesOff + s * 2);
        const start = buf.readUInt16BE(startCodesOff + s * 2);
        if (start === 0xffff && end === 0xffff) break;
        for (let cp = start; cp <= end; cp++) cps.push(cp);
      }
    }
  }
  return cps;
}

function parseNameTable(buf: Buffer, offset: number): { preferred?: string; family?: string; subfamily?: string } {
  if (offset + 6 > buf.length) return {};
  const count = buf.readUInt16BE(offset + 2);
  const strOffset = offset + buf.readUInt16BE(offset + 4);
  let preferred: string | undefined;
  let family: string | undefined;
  let subfamily: string | undefined;

  for (let i = 0; i < count; i++) {
    const rec = offset + 6 + i * 12;
    if (rec + 12 > buf.length) break;
    const platformId = buf.readUInt16BE(rec);
    const nameId = buf.readUInt16BE(rec + 6);
    if (nameId !== 1 && nameId !== 2 && nameId !== 16) continue;
    const len = buf.readUInt16BE(rec + 8);
    const off = strOffset + buf.readUInt16BE(rec + 10);
    if (off + len > buf.length || len === 0) continue;

    let decoded = '';
    if (platformId === 3 || platformId === 0) {
      const raw = buf.subarray(off, off + len);
      const swapped = Buffer.allocUnsafe(raw.length);
      for (let j = 0; j + 1 < raw.length; j += 2) {
        swapped[j] = raw[j + 1];
        swapped[j + 1] = raw[j];
      }
      decoded = swapped.toString('utf16le').replace(/\0/g, '').trim();
    } else if (platformId === 1) {
      decoded = buf.subarray(off, off + len).toString('latin1').trim();
    }
    if (!decoded) continue;

    const preferWin = platformId === 3;
    if (nameId === 16 && (!preferred || preferWin)) preferred = decoded;
    if (nameId === 1 && (!family || preferWin)) family = decoded;
    if (nameId === 2 && (!subfamily || preferWin)) subfamily = decoded;
  }
  return { preferred, family, subfamily };
}

function parseSfntFace(buf: Buffer, faceOffset: number, relFile: string, index: number): ScannedFontEntry | null {
  if (faceOffset + 12 > buf.length) return null;
  const numTables = buf.readUInt16BE(faceOffset + 4);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const rec = faceOffset + 12 + i * 16;
    if (rec + 16 > buf.length) break;
    const tag = buf.subarray(rec, rec + 4).toString('ascii');
    const offset = buf.readUInt32BE(rec + 8);
    const length = buf.readUInt32BE(rec + 12);
    tables.set(tag, { offset, length });
  }

  const nameTbl = tables.get('name');
  if (!nameTbl) return null;
  const names = parseNameTable(buf, nameTbl.offset);
  const family = names.preferred || names.family;
  if (!family) return null;

  let weight = 400;
  let stretch = 1000;
  let style = 0;
  const os2 = tables.get('OS/2');
  if (os2 && os2.offset + 64 <= buf.length) {
    const w = buf.readUInt16BE(os2.offset + 4);
    if (w >= 100 && w <= 1000) weight = w;
    const widthClass = buf.readUInt16BE(os2.offset + 6);
    stretch = WIDTH_CLASS_STRETCH[widthClass] ?? 1000;
    const fsSel = buf.readUInt16BE(os2.offset + 62);
    if (fsSel & 1) style = 1;
    else if (fsSel & (1 << 9)) style = 2;
  } else {
    const sub = (names.subfamily ?? '').toLowerCase();
    if (sub.includes('italic')) style = 1;
    else if (sub.includes('oblique')) style = 2;
    if (sub.includes('bold')) weight = 700;
  }

  const cmapTbl = tables.get('cmap');
  const cps = cmapTbl ? parseCmapTable(buf, cmapTbl.offset, cmapTbl.length) : [];
  const coverage = encodeCoverage(cps);
  if (coverage.length === 0) return null;

  return { family, style, weight, stretch, flags: 0, coverage, file: relFile, index };
}

/** Parse one `.ttf`, `.otf`, or `.ttc` font file into `ScannedFontEntry` records. */
export function scanFontFile(buf: Buffer, relFile: string): ScannedFontEntry[] {
  if (buf.length < 12) return [];
  const tag = buf.subarray(0, 4).toString('ascii');
  if (tag === 'ttcf') {
    const numFaces = buf.readUInt32BE(8);
    const out: ScannedFontEntry[] = [];
    for (let i = 0; i < numFaces; i++) {
      const pos = 12 + i * 4;
      if (pos + 4 > buf.length) break;
      const entry = parseSfntFace(buf, buf.readUInt32BE(pos), relFile, i);
      if (entry) out.push(entry);
    }
    return out;
  }
  const single = parseSfntFace(buf, 0, relFile, 0);
  return single ? [single] : [];
}

function collectFontFiles(baseDir: string, prefix = ''): Array<{ abs: string; rel: string; mtimeMs: number; size: number }> {
  if (!existsSync(baseDir)) return [];
  const out: Array<{ abs: string; rel: string; mtimeMs: number; size: number }> = [];
  let items: string[];
  try {
    items = readdirSync(baseDir);
  } catch {
    return out;
  }
  for (const name of items) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const abs = resolveSafePath(baseDir, name);
    if (!abs) continue;
    try {
      const st = statSync(abs);
      if (st.isDirectory()) {
        out.push(...collectFontFiles(abs, rel));
      } else if (st.isFile() && FONT_EXT_RE.test(name)) {
        out.push({ abs, rel, mtimeMs: st.mtimeMs, size: st.size });
      }
    } catch {
      // Ignore unreadable entries
    }
  }
  return out;
}

const scanCache = new Map<string, { buffer: Buffer; entries: ScannedFontEntry[] }>();

/** Locate the bundled base `scan.bin` across dev and Docker production layouts. */
export function findBaseScanPath(rootDir: string): string | null {
  return (
    [
      path.join(rootDir, 'public', 'assets', 'tw-fleet', 'scan.bin'),
      path.join(rootDir, 'dist', 'assets', 'tw-fleet', 'scan.bin'),
      path.resolve(rootDir, '../frontend/dist/assets/tw-fleet/scan.bin'),
      path.resolve(rootDir, '../frontend/public/assets/tw-fleet/scan.bin'),
      path.resolve(rootDir, '../../frontend/dist/assets/tw-fleet/scan.bin'),
      path.resolve(rootDir, '../../frontend/public/assets/tw-fleet/scan.bin'),
      path.resolve(process.cwd(), '../frontend/dist/assets/tw-fleet/scan.bin'),
      path.resolve(process.cwd(), '../frontend/public/assets/tw-fleet/scan.bin'),
      path.resolve(process.cwd(), 'packages/frontend/dist/assets/tw-fleet/scan.bin'),
      path.resolve(process.cwd(), 'packages/frontend/public/assets/tw-fleet/scan.bin'),
    ].find((candidate) => existsSync(candidate)) ?? null
  );
}

/** Clear cached font scan so the next request rescans `<dataDir>/fonts` and `bundleDir`. */
export function invalidateFontScan(dataDir?: string): void {
  if (dataDir) scanCache.delete(dataDir);
  else scanCache.clear();
}

function getOrBuildScan(
  dataDir: string,
  baseScanPath: string,
  bundleDir = process.env.TYPST_FONT_BUNDLE_DIR,
): { buffer: Buffer; entries: ScannedFontEntry[] } | null {
  if (!existsSync(baseScanPath)) return null;
  const cached = scanCache.get(dataDir);
  if (cached) return cached;

  const baseEntries = decodeScanBin(readFileSync(baseScanPath));
  const seenFiles = new Set(baseEntries.map((e) => e.file));
  const dirs = [bundleDir, path.join(dataDir, 'fonts')].filter((d): d is string => Boolean(d));
  const extraEntries: ScannedFontEntry[] = [];

  for (const dir of dirs) {
    for (const f of collectFontFiles(dir)) {
      if (seenFiles.has(f.rel)) continue;
      seenFiles.add(f.rel);
      try {
        extraEntries.push(...scanFontFile(readFileSync(f.abs), f.rel));
      } catch {
        // Skip malformed font files
      }
    }
  }

  const entries = [...baseEntries, ...extraEntries];
  const buffer = extraEntries.length > 0 ? encodeScanBin(entries) : readFileSync(baseScanPath);
  const record = { buffer, entries };
  scanCache.set(dataDir, record);
  return record;
}

/**
 * Returns the cached `scan.bin` buffer (built once on first access / startup and
 * refreshed via `invalidateFontScan()` when admin modifies fonts).
 */
export function buildFontScan(
  dataDir: string,
  baseScanPath: string,
  bundleDir = process.env.TYPST_FONT_BUNDLE_DIR,
): Buffer | null {
  return getOrBuildScan(dataDir, baseScanPath, bundleDir)?.buffer ?? null;
}

/**
 * Returns one representative face per font family (preferring regular upright)
 * sorted alphabetically, for the editor's font preview menu.
 */
export function listFontFamilies(
  dataDir: string,
  baseScanPath: string,
  bundleDir = process.env.TYPST_FONT_BUNDLE_DIR,
): Array<{ family: string; file: string }> {
  const scan = getOrBuildScan(dataDir, baseScanPath, bundleDir);
  if (!scan) return [];
  const best = new Map<string, ScannedFontEntry>();
  const score = (e: ScannedFontEntry) => (e.style === 0 ? 0 : 1000) + Math.abs(e.weight - 400);
  for (const entry of scan.entries) {
    const prev = best.get(entry.family);
    if (!prev || score(entry) < score(prev)) best.set(entry.family, entry);
  }
  return Array.from(best.values())
    .sort((a, b) => a.family.localeCompare(b.family))
    .map(({ family, file }) => ({ family, file }));
}

export interface AdminFontItem {
  family: string;
  file: string;
  style: number;
  weight: number;
  source: 'builtin' | 'server' | 'bundle';
  size?: number;
  deletable: boolean;
}

/** Lists all indexed fonts with source metadata for the Admin Fonts panel. */
export function listAdminFonts(
  dataDir: string,
  baseScanPath: string,
  bundleDir = process.env.TYPST_FONT_BUNDLE_DIR,
): AdminFontItem[] {
  const scan = getOrBuildScan(dataDir, baseScanPath, bundleDir);
  if (!scan) return [];
  const baseFiles = new Set(decodeScanBin(readFileSync(baseScanPath)).map((e) => e.file));
  const serverFiles = new Map(collectFontFiles(path.join(dataDir, 'fonts')).map((f) => [f.rel, f.size]));
  const bundleFiles = new Map(
    (bundleDir ? collectFontFiles(bundleDir) : []).map((f) => [f.rel, f.size]),
  );

  return scan.entries.map((e) => {
    if (baseFiles.has(e.file)) {
      return { family: e.family, file: e.file, style: e.style, weight: e.weight, source: 'builtin', deletable: false };
    }
    const serverSize = serverFiles.get(e.file);
    if (serverSize !== undefined) {
      return { family: e.family, file: e.file, style: e.style, weight: e.weight, source: 'server', size: serverSize, deletable: true };
    }
    return { family: e.family, file: e.file, style: e.style, weight: e.weight, source: 'bundle', size: bundleFiles.get(e.file), deletable: false };
  });
}
