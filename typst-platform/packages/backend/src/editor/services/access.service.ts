/**
 * Access: who may read, write in, or manage a project — the one place that decides.
 *
 * A request names a project by its id or by one of its share tokens; `resolve` finds it either
 * way. What the caller may then do is `accessOf`: everything a share grants comes from the share
 * and never includes managing; everything a signed-in user has comes from being the instance's
 * administrator, the owner, of the owning team, or the project's external member. A user who is
 * of a team the project is linked into may read it and no more. Without a caller and without a
 * share there is no access at all.
 *
 * `authorize` is the question every route, resolver and socket asks — may this caller do this
 * to the project named here — and answers with the project and the access, or a refusal that
 * each transport words its own way. What it returns is the project to act on: nothing asks for
 * the project a second time, so what was checked is what gets changed.
 */
import { emailAddressOf } from '../../auth/users.js';
import { getMirrorVersion, inTransaction } from '../../auth/db.js';

export type Share = 'read' | 'review' | 'write';
export type Grant = 'read' | 'write' | 'manage';

/** What a member or the holder of a share may do. */
export interface Access {
  canWrite: boolean;
  canReview: boolean;
  canManage: boolean;
  __typename: 'Access';
}

/** The project a request named, and through which share, if any. */
export interface ProjectRef {
  project: any;
  share: Share | null;
}

export type Refusal =
  /** No project answers to the reference. */
  | { reason: 'not_found' }
  /** Nobody is signed in and the reference is not a share. */
  | { reason: 'signin' }
  /** The caller cannot so much as read the project. */
  | { reason: 'denied' }
  /** The caller may read, but not do this. `viaShare`: the access came from a share link. */
  | { reason: 'readonly'; grant: Grant; viaShare: boolean };

export interface Granted {
  project: any;
  share: Share | null;
  access: Access;
  pid: string;
}

const access = (canWrite: boolean, canReview: boolean, canManage: boolean): Access => ({
  canWrite,
  canReview,
  canManage,
  __typename: 'Access',
});

const OWNER = () => access(true, true, true);
const NONE = () => access(false, false, false);
const BY_SHARE: Record<Share, () => Access> = {
  read: NONE,
  review: () => access(false, true, false),
  write: () => access(true, true, false),
};
const SHARE_OF_KIND: Record<string, Share> = { read: 'read', review: 'review', write: 'write' };

export function isRefusal(result: Granted | Refusal): result is Refusal {
  return 'reason' in result;
}

export interface AccessContext {
  getAuthDb: () => any;
  profileFor: (uid: string) => any;
  userEmails: (uid: string) => any[];
  /** Where a key leads: a project's id, one of its share tokens, or the id of one of its files (store.ts). */
  lookup: (key: string) => { projectId: string; kind: string } | null;
  /** The project object with this id, loaded or not. */
  byId: (id: string) => any;
  /** The team object with this id, wherever it is kept. */
  teamWithId?: (id: string) => any;
}

