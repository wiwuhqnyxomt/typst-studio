import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  History as HistoryIcon,
  RotateCcw,
  BookmarkPlus,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  FileQuestion,
  FileType2,
  AlertTriangle,
} from 'lucide-react';
import { diffRows, plainRows, type DiffRow } from './historyDiff.js';
import { SidePanel } from './SidePanel.js';
import { buildFileTree, type TreeNode } from './pathTree.js';
import { HistoryCodeView } from './HistoryCodeView.js';
import { Modal } from '../components/Modal.js';
import { Button } from '../components/Button.js';
import '../components/Controls.css';
import './CodeSurface.css';
import './FileTree.css';
import './HistoryPanel.css';

/**
 * Project version history — the native React port of the reference panel
 * (Overleaf-style, docs/VERSIONING.md). Three surfaces driven by one
 * controller:
 *   • HistoryVersionsPanel — the version cards (label/auto pill, author +
 *     compact time, per-file changed row, compare buttons, live entry)
 *   • HistoryFilesPanel    — the comparison's files (per-type icons, marks,
 *     deleted rows struck through)
 *   • HistoryDiffOverlay   — the read-only diff the selection covers the
 *     editor with (unified single gutter, two-pass inline diff, binary
 *     side-by-side figures, restore/label actions)
 */

// ---- shapes ---------------------------------------------------------------

interface ManifestFile {
  fid: string;
  name: string;
  present: boolean;
  binary?: boolean;
  sha?: string | null;
  size?: number | null;
}
interface Contributor {
  author: string;
  name: string;
  edits: number;
  net: number;
}
interface VersionRow {
  id: string;
  label: string | null;
  authorId: string | null;
  auto: boolean;
  created: number;
  files: ManifestFile[];
  comments: number;
  author?: string | null;
  authorUid?: string | null;
  contributors?: Contributor[] | null;
  modified?: string[];
}
interface BodyFile {
  fid: string;
  name: string;
  degraded: boolean;
  truncated: boolean;
  text?: string;
  binary?: boolean;
  sha?: string | null;
  size?: number | null;
}
interface CommentThread {
  id: string;
  [k: string]: unknown;
}
interface VersionBody {
  id: string;
  label: string | null;
  authorId: string | null;
  auto: boolean;
  created: number;
  files: BodyFile[];
  comments: CommentThread[];
}
type FileMark = 'none' | 'new' | 'edited' | 'deleted';
interface FileEntry {
  fid: string;
  name: string;
  mark: FileMark;
  binary: boolean;
  degraded: boolean;
}
interface AuthorshipRange {
  start: number;
  len: number;
  author: string | null;
}
interface AuthorshipData {
  ranges: AuthorshipRange[];
  authors: Record<string, string>;
  vid: string;
}

export const LIVE_ID = 'live';

// Prefetch pacing (nearest-first around the selection): the first 12 nearest
// version bodies land eagerly; background crawling caps at MAX_BODIES.
const PREFETCH_WINDOW = 12;
const MAX_BODIES = 16;
const PREFETCH_TICK_MS = 600;

// ---- helpers --------------------------------------------------------------

const ACCENTS = ['#567d46', '#4a67aa', '#ad3da4', '#c25b2a', '#178a9c', '#b2861f', '#7c5cd6', '#c14d7b'];
const accentFor = (seed: string) => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return ACCENTS[h % ACCENTS.length];
};
const userKeyOf = (v: { authorUid?: string | null; authorId?: string | null; author?: string | null; id?: string }) =>
  v.authorUid || v.authorId || v.author || v.id || 'anon';

