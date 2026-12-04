// What a signed-in user may do to a project, and to a file, and what a member may do to a project
// that is not theirs to manage. These are the checks for the access work: each names a way a request
// used to get more than it should — one project checked and another changed, an operation the
// dispatcher could not place and so ran unchecked, a write-only member managing, a share link
// handing a reader the keys, a file stored for a file the project does not hold, a thumbnail or a
// sharing setting changed by anyone, a password set over one that exists, a package taken back by a
// project that did not publish it, a package's index or tarball handed to whoever asks for it while
// two owners hold the same name — and expects the answer that closes it.
//
// usage: access-check.mjs <base>
//   Against a running server on a world of seed.mjs (user u's cookie is typst-session=tok-u, and
//   u may edit the project p<u>). prod-check.sh runs it. Prints one `ok` / `FAIL` line per check;
//   exits with the number of failures.
import process from 'node:process';
import { readZip } from './zip-read.mjs';

const [, , base] = process.argv;
let failures = 0;
const ok = (text) => console.log(`ok    ${text}`);
const fail = (text) => { failures++; console.log(`FAIL  ${text}`); };
const expect = (condition, text) => (condition ? ok(text) : fail(text));
// whatever is still pending when this fires has not been answered: said, instead of a hang
setTimeout(() => { fail('the access probe did not finish in 30 seconds'); process.exit(failures); }, 30_000);

const cookie = (user) => (user === null ? '' : `typst-session=tok-${user}`);
const call = (user, method, path, body, type = 'application/json') =>
  fetch(`${base}${path}`, {
    method,
    body: body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    headers: { ...(user === null ? {} : { Cookie: cookie(user) }), 'Content-Type': type },
    signal: AbortSignal.timeout(20_000),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }));
const gql = (user, operationName, variables, mutation = true) =>
  call(user, 'POST', '/v1/graphql', { operationName, variables, query: `${mutation ? 'mutation' : 'query'} ${operationName} { __typename }` });

const errorOf = (res) => res.body?.errors?.[0]?.message ?? null;
const refused = (res, ...words) => Boolean(errorOf(res)) && (words.length === 0 || words.some((word) => errorOf(res).includes(word)));
const projectOf = async (user, id) => (await gql(user, 'ProjectFiles', { id }, false)).body?.data?.project ?? null;
const fileNames = (project) => (project?.files ?? []).map((f) => f.name);
const SHARE_LINKS = ['shareLinkReadOnly', 'shareLinkReviewOnly', 'shareLinkReadWrite'];
const shareLinksIn = (project) => SHARE_LINKS.filter((link) => link in (project ?? {}));

// ---- a stranger names one project to be checked and another to be changed -----------------------------
// User 3 owns p3 and has no access to p1. A request may carry both `project` and `projectId`: the
// project that is checked must be the project that is changed.
let res = await gql(3, 'EditProject', { project: 'p3', projectId: 'p1', name: 'Taken over' });
let p1 = await projectOf(1, 'p1');
expect(refused(res, 'access') && p1?.name === 'Project 1', `a project renamed through another project's name: refused, and not renamed (${res.status}, "${errorOf(res)}"; now "${p1?.name}")`);

res = await gql(3, 'CreateMagicFileMutation', { project: 'p3', projectId: 'p1', name: 'planted.bib', magic: {} });
p1 = await projectOf(1, 'p1');
expect(refused(res, 'access') && !fileNames(p1).includes('planted.bib'), `a file made in a project through another project's name: refused, and not made (${res.status}; files: ${fileNames(p1).join(',')})`);

const commentsBefore = (p1?.comments ?? []).length;
res = await gql(3, 'CreateCommentMutation', { project: 'p3', projectId: 'p1', file: 'f1', content: 'from a stranger' });
p1 = await projectOf(1, 'p1');
expect(refused(res, 'access') && (p1?.comments ?? []).length === commentsBefore, `a comment made on a project through another project's name: refused, and not made (${res.status} "${errorOf(res)}")`);

