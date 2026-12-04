/**
 * Local private package index, manifest parsing, and package artifact handling.
 */
import * as tar from 'tar';
import fs from 'node:fs';
import path from 'node:path';

// The index is asked for on every dashboard and project view — once for each project shown — so it
// is kept in memory, by file: read from the disk the first time it is asked for, and replaced by
// the write that changes it. Nothing else writes the file while the server runs (a restore puts it
// back with the server stopped). A list given out is the one kept: change it, then write it.
const indexes = new Map<string, any[]>();

/** The published packages, as `index.json` was last read or written. */
export function readPackageIndex(file: string): any[] {
  let list = indexes.get(file);
  if (list === undefined) {
    try {
      list = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      list = [];
    }
    indexes.set(file, list);
  }
  return list;
}

/** Writes the index — and with it, what every reader is given from then on. */
export function writePackageIndex(file: string, list: any[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 1));
  indexes.set(file, list);
}

// minimal TOML subset parser (sections, strings, arrays, booleans, numbers)
export function parseToml(src: string): Record<string, any> {
  const root: Record<string, any> = {};
  let cur: Record<string, any> = root;
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      cur = root;
      for (const part of sec[1].split('.')) {
        cur[part] = cur[part] ?? {};
        cur = cur[part];
      }
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    let v: any = kv[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    else if (v.startsWith('[') && v.endsWith(']')) {
      v = v.slice(1, -1).split(',').map((x: string) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else if (v === 'true' || v === 'false') v = v === 'true';
    else if (/^-?\d+$/.test(v)) v = Number(v);
    cur[kv[1]] = v;
  }
  return root;
}

export function parsePackageManifest(src: string): Record<string, any> {
  const doc = parseToml(src);
  return { ...(doc.package ?? {}), template: doc.template };
}

export interface PrivatePackageServiceContext {
  DATA: string;
  docText: (projectId: string, fileId: string) => string;
  fs: typeof import('node:fs');
  path: typeof import('node:path');
  ownerForProject?: (projectId: string) => string | null;
}

/** One release of a private package, as the index keeps it. */
export interface PackageEntry {
  name: string;
  version: string;
  /** The project that published it: the only one that may publish over it or take it back. */
  _projectId?: string;
  /** The owner the name belongs to — a user's id or a team's — as it was when published. */
  _ownerId?: string | null;
  /** Where the tarball was written, under the packages directory. Absent on a release from before owners had directories. */
  _file?: string;
  [key: string]: any;
}

/** An owner's id or a package's name, as a directory name: nothing else may be one. */
const SEGMENT = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * A release's places under the packages directory. A name is the owner's to give: two users may
 * each publish `astro-blog`, and each release lives under the owner it belongs to —
 * `local/<owner>/<name>-<version>.tar.gz`, thumbnails likewise — so neither can be served, or
 * taken away, for the other.
 */
export function releasePaths(packagesDir: string, ownerId: string, name: string, version: string) {
  const base = `${name}-${version}`;
  return {
    tarball: path.join(packagesDir, 'local', ownerId, `${base}.tar.gz`),
    /** The same place as the index names it: relative to the packages directory. */
    file: path.join('local', ownerId, `${base}.tar.gz`),
    thumbs: ['webp', 'png', 'jpg'].map((ext) => path.join(packagesDir, 'thumbs', ownerId, `${base}.${ext}`)),
  };
}

/**
 * Where a release was written before names belonged to owners: one directory for the whole
 * installation. Read for an entry that names no file of its own, and deleted only for such an entry.
 */
export function legacyPaths(packagesDir: string, name: string, version: string) {
  const base = `${name}-${version}`;
  return {
    tarball: path.join(packagesDir, 'local', `${base}.tar.gz`),
    thumbs: ['webp', 'png', 'jpg'].map((ext) => path.join(packagesDir, 'thumbs', `${base}.${ext}`)),
  };
}

/** The owner a release's name belongs to, as the index knows it. */
export const ownerOfRelease = (entry: PackageEntry, ownerForProject?: (projectId: string) => string | null): string | null =>
  (entry._projectId && ownerForProject ? ownerForProject(entry._projectId) : null) ?? entry._ownerId ?? null;

/** The owner a release's file was written under, as its path names it: `local/<owner>/…`. */
const ownerOfPath = (file: string): string | null => {
  const parts = file.split(/[\\/]/);
  return parts.length === 3 && parts[0] === 'local' && SEGMENT.test(parts[1]) ? parts[1] : null;
};

/**
 * The tarball of a release: the file its entry names — `local/<owner>/<name>-<version>.tar.gz`,
 * and nothing else is taken for it — or, for a release from before owners had directories, the
 * flat one. Never another owner's: a release that names no file was published under the one
 * layout there was, and whatever an owner has published since names its file.
 */
export function tarballOfRelease(packagesDir: string, entry: PackageEntry): string | null {
  if (!entry._file) return legacyPaths(packagesDir, entry.name, entry.version).tarball;
  const ownerId = ownerOfPath(entry._file);
  return ownerId && entry._file.split(/[\\/]/)[2] === `${entry.name}-${entry.version}.tar.gz`
    ? releasePaths(packagesDir, ownerId, entry.name, entry.version).tarball
    : null;
}

/** The thumbnails a release may have, to look for in order: beside its tarball, under its owner — or the flat ones of an old release. */
export function thumbsOfRelease(packagesDir: string, entry: PackageEntry): string[] {
  const ownerId = entry._file ? ownerOfPath(entry._file) : null;
  return ownerId ? releasePaths(packagesDir, ownerId, entry.name, entry.version).thumbs : legacyPaths(packagesDir, entry.name, entry.version).thumbs;
}

export function createPrivatePackageService(context: PrivatePackageServiceContext) {
  const { DATA, docText, fs, path, ownerForProject } = context;

  // ---- Private packages ----
  // Publishing snapshots the project into data/packages/local/<owner>/<name>-<version>.tar.gz
  // and registers it in the index the compiler fetches, scoped to the project it compiles for
  // (`GET /v1/package/local/index.json?context=<project>`), so `@local/name:version` resolves
  // to the owner's release and no other.
  const PACKAGE_DIR = path.join(DATA, 'packages');
  const PACKAGE_INDEX = path.join(PACKAGE_DIR, 'index.json');
  const loadPackageIndex = (): PackageEntry[] => readPackageIndex(PACKAGE_INDEX);
  const savePackageIndex = (list: PackageEntry[]): void => writePackageIndex(PACKAGE_INDEX, list);
  const ownerOf = (entry: PackageEntry): string | null => ownerOfRelease(entry, ownerForProject);
  /** The owner a project's packages are published under: a user's id or a team's. */
  const ownerKey = (project: any): string => (typeof project?.owner === 'string' ? project.owner : project?.owner?.id) ?? '';
  /** The release of `name` that `owner` holds, and the project that published it — or none. */
  const heldBy = (ownerId: string, name: string): PackageEntry | undefined => loadPackageIndex().find((x) => x.name === name && ownerOf(x) === ownerId);

  /**
   * The releases a project may compile with: those it published itself; those published under its
   * owner (a user's or a team's — the owner's other projects may use them freely); and, for a
   * project the caller may only use, those of its owner that the owner shared with it
   * (`sharedPackages` on the project). A name has one release per version in this list.
   */
  function visibleTo(project: any, canManage: boolean): PackageEntry[] {
    const owner = ownerKey(project);
    const shared = new Set<string>(((project?.sharedPackages ?? []) as any[]).filter((x) => x?.shared).map((x) => x.name));
    return loadPackageIndex().filter((e) => e._projectId === project?.id || (ownerOf(e) === owner && (canManage || shared.has(e.name))));
  }

  /** The releases a signed-in user may see without a project in view: their own, and their teams'. */
  function visibleToUser(profile: any): PackageEntry[] {
    const owners = new Set<string>([profile?.id, ...((profile?.teams ?? []) as any[]).map((t) => t?.id)].filter(Boolean));
    return loadPackageIndex().filter((e) => owners.has(ownerOf(e) ?? ''));
  }

  const tarballOf = (entry: PackageEntry): string | null => tarballOfRelease(PACKAGE_DIR, entry);
  const thumbsOf = (entry: PackageEntry): string[] => thumbsOfRelease(PACKAGE_DIR, entry);
  /** Removes a release's files, and only its own. */
  function removeFiles(entry: PackageEntry): void {
    const tarball = tarballOf(entry);
    for (const file of [...(tarball ? [tarball] : []), ...thumbsOf(entry)]) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* not there */
      }
    }
  }
  /** What an answer about releases says: the entry without where its file is kept. */
  const publicEntry = ({ _file: _ignored, ...entry }: PackageEntry): PackageEntry => entry as PackageEntry;

  /**
   * Moves the releases published before names belonged to owners — which lie flat, next to
   * everyone's — under the owner each entry names, and has the entry say where its file is now.
   * A release whose owner is not known stays where it is: still read, by its entry alone. Meant for
   * a start; there is nothing to do the second time.
   */
  function scopeLegacyReleases(): number {
    // who owns what is asked first — it reads the projects — so that nothing has been moved if that fails
    const index = loadPackageIndex();
    const plan = index
      .filter((entry) => !entry._file)
      .map((entry) => ({ entry, ownerId: ownerOf(entry), from: legacyPaths(PACKAGE_DIR, entry.name, entry.version) }))
      .filter(({ ownerId }) => ownerId && SEGMENT.test(ownerId));
    let moved = 0;
    for (const { entry, ownerId, from } of plan) {
      const to = releasePaths(PACKAGE_DIR, ownerId!, entry.name, entry.version);
      if (fs.existsSync(from.tarball)) {
        fs.mkdirSync(path.dirname(to.tarball), { recursive: true });
        fs.mkdirSync(path.dirname(to.thumbs[0]), { recursive: true });
        fs.renameSync(from.tarball, to.tarball);
        from.thumbs.forEach((file, n) => {
          if (fs.existsSync(file)) fs.renameSync(file, to.thumbs[n]);
        });
      } else if (!fs.existsSync(to.tarball)) {
        continue; // nothing to move: the release was never written, or is gone
      }
      // (a release already under its owner was moved by a start that did not get to say so)
      entry._ownerId = ownerId;
      entry._file = to.file;
      moved++;
    }
    if (moved) savePackageIndex(index);
    return moved;
  }
  // build a tar.gz of the project's files (the package the compiler consumes)
  function buildPackageTarball(project: any, dest: string, extraFiles: Record<string, Buffer> = {}): void {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const stage = fs.mkdtempSync(path.join(DATA, 'pkgstage-'));
    try {
      const stageRoot = path.resolve(stage) + path.sep;
      for (const f of project.files) {
        const target = path.resolve(stage, f.name);
        if (!target.startsWith(stageRoot)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (f.isMultiplayable) fs.writeFileSync(target, docText(project.id, f.id));
        else {
          const blob = path.join(DATA, 'blobs', project.id, f.id);
          if (fs.existsSync(blob)) fs.writeFileSync(target, fs.readFileSync(blob));
        }
      }
      // extra files (e.g. the template thumbnail) are written last so they win
      for (const [rel, buf] of Object.entries(extraFiles)) {
        const target = path.resolve(stage, rel);
        if (!target.startsWith(stageRoot)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
      }
      tar.c({ gzip: true, file: dest, cwd: stage, sync: true }, ['.']);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  // Locate the thumbnail image bytes for a package release:
  //   1. the project's own rendered thumbnail (uploaded by the editor)
  //   2. an image already inside the project at the manifest's template.thumbnail
  //   3. an image sitting in the template directory
  // The editor uploads PNG bytes regardless of the filename extension, so the
  // real format is sniffed from the magic bytes and used for the package path.
  function sniffImage(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return 'png';
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
    if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
    return null;
  }
  function resolvePackageThumbnail(project: any, manifest: any): { buf: Buffer; ext: 'png' | 'jpg' | 'webp' } | null {
    const fromProject = (): { buf: Buffer; ext: 'png' | 'jpg' | 'webp' } | null => {
      const hash = project.thumbnail?.id?.split('/')[1];
      if (hash) {
        for (const ext of ['webp', 'png', 'jpg', 'jpeg']) {
          const f = path.join(DATA, 'thumbs', `${project.id}_${hash}.${ext}`);
          if (fs.existsSync(f)) {
            const buf = fs.readFileSync(f);
            const real = sniffImage(buf);
            if (real) return { buf, ext: real };
          }
        }
      }
      return null;
    };
    const tplDir = manifest.template?.path ?? 'template';
    const candidates: string[] = [];
    if (manifest.template?.thumbnail) candidates.push(`${tplDir}/${manifest.template.thumbnail}`);
    for (const ext of ['png', 'webp', 'jpg']) candidates.push(`${tplDir}/thumbnail.${ext}`);
    // An explicit thumbnail file (path relative to the project root, as the
    // editor's picker writes it) wins over the rendered project thumbnail.
    const explicit = manifest.template?.thumbnail ? [manifest.template.thumbnail, ...candidates.slice(0, 1)] : [];
    const fromFiles = (rels: string[]) => {
      for (const rel of rels) {
        const file = project.files.find((x: any) => x.name === rel);
        if (!file || file.isMultiplayable) continue;
        const blob = path.join(DATA, 'blobs', project.id, file.id);
        if (!fs.existsSync(blob)) continue;
        const buf = fs.readFileSync(blob);
        const real = sniffImage(buf);
        if (real) return { buf, ext: real };
      }
      return null;
    };
    return fromFiles(explicit) ?? fromProject() ?? fromFiles(candidates);
  }

  return {
    buildPackageTarball,
    heldBy,
    loadPackageIndex,
    PACKAGE_DIR,
    publicEntry,
    releaseOwner: ownerOf,
    releasePaths,
    removeFiles,
    resolvePackageThumbnail,
    savePackageIndex,
    scopeLegacyReleases,
    tarballOf,
    thumbsOf,
    visibleTo,
    visibleToUser,
  };
}