const fmtTime = (ms: number) => {
  // COMPACT on purpose: the label sits in the card header grid next to the
  // author, the compare button and the "auto" pill — a locale-long time
  // WRAPS inside its grid cell and shreds the row's alignment (the full
  // timestamp stays on the title tooltip)
  const d = new Date(ms),
    now = new Date();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === now.toDateString()
    ? hm
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${hm}`;
};

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;
const isImagePath = (name: string) => IMAGE_EXT.test(name);

// ---- who-edited-what (docs/VERSIONING.md §11) ------------------------------

/** Stable author -> hue index (0..5): the same person keeps the same color
 * across chips, dots and diff tints for the whole panel session. null (text
 * older than the attribution registry, or otherwise unmapped) and 'guest'
 * hash like any other key. */
const AUTHOR_HUES = 6;
export const authorHue = (author: string | null | undefined) => {
  const key = String(author ?? 'unknown');
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % AUTHOR_HUES;
};

// ---- controller -----------------------------------------------------------

export interface HistoryController {
  active: boolean;
  apiPid: string | null;
  versions: VersionRow[];
  loading: boolean;
  /** true once the first successful load landed — gates the "No versions
   * yet" empty state so a pre-flight first paint can't flash it */
  loadedOnce: boolean;
  focusVid: string | null;
  targetVid: string | null;
  selectedFid: string | null;
  canWrite: boolean;
  selectVersion: (vid: string) => void;
  compareFrom: (vid: string) => void;
  setSelectedFid: (fid: string) => void;
  saveLabel: (label: string) => Promise<void>;
  restore: (fileId: string | null, vid?: string | null) => Promise<void>;
  fileEntries: FileEntry[];
  changedFor: (vid: string) => string[] | null;
  /** who-edited-what: authorship ranges of a file at a version ('live' works
   * too) — null while pending/unavailable; arrival re-renders consumers */
  getAuthorship: (fid: string, vid: string) => AuthorshipData | null;
  /** bumps when an authorship fetch lands — memo dependencies subscribe */
  authorshipRev: number;
  /** per-file author dots for the comparison (see fileChangeAuthors port) */
  dotsFor: (fid: string, mark: FileMark) => [string, string][] | null;
  comparison: {
    fromVid: string | null;
    toVid: string;
    fromBody: VersionBody | null;
    toBody: VersionBody | null;
    loading: boolean;
    isRange: boolean;
  } | null;
  liveTextFor: (fid: string) => Promise<string>;
  liveTextRev: number;
  toast: (msg: string, isErr?: boolean) => void;
  apiError: string | null;
}

interface UseHistoryOpts {
  showToast: (msg: string, isErr?: boolean) => void;
  canWrite?: boolean;
}

export function useHistoryData(projectId: string | null, active: boolean, opts: UseHistoryOpts): HistoryController {
  const { showToast, canWrite = true } = opts;

  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const loadedOnce = useRef(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [focusVid, setFocusVid] = useState<string | null>(null);
  const [targetVid, setTargetVid] = useState<string | null>(null);
  const [selectedFid, setSelectedFid] = useState<string | null>(null);
  const [bodies, setBodies] = useState<Map<string, VersionBody>>(new Map());
  const [liveBody, setLiveBody] = useState<VersionBody | null>(null);
  const [liveTextRev, setLiveTextRev] = useState(0);
  const [, setBump] = useState(0);

  const bodiesRef = useRef(bodies);
  bodiesRef.current = bodies;
  const inflight = useRef(new Map<string, Promise<VersionBody>>());
  const liveText = useRef(new Map<string, string>());
  const liveTextInflight = useRef(new Map<string, Promise<string>>());
  const liveEtag = useRef<string | null>(null);
  const liveSig = useRef('');
  const liveBusy = useRef(false);
  const openPid = useRef<string | null>(null);

  const api = useCallback(
    async (p: string, opts2?: RequestInit) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId ?? '')}/history${p}`, {
        headers: { 'Content-Type': 'application/json' },
        ...opts2,
      });
      if (res.status === 401) {
        window.location.href = '/signin?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        throw new Error('signin');
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error?.message || res.statusText);
      return json;
    },
    [projectId],
  );

  /** One version body — cached, in-flight deduped. */
  const getBody = useCallback(
    async (vid: string): Promise<VersionBody> => {
      const cached = bodiesRef.current.get(vid);
      if (cached) return cached;
      const pending = inflight.current.get(vid);
      if (pending) return pending;
      const job = (async () => {
        const json = await api(`/${vid}`);
        const body: VersionBody = json.version;
        const next = new Map(bodiesRef.current);
        next.set(vid, body);
        bodiesRef.current = next;
        setBodies(next);
        inflight.current.delete(vid);
        setBump((b) => b + 1);
        return body;
      })();
      inflight.current.set(vid, job);
      return job;
    },
    [api],
  );

  // ---- who-edited-what (docs/VERSIONING.md §11) ------------------------------
  // `fid/vid` -> ranges+authors; undefined = not requested, null = pending or
  // unavailable (pre-attribution content). Arrival bumps authorshipRev so the
  // overlay's tints and the files panel's dots re-render.
  const authCache = useRef(new Map<string, AuthorshipData | null>());
  const [authRev, setAuthRev] = useState(0);
  const getAuthorship = useCallback(
    (fid: string, vid: string): AuthorshipData | null => {
      const key = `${fid}/${vid}`;
      const hit = authCache.current.get(key);
      if (hit !== undefined) return hit;
      authCache.current.set(key, null); // pending marker
      void api(`/authorship/${encodeURIComponent(fid)}/${encodeURIComponent(vid)}`)
        .then((d: AuthorshipData) => {
          authCache.current.set(key, d ?? null);
          setAuthRev((r) => r + 1);
        })
        .catch(() => {
          /* stays null — the view renders unattributed */
        });
      return null;
    },
    [api],
  );

  const liveTextFor = useCallback(
    async (fid: string): Promise<string> => {
      const cached = liveText.current.get(fid);
      if (cached !== undefined) return cached;
      const pending = liveTextInflight.current.get(fid);
      if (pending) return pending;
      const job = (async () => {
        const json = await api(`/live/${fid}`);
        const text: string = json.text ?? '';
        liveText.current.set(fid, text);
        liveTextInflight.current.delete(fid);
        setLiveTextRev((r) => r + 1);
        return text;
      })();
      liveTextInflight.current.set(fid, job);
      return job;
    },
    [api],
  );

  /** The live state as a synthetic version body (the "Current state" entry). */
  const fetchLive = useCallback(
    async (force = false) => {
      if (liveBusy.current) return;
      liveBusy.current = true;
      try {
        const headers: Record<string, string> = {};
        if (!force && liveEtag.current) headers['If-None-Match'] = liveEtag.current;
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId ?? '')}/history/live`, { headers });
        if (res.status === 304) return;
        if (res.status === 401) {
          window.location.href = '/signin?next=' + encodeURIComponent(window.location.pathname);
          return;
        }
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error?.message || res.statusText);
        liveEtag.current = res.headers.get('ETag');
        const body: VersionBody = json.version;
        const sig = JSON.stringify([
          body.files.map((f) => [f.fid, f.name, f.binary ? f.sha : f.text]),
          (body.comments ?? []).length,
        ]);
        const changed = sig !== liveSig.current;
        liveSig.current = sig;
        setLiveBody(body);
        if (changed) {
          // live text baselines are stale — the single-selection compare must
          // re-fetch against the new state
          liveText.current.clear();
          setLiveTextRev((r) => r + 1);
        }
      } catch {
        /* the poll rides again in 4s */
      } finally {
        liveBusy.current = false;
      }
    },
    [projectId],
  );

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setApiError(null);
    try {
      const json = await api('');
      const rows: VersionRow[] = json.versions ?? [];
      await fetchLive(true);
      bodiesRef.current = new Map();
      setBodies(bodiesRef.current);
      inflight.current.clear();
      setVersions(rows);
      loadedOnce.current = true;
      // auto-select the newest version
      const newest = rows[0];
      if (newest) {
        setFocusVid(newest.id);
        setTargetVid(null);
        setSelectedFid(null);
        void getBody(newest.id);
        if (rows[1]) void getBody(rows[1].id);
      } else {
        setFocusVid(null);
        setTargetVid(null);
      }
    } catch (e) {
      setApiError(e instanceof Error ? e.message : 'History failed to load.');
    } finally {
      setLoading(false);
    }
  }, [api, fetchLive, getBody, projectId]);

  // open / close: load once per open; reset on project switch
  useEffect(() => {
    if (active && projectId) {
      if (openPid.current !== projectId) {
        openPid.current = projectId;
        setVersions([]);
        setFocusVid(null);
        setTargetVid(null);
        setSelectedFid(null);
        setLiveBody(null);
        liveSig.current = '';
        liveEtag.current = null;
        liveText.current.clear();
      }
      void load();
      const poll = setInterval(() => {
        if (!document.hidden) void fetchLive();
      }, 4000);
      return () => clearInterval(poll);
    }
    // closing keeps everything: reopening the panel shows the previous list
    // instantly while load() refreshes underneath (stale-while-revalidate) —
    // clearing here is what flashed an empty panel on every reopen
    return undefined;
  }, [active, projectId, load, fetchLive]);

  // Version-body prefetch, nearest-first (ported from the reference panel):
  // an eager window around the current selection makes version switches
  // instant; everything beyond crawls in the background at one body per
  // PREFETCH_TICK_MS — each body is a synchronous mirror replay on the
  // server's event loop, so a full-history flood would serialize THERE and
  // stall the very request a click is waiting for.
  useEffect(() => {
    if (!active || versions.length === 0) return undefined;
    let cancelled = false;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const run = async () => {
      const ai = versions.findIndex((v) => v.id === focusVid);
      const order = versions
        .map((_, i) => i)
        .sort((x, y) => Math.abs(x - ai) - Math.abs(y - ai)) // ai = -1 sorts newest-first
        .slice(0, MAX_BODIES)
        .map((i) => versions[i]);
      for (let q = 0; q < order.length; q++) {
        if (cancelled) return;
        const v = order[q];
        if (v.id !== LIVE_ID && !bodiesRef.current.has(v.id)) {
          await getBody(v.id).catch(() => {});
          if (cancelled) return;
        }
        if (q >= PREFETCH_WINDOW) await sleep(PREFETCH_TICK_MS);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [active, versions, focusVid, getBody]);

  // the synthetic "Current state" row: shown whenever the live state differs
  // from the newest capture
  const versionsWithLive = useMemo(() => {
    const newest = versions[0];
    const nb = newest ? bodiesRef.current.get(newest.id) : undefined;
    if (!liveBody || !nb) return versions;
    const differs =
      JSON.stringify([
        liveBody.files.map((f) => [f.fid, f.name, f.binary ? f.sha : f.text]),
        (liveBody.comments ?? []).length,
      ]) !==
      JSON.stringify([nb.files.map((f) => [f.fid, f.name, f.binary ? f.sha : f.text]), (nb.comments ?? []).length]);
    if (!differs) return versions;
    const live: VersionRow = {
      id: LIVE_ID,
      label: 'Current state',
      authorId: liveBody.authorId,
      auto: false,
      created: liveBody.created,
      files: liveBody.files.map((f) => ({
        fid: f.fid,
        name: f.name,
        present: true,
        binary: f.binary,
        sha: f.sha,
        size: f.size,
      })),
      comments: (liveBody.comments ?? []).length,
      author: liveBody.authorId ? undefined : 'You',
      authorUid: liveBody.authorId,
    };
    return [live, ...versions];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveBody, versions, bodies, liveTextRev]);

  /** Entry click = move the FOCUS. Clicking a card resets to single mode (Overleaf semantics).
   * Re-clicking the selected version does not deselect it. */
  const selectVersion = useCallback(
    (vid: string) => {
      if (focusVid === vid && !targetVid) {
        // Do not allow deselect: clicking the already selected version in single mode is a no-op
        return;
      }
      setFocusVid(vid);
      setTargetVid(null);
      if (vid !== LIVE_ID) {
        void getBody(vid);
        const idx = versionsWithLive.findIndex((x) => x.id === vid);
        const baselineVid = idx >= 0 ? versionsWithLive[idx + 1]?.id : null;
        if (baselineVid && baselineVid !== LIVE_ID) void getBody(baselineVid);
      }
    },
    [focusVid, targetVid, getBody, versionsWithLive],
  );

  /** Compare button = pick that card as the TARGET vs the current focus.
   * Clicking the current target's button collapses back to single mode. */
  const compareFrom = useCallback(
    (vid: string) => {
      setTargetVid((cur) => (cur === vid || vid === focusVid ? null : vid));
      if (vid !== LIVE_ID && vid !== focusVid) void getBody(vid);
      if (focusVid && focusVid !== LIVE_ID) void getBody(focusVid);
    },
    [focusVid, getBody],
  );

  const saveLabel = useCallback(
    async (label: string) => {
      const trimmed = label.trim().slice(0, 120);
      if (!trimmed) {
        showToast('Type a name for this version first.', true);
        return;
      }
      try {
        await api('/labels', { method: 'POST', body: JSON.stringify({ label: trimmed }) });
        liveText.current.clear();
        await load();
        showToast(`Saved version "${trimmed}".`);
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'The version could not be saved.', true);
      }
    },
    [api, load, showToast],
  );

  const restore = useCallback(
    async (fileId: string | null, vid: string | null = null) => {
      const target = vid ?? focusVid ?? targetVid;
      if (!target || target === LIVE_ID) return;
      try {
        const json = await api(`/${target}/restore`, {
          method: 'POST',
          body: JSON.stringify(fileId ? { fileId } : {}),
        });
        liveText.current.clear();
        await load();
        const restorePoint: string | null = json.restorePoint ?? null;
        const reselect = restorePoint || target;
        setFocusVid(reselect);
        setTargetVid(null);
        if (reselect !== LIVE_ID) void getBody(reselect);
        const n = (json.restored ?? []).length;
        const c = json.comments;
        showToast(
          `Restored ${n} file${n === 1 ? '' : 's'}${typeof c === 'number' ? ` + ${c} comment thread${c === 1 ? '' : 's'}` : ''}.`,
        );
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'The restore failed.', true);
      }
    },
    [api, load, showToast, focusVid, targetVid],
  );

  /** Files changed between `vid` and its previous capture — computed
   * client-side from prefetched bodies (new fid, or text/sha differs);
   * null until the bodies land ('…'), [] when nothing changed. */
  const changedFor = useCallback(
    (vid: string): string[] | null => {
      const idx = versionsWithLive.findIndex((v) => v.id === vid);
      if (idx < 0) return null;
      const vRow = versionsWithLive[idx];
      if (vRow.modified) return vRow.modified;
      const cur = vid === LIVE_ID ? liveBody : bodiesRef.current.get(vid);
      if (!cur) return null;
      const prevEntry = versionsWithLive[idx + 1];
      if (!prevEntry) return cur.files.map((f) => f.name || f.fid); // oldest: everything is "new"
      const prev = bodiesRef.current.get(prevEntry.id);
      if (!prev) return null;
      const prevMap = new Map(prev.files.map((f) => [f.fid, f]));
      const changed: string[] = [];
      for (const f of cur.files) {
        const p = prevMap.get(f.fid);
        if (!p) {
          changed.push(f.name || f.fid);
          continue;
        }
        if (f.binary || p.binary) {
          if ((f.sha ?? null) !== (p.sha ?? null)) changed.push(f.name || f.fid);
        } else if ((f.text ?? '') !== (p.text ?? '')) changed.push(f.name || f.fid);
      }
      for (const p of prev.files) if (!cur.files.some((f) => f.fid === p.fid)) changed.push(p.name || p.fid);
      vRow.modified = changed;
      return changed;
    },
    [liveBody, versionsWithLive],
  );

  // ---- comparison model -----------------------------------------------------
  //   RANGE mode (targetVid is set and !== focusVid): diff between rangeStart and focusVid (older -> newer)
  //   SINGLE mode (default, no targetVid): the selected version diffed against the version right BEFORE it
  //   (versionsWithLive[idx + 1]) — "the difference since the last changes".
  //   The oldest capture has no earlier version (earlierId = null), so all its files diff from empty (new).
  const comparison = useMemo((): HistoryController['comparison'] => {
    if (!focusVid) return null;
    const isRange = Boolean(targetVid && targetVid !== focusVid);
    let earlierId: string | null = null;
    let laterId: string = focusVid;

    if (isRange && targetVid) {
      const a = versionsWithLive.find((v) => v.id === focusVid);
      const b = versionsWithLive.find((v) => v.id === targetVid);
      if (a && b) {
        if (a.created <= b.created) {
          earlierId = a.id;
          laterId = b.id;
        } else {
          earlierId = b.id;
          laterId = a.id;
        }
      } else {
        earlierId = targetVid;
        laterId = focusVid;
      }
    } else {
      // single mode: selected version vs the version captured immediately before it
      const idx = versionsWithLive.findIndex((x) => x.id === focusVid);
      earlierId = idx >= 0 ? (versionsWithLive[idx + 1]?.id ?? null) : null;
      laterId = focusVid;
    }

    const fromBody = earlierId === LIVE_ID ? liveBody : earlierId ? (bodiesRef.current.get(earlierId) ?? null) : null;
    const toBody = laterId === LIVE_ID ? liveBody : (bodiesRef.current.get(laterId) ?? null);
    const loading = (laterId !== LIVE_ID && !toBody) || (Boolean(earlierId) && earlierId !== LIVE_ID && !fromBody);

    return {
      fromVid: earlierId,
      toVid: laterId,
      fromBody,
      toBody,
      loading,
      isRange,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusVid, targetVid, versionsWithLive, bodies, liveBody]);

  /** The comparison's file list: the later endpoint's tree plus the files it
   * lost (deleted stay listed, struck through), sorted by name. */
  const fileEntries = useMemo((): FileEntry[] => {
    if (!comparison?.toBody) return [];
    const toMap = new Map(comparison.toBody.files.map((f) => [f.fid, f]));
    const fromMap = comparison.fromBody ? new Map(comparison.fromBody.files.map((f) => [f.fid, f])) : new Map();
    const out: FileEntry[] = [];
    for (const [fid, f] of toMap) {
      const p = fromMap.get(fid);
      let mark: FileMark = 'none';
      if (!p) mark = 'new';
      else if (f.name !== p.name) mark = 'edited';
      else if (f.binary || p.binary) {
        if ((f.sha ?? null) !== (p.sha ?? null)) mark = 'edited';
      } else if ((f.text ?? '') !== (p.text ?? '')) mark = 'edited';
      out.push({ fid, name: f.name, mark, binary: Boolean(f.binary), degraded: Boolean(f.degraded) });
    }
    for (const [fid, p] of fromMap) {
      if (!toMap.has(fid))
        out.push({ fid, name: p.name, mark: 'deleted', binary: Boolean(p.binary), degraded: Boolean(p.degraded) });
    }
    out.sort((x, y) => x.name.localeCompare(y.name));
    return out;
  }, [comparison]);

  // the comparison, readable from callbacks defined before it (dotsFor runs
  // during consumer render — the ref is always populated by then)
  const comparisonRef = useRef(comparison);
  comparisonRef.current = comparison;

  /** Per-file author dots (files panel): authors DIRECTLY INVOLVED in this
   * file's change across the CURRENT comparison — and nobody else. Involvement
   * is a per-author content comparison: an author's signature (their
   * authorship-range chunks concatenated) must differ between the endpoints.
   * An author byte-identical at both ends gets no dot, so unchanged files
   * render none; a new file shows its content's authors; a deleted file none
   * (a deletion is not attributable from surviving content). The content
   * signal alone flags VICTIMS of other people's edits (a normalizer stripping
   * `##` inside Bob's range changed Bob's signature without Bob doing
   * anything), so with contributor metadata the dots are content-changed ∩
   * capture-time editors — and when that intersection is empty the change
   * touched only unattributed text, so the editors themselves get the dots.
   * Returns null while endpoint texts or authorship are still arriving. */
  const dotCache = useRef(new Map<string, [string, string][] | null>());
  const dotsFor = useCallback(
    (fid: string, mark: FileMark): [string, string][] | null => {
      const cmp = comparisonRef.current;
      if (!cmp?.toBody) return null;
      const eVid = cmp.fromVid;
      const lVid = cmp.toVid;
      const key = `f|${fid}|${eVid}|${lVid}`;
      if (dotCache.current.has(key)) return dotCache.current.get(key) ?? null;
      if (mark === 'deleted') {
        dotCache.current.set(key, []);
        return [];
      }
      const lBody = lVid === LIVE_ID ? cmp.toBody : bodiesRef.current.get(lVid);
      const lt = lBody?.files.find((f) => f.fid === fid)?.text;
      const et = mark === 'new' || !cmp.fromBody ? '' : cmp.fromBody.files.find((f) => f.fid === fid)?.text;
      if (lt == null || et == null) return null; // endpoint bodies still arriving
      if (et === lt) {
        dotCache.current.set(key, []);
        return [];
      } // unchanged — no dots
      // per-author signature at one endpoint
      const sigs = (vid: string, t: string) => {
        const adata = getAuthorship(fid, vid);
        if (!adata) return null; // pending fetch, or unavailable (legacy)
        const byAuthor = new Map<string, string>();
        for (const g of adata.ranges ?? []) {
          if (!g.author) continue; // pre-attribution content adds no dot
          byAuthor.set(g.author, (byAuthor.get(g.author) ?? '') + t.slice(g.start, g.start + g.len));
        }
        return { byAuthor, legend: adata.authors ?? {} };
      };
      const lSigs = sigs(lVid, lt);
      if (lSigs === null) return null;
      const aSigs =
        eVid && eVid !== lVid && mark !== 'new'
          ? sigs(eVid, et)
          : { byAuthor: new Map<string, string>(), legend: {} as Record<string, string> };
      if (aSigs === null) return null;
      const legend = { ...aSigs.legend, ...lSigs.legend };
      const out: [string, string][] = [];
      const seen = new Set<string>();
      for (const [a] of [...lSigs.byAuthor, ...aSigs.byAuthor]) {
        if (seen.has(a)) continue;
        seen.add(a);
        if ((aSigs.byAuthor.get(a) ?? '') === (lSigs.byAuthor.get(a) ?? '')) continue; // untouched content
        out.push([a, legend[a] ?? 'Unknown']);
      }
      const editors = new Map<string, string>();
      const ids = versionsWithLive.map((v) => v.id);
      // the LIVE endpoint may not be a row (live == newest capture): it always
      // means index 0 — the newest capture IS that state
      const li = lVid === LIVE_ID ? 0 : ids.indexOf(lVid);
      const ei = eVid ? (eVid === LIVE_ID ? 0 : ids.indexOf(eVid)) : -1;
      if (li >= 0 && ei >= 0) {
        for (const v of versionsWithLive.slice(Math.min(li, ei), Math.max(li, ei) + 1)) {
          for (const c of v.contributors ?? []) {
            if (c.author && !editors.has(c.author)) editors.set(c.author, c.name || 'Unknown');
          }
        }
      }
      let involved = out;
      if (editors.size) {
        const both = out.filter(([a]) => editors.has(a));
        involved = both.length ? both : [...editors.entries()];
      }
      dotCache.current.set(key, involved);
      return involved;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [getAuthorship, versionsWithLive],
  );

  // auto-target the first changed file of the comparison; keep a still-valid
  // selection otherwise
  useEffect(() => {
    if (!comparison) return;
    setSelectedFid((cur) => {
      if (cur && fileEntries.some((f) => f.fid === cur)) return cur;
      const first = fileEntries.find((f) => f.mark !== 'none') ?? fileEntries[0];
      return first?.fid ?? null;
    });
  }, [comparison, fileEntries]);

  // ---- Escape swallow -------------------------------------------------------
  const overlayOpen = Boolean(focusVid);
  useEffect(() => {
    if (!active || !overlayOpen) return;
    const swallow = (e: KeyboardEvent) => {
      // Escape does nothing while history is open — except when a native
      // <dialog> (the restore confirm) is up, which owns its own Escape.
      if (e.key !== 'Escape') return;
      const dlg = document.querySelector('dialog[open]');
      if (dlg) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', swallow, true);
    return () => window.removeEventListener('keydown', swallow, true);
  }, [active, overlayOpen]);

  return {
    active,
    apiPid: projectId,
    versions: versionsWithLive,
    loading,
    loadedOnce: loadedOnce.current,
    focusVid,
    targetVid,
    selectedFid,
    canWrite,
    selectVersion,
    compareFrom,
    setSelectedFid,
    saveLabel,
    restore,
    fileEntries,
    changedFor,
    comparison,
    getAuthorship,
    authorshipRev: authRev,
    dotsFor,
    liveTextFor,
    liveTextRev,
    toast: showToast,
    apiError,
  };
}

// ---- per-type icons ---------------------------------------------------------

const FileIconFor: React.FC<{ name: string; binary?: boolean; className?: string }> = ({ name, binary, className }) => {
  const size = 13;
  if (binary || isImagePath(name)) return <ImageIcon size={size} className={className} />;
  if (/\.(typ|md|txt|yaml|yml|json|bib|csv)$/i.test(name)) return <FileText size={size} className={className} />;
  if (/\.(ttf|otf|woff2?)$/i.test(name)) return <FileType2 size={size} className={className} />;
  if (/\.pdf$/i.test(name)) return <FileText size={size} className={className} />;
  return <FileQuestion size={size} className={className} />;
};

// ---- versions panel ---------------------------------------------------------

const ChangedRow: React.FC<{ controller: HistoryController; v: VersionRow }> = ({ controller, v }) => {
  const changed = v.modified ?? controller.changedFor(v.id);
  let text: string;
  if (changed === null) text = '…';
  else if (changed.length === 0) text = 'No file changes vs previous';
  else if (changed.length === 1) text = changed[0];
  else text = `${changed[0]} +${changed.length - 1} more`;
  return (
    <div
      className={`history-card-changes${changed === null ? ' is-pending' : ''}`}
      title={changed?.length ? changed.join(', ') : undefined}
    >
      {changed !== null && changed.length > 0 && (
        <FileIconFor name={changed[0]} className="history-card-changes-icon" />
      )}
      <span>{text}</span>
    </div>
  );
};

interface SelContext {
  focus: VersionRow | null;
  target: VersionRow | null;
  range: { lo: number; hi: number } | null;
}

const RestoreDialog: React.FC<{
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ open, onCancel, onConfirm }) => (
  <Modal
    open={open}
    onClose={onCancel}
    title="Restore project?"
    footer={
      <>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="critical" onClick={onConfirm}>
          Restore
        </Button>
      </>
    }
  >
    <p>
      The whole project goes back to this version — every file. The current state is saved first as a
      &quot;pre-restore&quot; version, so this is undoable.
    </p>
  </Modal>
);

