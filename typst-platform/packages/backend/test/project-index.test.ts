import { describe, expect, it } from 'vitest';
import { createProjectIndex, type ProjectIndex, type ProjectIndexContext } from '../src/editor/project-index.js';

/**
 * A world the index is asked about: ids are unique, owners repeat. A project that is not in
 * use holds no external members; the index takes those from `membersOf` instead.
 */
function world(membersOf?: ProjectIndexContext['membersOf']): { state: any; index: ProjectIndex } {
  const project = (id: string, owner?: string, emails: string[] = []) => ({
    id,
    name: id,
    owner: owner ? { id: owner, __typename: 'User' } : undefined,
    // a member is known by its user; the e-mail, as everywhere, is the user's
    externalMembers: emails.map((email, n) => ({ id: `m-${id}-${n}`, user: { id: `user-of-${email}`, email }, __typename: 'ProjectMember' })),
    files: [],
  });
  const state = {
    projects: [
      project('a', 'alice'),
      project('b', 'bob'),
      project('c'), // no owner: it is nobody's to list
      project('d', 'team-1'),
      project('e', 'alice', ['carol@example.invalid']),
      project('f', 'bob', ['dave@example.invalid', 'carol@example.invalid']),
    ],
  };
  return { state, index: createProjectIndex({ getState: () => state, membersOf }) };
}

const ids = (projects: any[]) => projects.map((p) => p.id);

describe('project index', () => {
  it('answers by owner, by member and by team without walking the list', () => {
    const { index } = world();
    expect(ids(index.ownedBy('alice'))).toEqual(['a', 'e']);
    expect(ids(index.ownedBy('nobody'))).toEqual([]);
    // what a dashboard lists as the user's own: the projects the user owns, in list order
    expect(ids(index.listedFor('alice'))).toEqual(['a', 'e']);
    expect(ids(index.listedFor('bob'))).toEqual(['b', 'f']);
    // shared projects are found by the member's user id or by any of the user's e-mail addresses
    expect(ids(index.sharedWith(['id:user-of-carol@example.invalid', 'mail:dave@example.invalid']))).toEqual(['e', 'f']);
    expect(ids(index.sharedWith(['id:dave']))).toEqual([]);
    expect(ids(index.ofTeam('team-1'))).toEqual(['d']);
    // linked projects are part of what a team shows, whether or not it owns them
    expect(ids(index.ofTeam('team-1', new Set(['b', 'missing'])))).toEqual(['b', 'd']);
    expect(index.byId('a')?.id).toBe('a');
    expect(index.byId('missing')).toBeNull();
  });

  it('takes the members of a project that holds no document from the store', () => {
    const { state } = world();
    // g is not in use: it carries no members of its own, the store knows them
    const cold = { id: 'g', name: 'g', owner: { id: 'alice' } };
    state.projects.push(cold);
    const members = new Map([['g', ['mail:erin@example.invalid']]]);
    const index = createProjectIndex({ getState: () => state, membersOf: (id) => members.get(id) ?? [] });
    expect(ids(index.sharedWith(['mail:erin@example.invalid']))).toEqual(['g']);
    expect(index.audit()).toEqual([]);
    // once its document is read, the object carries the members and the store is not asked
    cold.externalMembers = [{ id: 'm-g', user: { id: 'frank' } }];
    members.delete('g');
    index.note(cold);
    expect(ids(index.sharedWith(['id:frank']))).toEqual(['g']);
    expect(ids(index.sharedWith(['mail:erin@example.invalid']))).toEqual([]);
    expect(index.audit()).toEqual([]);
  });

  it('follows a reported change: a project that changes owner moves, one that leaves is gone', () => {
    const { state, index } = world();
    const moved = state.projects[1];
    moved.owner = { id: 'alice', __typename: 'User' };
    index.note(moved);
    expect(ids(index.ownedBy('alice'))).toEqual(['a', 'b', 'e']);
    expect(ids(index.ownedBy('bob'))).toEqual(['f']); // f is bob's other project
    // a new external member makes the project show up for that user
    state.projects[0].externalMembers.push({ id: 'm-a', user: { id: 'eve' } });
    index.note(state.projects[0]);
    expect(ids(index.sharedWith(['id:eve']))).toEqual(['a']);
    // an added project is known at once
    const added = { id: 'g', name: 'g', owner: { id: 'bob' }, externalMembers: [], files: [] };
    state.projects.push(added);
    index.note(added);
    expect(ids(index.ownedBy('bob'))).toEqual(['f', 'g']);
    expect(index.byId('g')).toBe(added);
    // a removed project is forgotten, and with it its memberships
    state.projects.splice(4, 1);
    index.note(null, 'e');
    expect(index.byId('e')).toBeNull();
    expect(ids(index.sharedWith(['mail:carol@example.invalid']))).toEqual(['f']);
    expect(index.audit()).toEqual([]);
  });

  it('rebuilt itself when the list changed and nobody said so', () => {
    const { state, index } = world();
    expect(ids(index.ownedBy('alice'))).toEqual(['a', 'e']);
    const sneaked = { id: 'z', name: 'z', owner: { id: 'alice' }, externalMembers: [], files: [] };
    state.projects.push(sneaked); // no note
    expect(ids(index.ownedBy('alice'))).toEqual(['a', 'e', 'z']);
    state.projects.splice(0, 1); // removed without a note either
    expect(ids(index.ownedBy('alice'))).toEqual(['e', 'z']);
  });

  it('tells the audit what it would have missed', () => {
    const { state, index } = world();
    index.ownedBy('alice');
    // an owner change that was not reported does not reach the index…
    state.projects[0].owner = { id: 'mallory' };
    expect(ids(index.ownedBy('mallory'))).toEqual([]);
    // …but the audit sees it, and once it is reported the index is right again
    expect(index.audit()).toEqual(['project a: owner changed since it was indexed']);
    index.note(state.projects[0]);
    expect(ids(index.ownedBy('mallory'))).toEqual(['a']);
    expect(index.audit()).toEqual([]);
  });
});
