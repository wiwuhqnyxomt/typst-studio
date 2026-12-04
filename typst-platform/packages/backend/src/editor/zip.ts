/**
 * ZIP reader/writer backed by `fflate`.
 * Used by `GET /v1/data_takeout`, which returns a `.zip` the browser saves as
 * "Typst Data Takeout.zip", and `POST /v1/data_takeout`.
 */
import { unzipSync, zipSync, type Zippable } from 'fflate';

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  date?: Date;
  store?: boolean;
}

export function createZip(entries: ZipEntry[]): Buffer {
  const files: Zippable = {};
  for (const entry of entries) {
    const name = String(entry.name).replace(/\\/g, '/');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    // two entries of one name would leave one in the archive, silently: a takeout of two projects
    // called the same used to lose the files of one of them this way
    if (files[name]) throw new Error(`the archive has two entries named "${name}"`);
    const compress = !entry.store && raw.length > 128;
    files[name] = [raw, { level: compress ? 6 : 0, mtime: entry.date ?? new Date() }];
  }
  return Buffer.from(zipSync(files));
}

export function readZip(buf: Buffer): Array<{ name: string; data: Buffer }> {
  if (!buf || buf.length < 22) throw new Error('not a zip archive');
  try {
    const unzipped = unzipSync(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    return Object.entries(unzipped).map(([name, data]) => ({
      name,
      data: Buffer.from(data),
    }));
  } catch (err: any) {
    throw new Error(`not a zip archive: ${err?.message || err}`);
  }
}
