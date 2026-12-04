/**
 * ZIP reader backed by `fflate` for `docx` and `odt` archives.
 */
import { unzipSync } from 'fflate';

export function readZip(buffer: Buffer | Uint8Array): Map<string, Buffer> {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const unzipped = unzipSync(u8);
  const entries = new Map<string, Buffer>();
  for (const [name, data] of Object.entries(unzipped)) {
    entries.set(name.replace(/^\.\//, ''), Buffer.from(data));
  }
  return entries;
}