const VersionCard: React.FC<{
  controller: HistoryController;
  v: VersionRow;
  selCtx: SelContext;
  onRestore: (vid: string) => void;
}> = ({ controller, v, selCtx, onRestore }) => {
  const isFocus = controller.focusVid === v.id;
  const isTarget = controller.targetVid === v.id && !isFocus;
  const inRange = selCtx.range !== null && v.created >= selCtx.range.lo && v.created <= selCtx.range.hi;
  const dirNewer = !selCtx.focus || v.created > selCtx.focus.created || v.id === LIVE_ID;
  const accent = accentFor(userKeyOf(v));
  return (
    <div
      className={`history-card${isFocus ? ' is-start' : ''}${isTarget ? ' is-target' : ''}${inRange ? ' is-in-range' : ''}`}
      onClick={() => controller.selectVersion(v.id)}
    >
      <div className="history-card-header">
        <span className="history-card-dot" style={{ background: accent }} />
        <span className="history-card-author" title={v.author ?? undefined}>
          {v.author ?? 'You'}
        </span>
        <span className="history-card-time" title={new Date(v.created).toLocaleString()}>
          {fmtTime(v.created)}
        </span>
        {v.auto ? (
          <span className="typst-badge typst-badge-default">auto</span>
        ) : (
          <span className="typst-badge typst-badge-ok">{v.label}</span>
        )}
        <div className="history-card-actions">
          {controller.canWrite && v.id !== LIVE_ID && (
            <button
              className="typst-ctl typst-ctl-icon typst-ctl-boxed"
              title="Restore project to this version"
              aria-label="Restore project"
              onClick={(e) => {
                e.stopPropagation();
                onRestore(v.id);
              }}
            >
              <RotateCcw size={12} />
            </button>
          )}
          <button
            className="typst-ctl typst-ctl-icon typst-ctl-boxed"
            title={
              dirNewer
                ? `Compare from the focused version up to this one`
                : `Compare from this version up to the focused one`
            }
            aria-label="Compare"
            onClick={(e) => {
              e.stopPropagation();
              controller.compareFrom(v.id);
            }}
          >
            {dirNewer ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
      </div>
      <ChangedRow controller={controller} v={v} />
      <ContributorChips v={v} />
    </div>
  );
};

/** The card-end contributor color key (Overleaf-style): one row per DISTINCT
 * author of this capture — a hue square + the name, the SAME hue the diff
 * tint uses for that author's added text. Per-author stats stay on the row
 * tooltip. Captures made before the attribution feature ship contributors
 * null — they fall back to the version's single author. */
const ContributorChips: React.FC<{ v: VersionRow }> = ({ v }) => {
  const list =
    Array.isArray(v.contributors) && v.contributors.length
      ? v.contributors.map((c) => ({
          key: c.author,
          name: c.name || 'Unknown',
          stats: `${c.edits} edit${c.edits === 1 ? '' : 's'}, ${c.net >= 0 ? '+' : ''}${c.net} chars`,
        }))
      : [{ key: v.authorUid ?? v.authorId ?? v.author ?? '', name: v.author ?? 'You', stats: '' }];
  const seen = new Set<string>();
  const rows = list.filter((e) => {
    const k = e.key || e.name;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return (
    <div className="history-author-list">
      {rows.map((e) => (
        <span key={`${e.key}|${e.name}`} className="history-author-row" title={e.stats || undefined}>
          <i
            className="history-author-swatch"
            aria-hidden="true"
            style={{ background: `var(--author-c${authorHue(e.key)})` }}
          />
          {e.name}
        </span>
      ))}
    </div>
  );
};

export const HistoryVersionsPanel: React.FC<{ controller: HistoryController }> = ({ controller }) => {
  const [label, setLabel] = useState('');
  const [restoreVid, setRestoreVid] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);

  // opening auto-selects the newest version (in load()); make sure the
  // selection is visible once the cards render — the panel's own scroller
  // only, never the page
  useEffect(() => {
    if (scrolled.current || !controller.versions.length) return;
    scrolled.current = true;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [controller.versions.length]);
  useEffect(() => {
    if (!controller.active) scrolled.current = false;
  }, [controller.active]);

  const selectionCtx = useMemo((): SelContext => {
    const f = controller.focusVid ? (controller.versions.find((x) => x.id === controller.focusVid) ?? null) : null;
    const t = controller.targetVid ? (controller.versions.find((x) => x.id === controller.targetVid) ?? null) : null;
    const hasRange = f && t && f.id !== t.id;
    return {
      focus: f,
      target: t,
      range: hasRange ? { lo: Math.min(f.created, t.created), hi: Math.max(f.created, t.created) } : null,
    };
  }, [controller.focusVid, controller.targetVid, controller.versions]);

  return (
    <SidePanel
      ariaLabel="Version history"
      title="Version history"
      icon={<HistoryIcon size={15} />}
      width={300}
      side="right"
      footer={
        controller.canWrite ? (
          <div className="history-save-bar">
            <input
              className="history-save-input"
              placeholder="Name this version…"
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void controller.saveLabel(label);
                  setLabel('');
                }
              }}
            />
            <button
              className="history-save-btn typst-ctl typst-ctl-boxed"
              title="Save this state as a named version"
              onClick={() => {
                void controller.saveLabel(label);
                setLabel('');
              }}
              disabled={!label.trim()}
            >
              <BookmarkPlus size={14} />
            </button>
          </div>
        ) : undefined
      }
    >
      {controller.apiError && <div className="history-error-state">{controller.apiError}</div>}
      <div className="history-card-list" ref={listRef}>
        {controller.loading && <div className="history-empty-state">Loading versions…</div>}
        {!controller.loading && controller.loadedOnce && controller.versions.length === 0 && (
          <div className="history-empty-state">
            No versions yet.
            <br />
            Edits become versions automatically.
          </div>
        )}
        {controller.versions.map((v) => (
          <VersionCard
            key={v.id}
            controller={controller}
            v={v}
            selCtx={selectionCtx}
            onRestore={(vid) => setRestoreVid(vid)}
          />
        ))}
      </div>
      <RestoreDialog
        open={restoreVid !== null}
        onCancel={() => setRestoreVid(null)}
        onConfirm={() => {
          if (restoreVid) void controller.restore(null, restoreVid);
          setRestoreVid(null);
        }}
      />
    </SidePanel>
  );
};

