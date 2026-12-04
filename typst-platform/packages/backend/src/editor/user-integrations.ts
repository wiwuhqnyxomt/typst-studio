/**
 * Per-user connected service state and refresh orchestration.
 */

export interface UserIntegrationsContext {
  getAuthDb: () => any;
  getUserId: () => string;
  genId: (len?: number) => string;
  integrations: any;
  log: (...args: any[]) => void;
  now: () => number;
  persistState: () => void;
  profileFor: (uid: string) => any;
  state: any;
  vcsConnectionFor: (backend: string, uid: string) => any;
  vcsConnections: (uid: string) => any[];
}

export interface CachedIntegrations {
  timestamp: number;
  vcs: any[];
  zotero: any;
  mendeley: any;
}

export function createUserIntegrations(context: UserIntegrationsContext) {
  const {
    getAuthDb, getUserId, genId, integrations, log, now, persistState, profileFor,
    state, vcsConnectionFor, vcsConnections,
  } = context;

  // ---- OAuth-connected services ----
  function getAuthDbConnection(userId?: string | null, provider?: string | null): any {
    const uid = userId || state.user?.id || getUserId();
    if (!uid || !provider) return null;
    const adb = getAuthDb();
    if (!adb) return null;
    try {
      const row = adb.prepare('SELECT * FROM connections WHERE user_id = ? AND provider = ?').get(uid, String(provider).toLowerCase());
      return row ?? null;
    } catch (e: any) {
      log(`getAuthDbConnection error: ${e.message}`);
      return null;
    } finally {
    }
  }

  function connectOAuthService(svc: string, userId: string | null = null, details: Record<string, any> = {}): void {
    const u = profileFor(userId || state.user?.id || getUserId());
    const uid = userId || u?.id || getUserId();
    const service = String(svc).toUpperCase();
    const prov = service.toLowerCase();
    const username = details.username || u?.name || 'User';
    const providerUserId = details.providerUserId || `user_${prov}`;
    const accessToken = details.accessToken || `tok_${genId(16)}`;
    const refreshToken = details.refreshToken || null;
    const adb = getAuthDb();
    if (adb && uid) {
      try {
        const existing = adb.prepare('SELECT id FROM connections WHERE user_id = ? AND provider = ?').get(uid, prov);
        const host = details.baseUrl || details.host || null;
        if (existing) {
          adb.prepare('UPDATE connections SET username = ?, provider_user_id = ?, access_token = ?, refresh_token = ?, host = ? WHERE id = ?')
            .run(username, providerUserId, accessToken, refreshToken, host, existing.id);
        } else {
          adb.prepare('INSERT INTO connections (id, user_id, provider, provider_user_id, username, access_token, refresh_token, host, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(genId(11), uid, prov, providerUserId, username, accessToken, refreshToken, host, now());
        }
      } catch (e: any) {
        log(`oauth db connection error: ${e.message}`);
      } finally {
      }
    }

    integrationsCache.delete(uid);
    syncUserConnections(uid);
    persistState();
  }

  const integrationsCache = new Map<string, CachedIntegrations>();

  function handleRevokedConnection(userId: string | null, provider: string): void {
    const uid = userId || state.user?.id || getUserId();
    const prov = String(provider).toLowerCase();
    const adb = getAuthDb();
    if (adb && uid) {
      try {
        adb.prepare('DELETE FROM connections WHERE user_id = ? AND provider = ?').run(uid, prov);
      } catch (e: any) {
        log(`handleRevokedConnection error: ${e.message}`);
      } finally {
      }
    }

    integrationsCache.delete(uid);

    const u = profileFor(uid);
    if (u) {
      if (prov === 'zotero') u.zotero = null;
      else if (prov === 'mendeley') u.mendeley = null;
      else if (prov === 'github' || prov === 'gitlab') {
        u.vcsConnections = (u.vcsConnections || []).filter((c: any) => (c.backend || '').toLowerCase() !== prov);
      }
    }
    syncUserConnections(uid);
    persistState();
    log(`[OAuth] Access to ${prov.toUpperCase()} for user ${uid} was revoked or expired on the service provider. Connection removed.`);
  }

  async function refreshZoteroIntegration(userId: string | null = null): Promise<void> {
    const uid = userId || state.user?.id || getUserId();
    if (!uid) return;
    const u = profileFor(uid);
    if (!u) return;
    const connRow = getAuthDbConnection(uid, 'zotero');
    if (!connRow) {
      u.zotero = null;
      return;
    }
    try {
      const zdata = await integrations.fetchZoteroCollections(connRow);
      u.zotero = {
        id: connRow.provider_user_id || connRow.id,
        userName: zdata.userName || connRow.username || 'Zotero User',
        collections: zdata.collections || [],
        groups: zdata.groups || [],
        __typename: 'ZoteroConnection',
      };
      persistState();
    } catch (err: any) {
      if (integrations.isAuthRevokedError(err)) {
        handleRevokedConnection(uid, 'zotero');
      } else {
        log(`refreshZoteroIntegration error: ${err.message}`);
      }
    }
  }

  async function refreshMendeleyIntegration(userId: string | null = null): Promise<void> {
    const uid = userId || state.user?.id || getUserId();
    if (!uid) return;
    const u = profileFor(uid);
    if (!u) return;
    const connRow = getAuthDbConnection(uid, 'mendeley');
    if (!connRow) {
      u.mendeley = null;
      return;
    }
    try {
      const mdata = await integrations.fetchMendeleyFolders(connRow);
      u.mendeley = {
        id: connRow.provider_user_id || connRow.id,
        userName: mdata.userName || connRow.username || 'Mendeley User',
        folders: mdata.folders || [],
        groups: mdata.groups || [],
        __typename: 'MendeleyConnection',
      };
      persistState();
    } catch (err: any) {
      if (integrations.isAuthRevokedError(err)) {
        handleRevokedConnection(uid, 'mendeley');
      } else {
        log(`refreshMendeleyIntegration error: ${err.message}`);
      }
    }
  }

  async function refreshUserIntegrations(userId: string | null = null, force: boolean = false): Promise<void> {
    const uid = userId || state.user?.id || getUserId();
    if (!uid) return;
    const u = profileFor(uid);
    if (!u) return;

    const cached = integrationsCache.get(uid);
    if (!force && cached && (now() - cached.timestamp < 60_000)) {
      if (cached.vcs) u.vcsConnections = cached.vcs;
      if (cached.zotero !== undefined) u.zotero = cached.zotero;
      if (cached.mendeley !== undefined) u.mendeley = cached.mendeley;
      return;
    }

    syncUserConnections(uid);

    const adb = getAuthDb();
    if (!adb) return;
    try {
      const rows = adb.prepare('SELECT * FROM connections WHERE user_id = ?').all(uid);
      for (const row of rows) {
        const prov = (row.provider || '').toLowerCase();
        if (prov === 'github' || prov === 'gitlab') {
          try {
            const repos = await integrations.fetchUserRepositories(prov.toUpperCase(), row);
            const conn = vcsConnectionFor(prov.toUpperCase(), uid);
            if (conn) {
              conn.repositories = repos;
            }
          } catch (err: any) {
            if (integrations.isAuthRevokedError(err)) {
              handleRevokedConnection(uid, prov);
            } else {
              log(`refreshUserIntegrations error (${prov}): ${err.message}`);
            }
          }
        } else if (prov === 'zotero') {
          try {
            const zdata = await integrations.fetchZoteroCollections(row);
            if (u.zotero) {
              u.zotero.userName = zdata.userName;
              u.zotero.collections = zdata.collections;
              u.zotero.groups = zdata.groups;
            }
          } catch (err: any) {
            if (integrations.isAuthRevokedError(err)) {
              handleRevokedConnection(uid, 'zotero');
            } else {
              log(`refreshUserIntegrations error (zotero): ${err.message}`);
            }
          }
        } else if (prov === 'mendeley') {
          try {
            const mdata = await integrations.fetchMendeleyFolders(row);
            if (u.mendeley) {
              u.mendeley.userName = mdata.userName;
              u.mendeley.folders = mdata.folders;
              u.mendeley.groups = mdata.groups;
            }
          } catch (err: any) {
            if (integrations.isAuthRevokedError(err)) {
              handleRevokedConnection(uid, 'mendeley');
            } else {
              log(`refreshUserIntegrations error (mendeley): ${err.message}`);
            }
          }
        }
      }
      integrationsCache.set(uid, {
        timestamp: now(),
        vcs: u.vcsConnections,
        zotero: u.zotero,
        mendeley: u.mendeley,
      });
      persistState();
    } catch (err: any) {
      log(`refreshUserIntegrations error: ${err.message}`);
    } finally {
    }
  }

  async function refreshUserVcs(userId: string | null = null): Promise<void> {
    const uid = userId || state.user?.id || getUserId();
    if (!uid) return;
    syncUserConnections(uid);
    const adb = getAuthDb();
    if (!adb) return;
    try {
      const rows = adb.prepare("SELECT * FROM connections WHERE user_id = ? AND provider IN ('github', 'gitlab')").all(uid);
      const results = await Promise.allSettled(rows.map(async (row: any) => ({
        row,
        repositories: await integrations.fetchUserRepositories(row.provider.toUpperCase(), row),
      })));
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') {
          const conn = vcsConnections(uid).find((item: any) => item.id === result.value.row.id);
          if (conn) conn.repositories = result.value.repositories;
        } else if (integrations.isAuthRevokedError(result.reason)) {
          handleRevokedConnection(uid, (result.reason as any).provider);
        } else {
          const conn = vcsConnections(uid).find((item: any) => item.id === rows[index]?.id);
          if (conn) conn.repositories = [];
          log(`refreshUserVcs error: ${(result.reason as any)?.message || result.reason}`);
        }
      }
      persistState();
    } catch (err: any) {
      log(`refreshUserVcs error: ${err.message}`);
    }
  }

  function syncUserConnections(userId: string | null = null): void {
    const uid = userId || state.user?.id || getUserId();
    if (!uid) return;
    const adb = getAuthDb();
    if (!adb) return;
    try {
      const rows = adb.prepare('SELECT * FROM connections WHERE user_id = ?').all(uid);
      const u = profileFor(uid);
      if (!u) return;

      let hasZotero = false;
      let hasMendeley = false;
      const vcsList: any[] = [];

      for (const row of rows) {
        const prov = (row.provider || '').toLowerCase();
        const uname = row.username || u.name || 'User';
        if (prov === 'zotero') {
          hasZotero = true;
          if (!u.zotero || u.zotero.id !== row.id) {
            u.zotero = {
              id: row.id,
              userName: uname,
              collections: [
                { id: 'all', name: 'My Library', length: 0, __typename: 'ZoteroCollection' },
              ],
              groups: [],
              __typename: 'ZoteroUser',
            };
          }
        } else if (prov === 'mendeley') {
          hasMendeley = true;
          if (!u.mendeley || u.mendeley.id !== row.id) {
            u.mendeley = {
              id: row.id,
              userName: uname,
              folders: [
                { id: 'all', name: 'All Documents', __typename: 'MendeleyFolder' },
              ],
              groups: [],
              __typename: 'MendeleyUser',
            };
          }
        } else if (prov === 'github' || prov === 'gitlab') {
          const backend = prov.toUpperCase();
          const existing = (u.vcsConnections || []).find((c: any) => c.backend === backend);
          if (existing) {
            existing.id = row.id;
            existing.userName = uname;
            vcsList.push(existing);
          } else {
            const slug = (uname || 'user').toLowerCase().replace(/\s+/g, '-');
            vcsList.push({
              id: row.id,
              backend,
              userName: uname,
              repositories: [
                { id: genId(11), owner: slug, name: 'typst-papers', defaultRef: 'main', __typename: 'VcsRepository' },
                { id: genId(11), owner: slug, name: 'my-thesis', defaultRef: 'main', __typename: 'VcsRepository' },
              ],
              hasMore: false,
              __typename: 'VcsConnection',
            });
          }
        }
      }

      if (!hasZotero) u.zotero = null;
      if (!hasMendeley) u.mendeley = null;
      u.vcsConnections = vcsList;
    } catch (e: any) {
      log(`syncUserConnections error: ${e.message}`);
    } finally {
    }
  }

  return {
    connectOAuthService,
    getAuthDbConnection,
    handleRevokedConnection,
    integrationsCache,
    refreshMendeleyIntegration,
    refreshUserIntegrations,
    refreshUserVcs,
    refreshZoteroIntegration,
    syncUserConnections,
  };
}
