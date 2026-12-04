/**
 * The private package registry: a project publishes the package its typst.toml names, and takes it
 * back. What is authorized is the project. A name is the owner's to give — a user's or a team's —
 * so two owners may each hold an `astro-blog`, each under its own directory; and write access to
 * some project is no key to the rest of the registry: a release can be published over or taken back
 * only by the project that published it.
 */
import { withPolicy, type Policy } from '../operation.js';

const projectId = (vars: any): string | null => (typeof vars?.projectId === 'string' ? vars.projectId : null);

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  PublishPackage: { scope: 'project', grant: 'write', target: projectId },
  DeletePackage: { scope: 'project', grant: 'write', target: projectId },
} satisfies Record<string, Policy>;

export function createPackageResolvers(deps: Record<string, any>) {
  const {
    LATEST_COMPILER_VERSION, TEMPLATE_CACHE, buildPackageTarball, PACKAGE_DIR, docText, fs,
    heldBy, loadPackageIndex, log, now, parsePackageManifest, path, persistState,
    releaseOwner, releasePaths, removeFiles, resolvePackageThumbnail, savePackageIndex
  } = deps;

  return withPolicy(POLICY, {
  "PublishPackage":   async (vars, { project: p }) => {

          // real capture: { projectId } -> { name, version, created }
          const manifestFile = p.files.find((f) => f.name === 'typst.toml');
          if (!manifestFile) {
            return { data: null, errors: [{ message: 'This project has no typst.toml. Add a package manifest first.' }] };
          }
          const manifest = parsePackageManifest(docText(p.id, manifestFile.id));
          const name = String(manifest.name ?? '').toLowerCase();
          const version = String(manifest.version ?? '');
          if (!name || !version) {
            return { data: null, errors: [{ message: 'typst.toml must define package name and version.' }] };
          }
          if (!/^[a-z][a-z0-9-]*$/.test(name)) {
            return { data: null, errors: [{ message: `Invalid package name "${name}": use lowercase letters, digits and dashes, starting with a letter.` }] };
          }
          // The name is the owner's to give: it is taken if another project under the same owner
          // (the user's or the team's) holds it. Another owner's `astro-blog` is theirs, not in the way.
          const ownerId = typeof p.owner === 'string' ? p.owner : p.owner?.id;
          if (!ownerId) {
            return { data: null, errors: [{ message: 'This project has no owner to publish under.' }] };
          }
          const taken = heldBy(ownerId, name);
          if (taken && taken._projectId !== p.id) {
            return { data: null, errors: [{ message: `A package named "${name}" already exists in another project. Choose a different name in typst.toml.` }] };
          }
          const places = releasePaths(PACKAGE_DIR, ownerId, name, version);
          const tarball = places.tarball;

          // ---- template thumbnail snapshot ----
          // typst.app snapshots the project's rendered page 1 into the package as
          // `<template.path>/thumbnail.<ext>` and records that filename in the
          // manifest/index. Without this the published template has no preview.
          const thumb = resolvePackageThumbnail(p, manifest);
          const templateMeta = manifest.template ? { ...manifest.template } : null;
          const extra = {};
          if (templateMeta && thumb) {
            const tplDir = templateMeta.path ?? 'template';
            const rel = `${tplDir}/thumbnail.${thumb.ext}`;
            extra[rel] = thumb.buf;
            templateMeta.thumbnail = `thumbnail.${thumb.ext}`;
          }
          buildPackageTarball(p, tarball, extra);

          // gallery thumbnail served at /v1/package/local/thumbnails/...
          try {
            const tdir = path.dirname(places.thumbs[0]);
            fs.mkdirSync(tdir, { recursive: true });
            for (const file of places.thumbs) {
              try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
            }
            if (thumb) fs.writeFileSync(path.join(tdir, `${name}-${version}.${thumb.ext}`), thumb.buf);
          } catch (e) { log(`  package thumbnail failed: ${e.message}`); }
          // Index entry shape verified against api.typst.app:
          //   {updatedAt, template:{path,thumbnail,entrypoint}, description, name,
          //    version, compiler, categories[], entrypoint, disciplines[]}
          const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
          const entry = {
            name, version,
            updatedAt: now() / 1000,
            description: manifest.description ?? null,
            compiler: manifest.compiler ?? LATEST_COMPILER_VERSION,
            entrypoint: manifest.entrypoint ?? 'lib.typ',
            categories: asList(manifest.categories),
            disciplines: asList(manifest.disciplines),
            ...(templateMeta ? { template: templateMeta } : {}),
            // extra metadata kept for the UI, ignored by the compiler
            authors: asList(manifest.authors),
            license: manifest.license ?? null,
            repository: manifest.repository ?? null,
            keywords: asList(manifest.keywords),
            _projectId: p.id,
            _ownerId: ownerId,
            _file: places.file,
          };
          // the owner's release of this name and version gives way — this project's own, as `taken` above saw to it
          const index = loadPackageIndex().filter((x) => !(x.name === name && x.version === version && releaseOwner(x) === ownerId));
          index.push(entry);
          savePackageIndex(index);
          // a republished package must be re-extracted for template projects (the local cache is kept per owner)
          try {
            fs.rmSync(path.join(TEMPLATE_CACHE, `${vars.namespace ?? 'preview'}-${name}-${version}`), { recursive: true, force: true });
            fs.rmSync(path.join(TEMPLATE_CACHE, `local-${ownerId}-${name}-${version}`), { recursive: true, force: true });
            fs.rmSync(path.join(TEMPLATE_CACHE, `local-${name}-${version}`), { recursive: true, force: true });
          } catch { /* ignore */ }
          // project.packages drives the settings panel list
          p.packages = [...(p.packages ?? []).filter((x) => !(x.name === name && x.version === version)),
          { name, version, created: now(), __typename: 'Package' }];
          // a template package has no default preview (verified against typst.app)
          if (templateMeta) p.previewed = null;
          persistState();
          log(`  package published: ${name}:${version} (${p.id})`);
          return { data: { publishPackage: { name, version, created: now(), __typename: 'Package' } } };
  },
  "DeletePackage":   async (vars, { project: p }) => {

          // a project takes back what it published — its own release of the name, under its owner; another owner's stays
          const index = loadPackageIndex();
          const mine = index.filter((x) => x.name === vars.name && x.version === vars.version && x._projectId === p.id);
          if (!mine.length) {
            const theirs = index.find((x) => x.name === vars.name && x.version === vars.version);
            if (theirs) {
              return { data: null, errors: [{ message: 'This package was published by another project.' }] };
            }
          }
          savePackageIndex(index.filter((x) => !mine.includes(x)));
          for (const entry of mine) removeFiles(entry);
          p.packages = (p.packages ?? []).filter((x) => !(x.name === vars.name && x.version === vars.version));
          persistState();
          return { data: { deletePackage: { name: vars.name, version: vars.version, __typename: 'Package' } } };
  },
  });
}
