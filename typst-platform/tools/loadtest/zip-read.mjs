// Reads the entries of a zip archive: the central directory at its end, then each entry's bytes.
// Only what the takeout writes — stored or deflated entries, no encryption, no zip64.
//   import { readZip } from './zip-read.mjs'
import { inflateRawSync } from 'node:zlib';

export function readZip(buf) {
  const u16 = (o) => buf.readUInt16LE(o);
  const u32 = (o) => buf.readUInt32LE(o);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (u32(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = u16(eocd + 10);
  let at = u32(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (u32(at) !== 0x02014b50) throw new Error('the central directory is not where the archive says');
    const method = u16(at + 10);
    const csize = u32(at + 20);
    const nameLen = u16(at + 28);
    const extraLen = u16(at + 30);
    const commentLen = u16(at + 32);
    const local = u32(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const data = buf.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error(`entry "${name}" is compressed in a way this reader does not know`);
    out.push({ name, data: method === 0 ? Buffer.from(data) : inflateRawSync(data) });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