// ---- files panel -------------------------------------------------------------

/** Per-file author dots: one dot per DISTINCT author DIRECTLY INVOLVED in
 * this file's change across the current comparison, in that author's hue —
 * the same palette as the card chips and the diff tint. The controller
 * derives them from the endpoint authorship (content-changed ∩ capture-time
 * editors); null (endpoints still arriving) renders nothing. */
const FileDots: React.FC<{ controller: HistoryController; fid: string; mark: FileMark; binary: boolean }> = ({
  controller,
  fid,
  mark,
  binary,
}) => {
  const dots = mark !== 'deleted' && !binary ? controller.dotsFor(fid, mark) : null;
  if (!dots?.length) return null;
  return (
    <span className="history-file-author-dots" role="status" aria-label="Authors who changed this file">
      {dots.map(([a, name]) => (
        <span
          key={a}
          className="history-file-author-dot"
          aria-label={name}
          title={name}
          style={{ background: `var(--author-c${authorHue(a)})` }}
        />
      ))}
    </span>
  );
};

export const HistoryFilesPanel: React.FC<{ controller: HistoryController }> = ({ controller }) => {
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const tree = useMemo(() => buildFileTree(controller.fileEntries, (file) => file.name), [controller.fileEntries]);
  const selectedPath = controller.fileEntries.find((file) => file.fid === controller.selectedFid)?.name;

  useEffect(() => {
    if (!selectedPath) return;
    const parts = selectedPath.split('/').filter(Boolean);
    parts.pop();
    setCollapsedFolders((current) => {
      const next = new Set(current);
      let path = '';
      for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        next.delete(path);
      }
      return next.size === current.size ? current : next;
    });
  }, [controller.selectedFid, selectedPath]);

  const renderNodes = (nodes: TreeNode<FileEntry>[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      if (node.isFolder) {
        const collapsed = collapsedFolders.has(node.fullPath);
        return (
          <React.Fragment key={`folder:${node.fullPath}`}>
            <button
              type="button"
              className="filetree-item"
              style={{ paddingLeft: 8 + depth * 16 }}
              aria-expanded={!collapsed}
              title={node.fullPath}
              onClick={() => setCollapsedFolders((current) => {
                const next = new Set(current);
                if (next.has(node.fullPath)) next.delete(node.fullPath);
                else next.add(node.fullPath);
                return next;
              })}
            >
              <span className="filetree-twistie" aria-hidden="true">
                {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </span>
              <span className="file-icon" style={{ color: 'var(--action-brand, #2383e2)' }} aria-hidden="true">
                {collapsed ? <Folder size={15} /> : <FolderOpen size={15} />}
              </span>
              <span className="file-name" style={{ fontWeight: 600 }}>{node.name}</span>
            </button>
            {!collapsed && renderNodes(node.children, depth + 1)}
          </React.Fragment>
        );
      }
      const f = node.file!;
      return (
        <button
          type="button"
          key={`file:${f.fid}`}
          className={`filetree-item${controller.selectedFid === f.fid ? ' is-selected' : ''}${f.mark === 'deleted' ? ' is-gone' : ''}`}
          style={{ paddingLeft: 8 + depth * 16 }}
          onClick={() => controller.setSelectedFid(f.fid)}
          title={f.mark === 'deleted' ? `${f.name} — Deleted in this comparison` : f.name}
        >
          <span className="filetree-twistie is-empty" aria-hidden="true" />
          <span className="file-icon"><FileIconFor name={f.name} binary={f.binary} /></span>
          <span className="file-name">{node.name}</span>
          {f.degraded && <AlertTriangle size={12} style={{ color: 'var(--text-warning)', flex: 'none' }} />}
          <FileDots controller={controller} fid={f.fid} mark={f.mark} binary={f.binary} />
          {f.mark === 'deleted' && <span className="typst-badge typst-badge-danger">deleted</span>}
          {f.mark === 'new' && <span className="typst-badge typst-badge-ok">new</span>}
          {f.mark === 'edited' && <span className="typst-badge typst-badge-default">edited</span>}
          {f.binary && <span className="typst-badge typst-badge-default">binary</span>}
        </button>
      );
    });

  return (
    <SidePanel ariaLabel="Files in this comparison" title="Files" icon={<HistoryIcon size={15} />}>
      <div className="filetree-list">
        {controller.fileEntries.length === 0 && <div className="history-empty-state">Select a version to compare.</div>}
        {renderNodes(tree, 0)}
      </div>
    </SidePanel>
  );
};

