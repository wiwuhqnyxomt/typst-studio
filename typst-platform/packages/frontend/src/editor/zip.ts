/**
 * Minimal ZIP archive writer (STORE method, no compression).
 *
 * Enough for the export flows: PNG pages are already compressed, and SVG
 * bundles stay small. A CRC32 table keeps packing fast even for large docs.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Build a zip archive from plain entries (no directory entries are added). */
export function createZip(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  const u16 = (v: number) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff]);
  const u32 = (v: number) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    local.set(u32(0x04034b50), 0); // local file header signature
    local.set(u16(20), 4); // version needed
    local.set(u16(0x0800), 6); // UTF-8 name flag
    local.set(u16(0), 8); // method: store
    local.set(u16(0), 10); // time
    local.set(u16(0x21), 12); // date (1980-01-01, deterministic)
    local.set(u32(crc), 14);
    local.set(u32(size), 18); // compressed size (== size for store)
    local.set(u32(size), 22); // uncompressed size
    local.set(u16(nameBytes.length), 26);
    local.set(u16(0), 28);
    local.set(nameBytes, 30);

    chunks.push(local, entry.data);

    const dir = new Uint8Array(46 + nameBytes.length);
    dir.set(u32(0x02014b50), 0); // central directory signature
    dir.set(u16(20), 4); // version made by
    dir.set(u16(20), 6); // version needed
    dir.set(u16(0x0800), 8); // UTF-8 name flag
    dir.set(u16(0), 10); // method: store
    dir.set(u16(0), 12); // time
    dir.set(u16(0x21), 14); // date
    dir.set(u32(crc), 16);
    dir.set(u32(size), 20);
    dir.set(u32(size), 24);
    dir.set(u16(nameBytes.length), 28);
    dir.set(u32(offset), 42); // local header offset
    dir.set(nameBytes, 46);
    central.push(dir);

    offset += local.length + size;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  end.set(u32(0x06054b50), 0);
  end.set(u16(entries.length), 8);
  end.set(u16(entries.length), 10);
  end.set(u32(centralSize), 12);
  end.set(u32(offset), 16);

  return concat([...chunks, ...central, end]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

/** Turn bytes into a client-side download with the given filename. */
export function downloadBytes(data: Uint8Array | ArrayBuffer, mime: string, filename: string) {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
