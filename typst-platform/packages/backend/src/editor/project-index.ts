/**
 * Lookups over the project list that do not walk it.
 *
 * The editor keeps every project of every user in one in-memory list, and every dashboard,
 * team page and quota used to walk all of it to find the few projects one request is about —
 * work that grows with everybody's data. This index answers the same questions from maps:
 * by id, by owner, by external member, and per team (owned or linked).
 *
 * It stays current through `note`: whatever changes a project reports it (the change marks in
 * engine.ts), and the next lookup applies the pending notes. A structural change nobody
 * reported still breaks the expected list length, which triggers a rebuild.
 *
 * A project's external members live in its document, and a project that is not in use has no
 * document in memory (see projects.ts). The index therefore takes the members of such a
 * project from `membersOf` — the table the store keeps of them — and from the object itself
 * as soon as the object holds them.
 */
import { memberKeysOf, ownerKeyOf } from './project-shape.js';

export interface ProjectIndex {
  /** The project with this id — loaded or not — or null. */
  byId(id: string): any;
  /** Every project id in the list. */
  ids(): Iterable<string>;
  /** Projects whose owner is `ownerId` (a user or a team), in list order. */
  ownedBy(ownerId: string): any[];
  /** Projects that list one of `keys` as an external member, in list order. */
  sharedWith(keys: string[]): any[];
  /** The projects a team shows — those it owns plus those linked to it — in list order. */
  ofTeam(teamId: string, linked?: Set<string>): any[];
  /** What a dashboard lists as the user's own projects: the ones the user owns, in list order. */
  listedFor(userId: string): any[];
  /** Reports a project as added or changed; `null` with an id reports that id as gone. */
  note(project: any | null, id?: string): void;
  /** Applies the pending notes. Lookups do this themselves first. */
  flush(): void;
  /** Differences between this index and the list, as text (used by the audit mode). */
  audit(): string[];
}

export interface LazyProjectBackend {
  getById: (id: string) => any | null;
  getByOwner: (ownerId: string) => any[];
  getSharedWith: (keys: string[]) => string[];
  allIds?: () => Iterable<string>;
  isInMemory?: (p: any) => boolean;
}

export interface ProjectIndexContext {
  getState: () => any;
  /** The external-member keys of a project whose object does not hold them (yet). */
  membersOf?: (id: string) => string[];
  /** Optional SQLite-backed lazy project backend to keep cold projects out of JS heap. */
  lazy?: LazyProjectBackend;
}

/** The same keys, in any order: a document lists them its way, the store's table another. */
const sameKeys = (a: string[], b: string[]): boolean => a.length === b.length && a.every((k) => b.includes(k));
const EMPTY_KEYS: string[] = Object.freeze([]) as unknown as string[];
const RANK = Symbol('rank');
const IDX_OWNER = Symbol('idxOwner');
const IDX_OBJ_OWNER = Symbol('idxObjOwner');
const IDX_KEYS = Symbol('idxKeys');

