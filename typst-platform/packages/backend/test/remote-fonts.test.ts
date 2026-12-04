import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleRemoteFontRequest } from '../src/editor/http/remote-fonts.js';
import {
  buildFontScan,
  decodeScanBin,
  encodeScanBin,
  invalidateFontScan,
  listAdminFonts,
  listFontFamilies,
  scanFontFile,
} from '../src/editor/services/font-scan.js';

describe('handleRemoteFontRequest', () => {
  it('serves fonts from local server bundle (<dataDir>/fonts or bundleDir)', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-font-bundle-'));
    const extraBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-extra-bundle-'));

    try {
      fs.mkdirSync(path.join(dataDir, 'fonts'), { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'fonts', 'CustomSerif.otf'), new Uint8Array([9, 8, 7]));
      fs.writeFileSync(path.join(extraBundleDir, 'ExtraMono.woff2'), new Uint8Array([4, 5, 6]));

      const fromDataFonts = await handleRemoteFontRequest('/assets/fonts/CustomSerif.otf', dataDir);
      expect(fromDataFonts?.contentType).toBe('font/otf');
      expect(Array.from(fromDataFonts!.data)).toEqual([9, 8, 7]);

      const fromExtra = await handleRemoteFontRequest('/assets/fonts/ExtraMono.woff2', dataDir, {
        bundleDir: extraBundleDir,
      });
      expect(fromExtra?.contentType).toBe('font/woff2');
      expect(Array.from(fromExtra!.data)).toEqual([4, 5, 6]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(extraBundleDir, { recursive: true, force: true });
    }
  });

  it('rejects path traversal and non-font extensions', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-font-bundle-'));

    try {
      expect(await handleRemoteFontRequest('/assets/fonts/../secret.ttf', dataDir)).toBeNull();
      expect(await handleRemoteFontRequest('/assets/fonts/evil.js', dataDir)).toBeNull();
      expect(await handleRemoteFontRequest('/assets/other/foo.ttf', dataDir)).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('returns null when font is not present locally', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-font-bundle-'));

    try {
      expect(await handleRemoteFontRequest('/assets/fonts/MissingFont-00000000.otf', dataDir)).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('buildFontScan', () => {
  it('merges base scan.bin with server font bundle entries', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-font-scan-'));
    const baseScanPath = path.resolve(import.meta.dirname, '../../frontend/public/assets/tw-fleet/scan.bin');
    const sampleFont = path.resolve(import.meta.dirname, '../../frontend/public/assets/fonts/IBMPlexMono-Regular-a3561766.ttf');

    try {
      const baseOnly = buildFontScan(dataDir, baseScanPath);
      expect(baseOnly).not.toBeNull();
      const baseCount = decodeScanBin(baseOnly!).length;
      expect(baseCount).toBe(18);

      fs.mkdirSync(path.join(dataDir, 'fonts'), { recursive: true });
      fs.copyFileSync(sampleFont, path.join(dataDir, 'fonts', 'IBMPlexMono-Regular-a3561766.ttf'));
      invalidateFontScan(dataDir);

      const merged = buildFontScan(dataDir, baseScanPath);
      expect(merged).not.toBeNull();
      const entries = decodeScanBin(merged!);
      expect(entries.length).toBe(baseCount + 1);
      expect(entries.at(-1)?.family).toBe('IBM Plex Mono');
      expect(entries.at(-1)?.file).toBe('IBMPlexMono-Regular-a3561766.ttf');

      // Round-trip encode/decode preserves entries identically
      expect(Buffer.compare(merged!, encodeScanBin(entries))).toBe(0);
      expect(scanFontFile(fs.readFileSync(sampleFont), 'test.ttf')[0]?.coverage.length).toBeGreaterThan(0);

      const families = listFontFamilies(dataDir, baseScanPath);
      expect(families.some((f) => f.family === 'IBM Plex Mono' && f.file === 'IBMPlexMono-Regular-a3561766.ttf')).toBe(true);
      expect(families.map((f) => f.family)).toEqual([...families.map((f) => f.family)].sort((a, b) => a.localeCompare(b)));

      const adminList = listAdminFonts(dataDir, baseScanPath);
      const added = adminList.find((f) => f.file === 'IBMPlexMono-Regular-a3561766.ttf');
      expect(added?.source).toBe('server');
      expect(added?.deletable).toBe(true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
