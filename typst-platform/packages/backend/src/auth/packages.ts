/**
 * Private packages and per-project sharing.
 *
 * Mirrors the editor's `Project.sharedPackages` model (see ../../DASHBOARD.md §12):
 *  - a user owns published package releases (`packages`)
 *  - `project_packages` records, per project, whether collaborators may use a
 *    given package there (`shared`)
 *  - the owner always sees every package they own; collaborators only see the
 *    ones flagged `shared`
 */
import { db, audit } from './db.js';
import { newId } from './crypto.js';
import { httpError } from './users.js';

const now = (): number => Date.now();

export interface PackageManifest {
  name?: string;
  version?: string;
  entrypoint?: string;
  [key: string]: any;
}

export interface PackageRecord {
  id: string;
  name: string;
  version: string;
  entrypoint: string;
  manifest: PackageManifest | null;
  created: number;
}

export interface SharedPackageView {
  name: string;
  latestVersion: string;
  shared: boolean;
}

function compareVersions(a: string | number, b: string | number): number {
  const pa = String(a).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function publishPackage(
  ownerId: string,
  { name, version, entrypoint, manifest }: { name: string; version: string; entrypoint?: string; manifest?: any },
  ip: string | null
): PackageRecord | null {
  const cleanName = String(name ?? '').trim().toLowerCase();
  const cleanVersion = String(version ?? '').trim();
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(cleanName)) {
    throw httpError(400, 'PACKAGE_NAME_INVALID', 'Package names must be lowercase, start with a letter and use dashes.');
  }
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(cleanVersion)) {
    throw httpError(400, 'PACKAGE_VERSION_INVALID', 'Package versions must be semver, e.g. 0.1.0.');
  }
  const exists = db.prepare('SELECT 1 FROM packages WHERE owner_id = ? AND name = ? AND version = ?')
    .get(ownerId, cleanName, cleanVersion);
  if (exists) throw httpError(409, 'PACKAGE_VERSION_EXISTS', `${cleanName}:${cleanVersion} is already published.`);
  const id = newId('p');
  db.prepare(`INSERT INTO packages (id, owner_id, name, version, entrypoint, manifest, created)
              VALUES (?,?,?,?,?,?,?)`)
    .run(id, ownerId, cleanName, cleanVersion, entrypoint ?? 'lib.typ',
      manifest ? JSON.stringify(manifest) : null, now());
  audit(ownerId, 'package.published', { name: cleanName, version: cleanVersion }, ip);
  return getPackage(id);
}

export function getPackage(id: string): PackageRecord | null {
  const row = db.prepare('SELECT * FROM packages WHERE id = ?').get(id) as Record<string, any> | null;
  return row ? shape(row) : null;
}

function shape(row: Record<string, any>): PackageRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    version: String(row.version),
    entrypoint: String(row.entrypoint),
    manifest: row.manifest ? JSON.parse(String(row.manifest)) : null,
    created: Number(row.created),
  };
}

/** All releases of a user's packages, newest version per name last. */
export function listPackages(ownerId: string): PackageRecord[] {
  return (db.prepare('SELECT * FROM packages WHERE owner_id = ?').all(ownerId) as Record<string, any>[])
    .map(shape)
    .sort((a, b) => (a.name === b.name ? compareVersions(a.version, b.version) : a.name.localeCompare(b.name)));
}

/** Latest version per package name for an owner. */
export function latestPackages(ownerId: string): PackageRecord[] {
  const latest = new Map<string, PackageRecord>();
  for (const pkg of listPackages(ownerId)) {
    const cur = latest.get(pkg.name);
    if (!cur || compareVersions(pkg.version, cur.version) > 0) latest.set(pkg.name, pkg);
  }
  return [...latest.values()];
}

export function deletePackage(ownerId: string, name: string, version: string, ip: string | null): boolean {
  const row = db.prepare('SELECT * FROM packages WHERE owner_id = ? AND name = ? AND version = ?')
    .get(ownerId, String(name).toLowerCase(), String(version)) as Record<string, any> | undefined;
  if (!row) throw httpError(404, 'PACKAGE_NOT_FOUND', 'Package release not found.');
  db.prepare('DELETE FROM packages WHERE id = ?').run(row.id);
  // drop the sharing flag when it was the last release of that name
  const remaining = db.prepare('SELECT COUNT(*) AS n FROM packages WHERE owner_id = ? AND name = ?')
    .get(ownerId, row.name) as Record<string, any> | null;
  if (Number(remaining?.n ?? 0) === 0) {
    db.prepare('DELETE FROM project_packages WHERE package_name = ?').run(row.name);
  }
  audit(ownerId, 'package.deleted', { name: row.name, version: row.version }, ip);
  return true;
}

/**
 * The `sharedPackages` payload the editor consumes.
 *
 * owner  -> every package they own, with the per-project `shared` flag
 * viewer -> only the ones shared with this project
 */
export function sharedPackagesFor(projectId: string, ownerId: string, { canManage }: { canManage: boolean }): SharedPackageView[] {
  const flags = new Map<string, boolean>(
    (db.prepare('SELECT package_name, shared FROM project_packages WHERE project_id = ?')
      .all(projectId) as Record<string, any>[]).map((r) => [String(r.package_name), Boolean(r.shared)]),
  );
  const list = latestPackages(ownerId).map((pkg) => ({
    name: pkg.name,
    latestVersion: pkg.version,
    shared: flags.get(pkg.name) ?? false,
  }));
  return canManage ? list : list.filter((x) => x.shared);
}

/** `EditProject(sharedPackages: [names])`: set the flag for exactly those names. */
export function setSharedPackages(projectId: string, ownerId: string, names: string[], ip: string | null): SharedPackageView[] {
  const wanted = new Set((names ?? []).map((n) => String(n).toLowerCase()));
  const owned = new Set(latestPackages(ownerId).map((p) => p.name));
  db.exec('BEGIN');
  try {
    for (const name of owned) {
      const shared = wanted.has(name) ? 1 : 0;
      db.prepare(`INSERT INTO project_packages (project_id, package_name, shared) VALUES (?,?,?)
                  ON CONFLICT(project_id, package_name) DO UPDATE SET shared = excluded.shared`)
        .run(projectId, name, shared);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  audit(ownerId, 'packages.shared', { projectId, names: [...wanted] }, ip);
  return sharedPackagesFor(projectId, ownerId, { canManage: true });
}