export function createProjectIndex(context: ProjectIndexContext): ProjectIndex {
  const { getState, lazy } = context;
  const holdsDocument = (p: any): boolean => Object.hasOwn(p, 'externalMembers');
  const memberKeys = (p: any): string[] => (holdsDocument(p) ? memberKeysOf(p) : (context.membersOf?.(p.id) ?? EMPTY_KEYS));

  if (lazy) {
    const CACHE_MAX = 32_768;
    const OWNER_CACHE_MAX = 16_384;
    const MULTI_WORKER = Number(process.env.TYPST_WORKERS || process.env.WORKERS || 1) > 1;
    const CACHE_TTL_MS = MULTI_WORKER ? 2000 : 0;
    const cacheById = new Map<string, { p: any; at: number }>();
    const ownerCache = new Map<string, { list: any[]; at: number }>();
    const dirtyIds = new Set<string>();
    const goneIds = new Set<string>();

    const cacheSet = (id: string, p: any): void => {
      cacheById.delete(id);
      cacheById.set(id, { p, at: CACHE_TTL_MS ? Date.now() : 0 });
      if (cacheById.size > CACHE_MAX) {
        let steps = 0;
        for (const [k, v] of cacheById) {
          if (++steps > 8) break;
          if (dirtyIds.has(k) || lazy.isInMemory?.(v.p)) continue;
          cacheById.delete(k);
          break;
        }
      }
    };

    const byId = (id: string): any => {
      if (!id || goneIds.has(id)) return null;
      const hit = cacheById.get(id);
      if (hit && (!CACHE_TTL_MS || dirtyIds.has(id) || lazy.isInMemory?.(hit.p) || Date.now() - hit.at < CACHE_TTL_MS)) {
        return hit.p;
      }
      const p = lazy.getById(id);
      if (p) cacheSet(id, p);
      return p;
    };

    const ownedBy = (ownerId: string): any[] => {
      const cached = ownerCache.get(ownerId);
      const now = CACHE_TTL_MS ? Date.now() : 0;
      if (cached && (!CACHE_TTL_MS || now - cached.at < CACHE_TTL_MS)) return cached.list.slice();
      const rows = lazy.getByOwner(ownerId);
      const out: any[] = [];
      const seen = new Set<string>();
      for (const r of rows) {
        if (!r?.id || goneIds.has(r.id)) continue;
        const p = cacheById.get(r.id)?.p ?? r;
        if (ownerKeyOf(p) === ownerId) {
          out.push(p);
          seen.add(r.id);
        }
      }
      for (const id of dirtyIds) {
        if (seen.has(id) || goneIds.has(id)) continue;
        const p = cacheById.get(id)?.p;
        if (p && ownerKeyOf(p) === ownerId) out.push(p);
      }
      ownerCache.set(ownerId, { list: out, at: now });
      if (ownerCache.size > OWNER_CACHE_MAX) {
        const oldest = ownerCache.keys().next().value;
        if (oldest !== undefined) ownerCache.delete(oldest);
      }
      return out.slice();
    };

    return {
      byId,
      ids: () => lazy.allIds ? lazy.allIds() : cacheById.keys(),
      ownedBy,
      sharedWith(keys) {
        const keySet = new Set(keys);
        const out: any[] = [];
        const seen = new Set<string>();
        for (const id of lazy.getSharedWith(keys)) {
          if (seen.has(id) || goneIds.has(id)) continue;
          const p = byId(id);
          if (p) {
            out.push(p);
            seen.add(id);
          }
        }
        for (const id of dirtyIds) {
          if (seen.has(id) || goneIds.has(id)) continue;
          const p = cacheById.get(id)?.p;
          if (p && memberKeys(p).some((k) => keySet.has(k))) {
            out.push(p);
            seen.add(id);
          }
        }
        return out;
      },
      ofTeam(teamId, linked) {
        const out: any[] = [];
        const seen = new Set<string>();
        for (const p of ownedBy(teamId)) {
          if (p.owner?.id === teamId) {
            out.push(p);
            seen.add(p.id);
          }
        }
        for (const id of linked ?? []) {
          if (seen.has(id)) continue;
          const p = byId(id);
          if (p) {
            out.push(p);
            seen.add(id);
          }
        }
        return out;
      },
      listedFor: ownedBy,
      note(project, id) {
        if (project == null) {
          if (!id) return;
          goneIds.add(id);
          dirtyIds.delete(id);
          const old = cacheById.get(id)?.p;
          if (old) {
            ownerCache.delete(ownerKeyOf(old));
            cacheById.delete(id);
          }
          return;
        }
        if (!project.id) return;
        goneIds.delete(project.id);
        dirtyIds.add(project.id);
        const prev = cacheById.get(project.id)?.p;
        if (prev && prev !== project) ownerCache.delete(ownerKeyOf(prev));
        ownerCache.delete(ownerKeyOf(project));
        cacheSet(project.id, project);
      },
      flush() {},
      audit: () => [],
    };
  }

  const byId = new Map<string, any>();
  const byOwner = new Map<string, Set<any>>();
  const byOwnerList = new Map<string, any[]>();
  const byMember = new Map<string, Set<any>>();
  const pending = new Set<string>();
  let source: any[] | null = null; // the list the index was built from
  let expectedLength = -1; // its length, plus what the notes explained since
  let nextRank = 0;

  const inListOrder = (projects: Iterable<any>): any[] => {
    const arr = [...projects];
    return arr.length <= 1 ? arr : arr.sort((a, b) => (a[RANK] ?? 0) - (b[RANK] ?? 0));
  };

  function dropProject(p: any): void {
    const prevOwner = p?.[IDX_OWNER];
    if (prevOwner === undefined) return;
    byOwner.get(prevOwner)?.delete(p);
    byOwnerList.delete(prevOwner);
    const prevKeys: string[] = p[IDX_KEYS] ?? EMPTY_KEYS;
    for (const k of prevKeys) byMember.get(k)?.delete(p);
    p[IDX_OWNER] = undefined;
    p[IDX_OBJ_OWNER] = undefined;
    p[IDX_KEYS] = undefined;
  }

  function drop(id: string): void {
    const p = byId.get(id);
    if (p) dropProject(p);
  }

  function reindex(p: any, keys: string[] = memberKeys(p)): void {
    const owner = ownerKeyOf(p);
    const objectOwner = p?.owner?.id ?? '';
    if (p[IDX_OWNER] === owner && p[IDX_OBJ_OWNER] === objectOwner && sameKeys(p[IDX_KEYS] ?? EMPTY_KEYS, keys)) return;
    dropProject(p);
    if (!byOwner.has(owner)) byOwner.set(owner, new Set());
    byOwner.get(owner)!.add(p);
    byOwnerList.delete(owner);
    for (const k of keys) {
      if (!byMember.has(k)) byMember.set(k, new Set());
      byMember.get(k)!.add(p);
    }
    p[IDX_OWNER] = owner;
    p[IDX_OBJ_OWNER] = objectOwner;
    p[IDX_KEYS] = keys.length ? keys : EMPTY_KEYS;
  }

  function rebuild(projects: any[]): void {
    for (const p of byId.values()) {
      p[IDX_OWNER] = undefined;
      p[IDX_OBJ_OWNER] = undefined;
      p[IDX_KEYS] = undefined;
    }
    byId.clear();
    byOwner.clear();
    byOwnerList.clear();
    byMember.clear();
    pending.clear();
    source = projects;
    expectedLength = projects.length;
    nextRank = 0;
    for (const p of projects) {
      if (!p?.id) continue;
      byId.set(p.id, p);
      p[RANK] = nextRank++;
      reindex(p);
    }
  }

  function flush(): void {
    const projects: any[] = getState()?.projects ?? [];
    if (source !== projects || expectedLength !== projects.length) {
      rebuild(projects);
      return;
    }
    for (const id of pending) {
      const p = byId.get(id);
      if (p) reindex(p);
      else drop(id);
    }
    pending.clear();
  }

  function ownedList(ownerId: string): any[] {
    let cached = byOwnerList.get(ownerId);
    if (!cached) {
      const set = byOwner.get(ownerId);
      cached = set ? inListOrder(set) : [];
      if (set) byOwnerList.set(ownerId, cached);
    }
    return cached.slice();
  }

  return {
    byId(id) {
      flush();
      return byId.get(id) ?? null;
    },
    ids: () => byId.keys(),
    ownedBy(ownerId) {
      flush();
      return ownedList(ownerId);
    },
    sharedWith(keys) {
      flush();
      const found = new Set<any>();
      for (const k of keys) for (const p of byMember.get(k) ?? []) found.add(p);
      return inListOrder(found);
    },
    ofTeam(teamId, linked) {
      flush();
      const found = new Set<any>();
      for (const p of byOwner.get(teamId) ?? []) if (p.owner?.id === teamId) found.add(p);
      for (const id of linked ?? []) {
        const p = byId.get(id);
        if (p) found.add(p);
      }
      return inListOrder(found);
    },
    listedFor(userId) {
      flush();
      return ownedList(userId);
    },
    note(project, id) {
      if (project == null) {
        const gone = id ? byId.get(id) : null;
        if (!gone) return;
        dropProject(gone);
        byId.delete(id!);
        expectedLength -= 1;
        pending.add(id!);
        return;
      }
      if (!project.id) return;
      const existing = byId.get(project.id);
      if (!existing) {
        byId.set(project.id, project);
        project[RANK] = nextRank++;
        expectedLength += 1;
      } else if (existing !== project) {
        dropProject(existing);
        byId.set(project.id, project);
        project[RANK] = existing[RANK] ?? nextRank++;
      }
      pending.add(project.id);
    },
    flush,
    audit() {
      flush();
      const problems: string[] = [];
      const projects: any[] = getState()?.projects ?? [];
      const alive = new Set<string>();
      for (const p of projects) {
        if (!p?.id) continue;
        alive.add(p.id);
        const indexed = byId.get(p.id);
        if (indexed !== p || p[IDX_OWNER] === undefined) problems.push(`project ${p.id} is in the list but not indexed`);
        else if (p[IDX_OWNER] !== ownerKeyOf(p) || p[IDX_OBJ_OWNER] !== (p.owner?.id ?? '')) problems.push(`project ${p.id}: owner changed since it was indexed`);
        else if (!sameKeys(p[IDX_KEYS] ?? EMPTY_KEYS, memberKeys(p))) problems.push(`project ${p.id}: external members changed since it was indexed`);
      }
      for (const id of byId.keys()) if (!alive.has(id)) problems.push(`project ${id} is gone but still indexed`);
      return problems;
    },
  };
}