// ---- diff overlay --------------------------------------------------------------

const BinaryFigure: React.FC<{ title: string; src: string | null; identical: boolean; alone: boolean }> = ({
  title,
  src,
  identical,
  alone,
}) => (
  <figure className="history-binary-figure">
    <figcaption>{title}</figcaption>
    {src ? (
      <img className="history-binary-img" src={src} alt={title} />
    ) : (
      <div className="history-binary-none">no preview available</div>
    )}
    {alone && <div className="history-binary-verdict">{identical ? 'Binary file — unchanged' : ''}</div>}
  </figure>
);

const BinaryCompare: React.FC<{ controller: HistoryController; fid: string; name: string }> = ({
  controller,
  fid,
  name,
}) => {
  const cmp = controller.comparison;
  const from = cmp?.fromBody?.files.find((f) => f.fid === fid);
  const to = cmp?.toBody?.files.find((f) => f.fid === fid);
  if (!cmp || (!from && !to))
    return <div className="history-notice-line">Binary file not part of this comparison.</div>;
  const urlFor = (vid: string | null) => {
    if (vid && vid !== LIVE_ID)
      return `/api/projects/${encodeURIComponent(controller.apiPid!)}/history/blob/${vid}/${fid}`;
    return `/v1/files/${controller.apiPid}/${fid}`;
  };
  const identical = (from?.sha ?? null) !== null && from?.sha === to?.sha;
  const img = isImagePath(name);
  if (!img) {
    const verdict = identical ? 'Binary file — unchanged' : 'Binary file — changed';
    return (
      <div className="history-binary-notice">
        <FileIcon size={16} />
        <span>{verdict}</span>
      </div>
    );
  }
  if (identical) {
    const src = from?.sha ? urlFor(cmp.fromVid) : cmp.toVid === LIVE_ID ? urlFor(LIVE_ID) : null;
    return <BinaryFigure title={`${name} — identical`} src={src} identical alone />;
  }
  return (
    <div className="history-binary-previews">
      <BinaryFigure
        title={`${name} — before`}
        src={from?.sha ? urlFor(cmp.fromVid) : cmp.fromVid === LIVE_ID ? urlFor(LIVE_ID) : null}
        identical={false}
        alone={false}
      />
      <BinaryFigure
        title={`${name} — after`}
        src={to?.sha ? urlFor(cmp.toVid) : cmp.toVid === LIVE_ID ? urlFor(LIVE_ID) : null}
        identical={false}
        alone={false}
      />
    </div>
  );
};

