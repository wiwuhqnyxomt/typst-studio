/**
 * Account and organization quotas, storage accounting, and request rate limits.
 * Strongly-typed TypeScript implementation.
 */
import type { Context } from 'hono';
import { clientAddress } from '../common/security.js';
import type { ProjectIndex } from './project-index.js';
import type { ProjectStats } from './store.js';

export interface QuotaContext {
  corsHeaders: (target: any) => Record<string, string>;
  getAuthDb: () => any;
  getIsolation: () => Record<string, string>;
  getUserId: () => string;
  project: (pid?: string) => any;
  PROJECT_ID: string;
  state: any;
  /** Lookups over the project list that do not walk it (project-index.ts). */
  projectIndex: ProjectIndex;
  /** What the store knows of a few projects without reading their documents (store.ts). */
  stats: (ids: Iterable<string>) => Map<string, ProjectStats>;
}

export interface Quotas {
  tierId: string;
  tierName: string;
  quotaMode?: string;
  ownerId?: string | null;
  totalStorageMb: number;
  totalStorageBytes: number;
  maxFileSizeMb: number;
  maxFileSizeBytes: number;
  maxActiveProjects: number;
  versionRetentionDays: number;
  maxConcurrentEditors: number;
  rateLimitRpm: number;
  isCustom?: boolean;
}

