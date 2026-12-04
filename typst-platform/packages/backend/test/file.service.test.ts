/**
 * The file service (src/editor/services/file.service.ts): the rules every stored file is held to, asked of
 * the service alone — the paths the recorded scenarios never take.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileService, kindOf, textOf, wasRefused } from '../src/editor/services/file.service.js';

const MB = 1024 * 1024;

function world() {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'file-service-'));
  const started: string[] = [];
  const dropped: string[] = [];
  const changes: Array<{ project: any; action: string; fileIds: string[] }> = [];
  const usage = { bytes: 0 };
  const files = createFileService({
    DATA,
    fs,
    now: () => 1_000,
    genId: () => `f${started.length + project.files.length + 1}`,
    log: () => {},
    ownerOf: () => 'owner',
    quotasOf: () => ({ tierName: 'Standard', maxFileSizeMb: 1, maxFileSizeBytes: MB, totalStorageMb: 2, totalStorageBytes: 2 * MB }) as any,
    storageUsed: () => usage.bytes,
    startDocument: (pid, fid, text) => started.push(`${pid}/${fid}: ${text}`),
    dropDocument: (pid, fid) => dropped.push(`${pid}/${fid}`),
    changed: (project, action, fileIds) => changes.push({ project, action, fileIds }),
    ydocs: new Map(),
  });
  const project = { id: 'p1', files: [] as any[], comments: [] as any[] };
  const blob = (fid: string) => path.join(DATA, 'blobs', 'p1', fid);
  return { DATA, files, project, started, dropped, changes, usage, blob };
}

describe('what a name makes of a file', () => {
  it('a text-like name makes a collaborative document, unless the upload asks to keep it as it is', () => {
    expect(kindOf('notes/main.typ')).toBe('document');
    expect(kindOf('data.json')).toBe('document');
    expect(kindOf('image.png')).toBe('blob');
    expect(kindOf('main.typ', true)).toBe('blob');
  });

  it('text is UTF-8 or it is not text: a byte-order mark is kept, as it was', () => {
    expect(textOf(Buffer.from('héllo'))).toBe('héllo');
    expect(textOf(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('\uFEFFa');
    expect(textOf(Buffer.from([0xff, 0xfe, 0x61]))).toBeNull();
    expect(textOf(Buffer.from([0xc3, 0x28]))).toBeNull();
  });
});

describe('making a file', () => {
  it('a document starts from its text and is listed in its project', async () => {
    const w = world();
    const made = await w.files.create(w.project, { name: 'notes/main.typ', bytes: Buffer.from('Hello') });
    expect(wasRefused(made)).toBe(false);
    if (wasRefused(made)) return;
    expect(made.value).toMatchObject({ id: 'f1', name: 'notes/main.typ', isMultiplayable: true, size: 5, version: '1', etag: null, _seed: 'Hello' });
    expect(w.started).toEqual(['p1/f1: Hello']);
    expect(w.project.files).toEqual([made.value]);
    expect(w.changes).toEqual([{ project: w.project, action: 'create', fileIds: ['f1'] }]);
  });

  it('anything else is stored as it is, and its record says how to tell it changed', async () => {
    const w = world();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]);
    const made = await w.files.create(w.project, { name: 'image.png', bytes });
    if (wasRefused(made)) throw new Error(made.refusal.message);
    expect(fs.readFileSync(w.blob('f1'))).toEqual(bytes);
    expect(made.value).toMatchObject({ isMultiplayable: false, size: 5, etag: '"f1-5"' });
    expect(made.value._seed).toBeUndefined();
    expect(w.started).toEqual([]);
  });

  it('a name that is not a project path is refused', async () => {
    const w = world();
    for (const name of ['../elsewhere.typ', 'a/../b.typ', 'dir//x.typ', 'bad\\name.typ']) {
      const made = await w.files.create(w.project, { name, bytes: Buffer.from('x') });
      expect(made, name).toMatchObject({ ok: false, refusal: { status: 400, code: 'INVALID_FILE_PATH' } });
    }
    expect(w.project.files).toEqual([]);
  });

  it('a name the project already has is refused', async () => {
    const w = world();
    await w.files.create(w.project, { name: 'main.typ', bytes: Buffer.from('one') });
    const again = await w.files.create(w.project, { name: 'main.typ', bytes: Buffer.from('two') });
    expect(again).toMatchObject({ ok: false, refusal: { status: 409, code: 'FILE_ALREADY_EXISTS', message: 'A file named "main.typ" already exists.' } });
    expect(w.project.files).toHaveLength(1);
  });

  it('bytes that are not UTF-8 are not made into a document, with characters replaced', async () => {
    const w = world();
    const made = await w.files.create(w.project, { name: 'main.typ', bytes: Buffer.from([0x61, 0xff, 0xfe, 0x62]) });
    expect(made).toMatchObject({ ok: false, refusal: { status: 400, code: 'INVALID_FILE_CONTENT' } });
    expect(w.started).toEqual([]);
    expect(w.project.files).toEqual([]);
  });

  it('what it adds is within the quota, read at the moment of the write', async () => {
    const w = world();
    w.usage.bytes = 2 * MB - 10;
    const over = await w.files.create(w.project, { name: 'big.bin', bytes: Buffer.alloc(11) });
    expect(over).toMatchObject({ ok: false, refusal: { status: 413, code: 'STORAGE_QUOTA_EXCEEDED' } });
    const within = await w.files.create(w.project, { name: 'small.bin', bytes: Buffer.alloc(10) });
    expect(wasRefused(within)).toBe(false);
    const declared = w.files.admit(w.project, 11, { declared: true });
    expect(declared).toMatchObject({ status: 413, message: 'Total storage quota of 2 MB exceeded (2 MB used).' });
    expect(w.files.admit(w.project, MB + 1, {})).toMatchObject({ status: 413, code: 'FILE_TOO_LARGE', message: 'File size exceeds maximum allowed of 1 MB for Standard.' });
  });
});

describe('a stored file', () => {
  async function stored() {
    const w = world();
    const made = await w.files.create(w.project, { name: 'image.png', bytes: Buffer.from([1, 2, 3]) });
    if (wasRefused(made)) throw new Error(made.refusal.message);
    w.changes.length = 0;
    return { ...w, file: made.value };
  }

  it('is replaced only when the project holds it', async () => {
    const w = await stored();
    const stranger = await w.files.replace(w.project, 'not-a-file', Buffer.from([9, 9]));
    expect(stranger).toMatchObject({ ok: false, refusal: { status: 404, code: 'FILE_NOT_FOUND' } });
    expect(fs.existsSync(w.blob('not-a-file'))).toBe(false);
    expect(fs.existsSync(path.join(w.DATA, 'blobs', 'p1', 'f2'))).toBe(false);
  });

  it('is replaced whole: its bytes, then its size and version', async () => {
    const w = await stored();
    const replaced = await w.files.replace(w.project, 'f1', Buffer.from([7, 7, 7, 7, 7]));
    if (wasRefused(replaced)) throw new Error(replaced.refusal.message);
    expect(fs.readFileSync(w.blob('f1'))).toEqual(Buffer.from([7, 7, 7, 7, 7]));
    expect(replaced.value).toMatchObject({ size: 5, version: '2', etag: '"f1-3"' });
    expect(w.changes).toEqual([{ project: w.project, action: 'update', fileIds: ['f1'] }]);
    expect(fs.readdirSync(path.dirname(w.blob('f1')))).toEqual(['f1']);
  });

  it('counts only what the replacement adds against the quota', async () => {
    const w = await stored();
    w.usage.bytes = 2 * MB; // full: anything larger is over, anything smaller or equal is not
    expect(await w.files.replace(w.project, 'f1', Buffer.alloc(4))).toMatchObject({ ok: false, refusal: { status: 413, code: 'STORAGE_QUOTA_EXCEEDED' } });
    expect(wasRefused(await w.files.replace(w.project, 'f1', Buffer.alloc(2)))).toBe(false);
    expect(wasRefused(await w.files.replace(w.project, 'f1', Buffer.alloc(2)))).toBe(false);
    expect(await w.files.replace(w.project, 'f1', Buffer.alloc(MB + 1))).toMatchObject({ ok: false, refusal: { code: 'FILE_TOO_LARGE' } });
  });

  it('is left as it was when the storage fails — never rewritten in place', async () => {
    const w = await stored();
    const dir = path.dirname(w.blob('f1'));
    fs.chmodSync(dir, 0o500);
    try {
      const failed = await w.files.replace(w.project, 'f1', Buffer.from([8, 8, 8]));
      expect(failed).toMatchObject({ ok: false, refusal: { status: 500, code: 'STORAGE_ERROR' } });
      expect(fs.readFileSync(w.blob('f1'))).toEqual(Buffer.from([1, 2, 3]));
      expect(w.file).toMatchObject({ size: 3, version: '1' });
      expect(w.changes).toEqual([]);
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });

  it('is read only when the project holds it', async () => {
    const w = await stored();
    expect((await w.files.read(w.project, 'f1'))?.bytes).toEqual(Buffer.from([1, 2, 3]));
    expect(await w.files.read(w.project, 'f0')).toBeNull();
    expect(await w.files.sizeOf(w.project, 'f1')).toBe(3);
    expect(await w.files.sizeOf(w.project, 'f0')).toBeNull();
  });

  it('goes with its bytes, or its document, when it is removed', async () => {
    const w = await stored();
    const doc = await w.files.create(w.project, { name: 'main.typ', bytes: Buffer.from('text') });
    if (wasRefused(doc)) throw new Error(doc.refusal.message);
    w.project.comments.push({ id: 'c1', fileId: 'f1' }, { id: 'c2', fileId: 'main' });
    expect(w.files.remove(w.project, 'f1')?.id).toBe('f1');
    expect(fs.existsSync(w.blob('f1'))).toBe(false);
    expect(w.files.remove(w.project, doc.value.id)?.name).toBe('main.typ');
    expect(w.dropped).toEqual([`p1/${doc.value.id}`]);
    expect(w.project.files).toEqual([]);
    expect(w.project.comments).toEqual([{ id: 'c2', fileId: 'main' }]);
    expect(w.files.remove(w.project, 'gone')).toBeNull();
  });
});