export const HistoryDiffOverlay: React.FC<{ controller: HistoryController }> = ({ controller }) => {
  const cmp = controller.comparison;
  const file = controller.fileEntries.find((f) => f.fid === controller.selectedFid) ?? null;

  // typing isolation: keys typed while the overlay holds focus never reach
  // the editor beneath; input events aimed at it are prevented outright
  const swallowKeys = (e: React.KeyboardEvent) => e.stopPropagation();
  const swallowInput = (e: React.FormEvent<HTMLDivElement>) => e.preventDefault();

  const view = useMemo((): { rows: DiffRow[]; note: string | null; loading: boolean; bText: string | null } => {
    if (!cmp || !file) return { rows: [], note: null, loading: false, bText: null };
    if (file.binary) return { rows: [], note: null, loading: false, bText: null };
    if (cmp.loading || !cmp.toBody) return { rows: [], note: null, loading: true, bText: null };

    const fromFile = cmp.fromBody?.files.find((f) => f.fid === file.fid) ?? null;
    const toFile = cmp.toBody.files.find((f) => f.fid === file.fid) ?? null;

    if (!fromFile && !toFile)
      return { rows: [], note: 'This file is not part of either version.', loading: false, bText: null };
    if (!fromFile) {
      const t = toFile?.text ?? '';
      return {
        rows: diffRows('', t) ?? plainRows(t),
        note: null,
        loading: false,
        bText: t,
      };
    }
    if (!toFile) {
      const t = fromFile.text ?? '';
      return {
        rows: diffRows(t, '') ?? [],
        note: null,
        loading: false,
        bText: '',
      };
    }
    if (fromFile.text === toFile.text) {
      return {
        rows: diffRows(fromFile.text ?? '', toFile.text ?? '') ?? plainRows(fromFile.text ?? ''),
        note: null,
        loading: false,
        bText: toFile.text ?? '',
      };
    }
    return {
      rows: diffRows(fromFile.text ?? '', toFile.text ?? '') ?? plainRows(fromFile.text ?? ''),
      note: null,
      loading: false,
      bText: toFile.text ?? '',
    };
  }, [cmp, file]);

  // who-edited-what: color ADDED text by its author — full inserted lines get
  // a row hue, the added segments inside merged pair rows a per-segment hue
  // (annotateAuthors). The authorship fetch targets the comparison's LATER
  // endpoint — the text the added rows belong to ('live' in single mode).
  // Deletions stay neutral unless the window has exactly ONE capture-time
  // editor (delAu below) — a hunk cannot be pinned to a person otherwise.
  const adata = useMemo(
    () => (cmp && file && !file.binary ? controller.getAuthorship(file.fid, cmp.toVid) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cmp?.fromVid, cmp?.toVid, file?.fid, file?.binary, controller.authorshipRev],
  );
  const annotatedRows = useMemo(() => {
    const rows = view.rows;
    if (!rows.length || !adata || !view.bText) return rows;
    const ranges = Array.isArray(adata.ranges) ? adata.ranges : [];
    const lineStarts = [0];
    let nl = view.bText.indexOf('\n');
    while (nl >= 0) {
      lineStarts.push(nl + 1);
      nl = view.bText.indexOf('\n', nl + 1);
    }
    const authorAt = (off: number) => {
      for (const g of ranges) if (off >= g.start && off < g.start + g.len) return g.author;
      return null;
    };
    for (const r of rows) {
      if (r.k === 'ins') {
        const off = lineStarts[(r.bNo ?? 1) - 1];
        if (off !== undefined) {
          r.au = authorHue(authorAt(off));
          r.off = off; // the hover box resolves this offset back to a name
        }
      } else if (r.k === 'pair' && r.segs) {
        let pos = 0;
        for (const g of r.segs) {
          if (g.t === 'del') continue; // old-side text: no offset in the new file
          const lineOff = lineStarts[(r.bNo ?? 1) - 1];
          if (g.t === 'ins' && lineOff !== undefined) {
            g.au = authorHue(authorAt(lineOff + pos));
            g.off = lineOff + pos; // segment-precise, for the hover box
          }
          pos += g.s.length;
        }
      }
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, adata]);

  // who DELETED text in this comparison — the capture-time editors of the
  // window: in single mode exactly the selected capture's editors; in a range
  // compare the union across all its captures (the removal happened in one of
  // them). Captures without contributor metadata contribute nothing — an
  // empty list leaves the struck-text hover box hidden instead of inventing
  // a deleter.
  const viewDelBy = useMemo((): Contributor[] => {
    if (!cmp) return [];
    const ids = controller.versions.map((v) => v.id);
    // the LIVE endpoint may not be a row (live == newest capture): it always
    // means index 0 — the newest capture IS that state
    const li = cmp.toVid === LIVE_ID ? 0 : ids.indexOf(cmp.toVid);
    const ei = cmp.fromVid ? (cmp.fromVid === LIVE_ID ? 0 : ids.indexOf(cmp.fromVid)) : -1;
    if (li < 0 || ei < 0) return [];
    const seen = new Set<string>();
    const out: Contributor[] = [];
    for (const v of controller.versions.slice(Math.min(li, ei), Math.max(li, ei) + 1)) {
      for (const c of v.contributors ?? []) {
        if (!c.author || seen.has(c.author)) continue;
        seen.add(c.author);
        out.push(c);
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmp, controller.versions]);
  // deletions carry the ACTOR's hue when the window has exactly ONE
  // capture-time editor — the same recipe as added text, so one actor's
  // removals and additions read as one color. Multi-editor (or metadata-less)
  // windows keep the neutral red.
  const delAu = viewDelBy.length === 1 ? authorHue(viewDelBy[0].author) : null;

  const focusRow = controller.versions.find((v) => v.id === controller.focusVid);
  const single = cmp?.fromVid === cmp?.toVid;

  // hover author box: added rows/segments carry data-off (an absolute offset
  // into the compared LATER text) and resolve to their author via the view's
  // authorship data. Struck rows/segments carry data-del and name the
  // comparison window's capture-time editors — the ACTORS of the removal.
  // Attributing a deletion to the author of the removed text would read as
  // "deleted by <the victim>" (a normalizer stripping text typed by someone
  // else is the demo case), so the removed text's own authorship is
  // deliberately NOT shown. Without contributor metadata the list stays
  // empty and the box hides — history does not invent deleters. Anything
  // else hides it.
  const [authTip, setAuthTip] = useState<{ left: number; top: number; who: { name: string; hue: number }[] } | null>(
    null,
  );
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const hideAuth = useCallback(() => setAuthTip(null), []);
  const onAuthOver = useCallback(
    (e: React.MouseEvent) => {
      const body = bodyRef.current;
      if (!body) return;
      const t = (e.target as HTMLElement).closest?.('[data-off],[data-del]') as HTMLElement | null;
      const delSide = !!t && t.dataset.del !== undefined;
      if (!t || (delSide ? viewDelBy.length === 0 : !adata)) {
        hideAuth();
        return;
      }
      let who: { name: string; hue: number }[];
      if (delSide) {
        who = viewDelBy.map((d) => ({ name: d.name, hue: authorHue(d.author) }));
      } else {
        const off = Number(t.dataset.off);
        const hit = (adata?.ranges ?? []).find((g) => off >= g.start && off < g.start + g.len && g.author);
        if (!hit?.author) {
          hideAuth();
          return;
        }
        who = [{ name: adata?.authors?.[hit.author] ?? 'Unknown', hue: authorHue(hit.author) }];
      }
      const cr = body.getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      const maxLeft = Math.max(8, body.scrollWidth - 200);
      const left = Math.max(8, Math.min(maxLeft, e.clientX - cr.left + body.scrollLeft));
      const belowTop = tr.bottom - cr.top + body.scrollTop + 4;
      const fitsBelow = tr.bottom - cr.top + 40 <= cr.height;
      const top = fitsBelow
        ? Math.max(8, belowTop)
        : Math.max(8, tr.top - cr.top + body.scrollTop - 34);
      setAuthTip({
        left,
        top,
        who,
      });
    },
    [adata, viewDelBy, hideAuth],
  );

  return (
    <div
      className="history-overlay typst-code-surface"
      tabIndex={-1}
      onKeyDown={swallowKeys}
      onBeforeInput={swallowInput}
      data-testid="history-overlay"
    >
      <div className="history-overlay-header">
        <span className="history-overlay-title">{file ? file.name : 'No file selected'}</span>
        <span className="history-overlay-subtitle">
          {cmp
            ? single
              ? `${focusRow?.label ?? 'Version'} vs current state`
              : `${fmtTime(controller.versions.find((v) => v.id === cmp.fromVid)?.created ?? 0)} → ${cmp.toVid === LIVE_ID ? 'current state' : fmtTime(controller.versions.find((v) => v.id === cmp.toVid)?.created ?? 0)}`
            : ''}
        </span>
      </div>

      <div
        className="history-overlay-body"
        ref={bodyRef}
        onMouseOver={onAuthOver}
        onMouseLeave={hideAuth}
        onScroll={hideAuth}
      >
        {!cmp && <div className="history-notice-line">Select a version to view it.</div>}
        {cmp && file?.binary && <BinaryCompare controller={controller} fid={file.fid} name={file.name} />}
        {cmp && file && !file.binary && view.loading && (
          <div className="history-notice-line">Comparing with the current state…</div>
        )}
        {cmp && file && !file.binary && !view.loading && view.rows.length > 0 && (
          <HistoryCodeView rows={annotatedRows} delAu={delAu} />
        )}
        {cmp && file && !file.binary && !view.loading && view.rows.length === 0 && (
          <div className="history-notice-line">Nothing to show.</div>
        )}
        {view.note && <div className="history-notice-line">{view.note}</div>}
        {authTip && (
          <div className="history-author-tooltip" style={{ left: authTip.left, top: authTip.top }}>
            {authTip.who.map((w, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a tooltip's author names: rendered in place, nothing in them keeps state.
              <React.Fragment key={i}>
                {i > 0 && ' · '}
                <i
                  className="history-author-swatch"
                  aria-hidden="true"
                  style={{ background: `var(--author-c${w.hue})` }}
                />
                {w.name}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
