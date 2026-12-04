import { describe, expect, it } from 'vitest';
import { createProjectResolvers } from '../src/graphql/mutations/projects.js';

function makeHarness() {
  const me = {
    id: 'user-1',
    name: 'Alice',
    avatar: null,
    is_admin: false,
    teams: [{ id: 'team-1', name: 'Acme Team', avatar: null, folders: [{ id: 'tf-1', name: 'Team Folder' }] }],
  };
  const project: any = {
    id: 'proj-1',
    name: 'My Package Project',
    owner: { id: 'user-1', name: 'Alice', avatar: null, __typename: 'User' },
    folder: { id: 'pf-1' },
    files: [],
  };
  let packageIndex = [
    { name: 'my-pkg', version: '0.1.0', _projectId: 'proj-1', _ownerId: 'user-1' },
    { name: 'other-pkg', version: '0.1.0', _projectId: 'proj-2', _ownerId: 'user-1' },
  ];
  const state = {
    projects: [project],
    teams: [
      { id: 'team-1', name: 'Acme Team', avatar: null, folders: [{ id: 'tf-1', name: 'Team Folder' }] },
      { id: 'team-other', name: 'Other Team', avatar: null, folders: [] },
    ],
  };

  const resolvers = createProjectResolvers({
    USER_ID: 'user-1',
    state,
    projectById: (id: string) => state.projects.find((p) => p.id === id) ?? null,
    teamWithId: (id: string) => state.teams.find((t) => t.id === id) ?? null,
    userRef: (uid: string) => ({ id: uid, name: 'Alice', avatar: null, __typename: 'User' }),
    metaView: (p: any) => ({ id: p.id, name: p.name, owner: p.owner, folder: p.folder }),
    touchProject: () => {},
    markProject: () => {},
    markProjectGone: () => {},
    persistState: () => {},
    broadcastRefresh: () => {},
    loadPackageIndex: () => packageIndex,
    savePackageIndex: (next: any[]) => {
      packageIndex = next;
    },
  });

  // The context a resolver is called with: the caller, and the project the dispatcher authorized.
  const ctx = () => ({
    me, userId: 'user-1', reqUserId: 'user-1', pid: project.id, project,
    access: { canWrite: true, canReview: true, canManage: true, __typename: 'Access' },
  });
  return { resolvers, ctx, project, getPackageIndex: () => packageIndex };
}

describe('EditProject workspace move', () => {
  it('moves a personal project and its published package to a team, clearing personal folder', async () => {
    const { resolvers, ctx, project, getPackageIndex } = makeHarness();
    const res = await resolvers.EditProject.run({ projectId: 'proj-1', owner: 'team-1' }, ctx());

    expect(res.errors).toBeUndefined();
    expect(project.owner).toEqual({ id: 'team-1', name: 'Acme Team', avatar: null, __typename: 'Team' });
    expect(project.folder).toBeNull();
    expect(getPackageIndex()).toEqual([
      { name: 'my-pkg', version: '0.1.0', _projectId: 'proj-1', _ownerId: 'team-1' },
      { name: 'other-pkg', version: '0.1.0', _projectId: 'proj-2', _ownerId: 'user-1' },
    ]);
  });

  it('moves a team project and its package back to the personal workspace', async () => {
    const { resolvers, ctx, project, getPackageIndex } = makeHarness();
    await resolvers.EditProject.run({ projectId: 'proj-1', owner: 'team-1', folder: 'tf-1' }, ctx());
    expect(project.folder).toEqual({ id: 'tf-1' });

    const res = await resolvers.EditProject.run({ projectId: 'proj-1', owner: null }, ctx());

    expect(res.errors).toBeUndefined();
    expect(project.owner).toEqual({ id: 'user-1', name: 'Alice', avatar: null, __typename: 'User' });
    expect(project.folder).toBeNull();
    expect(getPackageIndex()[0]._ownerId).toBe('user-1');
  });

  it('rejects moving a project to a team the user is not a member of', async () => {
    const { resolvers, ctx, project } = makeHarness();
    const res = await resolvers.EditProject.run({ projectId: 'proj-1', owner: 'team-other' }, ctx());

    expect(res.errors?.[0]?.message).toContain('Team not found');
    expect(project.owner.id).toBe('user-1');
  });
});