export function createQuotaService(context: QuotaContext) {
  const {
    corsHeaders, getAuthDb, getIsolation, getUserId,
    project, PROJECT_ID, state, projectIndex, stats,
  } = context;

  let cachedAdb: any = null;
  let stmts: {
    teamById: any;
    teamAdmin: any;
    userById: any;
    tierById: any;
  } | null = null;
  const tierCache = new Map<string, { at: number; row: any }>();
  function getTier(s: NonNullable<typeof stmts>, tierId: string): any {
    const hit = tierCache.get(tierId);
    const now = Date.now();
    if (hit && now - hit.at < 5000) return hit.row;
    const row = s.tierById.get(tierId) ?? null;
    tierCache.set(tierId, { at: now, row });
    return row;
  }
  function getStmts() {
    const adb = getAuthDb();
    if (!adb) return null;
    if (adb !== cachedAdb || !stmts) {
      cachedAdb = adb;
      stmts = {
        teamById: adb.prepare('SELECT * FROM teams WHERE id = ?'),
        teamAdmin: adb.prepare('SELECT user_id FROM team_members WHERE team_id = ? AND is_admin = 1 LIMIT 1'),
        userById: adb.prepare('SELECT * FROM users WHERE id = ?'),
        tierById: adb.prepare('SELECT * FROM tiers WHERE id = ?'),
      };
    }
    return stmts;
  }

  function getTeamQuotas(teamId?: string | null): Quotas {
    const s = getStmts();
    let teamRow: any = null;
    if (s && teamId) {
      try {
        teamRow = s.teamById.get(teamId);
      } catch { }
    }

    const ownerId = teamRow?.owner_id || (s && teamId ? s.teamAdmin.get(teamId)?.user_id : null);
    if (teamRow?.quota_mode === 'inherit' && ownerId) {
      const ownerQuotas = getUserQuotas(ownerId);
      return {
        ...ownerQuotas,
        quotaMode: 'inherit',
        ownerId,
        isCustom: false,
      };
    }

    let tierRow: any = null;
    if (s) {
      try {
        tierRow = getTier(s, teamRow?.tier_id || 'team')
          || getTier(s, 'team')
          || getTier(s, 'standard');
      } catch { }
    }

    const totalStorageMb = Number(teamRow?.custom_storage_mb ?? tierRow?.total_storage_mb ?? 10240);
    const maxFileSizeMb = Number(teamRow?.custom_max_file_mb ?? tierRow?.max_file_size_mb ?? 100);
    const maxActiveProjects = Number(teamRow?.custom_max_projects ?? tierRow?.max_active_projects ?? 50);
    const versionRetentionDays = -1;
    const maxConcurrentEditors = Number(teamRow?.custom_max_editors ?? tierRow?.max_concurrent_editors ?? 20);
    const rateLimitRpm = Number(teamRow?.custom_rate_limit ?? tierRow?.rate_limit_rpm ?? 300);

    return {
      tierId: tierRow?.id || 'team',
      tierName: tierRow?.name || 'Organization Team Policy',
      quotaMode: 'policy',
      ownerId: ownerId || null,
      totalStorageMb,
      totalStorageBytes: totalStorageMb * 1024 * 1024,
      maxFileSizeMb,
      maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
      maxActiveProjects,
      versionRetentionDays,
      maxConcurrentEditors,
      rateLimitRpm,
      isCustom: Boolean(
        teamRow?.custom_storage_mb != null ||
        teamRow?.custom_max_file_mb != null ||
        teamRow?.custom_max_projects != null ||
        teamRow?.custom_max_editors != null ||
        teamRow?.custom_rate_limit != null
      ),
    };
  }

  // TTL memo for hot per-entity getters
  const QUOTA_TTL_MS = 2000;
  const QUOTA_MEMO_MAX = 32_768;
  const quotaMemo = new Map<string, { at: number; value: any }>();
  function memoQuota<T>(name: string, uid: string, compute: () => T): T {
    const key = `${name}:${uid}`;
    const hit = quotaMemo.get(key);
    const nowMs = Date.now();
    if (hit && nowMs - hit.at < QUOTA_TTL_MS) return hit.value as T;
    const value = compute();
    quotaMemo.set(key, { at: nowMs, value });
    if (quotaMemo.size > QUOTA_MEMO_MAX) {
      const oldest = quotaMemo.keys().next().value;
      if (oldest !== undefined) quotaMemo.delete(oldest);
    }
    return value;
  }

  function getUserQuotas(userId: string | null = null): Quotas {
    const uid = userId || getUserId();
    const hit = quotaMemo.get(uid);
    const nowMs = Date.now();
    if (hit && nowMs - hit.at < QUOTA_TTL_MS) return hit.value as Quotas;

    const s = getStmts();
    let userRow: any = null;
    let value: Quotas;
    if (s && uid) {
      try {
        userRow = s.userById.get(uid);
        if (!userRow && s.teamById.get(uid)) {
          value = getTeamQuotas(uid);
          quotaMemo.set(uid, { at: nowMs, value });
          if (quotaMemo.size > QUOTA_MEMO_MAX) {
            const oldest = quotaMemo.keys().next().value;
            if (oldest !== undefined) quotaMemo.delete(oldest);
          }
          return value;
        }
      } catch { }
    }
    let tierRow: any = null;
    if (s) {
      try {
        tierRow = getTier(s, userRow?.tier_id || 'standard') || getTier(s, 'standard');
      } catch { }
    }
    const totalStorageMb = Number(userRow?.custom_storage_mb ?? tierRow?.total_storage_mb ?? 1024);
    const maxFileSizeMb = Number(userRow?.custom_max_file_mb ?? tierRow?.max_file_size_mb ?? 25);
    const maxActiveProjects = Number(userRow?.custom_max_projects ?? tierRow?.max_active_projects ?? 20);
    const versionRetentionDays = -1;
    const maxConcurrentEditors = Number(userRow?.custom_max_editors ?? tierRow?.max_concurrent_editors ?? 5);
    const rateLimitRpm = Number(userRow?.custom_rate_limit ?? tierRow?.rate_limit_rpm ?? 120);

    value = {
      tierId: tierRow?.id || 'standard',
      tierName: tierRow?.name || 'Standard Employee',
      totalStorageMb,
      totalStorageBytes: totalStorageMb * 1024 * 1024,
      maxFileSizeMb,
      maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
      maxActiveProjects,
      versionRetentionDays,
      maxConcurrentEditors,
      rateLimitRpm,
    };
    quotaMemo.set(uid, { at: nowMs, value });
    if (quotaMemo.size > QUOTA_MEMO_MAX) {
      const oldest = quotaMemo.keys().next().value;
      if (oldest !== undefined) quotaMemo.delete(oldest);
    }
    return value;
  }

  function getEntityQuotas(entityId: string | null = null): Quotas {
    return getUserQuotas(entityId);
  }

  function getProjectEffectiveOwner(pid: string): string {
    const p = pid === PROJECT_ID ? project() : projectIndex.byId(pid);
    const directOwner = p?.owner?.id || p?.owner;
    const adb = getAuthDb();
    if (adb && pid) {
      try {
        const tp = adb.prepare('SELECT team_id FROM team_projects WHERE project_id = ?').get(pid) as { team_id?: string } | null;
        if (tp?.team_id) {
          return tp.team_id;
        }
        if (directOwner) {
          const isTeam = adb.prepare('SELECT id FROM teams WHERE id = ?').get(directOwner);
          if (isTeam) {
            return directOwner;
          }
        }
      } catch { }
    }
    return directOwner || state.user?.id || getUserId();
  }

  /**
   * The projects a storage or project-count quota is computed over: all the entity's — the
   * ones it owns and, for a team, the ones linked to it — and nothing else.
   */
  function projectsOfEntity(entityId: string | null): string[] {
    const adb = getAuthDb();
    let isTeam = false;
    const linked = new Set<string>();
    if (adb && entityId) {
      try {
        isTeam = Boolean(adb.prepare('SELECT id FROM teams WHERE id = ?').get(entityId));
        if (isTeam) {
          const rows = adb.prepare('SELECT project_id FROM team_projects WHERE team_id = ?').all(entityId) as { project_id: string }[];
          for (const r of rows) linked.add(r.project_id);
        }
      } catch { }
    }
    const ids = new Set(projectIndex.ownedBy(entityId ?? '').map((p: any) => String(p.id)));
    if (isTeam) for (const p of projectIndex.ofTeam(entityId as string, linked)) ids.add(String(p.id));
    return [...ids];
  }

  /** Bytes in the files of the entity's projects, and how many of these count as active. */
  function usageOf(entityId: string | null): { size: number; active: number } {
    let size = 0;
    let active = 0;
    for (const s of stats(projectsOfEntity(entityId)).values()) {
      size += s.size;
      if (s.active) active++;
    }
    return { size, active };
  }

  function getEntityStorageUsage(entityId: string | null = null): number {
    return usageOf(entityId || getUserId()).size;
  }

  function getUserStorageUsage(userId: string | null = null): number {
    const uid = userId || getUserId();
    return memoQuota('storage', uid, () => getEntityStorageUsage(uid));
  }

  function getEntityActiveProjectsCount(entityId: string | null = null): number {
    return usageOf(entityId || getUserId()).active;
  }

  function getUserActiveProjectsCount(userId: string | null = null): number {
    const uid = userId || getUserId();
    return memoQuota('activeProjects', uid, () => getEntityActiveProjectsCount(uid));
  }

  const rateLimitBuckets = new Map<string, { windowStart: number; count: number }>();
  let rateLimitSweptAt = 0;

  /**
   * Counts a request against its user's minute — its address's, for nobody — and names the
   * limit in the response's headers. The refusal to return when the minute is used up; else null.
   */
  function rateLimit(c: Context, userId: string | null = null): Response | null {
    if (process.env.DISABLE_RATE_LIMIT === '1') return null;
    const ip = clientAddress(c) || '127.0.0.1';
    const quotas = getUserQuotas(userId);
    const maxRpm = quotas.rateLimitRpm || 120;
    const key = userId || ip;
    const nowTs = Date.now();
    const windowMs = 60000;

    let bucket = rateLimitBuckets.get(key);
    if (!bucket || nowTs - bucket.windowStart > windowMs) {
      bucket = { windowStart: nowTs, count: 1 };
      rateLimitBuckets.set(key, bucket);
    } else {
      bucket.count++;
    }

    // Buckets whose minute has passed are dropped now and then — not on every request once
    // there are many users, which would walk the whole map each time.
    if (rateLimitBuckets.size > 5000 && nowTs - rateLimitSweptAt >= 1000) {
      rateLimitSweptAt = nowTs;
      for (const [k, v] of rateLimitBuckets.entries()) {
        if (nowTs - v.windowStart > windowMs) rateLimitBuckets.delete(k);
      }
    }

    if (maxRpm < 0) {
      c.header('X-RateLimit-Limit', '-1');
      c.header('X-RateLimit-Remaining', '-1');
      c.header('X-RateLimit-Reset', '0');
      return null;
    }

    c.header('X-RateLimit-Limit', String(maxRpm));
    c.header('X-RateLimit-Remaining', String(Math.max(0, maxRpm - bucket.count)));
    c.header('X-RateLimit-Reset', String(Math.ceil((bucket.windowStart + windowMs) / 1000)));

    if (bucket.count > maxRpm) {
      return c.newResponse(
        JSON.stringify({
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: `API rate limit of ${maxRpm} req/min exceeded (${quotas.tierName}). Single-instance VM protection active.`,
          },
        }),
        429,
        {
          'Content-Type': 'application/json',
          'Retry-After': String(Math.ceil((bucket.windowStart + windowMs - nowTs) / 1000)),
          ...corsHeaders(c),
          ...getIsolation(),
        },
      );
    }
    return null;
  }

  return {
    rateLimit,
    getEntityActiveProjectsCount,
    getEntityQuotas,
    getEntityStorageUsage,
    getProjectEffectiveOwner,
    getTeamQuotas,
    getUserActiveProjectsCount,
    getUserQuotas,
    getUserStorageUsage,
  };
}
