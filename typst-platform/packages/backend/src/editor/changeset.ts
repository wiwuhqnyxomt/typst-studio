/**
 * What changed in `state` since it was last written out.
 *
 * The graph is mutated in place by a hundred-odd call sites. Rather than re-reading all of it
 * on every save — work that grows with everybody's data — the sites that change something say
 * so here, and a save writes only what was said. Most sites need no code of their own: every
 * GraphQL mutation reports its target project, its user and the teams it names (engine.ts).
 * Whatever the marks miss is caught by the store's `reconcile`, which compares what is in memory
 * with what was written.
 */
export interface ChangeSet {
  /** The whole graph may have changed: account deletions, admin rebuilds, shutdown. */
  all: boolean;
  /** An invitation list may have changed. They are compared in full; they are small. */
  invitations: boolean;
  /** What changed, by id. `null` means the id is gone. */
  projects: Map<string, any | null>;
  profiles: Map<string, any | null>;
  teams: Map<string, any | null>;

  /** A project was added or changed. */
  project(project: any): void;
  projectGone(id: string): void;
  profile(profile: any): void;
  profileGone(id: string): void;
  team(team: any): void;
  teamGone(id: string): void;
  invitationsChanged(): void;
  everything(): void;
  /** Forgets every mark. Called by the store once a save has committed them. */
  clear(): void;
}

/** How many entries a change set names; `Infinity` when it means "everything". */
export function sizeOf(changes: ChangeSet): number {
  if (changes.all) return Infinity;
  return changes.projects.size + changes.profiles.size + changes.teams.size + (changes.invitations ? 1 : 0);
}

export function createChangeSet(): ChangeSet {
  const changes: ChangeSet = {
    all: false,
    invitations: false,
    projects: new Map(),
    profiles: new Map(),
    teams: new Map(),
    project(project) {
      if (project?.id) changes.projects.set(project.id, project);
    },
    projectGone(id) {
      if (id) changes.projects.set(id, null);
    },
    profile(profile) {
      if (profile?.id) changes.profiles.set(profile.id, profile);
    },
    profileGone(id) {
      if (id) changes.profiles.set(id, null);
    },
    team(team) {
      if (team?.id) changes.teams.set(team.id, team);
    },
    teamGone(id) {
      if (id) changes.teams.set(id, null);
    },
    invitationsChanged() {
      changes.invitations = true;
    },
    everything() {
      changes.all = true;
    },
    clear() {
      changes.all = false;
      changes.invitations = false;
      changes.projects.clear();
      changes.profiles.clear();
      changes.teams.clear();
    },
  };
  return changes;
}