export function createAccessService(context: AccessContext) {
  const { getAuthDb, profileFor, userEmails, lookup, byId, teamWithId } = context;

  function resolve(ref: string): ProjectRef | null {
    // a file id leads to its project too, but it is nobody's token
    const hit = ref ? lookup(ref) : null;
    if (!hit || hit.kind === 'file') return null;
    const project = byId(hit.projectId);
    return project ? { project, share: SHARE_OF_KIND[hit.kind] ?? null } : null;
  }

  /** The project a file is of, by the file's id. */
  function ofFile(fileId: string): ProjectRef | null {
    if (!fileId) return null;
    const hit = lookup(fileId);
    if (hit?.kind !== 'file') return null;
    const project = byId(hit.projectId);
    return project ? { project, share: null } : null;
  }

  // Whether a user is of a team, and whether a project is linked to a team the user is of, are
  // asked of the database several times over on a project page, and change only on a write to
  // the tables the database layer counts (getMirrorVersion). Each answer is kept for as long as
  // that count stands still — with one exception: an answer of "yes" that came from the user's
  // in-memory mirror of their teams, the database having said no, may be the mirror a moment
  // behind, and is not kept.
  type Kept<T> = { value: T; version: number };
  const teamAccess = new Map<string, Kept<boolean>>();
  const linkedAccess = new Map<string, Kept<boolean>>();
  const keep = <T>(map: Map<string, Kept<T>>, key: string, value: T): T => {
    if (inTransaction()) return value;
    if (map.size >= 20_000) map.delete(map.keys().next().value as string);
    map.set(key, { value, version: getMirrorVersion() });
    return value;
  };
  const kept = <T>(map: Map<string, Kept<T>>, key: string): Kept<T> | undefined => (inTransaction() ? undefined : map.get(key));
  const sameVersion = <T>(entry: Kept<T> | undefined): boolean => !!entry && entry.version === getMirrorVersion();

  function ofTeam(teamId: string, user: any): boolean {
    if (!teamId || !user) return false;
    if (user.is_admin) return true;
    const key = `${teamId}\u0000${user.id}`;
    const hit = kept(teamAccess, key);
    if (hit && sameVersion(hit)) return hit.value;
    let ofTheDatabase = false;
    const adb = getAuthDb();
    if (adb) {
      try {
        ofTheDatabase = !!adb.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(teamId, user.id);
      } catch {
      } finally {
      }
      if (ofTheDatabase) return keep(teamAccess, key, true);
    }
    const t = (profileFor(user.id)?.teams ?? []).find((x: any) => x.id === teamId);
    const allowed = Boolean(t && t.workspaceAccessError == null);
    return allowed ? allowed : keep(teamAccess, key, false);
  }

  function owningTeamOf(project: any): string | null {
    const owner = project?.owner;
    return owner?.typename === 'Team' || owner?.__typename === 'Team' ? owner.id : null;
  }

  /** The project's record of this user as an external member, by id or by any of the user's addresses. */
  function memberRecord(project: any, user: any): any | undefined {
    const addresses = userEmails(user?.id).map((e: any) => String(e.address ?? '').toLowerCase());
    if (user?.email?.address) addresses.push(String(user.email.address).toLowerCase());
    return (project.externalMembers || []).find(
      (m: any) => m.user?.id === user.id || m.id === user.id || addresses.includes(emailAddressOf(m.user).toLowerCase()),
    );
  }

  /** Whether the project is linked into a team the user is of (team_projects ⋈ team_members). */
  function linkedTeamOf(project: any, user: any): boolean {
    if (!user || !project) return false;
    const adb = getAuthDb();
    if (!adb) return false;
    const key = `${project.id}\u0000${user.id}`;
    const hit = kept(linkedAccess, key);
    if (hit && sameVersion(hit)) return hit.value;
    let linked = false;
    try {
      linked = !!adb
        .prepare(
          `
            SELECT 1 FROM team_projects tp
            JOIN team_members tm ON tm.team_id = tp.team_id
            WHERE tp.project_id = ? AND tm.user_id = ?
          `,
        )
        .get(project.id, user.id);
    } catch {
    } finally {
    }
    return keep(linkedAccess, key, linked);
  }

  /** What the holder of a share, or a signed-in user, may do — never more than that. */
  function accessOf(ref: ProjectRef, user: any | null): Access {
    const { project, share } = ref;
    if (share) return BY_SHARE[share]();
    if (!user) return NONE();
    if (user.is_admin || project.owner?.id === user.id) return OWNER();
    const teamId = owningTeamOf(project);
    if (teamId && ofTeam(teamId, user)) return OWNER();
    const member = memberRecord(project, user);
    if (member) {
      const memberAccess = member.access ?? member;
      return access(Boolean(memberAccess.canWrite), Boolean(memberAccess.canReview), false);
    }
    return NONE();
  }

  /** Whether the caller may read the project: a share is its own credential; a user needs a way in. */
  function mayRead(ref: ProjectRef, user: any | null): boolean {
    const { project, share } = ref;
    if (!project) return false;
    if (share) return true;
    if (!user) return false;
    if (user.is_admin) return true;
    if (project.owner?.id === user.id) return true;
    const teamId = owningTeamOf(project);
    if (teamId && ofTeam(teamId, user)) return true;
    if (linkedTeamOf(project, user)) return true;
    return Boolean(memberRecord(project, user));
  }

  function allows(ref: ProjectRef, user: any | null, grant: Grant): boolean {
    if (!mayRead(ref, user)) return false;
    if (grant === 'read') return true;
    const a = accessOf(ref, user);
    return grant === 'manage' ? a.canManage : a.canWrite;
  }

  function authorize(ref: string | null | undefined, user: any | null, grant: Grant): Granted | Refusal {
    const resolved = ref ? resolve(String(ref)) : null;
    if (!resolved) return { reason: 'not_found' };
    const { project, share } = resolved;
    if (!share && !user) return { reason: 'signin' };
    if (!mayRead(resolved, user)) return { reason: 'denied' };
    const access = accessOf(resolved, user);
    if (grant !== 'read' && !(grant === 'manage' ? access.canManage : access.canWrite)) {
      return { reason: 'readonly', grant, viaShare: Boolean(share) };
    }
    return { project, share, access, pid: project.id };
  }

  /** The team, when the user administers it — as the instance's administrator or its team administrator. */
  function teamAdministeredBy(teamId: string, user: any): { team: any } | { error: true } {
    const team = (user?.teams ?? []).find((x: any) => x.id === teamId) || teamWithId?.(teamId);
    if (!team) return { error: true };
    if (user?.is_admin) return { team };
    const adb = getAuthDb();
    if (adb) {
      try {
        const member = adb.prepare('SELECT is_admin FROM team_members WHERE team_id = ? AND user_id = ?').get(teamId, user?.id) as
          | { is_admin: number }
          | null;
        if (member?.is_admin === 1) return { team };
      } finally {
      }
    }
    return { error: true };
  }

  return { resolve, ofFile, accessOf, mayRead, allows, authorize, ofTeam, memberRecord, linkedTeamOf, teamAdministeredBy };
}

export type AccessService = ReturnType<typeof createAccessService>;

/** The HTTP shape of a refusal: the status, the error code and the sentence, as the editor's routes have worded them. */
export function refusalStatus(refusal: Refusal): { status: number; code: string; message: string } {
  switch (refusal.reason) {
    case 'not_found':
      return { status: 404, code: 'PROJECT_NOT_FOUND', message: 'Project not found.' };
    case 'signin':
      return { status: 401, code: 'SIGNIN_NEEDED', message: 'You need to sign in.' };
    case 'denied':
      return { status: 403, code: 'ACCESS_DENIED', message: 'You do not have access to this project.' };
    case 'readonly':
      return refusal.viaShare
        ? { status: 403, code: 'ACCESS_DENIED', message: 'Read-only share.' }
        : refusal.grant === 'manage'
          ? { status: 403, code: 'ACCESS_DENIED', message: 'You do not have permission to manage this project.' }
          : { status: 403, code: 'ACCESS_DENIED', message: 'You do not have write access to this project.' };
  }
}