// ---- an operation that names no project is authorized on the project holding what it changes -------------
// ConvertToEditableTextMutation names a file. It used to be run unchecked, because its name and its
// variables place it nowhere.
const uploaded = await call(1, 'POST', '/v1/files/p1?name=image.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), 'application/octet-stream');
const blob = uploaded.body?.id;
res = await gql(3, 'ConvertToEditableTextMutation', { id: blob });
p1 = await projectOf(1, 'p1');
const blobNow = (p1?.files ?? []).find((f) => f.id === blob);
expect(uploaded.status === 200 && refused(res, 'access') && blobNow?.isMultiplayable === false, `a stranger's file turned to editable text: refused, and not turned (${res.status}; multiplayer: ${blobNow?.isMultiplayable})`);

res = await gql(3, 'NewRevisions', { project: 'p1' }, false);
expect(res.body?.data?.project === null, `whether a stranger's project has revisions is not answered (${JSON.stringify(res.body?.data).slice(0, 60)})`);

// ---- a stored file is one the project holds ---------------------------------------------------------------
res = await call(1, 'PUT', '/v1/files/p1/notafile', Buffer.from('bytes'), 'application/octet-stream');
const after = await call(1, 'GET', '/v1/files/p1/notafile');
expect(res.status === 404 && after.status === 404, `a file the project does not hold is not replaced, and reads back as nothing (PUT ${res.status}, GET ${after.status})`);

res = await call(1, 'POST', '/v1/files/p1?name=latin.typ', Buffer.from([0x61, 0xff, 0xfe, 0x62]), 'application/octet-stream');
p1 = await projectOf(1, 'p1');
expect(res.status === 400 && !fileNames(p1).includes('latin.typ'), `bytes that are not UTF-8 are not made into a document with characters replaced (${res.status} ${res.body?.error?.code ?? ''})`);

// ---- a project's thumbnail is stored by whoever may write in it -------------------------------------------
res = await call(3, 'PUT', '/v1/projects/p1/thumb/abc123', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'application/octet-stream');
expect(res.status === 403, `a stranger's thumbnail for a project: refused (${res.status})`);
res = await call(null, 'PUT', '/v1/projects/p1/thumb/abc123', Buffer.from([0x89, 0x50]), 'application/octet-stream');
expect(res.status === 401, `a thumbnail for a project, from nobody signed in: refused (${res.status})`);
res = await call(1, 'PUT', '/v1/projects/p1/thumb/abc123', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'application/octet-stream');
expect(res.status === 200, `the owner's thumbnail for their project: stored (${res.status})`);

// ---- which packages a project shares is the caller's to see by access, not by a parameter -----------------
res = await call(3, 'GET', '/api/projects/p1/shared-packages?access=manage');
expect(res.status === 403, `a project's shared packages, asked for by a stranger as a manager: refused (${res.status})`);
res = await call(3, 'PUT', '/api/projects/p1/shared-packages', { names: ['anything'] });
expect(res.status === 403, `a project's shared packages, set by a stranger: refused (${res.status})`);
res = await call(1, 'GET', '/api/projects/p1/shared-packages?access=read');
expect(res.status === 200, `the owner's own project's shared packages: answered (${res.status})`);

// ---- a copy is made in a workspace the caller may create in -----------------------------------------------
res = await gql(3, 'DuplicateProjectMutation', { id: 'p3', owner: 'u1' });
expect(refused(res, 'workspace') || res.body?.data?.duplicateProject?.owner?.id !== 'u1', `a copy made into someone else's workspace: refused (${res.status} "${errorOf(res)}")`);

// ---- a password is added to an account that has none -----------------------------------------------------
// User 4: no other probe depends on this account, whatever this one does to it.
res = await gql(4, 'AddPassword', { newPassword: 'set-over-the-old-one' });
expect(refused(res, 'password') && !res.body?.data?.addPassword, `a password set over the one an account has: refused (${res.status} "${errorOf(res)}")`);

// ---- a package is taken back by the project that published it --------------------------------------------
// User 4 publishes a package from their own project, with a manifest uploaded as a file.
await call(4, 'POST', '/v1/files/p4?name=typst.toml', '[package]\nname = "probe-pkg-a"\nversion = "0.1.0"\n', 'text/plain');
await call(4, 'POST', '/v1/files/p4?name=lib.typ', '', 'text/plain');
const publishAnswer = await gql(4, 'PublishPackage', { projectId: 'p4' });
const publishStatus = publishAnswer.status;
const publishError = errorOf(publishAnswer);
const published = publishStatus === 200 && !publishError;
res = published ? await gql(3, 'DeletePackage', { projectId: 'p3', name: 'probe-pkg-a', version: '0.1.0' }) : { status: 0 };
const index = await call(4, 'GET', '/v1/package/local/index.json');
expect(published && refused(res, 'another project') && (index.body ?? []).some((entry) => entry.name === 'probe-pkg-a'), `a package taken back through another project: refused, and still in the registry (published: ${res === undefined ? '' : publishStatus} "${publishError}"; taken back: ${res.status} "${errorOf(res)}")`);

// ---- a package's name is its owner's to give, and its files are the owner's ----------------------------------
// The index and the tarballs are the compiler's, and scoped: what a project may compile with
// (`?context=<project>`), or what a signed-in user owns — never the whole registry to whoever asks.
const pkgIndex = (user, context) => call(user, 'GET', `/v1/package/local/index.json${context ? `?context=${context}` : ''}`);
const releases = (res) => (Array.isArray(res.body) ? res.body : []);
const holds = (res, name, owner) => releases(res).some((entry) => entry.name === name && entry._ownerId === owner);
const tarball = (user, name, version, context) =>
  call(user, 'GET', `/v1/package/local/${name}-${version}.tar.gz${context ? `?context=${context}` : ''}`);
const tarballBytes = async (user, name, version) => {
  const r = await fetch(`${base}/v1/package/local/${name}-${version}.tar.gz`, { headers: { Cookie: cookie(user) }, signal: AbortSignal.timeout(20_000) });
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
};
res = await pkgIndex(null);
expect(res.status === 200 && releases(res).length === 0, `the package index, asked for by nobody: empty (${res.status}, ${releases(res).length} entries)`);
res = await pkgIndex(4);
expect(holds(res, 'probe-pkg-a', 'u4'), `the package index, asked for by the publisher: their release, under their id`);
res = await pkgIndex(3);
expect(!releases(res).some((entry) => entry.name === 'probe-pkg-a'), `the package index, asked for by another user: not the publisher's release`);
res = await pkgIndex(3, 'p4');
expect(res.status === 200 && releases(res).length === 0, `the package index for a project the caller may not read: empty, and saying nothing (${res.status})`);
res = await pkgIndex(4, 'p4');
expect(holds(res, 'probe-pkg-a', 'u4'), `the package index for the publisher's own project: their release`);
res = await tarball(null, 'probe-pkg-a', '0.1.0');
expect(res.status === 404, `a package's tarball, asked for by nobody: not found (${res.status})`);
res = await tarball(3, 'probe-pkg-a', '0.1.0');
expect(res.status === 404, `a package's tarball, asked for by another user: not found (${res.status})`);
res = await tarball(3, 'probe-pkg-a', '0.1.0', 'p3');
expect(res.status === 404, `a package's tarball for another user's project: not found (${res.status})`);
res = await tarball(4, 'probe-pkg-a', '0.1.0');
expect(res.status === 200, `the publisher's tarball, asked for by the publisher: given (${res.status})`);
// User 3 publishes a package of the same name from their own project: the name is theirs to give too.
await call(3, 'POST', '/v1/files/p3?name=typst.toml', '[package]\nname = "probe-pkg-a"\nversion = "0.1.0"\ndescription = "three"\n', 'text/plain');
await call(3, 'POST', '/v1/files/p3?name=lib.typ', '', 'text/plain');
res = await gql(3, 'PublishPackage', { projectId: 'p3' });
const secondPublish = res.status === 200 && !errorOf(res);
res = await pkgIndex(3);
const threeHolds = secondPublish && holds(res, 'probe-pkg-a', 'u3');
res = await pkgIndex(4);
expect(threeHolds && holds(res, 'probe-pkg-a', 'u4'), `two owners, one name: each publishes it, and each index holds the owner's release`);
const [three, four] = [await tarballBytes(3, 'probe-pkg-a', '0.1.0'), await tarballBytes(4, 'probe-pkg-a', '0.1.0')];
expect(three.status === 200 && four.status === 200 && three.bytes.length > 0 && !three.bytes.equals(four.bytes), `two owners, one name: each tarball is the owner's own (they differ: ${three.bytes.length} and ${four.bytes.length} bytes)`);
res = await gql(3, 'DeletePackage', { projectId: 'p3', name: 'probe-pkg-a', version: '0.1.0' });
const taken = res.status === 200 && !errorOf(res);
res = await pkgIndex(4);
const kept = holds(res, 'probe-pkg-a', 'u4');
res = await tarball(4, 'probe-pkg-a', '0.1.0');
expect(taken && kept && res.status === 200, `one owner's take-back: the other owner's release and tarball stay (${res.status})`);
// One source project per owner and name: the same owner's other project may not take the name over.
res = await gql(4, 'CreateProjectMutation', { name: 'Second' });
const second = res.body?.data?.createProject?.id;
if (second) {
  await call(4, 'POST', `/v1/files/${second}?name=typst.toml`, '[package]\nname = "probe-pkg-a"\nversion = "0.1.0"\n', 'text/plain');
  res = await gql(4, 'PublishPackage', { projectId: second });
}
expect(Boolean(second) && refused(res, 'already exists'), `the same owner's other project, publishing the name again: refused`);

// ---- the takeout: what goes out comes back, and nothing of it is lost on the way --------------------------
// User 1 puts a text file and a binary file into their project, takes the account out, brings the
// archive back in as new projects, and takes it out again: the project that came back has the
// original's files, byte for byte. Two projects of one name each keep their own directory in the
// archive — one path can hold the files of only one of them, and used to.
await call(1, 'POST', '/v1/files/p1?name=round-trip.typ', 'Hello, takeout.\n', 'text/plain');
await call(1, 'POST', '/v1/files/p1?name=round-trip.bin', Buffer.from([0x00, 0x01, 0xff, 0x42]), 'application/octet-stream');
const get = async (user, path) => {
  const r = await fetch(`${base}${path}`, { headers: { Cookie: cookie(user) }, signal: AbortSignal.timeout(20_000) });
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
};
const entriesOf = (zip) => new Map(readZip(zip).map((e) => [e.name, e.data]));
const manifestOf = (entries) => JSON.parse(entries.get('User.json').toString('utf8'));
const dirOf = (p) => p.archivePath ?? `Personal Projects/Projects/${p.name}`;
const filesOf = (entries, p) => (p?.files ?? []).map((f) => ({ name: f.name, data: entries.get(`${dirOf(p)}/${f.name}`) }));
const first = await get(1, '/v1/data_takeout');
const back = first.status === 200 ? await call(1, 'POST', '/v1/projects/import_takeout', first.bytes, 'application/zip') : { status: 0, body: null };
const againTakeout = back.status === 201 ? await get(1, '/v1/data_takeout') : { status: 0, bytes: Buffer.alloc(0) };
let roundTrip = `not answered (takeout ${first.status}, import ${back.status}, takeout ${againTakeout.status})`;
let roundTripOk = false;
if (againTakeout.status === 200) {
  const one = entriesOf(first.bytes);
  const two = entriesOf(againTakeout.bytes);
  const original = manifestOf(one).projects.find((p) => p.id?.id === 'p1') ?? null;
  const made = (back.body?.projects ?? []).map((x) => x.id);
  const returned = manifestOf(two).projects.find((p) => made.includes(p.id?.id) && p.name === original?.name) ?? null;
  const a = filesOf(one, original);
  const b = filesOf(two, returned);
  roundTripOk = a.length >= 2 && a.length === b.length && a.every((f, i) => b[i].name === f.name && f.data && b[i].data && f.data.equals(b[i].data));
  roundTrip = roundTripOk ? 'same files' : `${a.length} files out, ${b.length} back` + (a.length === b.length && a.some((f, i) => !f.data?.equals(b[i].data ?? Buffer.alloc(0))) ? ', contents differ' : '');
}
expect(roundTripOk, `the takeout round trip: the project that came back has the original's files, byte for byte (${roundTrip})`);
// two projects of one name: both in the archive, each under its own directory
const takeout_name = (await projectOf(1, 'p1'))?.name ?? 'Project 1';
res = await gql(1, 'CreateProjectMutation', { name: takeout_name });
const twin = res.body?.data?.createProject?.id;
const third = await get(1, '/v1/data_takeout');
const named = third.status === 200 ? manifestOf(entriesOf(third.bytes)).projects.filter((p) => p.name === takeout_name) : [];
const thirdEntries = third.status === 200 ? entriesOf(third.bytes) : new Map();
const bothKept = named.length >= 2 && new Set(named.map(dirOf)).size === named.length && named.every((p) => (p.files ?? []).every((f) => thirdEntries.has(`${dirOf(p)}/${f.name}`)));
expect(Boolean(twin) && bothKept, `two projects of one name: the archive holds the files of each, under its own directory (${named.length} named "${takeout_name}", ${bothKept ? 'all kept' : 'some lost'})`);

// ---- a share link for viewing lets a stranger in: to read that project, and to nothing else ----------------------
// Made by whoever may manage the project; read by a caller without a session, as the link says; refused
// once taken back. Without a link such a caller gets nothing — not the project by its id, not the dashboard.
res = await gql(1, 'EditProject', { projectId: 'p1', read: true });
const viewLink = res.body?.data?.updateProject?.shareLinkReadOnly;
const throughViewLink = viewLink ? await gql(null, 'ProjectFiles', { id: viewLink }, false) : { body: null };
const viewAccess = throughViewLink.body?.data?.project?.access;
const byId = await gql(null, 'ProjectFiles', { id: 'p1' }, false);
const dashboard = await gql(null, 'DashboardContent', {}, false);
expect(Boolean(viewLink) && Array.isArray(throughViewLink.body?.data?.project?.files) && viewAccess?.canWrite === false && viewAccess?.canManage === false,
  `a share link for viewing: a stranger reads the project through it, and may do nothing more`);
expect(!byId.body?.data?.project && !dashboard.body?.data, `a caller without a session and without a link: the project by its id, and the dashboard, refused`);
await gql(1, 'EditProject', { projectId: 'p1', read: false });
const afterViewRevoke = viewLink ? await gql(null, 'ProjectFiles', { id: viewLink }, false) : { body: null };
expect(!afterViewRevoke.body?.data?.project, `the link taken back: the same stranger is refused again`);
res = await call(1, 'GET', '/api/user/quotas');
expect(typeof res.body?.storageUsed === 'number' && typeof res.body?.activeProjects === 'number' && res.body.activeProjects >= 1,
  `the account's quota usage is measured, not assumed (storage ${res.body?.storageUsed} bytes, ${res.body?.activeProjects} projects)`);

// ---- a member who may write may change a project, and may not manage it ----------------------------------
res = await gql(1, 'InviteProjectMember', { projectId: 'p1', email: 'user2@example.invalid', canWrite: true, canReview: false });
const invited = Boolean(res.body?.data?.inviteProjectMember);
res = invited ? await gql(2, 'ProjectInvitationAcceptMutation', { projectId: 'p1' }) : { status: 0, body: null };
const access = res.body?.data?.acceptProjectInvitation?.access;
expect(invited && !res.body?.errors && access?.canWrite === true && access?.canManage === false, `the one invited accepts their invitation, and is told the access it gives (${res.status} ${JSON.stringify(access)})`);

res = await gql(2, 'EditProject', { projectId: 'p1', name: 'Renamed by a member' });
expect(!res.body?.errors && (await projectOf(2, 'p1'))?.name === 'Renamed by a member', `a member who may write renames the project (${res.status})`);

res = await gql(2, 'EditProject', { projectId: 'p1', write: true });
p1 = await projectOf(1, 'p1');
expect(refused(res, 'manage') && !('shareLinkReadWrite' in (p1 ?? {})), `a member who may write does not make a share link: refused, and none was made (${res.status} "${errorOf(res)}")`);

res = await gql(2, 'deleteProject', { id: 'p1' });
expect(refused(res, 'manage') && (await projectOf(1, 'p1')) !== null, `a member who may write does not delete the project: refused, and it is there (${res.status})`);

res = await gql(2, 'ProjectFiles', { id: 'p1' }, false);
expect(res.body?.data?.project && shareLinksIn(res.body.data.project).length === 0, `a member who may not manage reads the project without its share links (${shareLinksIn(res.body?.data?.project).join(',')})`);

// ---- the owner manages the members: what each may do, who stays, and an invitation taken back ----------------
res = await gql(1, 'UpdateProjectMember', { projectId: 'p1', userId: 'u2', canWrite: false, canReview: true });
p1 = await projectOf(1, 'p1');
const memberNow = (p1?.externalMembers ?? []).find((m) => m.user?.id === 'u2');
expect(!res.body?.errors && memberNow?.canWrite === false && memberNow?.canReview === true, `the owner changes what a member may do: write → review (${res.status} "${errorOf(res)}")`);
res = await gql(2, 'UpdateProjectMember', { projectId: 'p1', userId: 'u2', canWrite: true, canReview: true });
expect(refused(res, 'manage') && ((await projectOf(1, 'p1'))?.externalMembers ?? []).find((m) => m.user?.id === 'u2')?.canWrite === false, `a member does not change the members: refused, and nothing changed (${res.status} "${errorOf(res)}")`);
res = await gql(1, 'InviteProjectMember', { projectId: 'p1', email: 'user3@example.invalid', canWrite: false, canReview: false });
const pendingId = res.body?.data?.inviteProjectMember?.id;
res = pendingId ? await gql(1, 'DeleteProjectInvitation', { projectId: 'p1', id: pendingId }) : { status: 0, body: null };
const stillListed = ((await projectOf(1, 'p1'))?.pendingInvitations ?? []).some((x) => x.id === pendingId);
expect(Boolean(pendingId) && !res.body?.errors && !stillListed, `an invitation is taken back: gone from the project's list (${res.status} "${errorOf(res)}")`);
res = pendingId ? await gql(3, 'ProjectInvitationAcceptMutation', { projectId: 'p1' }) : { status: 0, body: null };
expect(Boolean(pendingId) && Boolean(res.body?.errors) && !((await projectOf(1, 'p1'))?.externalMembers ?? []).some((m) => m.user?.id === 'u3'), `the invitation taken back cannot be accepted (${res.status} "${errorOf(res)}")`);
res = await gql(1, 'DeleteProjectMember', { projectId: 'p1', userId: 'u2' });
expect(!res.body?.errors && !((await projectOf(1, 'p1'))?.externalMembers ?? []).some((m) => m.user?.id === 'u2'), `the owner removes a member (${res.status} "${errorOf(res)}")`);

// ---- a share link hands its holder what it says, and nothing more ----------------------------------------
res = await gql(1, 'EditProject', { projectId: 'p1', read: true, write: true });
const readLink = res.body?.data?.updateProject?.shareLinkReadOnly;
const writeLink = res.body?.data?.updateProject?.shareLinkReadWrite;
expect(Boolean(readLink && writeLink), `the owner makes a read link and a write link, and is shown both (${res.status} "${errorOf(res)}")`);

res = await gql(3, 'ProjectFiles', { id: readLink }, false);
const throughReadLink = res.body?.data?.project;
expect(throughReadLink?.id === 'p1' && shareLinksIn(throughReadLink).length === 0 && !JSON.stringify(res.body).includes(writeLink), `a read link lets its holder read the project, and does not hand them the write link (${shareLinksIn(throughReadLink).join(',')})`);

res = await gql(3, 'ProjectRevokeInvitationMutation', { projectId: writeLink, email: 'nobody@example.invalid' });
expect(refused(res, 'manage'), `a write link does not let its holder manage the project's invitations (${res.status} "${errorOf(res)}")`);

res = await call(3, 'PUT', '/v1/files/p1/notafile', Buffer.from('x'), 'application/octet-stream');
expect(res.status === 403, `a stranger who holds a write link is still a stranger to the project by its id: refused (${res.status})`);

process.exit(failures);
