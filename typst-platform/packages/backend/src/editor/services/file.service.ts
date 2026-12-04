/**
 * Files: what a project holds besides its settings. A file is a collaborative document, which starts
 * from the text it was uploaded with and lives on in its Yjs document, or a blob, stored as uploaded.
 *
 * This is the one place that makes, replaces, reads and removes them, under the same rules however
 * they are asked for — an upload, a bibliography a reference manager feeds, a template's files:
 *
 * - a name is a path of the project (file-paths.ts), and no two files of a project share one;
 * - a stored file is listed in its project: nothing is stored under a project for a file it does not
 *   hold, so nothing is stored that the owner's quota does not count;
 * - a blob is written whole or not at all — to a temporary file, renamed into place — never where a
 *   reader could find it half written, and a storage failure is answered, not worked around;
 * - a document starts from text that is UTF-8; bytes that are not are refused, never stored with
 *   characters replaced.
 */
import type fs from 'node:fs';
import path from 'node:path';
import { StorageService } from '../../common/storage.js';
import { isValidProjectFilePath } from '../file-paths.js';
import type { Quotas } from '../quotas.js';

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.otf': 'font/otf',
  '.mpk': 'application/x-msgpack',
  '.dic': 'text/plain',
  '.aff': 'text/plain',
  '.ico': 'image/x-icon',
  '.tar.gz': 'application/gzip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.bib': 'application/x-bibtex',
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.typ': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function mimeFor(fileName: string): string {
  if (fileName.endsWith('.tar.gz')) return MIME['.tar.gz'];
  const ext = path.extname(fileName).toLowerCase();
  // Extensionless (and unknown-extension) files are never served as active HTML:
  // that would let a stored blob render in the app origin. Everything without a
  // known safe type is treated as an opaque download.
  return MIME[ext] || 'application/octet-stream';
}

export type FileKind = 'document' | 'blob';

/** A file as a project lists it. */
export interface FileRecord {
  id: string;
  name: string;
  isMultiplayable: boolean;
  lastChange: { date: number; __typename: 'Change' };
  size: number;
  version: string;
  magicKind: string | null;
  magic: any;
  etag: string | null;
  __typename: 'File';
  /** The text a document started from. */
  _seed?: string;
}

/** Why a file was not made, replaced or read: the status, the code and the sentence to answer with. */
export interface FileRefusal {
  status: number;
  code: string;
  message: string;
}

export type FileOutcome<T> = { ok: true; value: T } | { ok: false; refusal: FileRefusal };

/** Whether a file operation was refused. A type test, because the project's TypeScript is not strict. */
export function wasRefused<T>(outcome: FileOutcome<T>): outcome is { ok: false; refusal: FileRefusal } {
  return outcome.ok === false;
}

const TEXT_NAME = /\.(typ|txt|json|toml|yaml|yml|csv|bib|md|html|js|py|rs)$/i;

/** A text-like name makes a collaborative document, unless the upload asks to keep it as it is. */
export function kindOf(name: string, keepAsUploaded = false): FileKind {
  return !keepAsUploaded && TEXT_NAME.test(name) ? 'document' : 'blob';
}

