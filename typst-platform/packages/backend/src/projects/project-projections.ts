/**
 * GraphQL response projections for files, comments, projects, and shared packages.
 * Strongly-typed TypeScript implementation.
 */

export interface PackageIndexItem {
  name: string;
  version: string;
  [key: string]: any;
}

export interface ProjectProjectionsDeps {
  loadPackageIndex: () => PackageIndexItem[];
  /** The owner a release's name belongs to, as the index knows it. */
  releaseOwner: (entry: PackageIndexItem) => string | null;
}

export function createProjectProjections({ loadPackageIndex, releaseOwner }: ProjectProjectionsDeps) {
  /** The owner's packages, latest release of each: a name is the owner's to give, so the list is the owner's. */
  const latestPrivatePackages = (ownerId: string | null) => {
    const compareVersions = (a: string, b: string) => {
      const pa = String(a).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
      const pb = String(b).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d) return d;
      }
      return 0;
    };
    const latest = new Map<string, string>();
    for (const pkg of loadPackageIndex()) {
      if (releaseOwner(pkg) !== ownerId) continue;
      const cur = latest.get(pkg.name);
      if (!cur || compareVersions(pkg.version, cur) > 0) latest.set(pkg.name, pkg.version);
    }
    return [...latest].map(([name, version]) => ({ name, latestVersion: version }));
  };

  const ownerKey = (p: any): string | null => (typeof p?.owner === 'string' ? p.owner : p?.owner?.id) ?? null;
  const sharedPackagesView = (p: any, canManage?: boolean) => {
    const stored = new Map<string, boolean>((p.sharedPackages ?? []).map((x: any) => [x.name, Boolean(x.shared)]));
    const list = latestPrivatePackages(ownerKey(p)).map(({ name, latestVersion }) => ({
      name, latestVersion, shared: stored.get(name) ?? false, __typename: 'SharedPackage',
    }));
    return canManage ? list : list.filter((x) => x.shared);
  };

  const applySharedPackages = (p: any, names: string[]) => {
    const wanted = new Set(names ?? []);
    p.sharedPackages = latestPrivatePackages(ownerKey(p)).map(({ name, latestVersion }) => ({
      name, latestVersion, shared: wanted.has(name), __typename: 'SharedPackage',
    }));
  };

  /**
   * A project as its settings sheet sees it. Its share links let their holders in, so they are for
   * whoever may manage the project to hand out — not for a reader to pick up.
   */
  const metaView = (p: any, canManage = true) => ({
    id: p.id, name: p.name, modified: p.modified, owner: p.owner,
    ...(canManage
      ? { shareLinkReadOnly: p.shareLinkReadOnly, shareLinkReviewOnly: p.shareLinkReviewOnly, shareLinkReadWrite: p.shareLinkReadWrite }
      : {}),
    sharedPackages: sharedPackagesView(p, canManage),
    previewed: p.previewed, pinnedVersion: p.pinnedVersion, folder: p.folder,
    settings: p.settings, __typename: 'Project',
  });

  return { fileView, commentView, sharedPackagesView, applySharedPackages, metaView };
}

export function fileView(f: any) {
  return {
    id: f.id, name: f.name, isMultiplayable: f.isMultiplayable,
    lastChange: f.lastChange, size: f.size, version: f.version,
    magicKind: f.magicKind, magic: f.magic, etag: f.etag, __typename: 'File',
  };
}

export function commentView(c: any) {
  return {
    id: c.id, fileId: c.fileId, createdBy: c.createdBy, created: c.created,
    modified: c.modified, content: c.content, resolved: c.resolved,
    from: c.from, to: c.to,
    replies: (c.replies || []).map((r: any) => ({
      id: r.id, createdBy: r.createdBy, created: r.created, modified: r.modified, content: r.content, __typename: 'CommentReply',
    })),
    __typename: 'Comment',
  };
}
