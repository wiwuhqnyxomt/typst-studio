import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/auth/db.js';
import { createChangeSet } from '../src/editor/changeset.js';
import { createProjects, isCold, isLoaded } from '../src/editor/projects.js';
import { LISTING_KEYS, ownerWith } from '../src/editor/project-shape.js';
import { createEditorStore } from '../src/editor/store.js';

/**
 * The project list as the engine builds it, over the real store and the real schema: a project
 * that is not in use holds only its listing, and its document is read when it is first used.
 */

const FEATURES = [{ name: 'create-comments', __typename: 'Feature' }];

/** A project as a plain document — the shape the import and the creation paths hand over. */
function document(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Project ${id}`,
    created: 1,
    modified: 2,
    owner: { id: 'u1', name: 'Ann', avatar: null, __typename: 'User' },
    access: { canReview: true, canWrite: true, canManage: true, __typename: 'Access' },
    thumbnail: { id: `${id}/abc`, __typename: 'ProjectThumbnail' },
    packages: [{ name: 'preview/pkg' }],
    folder: { id: 'folder-1', __typename: 'Folder' },
    shareLinkReadOnly: `${id}-read`,
    shareLinkReviewOnly: null,
    shareLinkReadWrite: `${id}-write`,
    externalMembers: [{ id: `m-${id}`, user: { id: 'u2', email: 'Bo@Example.com' }, __typename: 'ProjectMember' }],
    previewed: `${id}-file-1`,
    pinnedVersion: null,
    vcs: null,
    sharedPackages: [],
    pendingInvitations: [],
    settings: '{}',
    files: [
      { id: `${id}-file-1`, name: 'main.typ', size: 100 },
      { id: `${id}-file-2`, name: 'img.png', size: 300 },
    ],
    comments: [{ id: `c-${id}`, text: 'hi' }],
    __typename: 'Project',
    features: FEATURES,
    ...extra,
  };
}

function world(options: { audit?: boolean; scanEvery?: number } = {}) {
  // the scratch database the suite is configured with, emptied of what the editor store owns
  for (const table of ['projects', 'project_invitations', 'team_invitations', 'user_prefs', 'team_prefs']) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec('DELETE FROM editor_kv');

  const log = vi.fn();
  const reads: string[] = [];
  const projects = createProjects({
    read: (id) => {
      reads.push(id);
      return store.documentOf(id);
    },
    onLoad: (project) => store.adopt(project),
    onCool: (project) => store.cooled(project.id),
    onLearn: (key) => store.rememberDocumentKey(key),
    features: () => FEATURES,
    log,
  });
  const store = createEditorStore(db, log, { audit: options.audit, load: (project) => projects.load(project), scanEvery: options.scanEvery });
  const changes = createChangeSet();

  /**
   * Imports the documents, then starts the way the engine does: rows, made into projects that
   * hold their listing. `learn` is whether the stored document keys are known from the start.
   */
  const start = (documents: any[], learn = true) => {
    store.importLegacy({ projects: documents, invitations: [], teamInvitations: [], profiles: {}, teams: [], user: null });
    const stored = store.load();
    if (learn) projects.learnKeys(stored.documentKeys);
    const state = { ...stored, projects: stored.projects.map(projects.cold) };
    return { state, stored };
  };
  const row = (id: string) =>
    db
      .prepare("SELECT name, owner_json, summary, json_extract(data, '$.name') AS in_document, json_extract(data, '$.comments') AS comments FROM projects WHERE id = ?")
      .get(id) as { name: string; owner_json: string; summary: string; in_document: string; comments: string };
  return { store, projects, changes, reads, log, start, row };
}

const ownKeys = (project: any) => Object.keys(project).sort();

describe('a project holds its listing, and its document only while it is in use', () => {
  it('starts with the listing alone, and reads the document at the first document field', () => {
    const { start, store, reads } = world();
    const { state, stored } = start([document('p1')]);

    const p = state.projects[0];
    expect(isLoaded(p)).toBe(false);
    expect(isCold(p)).toBe(true);
    expect(ownKeys(p)).toEqual([...LISTING_KEYS, '__typename'].sort());
    expect(reads).toEqual([]);
    // the listing is there, as ordinary properties, for a dashboard or an access check
    expect(p).toMatchObject({ id: 'p1', name: 'Project p1', owner: { id: 'u1' }, folder: { id: 'folder-1' } });
    expect(p.access).toEqual({ canReview: true, canWrite: true, canManage: true, __typename: 'Access' });
    expect({ ...p }).toMatchObject({ id: 'p1', name: 'Project p1' }); // a spread sees the listing
    expect(p.features).toEqual(FEATURES); // the constant list, without being part of the document

    // the first document field brings the document in — into the same object
    expect(p.files.map((f: any) => f.name)).toEqual(['main.typ', 'img.png']);
    expect(isLoaded(p)).toBe(true);
    expect(reads).toEqual(['p1']);
    expect(p.comments).toEqual([{ id: 'c-p1', text: 'hi' }]);
    expect(p.externalMembers[0].user.id).toBe('u2');
    expect(ownKeys(p)).toContain('files');
    expect({ ...p }).toMatchObject({ files: p.files, comments: p.comments });
    // what the store knows without a document: size, files, members, lookups
    expect(stored.projects[0]).toMatchObject({ id: 'p1', name: 'Project p1', size: 400, deleted: 0 });
    expect(store.membersOf('p1')).toEqual(['id:m-p1', 'id:u2', 'mail:bo@example.com']);
    expect(stored.documentKeys).toEqual(expect.arrayContaining(['files', 'comments', 'shareLinkReadOnly']));
  });

  it('patches the stored document text when only the listing of a project changed', async () => {
    const { start, store, changes, reads, row } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];

    // a rename of a project that is not in use: no document is read
    p.name = 'Renamed';
    p.modified = 1795961541000;
    changes.project(p);
    store.save(state, changes);
    expect(reads).toEqual([]);
    expect(row('p1')).toMatchObject({ name: 'Renamed', in_document: 'Renamed' });
    expect(isCold(p)).toBe(true);

    // the document, when it is read, carries the listing the row states for it
    expect(JSON.parse(store.documentOf('p1') ?? '{}')).toMatchObject({ name: 'Renamed', modified: 1795961541000 });
    expect(p.files).toHaveLength(2);
    expect(reads).toHaveLength(1);
    // SQLite patched that text, and it orders its keys its own way: it must still read as
    // exactly what the project holds, or the reconcile would report a change nobody made
    expect(db.prepare('SELECT data FROM projects WHERE id = ?').get('p1')!.data).toContain('"modified":1795961541000,');
    expect(store.isCurrent(p)).toBe(true);
    await expect(store.reconcile(state, Infinity)).resolves.toBe(0);
    changes.project(p);
    store.save(state, changes);
    expect(store.isCurrent(p)).toBe(true);
  });

  it('writes a whole document once it is in memory, and only when it changed', () => {
    const { start, store, changes, row } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    expect(p.comments).toHaveLength(1);

    p.comments.push({ id: 'c2', text: 'again' });
    expect(store.isCurrent(p)).toBe(false);
    changes.project(p);
    store.save(state, changes);
    expect(store.isCurrent(p)).toBe(true);
    expect(JSON.parse(row('p1').comments)).toEqual([{ id: 'c-p1', text: 'hi' }, { id: 'c2', text: 'again' }]);
    expect(store.stats(['p1']).get('p1')).toEqual({ size: 400, files: 2, active: true });

    // a mark without a change writes nothing: the stored text is what the project holds
    changes.project(p);
    store.save(state, changes);
    expect(store.isCurrent(p)).toBe(true);
  });

  it('gives whatever serialises a project its whole document, without the feature list', () => {
    const { start } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    const text = JSON.stringify(p);
    expect(isLoaded(p)).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ id: 'p1', name: 'Project p1', files: p.files, comments: p.comments });
    expect(JSON.parse(text)).not.toHaveProperty('features');
  });

  it('lets an idle document go once the stored copy is current, and reads it again when needed', () => {
    const { start, store, projects, reads, changes, log } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    expect(p.files).toHaveLength(2);
    expect(reads).toHaveLength(1);

    // not while a change is unwritten
    p.comments.push({ id: 'c2' });
    expect(store.isCurrent(p)).toBe(false);
    changes.project(p);
    store.save(state, changes);

    projects.cool(p);
    expect(isLoaded(p)).toBe(false);
    expect(isCold(p)).toBe(true);
    expect(ownKeys(p)).toEqual([...LISTING_KEYS, '__typename'].sort());
    expect(p.files).toHaveLength(2);
    expect(reads).toHaveLength(2);
    expect(isLoaded(p)).toBe(true);
    expect(log).not.toHaveBeenCalled();
    // the document came back as it was stored, listing and all
    expect(p.comments).toHaveLength(2);
    expect(p.name).toBe('Project p1');
    // a project without a stored document is reported, and stays as it is
    projects.cool(p);
    db.prepare('DELETE FROM projects WHERE id = ?').run('p1');
    expect(() => p.files).not.toThrow();
    expect(isLoaded(p)).toBe(false);
    expect(log).toHaveBeenCalledWith('project p1 has no stored document');
  });

  it('is no trouble to what runs unattended when a document is missing or corrupt', async () => {
    const { start, store, projects, changes } = world();
    const { state } = start([document('p1'), document('p2')]);
    const [missing, corrupt] = state.projects;
    db.prepare('DELETE FROM projects WHERE id = ?').run('p1');
    db.prepare('UPDATE projects SET data = ? WHERE id = ?').run('{not json', 'p2');
    // reading what is not there throws nothing and loads nothing; a corrupt document throws
    expect(() => missing.files).not.toThrow();
    expect(() => corrupt.files).toThrow();
    expect(isLoaded(missing)).toBe(false);
    expect(isLoaded(corrupt)).toBe(false);
    // the sweep: neither is in memory, so neither is looked at; the reconcile: likewise
    expect(() => {
      for (const p of state.projects) {
        if (!isLoaded(p) || projects.idleFor(p) < 1000 || changes.projects.has(p.id)) continue;
        store.isCurrent(p);
      }
    }).not.toThrow();
    await expect(store.reconcile(state, Infinity)).resolves.toBe(0); // p1's row is gone, and that is marked by nobody: found below
  });

  it('learns a document key it did not know, and remembers it for the next start', () => {
    const { start, store, projects } = world();
    const { state, stored } = start([document('p1', { custom: { kept: true } })]);
    expect(stored.documentKeys).toContain('custom');
    projects.learnKeys(stored.documentKeys);

    const p = state.projects[0];
    expect(isCold(p)).toBe(true);
    expect(p.custom).toEqual({ kept: true }); // the accessor exists: reading it loads the document
    expect(isLoaded(p)).toBe(true);
    expect(JSON.parse(db.prepare("SELECT value FROM editor_kv WHERE key = 'project_document_keys'").get()!.value as string)).toContain('custom');
    expect(store.lookup('p1')).toEqual({ projectId: 'p1', kind: 'id' });
  });

  it('does not lose a key written through no accessor: such a project counts as in memory', () => {
    const { start, store, changes, reads } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    // a key no accessor knows is written straight onto the object, which is not in memory
    p.somethingNew = 42;
    expect(isCold(p)).toBe(false);
    changes.project(p);
    store.save(state, changes);
    expect(reads).toEqual(['p1']); // the save brought the document in, and wrote all of it
    expect(JSON.parse(store.documentOf('p1') ?? '{}')).toMatchObject({ somethingNew: 42, comments: [{ id: 'c-p1' }] });
  });

  it('learns a key met in a stored document as that document is read, and remembers it', () => {
    const { start, store, projects } = world();
    const { state } = start([document('p1', { later: 'field' })], false); // a start that did not learn the stored keys
    const p = state.projects[0];
    expect(p.later).toBeUndefined();
    expect(isLoaded(p)).toBe(false);
    expect(p.files).toHaveLength(2); // reading the document teaches the key…
    expect(p.later).toBe('field');
    // …and the store keeps it, so that the next start knows it before the first read
    expect(JSON.parse(db.prepare("SELECT value FROM editor_kv WHERE key = 'project_document_keys'").get()!.value as string)).toContain('later');
    store.rememberDocumentKey('later'); // again: harmless
    expect(JSON.parse(db.prepare("SELECT value FROM editor_kv WHERE key = 'project_document_keys'").get()!.value as string).filter((k: string) => k === 'later')).toEqual(['later']);
  });
});

describe('where a key leads', () => {
  it('knows who a project is shared with, the way the access checks read a member', () => {
    const { start, store } = world();
    start([
      document('p1', {
        externalMembers: [
          // the shape real projects have: a user, no address anywhere
          { __typename: 'ProjectMember', canWrite: false, canReview: true, user: { id: 'u2', name: 'Bo', avatar: null, __typename: 'User' } },
          { id: 'm-invited', user: { id: 'u3', email: { address: 'Cy@Example.invalid', confirmed: false } } },
          { user: { id: 'u4', email: 'Dee@Example.invalid' } },
        ],
      }),
    ]);
    expect(store.membersOf('p1')).toEqual(['id:m-invited', 'id:u2', 'id:u3', 'id:u4', 'mail:cy@example.invalid', 'mail:dee@example.invalid']);
  });

  it('is answered from the document while the project is in memory, and from the table otherwise', async () => {
    const { start, store, projects, changes } = world();
    const { state } = start([document('p1'), document('p2')]);
    const [p1, p2] = state.projects;

    // not in memory: the table
    expect(store.lookup('p1')).toEqual({ projectId: 'p1', kind: 'id' });
    expect(store.lookup('p1-read')).toEqual({ projectId: 'p1', kind: 'read' });
    expect(store.lookup('p1-write')).toEqual({ projectId: 'p1', kind: 'write' });
    expect(store.lookup('p2-file-1')).toEqual({ projectId: 'p2', kind: 'file' });
    expect(store.lookup('p1-nothing')).toBeNull();

    // in memory: the document, as it is now — before anything is saved
    p1.shareLinkReadOnly = 'p1-rotated';
    p1.files.push({ id: 'p1-file-3', name: 'new.typ', size: 1 });
    store.keysChanged(p1);
    expect(store.lookup('p1-rotated')).toEqual({ projectId: 'p1', kind: 'read' });
    expect(store.lookup('p1-read')).toBeNull();
    expect(store.lookup('p1-file-3')).toEqual({ projectId: 'p1', kind: 'file' });
    expect(db.prepare("SELECT project_id FROM project_keys WHERE key = 'p1-read'").get()?.project_id).toBe('p1'); // the table lags

    changes.project(p1);
    store.save(state, changes);
    expect(db.prepare("SELECT project_id FROM project_keys WHERE key = 'p1-rotated'").get()?.project_id).toBe('p1');
    expect(db.prepare("SELECT project_id FROM project_keys WHERE key = 'p1-read'").get()).toBeNull();

    // let go of: the table answers again, with what was saved
    projects.cool(p1);
    expect(store.lookup('p1-rotated')).toEqual({ projectId: 'p1', kind: 'read' });
    expect(store.lookup('p1-file-3')).toEqual({ projectId: 'p1', kind: 'file' });

    // gone: nothing leads there any more, and neither table keeps a row
    changes.projectGone('p2');
    store.save(state, changes);
    expect(store.lookup('p2')).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_keys WHERE project_id = ?').get('p2')!.n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?').get('p2')!.n).toBe(0);
  });

  it('takes a member the document no longer has out of the table with the next save', () => {
    const { start, store, changes } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    p.externalMembers = [];
    changes.project(p);
    store.save(state, changes);
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?').get('p1')!.n).toBe(0);
  });
});

describe('the safety net behind the change marks', () => {
  it('writes a change in memory that no mark reported', async () => {
    const { start, store, changes } = world();
    const { state } = start([document('p1')]);
    const p = state.projects[0];
    expect(p.comments).toHaveLength(1);

    p.comments.push({ id: 'c2' }); // no mark
    const onMiss = vi.fn();
    await expect(store.reconcile(state, Infinity, onMiss)).resolves.toBe(1);
    expect(onMiss).toHaveBeenCalledWith('project p1: comments');
    expect(store.isCurrent(p)).toBe(true);
    expect(JSON.parse(store.documentOf('p1') ?? '{}').comments).toHaveLength(2);

    // a project that is marked is about to be saved: not the reconcile's business
    p.comments.push({ id: 'c3' });
    changes.project(p);
    await expect(store.reconcile(state, Infinity, undefined, changes.projects)).resolves.toBe(0);
  });

  it('sees a listing changed without a mark only in audit mode', async () => {
    const quiet = world();
    const quietState = quiet.start([document('p1')]).state;
    quietState.projects[0].name = 'Unmarked';
    await expect(quiet.store.reconcile(quietState, Infinity)).resolves.toBe(0);
    expect(quiet.row('p1').name).toBe('Project p1');

    const loud = world({ audit: true });
    const loudState = loud.start([document('p1')]).state;
    loudState.projects[0].name = 'Unmarked';
    const onMiss = vi.fn();
    await expect(loud.store.reconcile(loudState, Infinity, onMiss)).resolves.toBe(1);
    expect(onMiss).toHaveBeenCalledWith('project p1: listing');
    expect(loud.row('p1')).toMatchObject({ name: 'Unmarked', in_document: 'Unmarked' });
    await expect(loud.store.reconcile(loudState, Infinity)).resolves.toBe(0);
  });

  it('deletes the row of a project that left the list without a mark', async () => {
    const { start, store, changes } = world();
    const { state } = start([document('p1'), document('p2')]);
    expect(store.stats(['p1', 'p2']).size).toBe(2);

    state.projects = state.projects.filter((p: any) => p.id !== 'p1'); // no mark
    const onMiss = vi.fn();
    await expect(store.reconcile(state, Infinity, onMiss)).resolves.toBe(1);
    expect(onMiss).toHaveBeenCalledWith('project p1 (gone)');
    expect(store.stats(['p1', 'p2']).size).toBe(1);
    expect(store.lookup('p1')).toBeNull();
    expect(store.lookup('p2')).toEqual({ projectId: 'p2', kind: 'id' });

    // a project that is gone and marked is written by the save, not reported as a miss
    state.projects = [];
    changes.projectGone('p2');
    await expect(store.reconcile(state, Infinity, undefined, changes.projects)).resolves.toBe(0);
    store.save(state, changes);
    expect(store.stats(['p2']).size).toBe(0);
  });

  it('concludes nothing about projects without a list — but an empty list is a list', async () => {
    const { start, store, row } = world();
    const { state } = start([document('p1'), document('p2')]);
    const onMiss = vi.fn();
    // a state whose list is missing or malformed must never read as "every project is gone"
    await expect(store.reconcile({ ...state, projects: {} }, Infinity, onMiss)).resolves.toBe(0);
    await expect(store.reconcile({ ...state, projects: undefined }, Infinity, onMiss)).resolves.toBe(0);
    await expect(store.reconcile({ teams: [] }, Infinity, onMiss)).resolves.toBe(0);
    expect(onMiss).not.toHaveBeenCalled();
    expect(store.stats(['p1', 'p2']).size).toBe(2);
    // the same for a whole-graph save: it refuses, and rolls back, where going on would empty the table
    const all = createChangeSet();
    all.everything();
    expect(() => store.save({ ...state, projects: undefined }, all)).toThrow(/not a list/);
    expect(all.all).toBe(true); // nothing was committed, so the save is still owed
    expect(store.stats(['p1', 'p2']).size).toBe(2);
    expect(row('p1').name).toBe('Project p1');

    // an empty list says that every project is gone
    await expect(store.reconcile({ ...state, projects: [] }, Infinity)).resolves.toBe(2);
    expect(store.stats(['p1', 'p2']).size).toBe(0);
  });

  it('reads every id on a pass when told to, whatever the numbers say', async () => {
    // A removal and an addition, both unmarked, in one window: rows and list still agree at the
    // moment of the pass, because the addition is written only at the end of it.
    const { start, store, projects } = world({ scanEvery: 1 });
    const { state } = start([document('p1'), document('p2')]);
    state.projects.shift();
    state.projects.push(projects.create(document('p3')));
    await expect(store.reconcile(state, Infinity)).resolves.toBe(2); // p3 never stored, p1 gone
    expect(store.stats(['p1', 'p2', 'p3']).size).toBe(2);
    expect(store.lookup('p1')).toBeNull();
    expect(store.lookup('p3')).toEqual({ projectId: 'p3', kind: 'id' });
  });

  it('finds a lone hidden removal on the next pass by its numbers, and a kept-hidden one by reading every id', async () => {
    const { start, store, projects } = world();
    const { state } = start([document('p1'), document('p2')]);
    await expect(store.reconcile(state, Infinity)).resolves.toBe(0); // the scan at start
    state.projects.shift(); // p1 leaves without a mark
    state.projects.push(projects.create(document('p3')));
    expect(await store.reconcile(state, Infinity)).toBe(1); // the addition; p1 not seen this once
    expect(store.stats(['p1', 'p2', 'p3']).size).toBe(3);
    expect(await store.reconcile(state, Infinity)).toBe(1); // now the numbers say it
    expect(store.stats(['p1', 'p2', 'p3']).size).toBe(2);

    // Hidden for as long as an addition nobody marked is waiting at the moment of every pass
    state.projects.shift(); // p2 leaves without a mark
    const found: number[] = [];
    for (let i = 0; i < 20; i++) {
      state.projects.push(projects.create(document(`p${10 + i}`)));
      found.push(await store.reconcile(state, Infinity));
    }
    // every pass writes its addition and sees nothing else, until the twentieth pass after
    // start reads every id: that one writes its addition and the removal both
    const passesBeforeTheLoop = 3; // the scan at start, the addition, the pass the numbers spoke
    expect(found.map((n, i) => (i === 20 - passesBeforeTheLoop ? 2 : 1))).toEqual(found);
    expect(store.lookup('p2')).toBeNull();
    expect(store.stats(['p3']).size).toBe(1);
  });

  it('yields to the server between stretches of its comparison', async () => {
    const { start, store } = world();
    const { state } = start(Array.from({ length: 7 }, (_, n) => document(`p${n}`)));
    for (const p of state.projects) p.comments.push({ id: 'unmarked' });

    // work queued before the reconcile runs before it has finished comparing
    let served = false;
    setImmediate(() => {
      served = true;
    });
    let finished = false;
    const done = store.reconcile(state, 1).then((missed) => {
      finished = true;
      return missed;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(served).toBe(true);
    expect(finished).toBe(false);
    await expect(done).resolves.toBe(7);
  });
});

describe('a large world weighs what its distinct values weigh', () => {
  it('shares the owner, the access, the folder and an empty package list between the projects that carry the same, frozen', () => {
    const { start } = world();
    const bare = (id: string) => ({ ...document(id), thumbnail: null, packages: [] });
    const { state } = start([bare('p1'), bare('p2')]);
    const [a, b] = state.projects;
    expect(a.owner).toBe(b.owner);
    expect(a.access).toBe(b.access);
    expect(a.folder).toBe(b.folder);
    expect(a.packages).toBe(b.packages);
    expect(a.id).not.toBe(b.id);
    expect(a.name).not.toBe(b.name);
    for (const value of [a.owner, a.access, a.folder, a.packages]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    // a change meant for one project cannot reach the others: writing into a shared value throws
    expect(() => {
      (a.owner as any).name = 'Zed';
    }).toThrow(TypeError);
    expect(() => {
      (a.packages as any).push({ name: 'preview/pkg' });
    }).toThrow(TypeError);
    expect(() => {
      (a.access as any).canWrite = false;
    }).toThrow(TypeError);
    expect(b.owner.name).toBe('Ann');
    expect(b.access.canWrite).toBe(true);
  });

  it('shares the access and the folder even where a thumbnail names each project its own', () => {
    const { start } = world();
    const { state } = start([document('p1'), document('p2')]);
    const [a, b] = state.projects;
    expect(a.thumbnail).not.toBe(b.thumbnail);
    expect(a.thumbnail.id).toBe('p1/abc');
    expect(a.access).toBe(b.access);
    expect(a.folder).toBe(b.folder);
    expect(a.packages).not.toBe(b.packages); // each names a package: not claimed to be the same
  });

  it('changes an owner by writing a new one, which the projects of that owner then share', () => {
    const { start } = world();
    const { state } = start([document('p1'), document('p2')]);
    const [a, b] = state.projects;
    ownerWith(a, { name: 'Anna' });
    expect(a.owner).toEqual({ id: 'u1', name: 'Anna', avatar: null, __typename: 'User' });
    expect(b.owner.name).toBe('Ann');
    ownerWith(b, { name: 'Anna' });
    expect(a.owner).toBe(b.owner);
    expect(Object.isFrozen(a.owner)).toBe(true);
    // a field given as undefined is dropped, as the store drops it
    ownerWith(a, { avatar: undefined });
    expect('avatar' in a.owner).toBe(false);
    expect(a.owner.id).toBe('u1');
    // a project whose owner was a plain id gets an object
    const plain: any = { owner: 'u9' };
    ownerWith(plain, { name: 'Kim' });
    expect(plain.owner).toEqual({ id: 'u9', name: 'Kim' });
  });

  it('counts the documents in memory as they come in and go, and times their idleness', () => {
    const { start, projects } = world();
    const { state } = start([document('p1'), document('p2'), document('p3')]);
    expect(projects.loadedCount()).toBe(0);
    expect(projects.idleFor(state.projects[0])).toBe(0);
    void state.projects[0].comments; // a document field brings the document in
    void state.projects[2].files;
    expect(projects.loadedCount()).toBe(2);
    expect(projects.idleFor(state.projects[0])).toBeLessThan(1000);
    projects.cool(state.projects[0]);
    expect(projects.loadedCount()).toBe(1);
    expect(isLoaded(state.projects[0])).toBe(false);
    expect(isCold(state.projects[1])).toBe(true);
    // the touched time is not a key of the document: what the store compares sees the listing alone
    expect(ownKeys(state.projects[2]).includes('comments')).toBe(true);
    expect(Object.getOwnPropertySymbols(state.projects[2]).every((symbol) => symbol.description !== 'touched' || !Object.prototype.propertyIsEnumerable.call(state.projects[2], symbol))).toBe(true);
    // a project made at runtime counts from the start
    const made = projects.create(document('p4'));
    expect(projects.loadedCount()).toBe(2);
    expect(isLoaded(made)).toBe(true);
  });
});
