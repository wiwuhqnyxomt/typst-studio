import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPrivatePackageService,
  legacyPaths,
  releasePaths,
  tarballOfRelease,
  thumbsOfRelease,
  writePackageIndex,
  type PackageEntry,
} from '../src/packages/private-packages.js';

/**
 * A private package's name is its owner's to give: two owners may each hold an `astro-blog`, each
 * under its own directory; what a project or a user is shown is theirs, and a take-back removes the
 * publisher's own files and nobody else's.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'private-packages-'));
  dirs.push(dir);
  return dir;
};
const touch = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return file;
};
const names = (entries: PackageEntry[]) => entries.map((e) => e.name).sort();

describe('where a release lives', () => {
  it('is under its owner, as the index names it', () => {
    const places = releasePaths('/data/packages', 'u7', 'astro-blog', '0.1.0');
    expect(places.tarball).toBe(path.join('/data/packages', 'local', 'u7', 'astro-blog-0.1.0.tar.gz'));
    expect(places.file).toBe(path.join('local', 'u7', 'astro-blog-0.1.0.tar.gz'));
    expect(places.thumbs[0]).toBe(path.join('/data/packages', 'thumbs', 'u7', 'astro-blog-0.1.0.webp'));
    expect(legacyPaths('/data/packages', 'astro-blog', '0.1.0').tarball).toBe(path.join('/data/packages', 'local', 'astro-blog-0.1.0.tar.gz'));
  });

  it('is read from the file its entry names, or — for a release from before owners had directories — the flat one; never from another place', () => {
    const dir = path.join(scratch(), 'packages');
    const current: PackageEntry = { name: 'astro-blog', version: '0.1.0', _projectId: 'pa', _ownerId: 'ua', _file: path.join('local', 'ua', 'astro-blog-0.1.0.tar.gz') };
    const old: PackageEntry = { name: 'old', version: '1.0.0', _projectId: 'pa', _ownerId: 'ua' };
    expect(tarballOfRelease(dir, current)).toBe(releasePaths(dir, 'ua', 'astro-blog', '0.1.0').tarball);
    expect(thumbsOfRelease(dir, current)).toEqual(releasePaths(dir, 'ua', 'astro-blog', '0.1.0').thumbs);
    expect(tarballOfRelease(dir, old)).toBe(legacyPaths(dir, 'old', '1.0.0').tarball);
    expect(thumbsOfRelease(dir, old)).toEqual(legacyPaths(dir, 'old', '1.0.0').thumbs);
    // an entry that names a file elsewhere, or another release's, names none
    expect(tarballOfRelease(dir, { ...current, _file: '../../etc/passwd' })).toBeNull();
    expect(tarballOfRelease(dir, { ...current, _file: path.join('local', 'ua', 'other-0.1.0.tar.gz') })).toBeNull();
    expect(tarballOfRelease(dir, { ...current, _file: path.join('local', '..', 'astro-blog-0.1.0.tar.gz') })).toBeNull();
  });
});

describe('who may see a release, and whose files a take-back removes', () => {
  const service = () => {
    const DATA = scratch();
    const packagesDir = path.join(DATA, 'packages');
    const owners = new Map<string, string>([['pa', 'ua'], ['pb', 'ub']]);
    const svc = createPrivatePackageService({ DATA, docText: () => '', fs, path, ownerForProject: (pid) => owners.get(pid) ?? null });
    const entries: PackageEntry[] = [
      { name: 'astro-blog', version: '0.1.0', _projectId: 'pa', _ownerId: 'ua', _file: path.join('local', 'ua', 'astro-blog-0.1.0.tar.gz') },
      { name: 'old', version: '1.0.0', _projectId: 'pa', _ownerId: 'ua' },
      { name: 'astro-blog', version: '0.1.0', _projectId: 'pb', _ownerId: 'ub', _file: path.join('local', 'ub', 'astro-blog-0.1.0.tar.gz') },
    ];
    writePackageIndex(path.join(packagesDir, 'index.json'), entries);
    return { DATA, packagesDir, owners, svc, entries };
  };

  it('shows a project its own releases and its owner\'s; a project the caller may only use, those shared with it; never another owner\'s', () => {
    const { svc } = service();
    const of = (id: string, ownerId: string, extra: Record<string, unknown> = {}) => ({ id, owner: { id: ownerId }, ...extra });
    expect(names(svc.visibleTo(of('pa', 'ua'), true))).toEqual(['astro-blog', 'old']);
    expect(names(svc.visibleTo(of('pz', 'ua'), true))).toEqual(['astro-blog', 'old']); // another project of the same owner
    expect(names(svc.visibleTo(of('pz', 'ua', { sharedPackages: [{ name: 'old', shared: true }, { name: 'astro-blog', shared: false }] }), false))).toEqual(['old']);
    expect(names(svc.visibleTo(of('pz', 'ua', { sharedPackages: [] }), false))).toEqual([]);
    expect(names(svc.visibleTo(of('pb', 'ub'), true))).toEqual(['astro-blog']); // the other owner's, of the same name
    expect(svc.visibleTo(of('pb', 'ub'), true)[0]._ownerId).toBe('ub');
  });

  it('shows a signed-in user their own releases and their teams\', with no project in view', () => {
    const { svc } = service();
    expect(names(svc.visibleToUser({ id: 'ua', teams: [] }))).toEqual(['astro-blog', 'old']);
    expect(names(svc.visibleToUser({ id: 'ux', teams: [{ id: 'ub' }] }))).toEqual(['astro-blog']);
    expect(svc.visibleToUser({ id: 'ux', teams: [] })).toEqual([]);
    expect(svc.visibleToUser(null)).toEqual([]);
  });

  it('finds the holder of a name per owner, by the publishing project\'s owner as it is now', () => {
    const { svc, owners } = service();
    expect(svc.heldBy('ua', 'astro-blog')?._projectId).toBe('pa');
    expect(svc.heldBy('ub', 'astro-blog')?._projectId).toBe('pb');
    expect(svc.heldBy('uc', 'astro-blog')).toBeUndefined();
    expect(svc.heldBy('ua', 'missing')).toBeUndefined();
    // the project changed hands: its release's name went with it
    owners.set('pb', 'uc');
    expect(svc.heldBy('uc', 'astro-blog')?._projectId).toBe('pb');
    expect(svc.heldBy('ub', 'astro-blog')).toBeUndefined();
  });

  it('removes a release\'s own files — only its own, another owner\'s release of the same name staying', () => {
    const { packagesDir, svc, entries } = service();
    const [a, old, b] = entries;
    const files = {
      a: touch(tarballOfRelease(packagesDir, a)!),
      aThumb: touch(releasePaths(packagesDir, 'ua', 'astro-blog', '0.1.0').thumbs[0]),
      b: touch(tarballOfRelease(packagesDir, b)!),
      bThumb: touch(releasePaths(packagesDir, 'ub', 'astro-blog', '0.1.0').thumbs[0]),
      old: touch(tarballOfRelease(packagesDir, old)!),
      oldThumb: touch(legacyPaths(packagesDir, 'old', '1.0.0').thumbs[1]),
    };
    svc.removeFiles(b);
    expect(fs.existsSync(files.b)).toBe(false);
    expect(fs.existsSync(files.bThumb)).toBe(false);
    expect(fs.existsSync(files.a)).toBe(true);
    expect(fs.existsSync(files.aThumb)).toBe(true);
    expect(fs.existsSync(files.old)).toBe(true);
    svc.removeFiles(old);
    expect(fs.existsSync(files.old)).toBe(false);
    expect(fs.existsSync(files.oldThumb)).toBe(false);
    expect(fs.existsSync(files.a)).toBe(true);
  });

  it('says a release in an answer without where its file is kept', () => {
    const { svc } = service();
    const said = svc.publicEntry(svc.heldBy('ua', 'astro-blog')!);
    expect(said._file).toBeUndefined();
    expect(said).toMatchObject({ name: 'astro-blog', version: '0.1.0', _ownerId: 'ua', _projectId: 'pa' });
    expect(svc.heldBy('ua', 'astro-blog')!._file).toBeDefined();
  });
});

describe('releases from before names belonged to owners', () => {
  it('are moved under the owner their entry names, once; one whose owner is not known, or has no file, stays', () => {
    const DATA = scratch();
    const packagesDir = path.join(DATA, 'packages');
    const owners: Record<string, string | null> = { pa: 'ua', px: null };
    const svc = createPrivatePackageService({ DATA, docText: () => '', fs, path, ownerForProject: (pid) => owners[pid] ?? null });
    writePackageIndex(path.join(packagesDir, 'index.json'), [
      { name: 'astro-blog', version: '0.1.0', _projectId: 'pa', _ownerId: 'ua' },
      { name: 'old', version: '1.0.0', _projectId: 'px', _ownerId: null },
      { name: 'gone', version: '2.0.0', _projectId: 'pa', _ownerId: 'ua' },
    ]);
    const flatA = legacyPaths(packagesDir, 'astro-blog', '0.1.0');
    const flatX = legacyPaths(packagesDir, 'old', '1.0.0');
    touch(flatA.tarball);
    touch(flatA.thumbs[1]);
    touch(flatX.tarball);
    touch(flatX.thumbs[0]);
    expect(svc.scopeLegacyReleases()).toBe(1);
    const scoped = releasePaths(packagesDir, 'ua', 'astro-blog', '0.1.0');
    const a = svc.heldBy('ua', 'astro-blog')!;
    expect(a._file).toBe(scoped.file);
    expect(a._ownerId).toBe('ua');
    expect(fs.existsSync(flatA.tarball)).toBe(false);
    expect(fs.existsSync(flatA.thumbs[1])).toBe(false);
    expect(fs.existsSync(svc.tarballOf(a)!)).toBe(true);
    expect(fs.existsSync(svc.thumbsOf(a)[1])).toBe(true);
    // the owner is not known: left where it is, and read there
    const x = svc.heldBy(null, 'old')!;
    expect(x._file).toBeUndefined();
    expect(fs.existsSync(flatX.tarball)).toBe(true);
    expect(svc.tarballOf(x)).toBe(flatX.tarball);
    expect(svc.heldBy('ua', 'gone')?._file).toBeUndefined();
    // nothing to do the second time; and the index was written, so a later start sees the new place
    expect(svc.scopeLegacyReleases()).toBe(0);
    const later = createPrivatePackageService({ DATA, docText: () => '', fs, path, ownerForProject: () => 'ua' });
    expect(later.tarballOf(later.heldBy('ua', 'astro-blog')!)).toBe(scoped.tarball);
  });
});
