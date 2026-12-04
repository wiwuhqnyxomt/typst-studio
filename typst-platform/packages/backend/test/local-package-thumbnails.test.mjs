import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// The router's reply helpers reach the session store, which opens a database as soon as it is
// imported. Point it at a private scratch directory first, as the other .mjs suites do.
const env = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-package-thumbnails-env-'));
process.env.AUTH_DATA_DIR = env;
process.env.AUTH_DB = path.join(env, 'auth.db');
process.env.TYPST_DATA_DIR = env;
const { createLocalPackageRoutes } = await import('../src/editor/http/assets.ts');
const { createPrivatePackageService, writePackageIndex } = await import('../src/packages/private-packages.ts');

// A private package is reached through the project it is compiled for (`?context=<project>`): the
// route asks the access service for that project and shows what the project may use. Here every
// context is granted, and the releases are old ones — kept in the flat layout — so the route is
// asked to find them where they are.
test('local thumbnail routes serve release and prerelease versions, to the project that may use them', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-package-thumbnails-'));
  t.after(() => {
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(env, { recursive: true, force: true });
  });
  const thumbs = path.join(data, 'packages', 'thumbs');
  fs.mkdirSync(thumbs, { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const blank = Buffer.from('blank');
  const releases = ['1.2.3', '1.2.3-beta.1+build'];
  for (const version of releases) fs.writeFileSync(path.join(thumbs, `my-package-${version}.png`), png);
  const service = createPrivatePackageService({ DATA: data, docText: () => '', fs, path, ownerForProject: () => 'u1' });
  writePackageIndex(path.join(data, 'packages', 'index.json'), releases.map((version) => ({ name: 'my-package', version, _projectId: 'p1', _ownerId: 'u1' })));

  const routes = createLocalPackageRoutes({
    DATA: data, fs, BLANK_PNG: blank, log: () => {},
    access: { authorize: (ref) => ({ pid: ref, project: { id: ref, owner: { id: 'u1' } }, access: { canWrite: true, canReview: true, canManage: true, __typename: 'Access' }, share: null }) },
    profileFor: () => null,
    visibleTo: service.visibleTo,
    visibleToUser: service.visibleToUser,
    tarballOf: service.tarballOf,
    thumbsOf: service.thumbsOf,
    publicEntry: service.publicEntry,
  });
  for (const name of ['my-package-1.2.3', 'my-package-1.2.3-small', 'my-package-1.2.3-beta.1+build', 'my-package-1.2.3-beta.1+build-small']) {
    const url = new URL(`http://localhost/v1/package/local/thumbnails/${name}.webp?context=p1`);
    const response = await routes.request(url.pathname + url.search);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }
  // with nobody signed in and no project named, there is nothing to show a picture of
  const anonymous = await routes.request('/v1/package/local/thumbnails/my-package-1.2.3.webp');
  assert.equal(anonymous.status, 200);
  assert.deepEqual(Buffer.from(await anonymous.arrayBuffer()), blank);
  // nor for a project that cannot be read: the answer is the same blank, and says nothing
  const denied = createLocalPackageRoutes({
    DATA: data, fs, BLANK_PNG: blank, log: () => {},
    access: { authorize: () => ({ reason: 'signin' }) },
    profileFor: () => null,
    visibleTo: service.visibleTo, visibleToUser: service.visibleToUser, tarballOf: service.tarballOf, thumbsOf: service.thumbsOf, publicEntry: service.publicEntry,
  });
  const hidden = await denied.request('/v1/package/local/thumbnails/my-package-1.2.3.webp?context=p9');
  assert.deepEqual(Buffer.from(await hidden.arrayBuffer()), blank);
  const index = await denied.request('/v1/package/local/index.json?context=p9');
  assert.deepEqual(await index.json(), []);
});
