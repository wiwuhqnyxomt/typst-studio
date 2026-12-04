/**
 * The signed-in user as the editor shows them, and the teams they are in.
 *
 * Name, e-mail addresses, roles, teams and memberships live in the account and team tables.
 * The editor keeps a mirror of them in memory (`state.profiles`, `state.teams`) because its
 * views and resolvers were written against one object graph. This service builds that mirror
 * — per user, and only when that user's rows changed.
 */
import type { ProjectIndex } from '../project-index.js';
import { ownerWith } from '../project-shape.js';
import { getMirrorVersion } from '../../auth/db.js';

export interface ProfileContext {
  state?: any;
  getState?: () => any;
  getAuthDb: () => any;
  persistState: (immediate?: boolean) => void;
  log: (msg: string) => void;
  syncUserConnections: (userId: string) => void;
  /** Lookups over the project list that do not walk it. */
  projectIndex: ProjectIndex;
  /** Reports a project whose stored content changed. */
  markProject: (project: any) => void;
  /** Reports a team whose stored settings may be new. */
  markTeam: (team: any) => void;
}

export function createProfileService(context: ProfileContext) {
  const { getAuthDb, persistState, log, syncUserConnections, projectIndex, markProject, markTeam } = context;
  const getState = context.getState ?? (() => context.state);
  const state: any = new Proxy({}, {
    get: (_, prop) => getState()?.[prop],
    set: (_, prop, val) => { const s = getState(); if (s) s[prop] = val; return true; },
  });
  let currentUserId: string | null = null;

  function blankProfile(uid: string) {
    return {
      id: uid,
      name: null,
      avatar: null,
      email: null,
      emails: [],
      is_admin: false,
      role: 'member',
      features: [],
      telemetryLevel: 'ANONYMIZED',
      emailOptin: false,
      folders: [],
      teams: [],
      vcsConnections: [],
      __typename: 'User',
    };
  }

  function profileFor(uid: string | null | undefined): any {
    if (!uid) return null;
    state.profiles ??= {};
    let p = state.profiles[uid];
    if (!p) {
      p = state.profiles[uid] = blankProfile(uid);
      if (state.user && state.user.id === uid) {
        for (const [k, v] of Object.entries(state.user)) {
          if (k in p || v === undefined || k === '__typename') continue;
          p[k] = v;
        }
        p.teams = state.user.teams ?? p.teams;
      }
    }
    return p;
  }

  function resetIdentity(u: any): void {
    if (!u) return;
    u.id = null;
    u.name = null;
    u.avatar = null;
    u.email = null;
    u.emails = [];
    u.is_admin = false;
  }

  // ---- freshness ------------------------------------------------------------------------
  // The mirror of one user is rebuilt when the rows it was read from change, and only then.
  // The database versions those rows per user and per team (triggers in auth/db.ts), and the
  // database layer counts every write to the tables those triggers watch (getMirrorVersion):
  // while that count stands still no version can have moved, so the mirror is current without
  // a read. The first request after any such write, by anyone, compares the user's versions —
  // one indexed read — and rebuilds the mirror if they moved. (It used to look again after
  // fifty milliseconds whatever the count said: under load that was a read on every request.)
  const FORCE_REFRESH_MS = 600_000; // bounds any staleness a version could fail to report
  const mirrored = new Map<string, { keys: string[]; versions: number[]; at: number; checkedAt: number; checkedWith: number }>();
  /** The `users.email` column of a user whose mirror this service keeps; a few address checks read it. */
  const legacyEmails = new Map<string, string | null>();

  /** The versions of `keys` as they are now; null when they cannot be read. */
  function entityVersions(keys: string[]): number[] | null {
    const s = getProfileStmts();
    if (!s) return null;
    try {
      if (keys.length === 1) {
        const row: any = s.versionOne.get(keys[0]);
        return [row ? Number(row.version) : 0];
      }
      const adb = getAuthDb();
      if (!adb) return null;
      const found = new Map<string, number>();
      const marks = keys.map(() => '?').join(', ');
      for (const row of adb.prepare(`SELECT entity, version FROM identity_versions WHERE entity IN (${marks})`).all(...keys)) {
        found.set(row.entity, Number(row.version));
      }
      return keys.map((key) => found.get(key) ?? 0);
    } catch {
      return null;
    }
  }

  /** The rows a mirror of `uid` is read from: the user, and every team the user is in. */
  const mirrorKeys = (uid: string): string[] => [`u:${uid}`, ...(profileFor(uid)?.teams ?? []).map((t: any) => `t:${t.id}`)];

  function ensureIdentityFresh(targetUserId: string | null = null): void {
    const uid = String(targetUserId || state.user?.id || '');
    if (!uid) return;
    currentUserId = uid; // the user being served: a caller that names nobody reads nobody else
    const m = mirrored.get(uid);
    const nowMs = Date.now();
    if (m && nowMs - m.at < FORCE_REFRESH_MS) {
      // The version is exact — the database layer counts every write to the tables whose triggers
      // move these versions, and one process writes them — so an unchanged one needs no read.
      if (m.checkedWith === getMirrorVersion()) return;
      const current = entityVersions(m.keys);
      if (current?.every((v, i) => v === m.versions[i])) {
        m.checkedAt = nowMs;
        m.checkedWith = getMirrorVersion();
        return;
      }
    }
    syncCurrentUser(uid);
  }

  let cachedAdb: any = null;
  let profileStmts: { activeUser: any; userEmails: any; versionOne: any; teamsLeft: any; teamsInner: any } | null = null;
  function getProfileStmts() {
    const adb = getAuthDb();
    if (!adb) return null;
    if (adb !== cachedAdb || !profileStmts) {
      cachedAdb = adb;
      profileStmts = {
        activeUser: adb.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'"),
        userEmails: adb.prepare('SELECT id, address, verified, primary_ FROM emails WHERE user_id = ? ORDER BY primary_ DESC, created ASC'),
        versionOne: adb.prepare('SELECT version FROM identity_versions WHERE entity = ?'),
        teamsLeft: adb.prepare(`
          SELECT t.*, tm.is_admin AS member_is_admin, tm.user_id AS member_id
          FROM teams t
          LEFT JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = ?
          ORDER BY t.created ASC
        `),
        teamsInner: adb.prepare(`
          SELECT t.*, tm.is_admin AS member_is_admin, tm.user_id AS member_id
          FROM teams t
          INNER JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = ?
          ORDER BY t.created ASC
        `),
      };
    }
    return profileStmts;
  }

  function syncCurrentUser(targetUserId: string | null = null): void {
    const s = getProfileStmts();
    if (!s) return;
    const uid = String(targetUserId || state.user?.id || '');
    if (!uid) return;
    try {
      const row: any = s.activeUser.get(uid);
      const u = profileFor(uid);
      if (!row) {
        resetIdentity(u);
        if (state.user?.id === uid) resetIdentity(state.user);
        mirrored.delete(uid);
        legacyEmails.delete(uid);
        return;
      }
      currentUserId = String(row.id);
      u.id = row.id;
      u.name = row.name;
      u.avatar = row.avatar ?? null;
      u.is_admin = Boolean(row.is_admin);
      u.role = row.is_admin ? 'admin' : 'member';

      // The user is embedded by reference in the projects they own; keep those references true.
      let ownersChanged = false;
      for (const p of projectIndex.ownedBy(row.id)) {
        if (p.owner?.id !== row.id || (p.owner.name === row.name && p.owner.avatar === (row.avatar ?? null))) continue;
        ownerWith(p, { id: row.id, name: row.name, avatar: row.avatar ?? null });
        markProject(p);
        ownersChanged = true;
      }

      syncEmailsWithAuthDb(String(row.id));
      const synced = teamsFromAuthDb(String(row.id));
      if (synced) u.teams = synced.mine;
      syncUserConnections(String(row.id));

      const keys = mirrorKeys(String(row.id));
      const nowMs = Date.now();
      legacyEmails.set(String(row.id), row.email ?? null);
      mirrored.set(String(row.id), { keys, versions: entityVersions(keys) ?? [], at: nowMs, checkedAt: nowMs, checkedWith: getMirrorVersion() });
      if (ownersChanged) persistState();
    } catch (e: any) {
      log(`identity sync failed: ${e.message}`);
    } finally {
    }
  }

  function syncEmailsWithAuthDb(targetUserId: string | null = null): void {
    try {
      const s = getProfileStmts();
      if (!s) return;
      const u = profileFor(targetUserId || state.user?.id || currentUserId);
      if (!u?.id) return;
      const emailRows: any[] = s.userEmails.all(u.id);
      u.emails = emailRows.map((r) => ({
        id: r.id,
        address: r.address,
        confirmed: Boolean(r.verified),
        verified: Boolean(r.verified),
        primary: Boolean(r.primary_),
        __typename: 'Email',
      }));
      const prim = u.emails.find((e: any) => e.primary) ?? u.emails[0];
      if (prim) {
        u.email = { id: prim.id, address: prim.address, confirmed: prim.confirmed, primary: true, __typename: 'Email' };
      }
    } catch (e: any) {
      log(`email sync failed: ${e.message}`);
    }
  }

  function userEmails(targetUserId: string | null = null): any[] {
    const uid = targetUserId || state.user?.id || currentUserId;
    const u = profileFor(uid);
    if (!u) return [];
    ensureIdentityFresh(uid); // the mirror carries the addresses; it is re-read when theirs change
    if (!Array.isArray(u.emails) || u.emails.length === 0) {
      u.emails = u.email ? [{ ...u.email, primary: true, academic: false, sso: null }] : [];
    }
    return u.emails;
  }

  // ---- teams ----------------------------------------------------------------------------
  // `state.teams` is the registry of team objects: what the editor owns per team (folders,
  // identity providers, ...) plus the members and projects last read for it. A user's sync
  // brings the user's teams up to date in it and leaves every other team alone.
  let registryTeams: any[] | null = null;
  let registryLength = -1;
  const registry = new Map<string, any>();

  function teamRegistry(): { teams: any[]; byId: Map<string, any> } {
    const teams: any[] = state.teams ?? (state.teams = []);
    if (registryTeams !== teams || registryLength !== teams.length) {
      registry.clear();
      for (const t of teams) if (t?.id) registry.set(t.id, t);
      registryTeams = teams;
      registryLength = teams.length;
    }
    return { teams, byId: registry };
  }

  /** The team object of a team the editor has seen; null for any other id. */
  function teamWithId(id: unknown): any {
    return typeof id === 'string' ? teamRegistry().byId.get(id) ?? null : null;
  }

  /** `team_projects` rows per team, as last read from the database. */
  const teamProjectIds = new Map<string, Set<string>>();

  /** The projects a team shows: those it owns plus those linked to it. Read from the index, so always current. */
  function teamProjectsOf(team: any): any[] {
    return projectIndex.ofTeam(team.id, teamProjectIds.get(team.id));
  }

  /** The two team fields that project engine state (projects, invitations) rather than database rows. */
  function projectTeamViews(team: any): void {
    team.projects = teamProjectsOf(team);
    team.teamInvitations = (state.teamInvitations || [])
      .filter((x: any) => x.teamId === team.id && (x.status || 'pending') === 'pending')
      .map((x: any) => ({ id: x.id, email: x.email, asAdmin: Boolean(x.asAdmin), __typename: 'TeamInvitation' }));
  }

  function teamsFromAuthDb(userId: string): { all: any[]; mine: any[] } | null {
    const adb = getAuthDb();
    const s = getProfileStmts();
    if (!adb || !s) return null;
    try {
      // Only this user's teams. Administrators may open any team's page, so they read them all.
      const everywhere = Boolean(profileFor(userId)?.is_admin);
      const rows: any[] = (everywhere ? s.teamsLeft : s.teamsInner).all(userId);
      const ids = rows.map((t) => t.id);
      const members = new Map<string, any[]>();
      const linked = new Map<string, Set<string>>();
      const group = <T>(map: Map<string, T[]>, key: string): T[] => {
        let bucket = map.get(key);
        if (!bucket) map.set(key, (bucket = []));
        return bucket;
      };
      for (let at = 0; at < ids.length; at += 500) { // SQLite caps the number of bound parameters
        const part = ids.slice(at, at + 500);
        const marks = part.map(() => '?').join(', ');
        const memberRows = adb.prepare(`
          SELECT tm.team_id, u.id, u.name, u.avatar, tm.is_admin,
            (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email
          FROM team_members tm
          JOIN users u ON u.id = tm.user_id
          WHERE tm.team_id IN (${marks})
          ORDER BY tm.is_admin DESC, tm.created ASC
        `).all(...part);
        for (const m of memberRows) {
          group(members, m.team_id).push({
            id: m.id,
            user: { id: m.id, name: m.name, avatar: m.avatar ?? null, __typename: 'User' },
            isAdmin: Boolean(m.is_admin),
            email: m.email || null,
            __typename: 'TeamMember',
          });
        }
        for (const link of adb.prepare(`SELECT team_id, project_id FROM team_projects WHERE team_id IN (${marks})`).all(...part)) {
          let set = linked.get(link.team_id);
          if (!set) linked.set(link.team_id, (set = new Set<string>()));
          set.add(link.project_id);
        }
      }
      for (const id of ids) teamProjectIds.set(id, linked.get(id) ?? new Set<string>());

      const { teams, byId } = teamRegistry();
      const mine: any[] = [];
      for (const t of rows) {
        // A team created a moment ago is already the user's object; keep it, and its settings.
        let team = byId.get(t.id) ?? (profileFor(userId)?.teams ?? []).find((x: any) => x.id === t.id);
        if (!team) {
          team = {
            id: t.id,
            name: t.name,
            avatar: t.avatar ?? null,
            __typename: 'Team',
            projects: [],
            members: [],
            folders: [],
            workspaceAccessError: null,
            idps: [],
            teamInvitations: [],
          };
          teams.push(team);
          markTeam(team);
        }
        if (!byId.has(t.id)) {
          byId.set(t.id, team);
          registryLength = teams.length;
        }
        team.name = t.name;
        team.avatar = t.avatar ?? team.avatar ?? null;
        team.members = members.get(t.id) ?? [];
        team.folders ??= [];
        team.idps ??= [];
        team.teamInvitations ??= [];
        team.workspaceAccessError = null;
        projectTeamViews(team);
        if (t.member_id != null) mine.push(team);
      }
      return { all: teams, mine };
    } catch (e: any) {
      log(`team sync failed: ${e.message}`);
      return null;
    } finally {
    }
  }

  function currentUserObj(userId: string | null = null): any {
    const uid = userId || currentUserId || state.user?.id;
    if (uid) ensureIdentityFresh(uid);
    const p = profileFor(uid);
    if (p) return p;
    return state.user ?? blankProfile('guest');
  }

  /**
   * A detached `User` reference for embedding in persisted state (project owners,
   * external members, comment authors). Never embed the profile object itself: it
   * links to teams and their projects, which makes the state graph cyclic and
   * unserializable. `email` is the address, which is what membership checks compare.
   */
  function userRef(targetUserId: string | null = null): Record<string, any> | null {
    const u = currentUserObj(targetUserId);
    if (!u?.id) return null;
    return { id: u.id, name: u.name ?? null, avatar: u.avatar ?? null, email: u.email?.address ?? null, __typename: 'User' };
  }

  function getUserEmailAddresses(uid: string | null): string[] {
    const list = new Set<string>();
    const u = profileFor(uid || state.user?.id);
    const adb = getAuthDb();
    if (uid && mirrored.has(uid)) {
      // a user whose mirror this service keeps: read that, it is kept current
      ensureIdentityFresh(uid);
      const legacy = legacyEmails.get(uid);
      if (legacy) list.add(String(legacy).trim().toLowerCase());
    } else if (adb && uid) {
      try {
        const rows: any[] = adb.prepare('SELECT address FROM emails WHERE user_id = ?').all(uid);
        for (const r of rows) {
          if (r.address) list.add(String(r.address).trim().toLowerCase());
        }
        const uRow: any = adb.prepare('SELECT email FROM users WHERE id = ?').get(uid);
        if (uRow?.email) list.add(String(uRow.email).trim().toLowerCase());
      } catch { }
    }
    if (u) {
      if (u.email?.address) list.add(String(u.email.address).trim().toLowerCase());
      if (Array.isArray(u.emails)) {
        for (const e of u.emails) {
          const addr = String(e.address || e || '').trim().toLowerCase();
          if (addr) list.add(addr);
        }
      }
    }
    return Array.from(list);
  }

  function getUserDisplay(uid: string | null): { id: string | null; name: string; email: string } {
    let name = 'User';
    let email = '';
    const u = profileFor(uid || state.user?.id);
    const adb = getAuthDb();
    if (uid && mirrored.has(uid)) {
      // a user whose mirror this service keeps: the name and the address are on it
      ensureIdentityFresh(uid);
      if (u?.name) name = u.name;
      email = legacyEmails.get(uid) || '';
    } else if (adb && uid) {
      try {
        const uRow: any = adb.prepare('SELECT name, email FROM users WHERE id = ?').get(uid);
        if (uRow) {
          if (uRow.name) name = String(uRow.name);
          if (uRow.email) email = String(uRow.email);
        }
      } catch { }
    }
    if (!email) {
      if (u) {
        if (u.name) name = u.name;
        if (u.email?.address) email = u.email.address;
      }
    }
    return { id: uid, name, email };
  }

  function emailConfirmed(targetUserId: string | null = null): boolean {
    const uid = targetUserId || state.user?.id || currentUserId;
    if (uid && mirrored.has(uid)) {
      ensureIdentityFresh(uid); // the primary address is on the mirror
      return profileFor(uid)?.email?.confirmed !== false;
    }
    const adb = getAuthDb();
    if (adb && targetUserId) {
      try {
        const emailRow: any = adb.prepare('SELECT verified FROM emails WHERE user_id = ? ORDER BY primary_ DESC LIMIT 1').get(targetUserId);
        if (emailRow) return Boolean(emailRow.verified);
      } catch { } finally {
      }
    }
    return profileFor(targetUserId || state.user?.id || currentUserId)?.email?.confirmed !== false;
  }

  function vcsConnections(uid: string | null = null): any[] {
    const p = profileFor(uid || state.user?.id || currentUserId);
    return p?.vcsConnections ?? [];
  }

  function vcsConnectionFor(backend: string, uid: string | null = null): any {
    return vcsConnections(uid).find((c: any) => !backend || c.backend === backend) ?? null;
  }

  function vcsConnectionsView(uid: string | null = null): any[] {
    return vcsConnections(uid).map((c: any) => ({
      id: c.id,
      backend: c.backend,
      userName: c.userName,
      repositories: (c.repositories ?? []).map((r: any) => ({
        id: r.id || `${String(c.backend).toLowerCase()}:${r.owner}:${r.name}`,
        owner: r.owner,
        name: r.name,
        defaultRef: r.defaultRef,
        __typename: 'VcsRepository',
      })),
      hasMore: false,
      __typename: 'Vcs',
    }));
  }

  return {
    blankProfile,
    profileFor,
    resetIdentity,
    ensureIdentityFresh,
    syncCurrentUser,
    syncEmailsWithAuthDb,
    teamsFromAuthDb,
    teamWithId,
    teamProjectsOf,
    currentUserObj,
    userRef,
    getUserEmailAddresses,
    getUserDisplay,
    userEmails,
    emailConfirmed,
    vcsConnections,
    vcsConnectionFor,
    vcsConnectionsView,
    getUserId: () => currentUserId,
    setUserId: (id: string | null) => { currentUserId = id; },
  };
}