/** The text of bytes that are UTF-8; null for bytes that are not. A byte-order mark is kept, as it was. */
export function textOf(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

export interface FileServiceContext {
  DATA: string;
  fs: typeof fs;
  now: () => number;
  genId: () => string;
  log: (message: string) => void;
  /** The owner a project's storage is counted against — an account or a team. */
  ownerOf: (project: any) => string;
  quotasOf: (ownerId: string) => Quotas;
  /** Bytes in the files of everything the owner's projects hold, as of now. */
  storageUsed: (ownerId: string) => number;
  /** Starts a collaborative document from a text. */
  startDocument: (pid: string, fid: string, text: string) => void;
  /** Forgets a document; its text stays in its history. */
  dropDocument: (pid: string, fid: string) => void;
  /** A project's files changed: it is marked, the state persisted, the sessions with it open told. */
  changed: (project: any, action: 'create' | 'update' | 'delete', fileIds: string[]) => void;
  /** Live documents, and the two places a document not in memory has its text. */
  ydocs: Map<string, any>;
  readSeed?: (pid: string, fid: string) => any;
  readPersisted?: (pid: string, fid: string) => string | null;
}

export function createFileService(context: FileServiceContext) {
  const { DATA, fs, now, genId, log, ownerOf, quotasOf, storageUsed, startDocument, dropDocument, changed, ydocs } = context;
  const { readSeed, readPersisted } = context;

  const blobPath = (pid: string, fid: string): string => path.join(DATA, 'blobs', pid, fid);

  /** A file's record, in the order the editor has always read it. */
  function record(input: {
    id: string;
    name: string;
    kind: FileKind;
    size: number;
    text?: string;
    version?: string;
    magicKind?: string | null;
    magic?: any;
    etag?: string | null;
    at?: number;
  }): FileRecord {
    const file: FileRecord = {
      id: input.id,
      name: input.name,
      isMultiplayable: input.kind === 'document',
      lastChange: { date: input.at ?? now(), __typename: 'Change' },
      size: input.size,
      version: input.version ?? '1',
      magicKind: input.magicKind ?? null,
      magic: input.magic ?? null,
      etag: input.etag !== undefined ? input.etag : input.kind === 'blob' ? `"${input.id}-${input.size}"` : null,
      __typename: 'File',
    };
    if (input.text !== undefined) file._seed = input.text;
    return file;
  }

  /** A blob written whole or not at all. Rejects when the storage failed; nothing is left half written. */
  async function writeBlob(pid: string, fid: string, bytes: Uint8Array): Promise<void> {
    await StorageService.atomicWrite(blobPath(pid, fid), bytes as any);
  }

  /** The limits a file of this project is stored under, and the sentence that says a file is over the size limit. */
  function limits(project: any): { ownerId: string; quotas: Quotas; tooBig: string } {
    const ownerId = ownerOf(project);
    const quotas = quotasOf(ownerId);
    return { ownerId, quotas, tooBig: `File size exceeds maximum allowed of ${quotas.maxFileSizeMb} MB for ${quotas.tierName}.` };
  }

  /**
   * Whether a file of `bytes` may be stored in the project: within the size limit, and within what is
   * left of the owner's storage — `replacing` the file it takes the place of, if any. Asked of the
   * size a request declares before its body is read, and again of the bytes once they are.
   */
  function admit(project: any, bytes: number, options: { replacing?: FileRecord; declared?: boolean }): FileRefusal | null {
    const { ownerId, quotas, tooBig } = limits(project);
    if (bytes > quotas.maxFileSizeBytes) return { status: 413, code: 'FILE_TOO_LARGE', message: tooBig };
    const added = bytes - (options.replacing?.size ?? 0);
    if (added > 0 && storageUsed(ownerId) + added > quotas.totalStorageBytes) {
      const used = options.declared ? ` (${Math.round(storageUsed(ownerId) / (1024 * 1024))} MB used)` : '';
      return { status: 413, code: 'STORAGE_QUOTA_EXCEEDED', message: `Total storage quota of ${quotas.totalStorageMb} MB exceeded${used}.` };
    }
    return null;
  }

  const notFound = (): FileRefusal => ({ status: 404, code: 'FILE_NOT_FOUND', message: 'File not found.' });

  /** The file of this id in the project, or the refusal to act on an id the project does not hold. */
  function held(project: any, fileId: string): FileOutcome<FileRecord> {
    const file: FileRecord | undefined = (project?.files ?? []).find((f: any) => f.id === fileId);
    return file ? { ok: true, value: file } : { ok: false, refusal: notFound() };
  }

  /** Makes a file in the project from what was uploaded: `name` is its path, `keepAsUploaded` stores a text as a blob. */
  async function create(
    project: any,
    upload: { name: string; bytes: Uint8Array; keepAsUploaded?: boolean },
  ): Promise<FileOutcome<FileRecord>> {
    const { name, bytes } = upload;
    const kind = kindOf(name, upload.keepAsUploaded);
    const conflict = (): FileRefusal => ({ status: 409, code: 'FILE_ALREADY_EXISTS', message: `A file named "${name}" already exists.` });
    const refused = admit(project, bytes.length, {});
    if (refused) return { ok: false, refusal: refused };
    if (!isValidProjectFilePath(name)) return { ok: false, refusal: { status: 400, code: 'INVALID_FILE_PATH', message: 'Invalid file path.' } };
    if ((project.files ?? []).some((f: any) => f.name === name)) return { ok: false, refusal: conflict() };

    const pid = project.id;
    const fid = genId();
    let file: FileRecord;
    if (kind === 'document') {
      const text = textOf(bytes);
      if (text === null) {
        return {
          ok: false,
          refusal: { status: 400, code: 'INVALID_FILE_CONTENT', message: `"${name}" is not UTF-8 text. Save it as it is to store it.` },
        };
      }
      startDocument(pid, fid, text);
      file = record({ id: fid, name, kind, size: bytes.length, text });
    } else {
      try {
        await writeBlob(pid, fid, bytes);
      } catch (error: any) {
        log(`  file not stored: ${pid}/${fid} "${name}": ${error.message}`);
        return { ok: false, refusal: { status: 500, code: 'STORAGE_ERROR', message: 'The file could not be stored.' } };
      }
      // Across the await above another request may have taken the name: checked again here.
      if ((project.files ?? []).some((f: any) => f.name === name)) {
        await fs.promises.unlink(blobPath(pid, fid)).catch(() => {});
        return { ok: false, refusal: conflict() };
      }
      file = record({ id: fid, name, kind, size: bytes.length });
    }

    project.files = project.files ?? [];
    project.files.push(file);
    project.modified = now();
    changed(project, 'create', [file.id]);
    log(`  file created: ${pid}/${fid} "${name}" (${bytes.length} bytes, multiplayer=${file.isMultiplayable})`);
    return { ok: true, value: file };
  }

  /** Replaces a stored file's bytes, as they are. The file must be one the project holds. */
  async function replace(project: any, fileId: string, bytes: Uint8Array): Promise<FileOutcome<FileRecord>> {
    const target = held(project, fileId);
    if (wasRefused(target)) return target;
    const refused = admit(project, bytes.length, { replacing: target.value });
    if (refused) return { ok: false, refusal: refused };
    try {
      await writeBlob(project.id, fileId, bytes);
    } catch (error: any) {
      log(`  file not replaced: ${project.id}/${fileId}: ${error.message}`);
      return { ok: false, refusal: { status: 500, code: 'STORAGE_ERROR', message: 'The file could not be stored.' } };
    }
    const { value: file } = target;
    file.size = bytes.length;
    file.version = String(Number(file.version || '1') + 1);
    file.lastChange = { date: now(), __typename: 'Change' };
    changed(project, 'update', [file.id]);
    log(`  blob PUT (atomic): ${project.id}/${fileId} (${bytes.length} bytes)`);
    return { ok: true, value: file };
  }

  /** A stored file's bytes. A document has none here unless a copy was kept for download. */
  async function read(project: any, fileId: string): Promise<{ file: FileRecord; bytes: Buffer } | null> {
    const target = held(project, fileId);
    if (!target.ok) return null;
    try {
      const stat = await fs.promises.stat(blobPath(project.id, fileId));
      if (!stat.isFile()) return null;
      return { file: target.value, bytes: await fs.promises.readFile(blobPath(project.id, fileId)) };
    } catch {
      return null;
    }
  }

  /** A stored file's size, for a request that asks only for the head of the answer. */
  async function sizeOf(project: any, fileId: string): Promise<number | null> {
    const target = held(project, fileId);
    if (!target.ok) return null;
    try {
      const stat = await fs.promises.stat(blobPath(project.id, fileId));
      return stat.isFile() ? stat.size : null;
    } catch {
      return null;
    }
  }

  /**
   * Takes a file out of its project: its document or its blob goes, with it. What a caller has to
   * do about it — the project's marks, the sessions — is `changed`'s, by the caller.
   */
  function remove(project: any, fileId: string): FileRecord | null {
    const target = held(project, fileId);
    if (wasRefused(target)) return null;
    const { value: file } = target;
    if (file.isMultiplayable) dropDocument(project.id, fileId);
    else fs.rmSync(blobPath(project.id, fileId), { force: true });
    project.files = project.files.filter((f: any) => f.id !== fileId);
    project.comments = (project.comments ?? []).filter((comment: any) => comment.fileId !== fileId);
    // The previewed file must always exist, otherwise the editor opens empty. A project that shows
    // no preview on purpose (a template package) is left as it is.
    if (project.previewed === fileId) {
      const next: any =
        project.files.find((f) => f.name.endsWith('.typ') && !f.name.includes('/')) ??
        project.files.find((f) => f.name.endsWith('.typ')) ??
        project.files[0];
      project.previewed = next ? next.id : null;
    }
    return file;
  }

  /** A document's text: from its live document, then from where it was last written, then from its seed. */
  function fileTextNoCache(pid: string, fid: string): string {
    const live = ydocs.get(`${pid}/${fid}`);
    if (live) return live.getText('text').toString();
    // as it was last written, by the history service — a document's log is its persisted form
    const persisted = readPersisted ? readPersisted(pid, fid) : null;
    if (persisted !== null && persisted !== undefined) return persisted;
    const seed = readSeed ? readSeed(pid, fid) : null;
    if (seed) return seed.toString('utf8');
    const seedTxt = path.join(DATA, 'seeds', `${pid}__${fid}.txt`);
    if (fs.existsSync(seedTxt)) return fs.readFileSync(seedTxt, 'utf8');
    const blob = blobPath(pid, fid);
    if (fs.existsSync(blob)) {
      try {
        return fs.readFileSync(blob, 'utf8');
      } catch {
        return '';
      }
    }
    return '';
  }

  return { record, writeBlob, admit, limits, held, create, replace, read, sizeOf, remove, mimeFor, fileTextNoCache, blobPath };
}

export type FileService = ReturnType<typeof createFileService>;
