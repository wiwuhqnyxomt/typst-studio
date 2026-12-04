import { ManifestForm, ManifestToolbar } from './ManifestPanel';
import { Check, TriangleAlert } from 'lucide-react';
import type React from 'react';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import * as Y from 'yjs';
import type { EditorView as CodeMirrorView } from '@codemirror/view';
import { openSearchPanel } from '@codemirror/search';
import type { ProjectFile } from '@typst/shared';
import { graphqlRequest } from '../lib/graphql.js';
import { AppShell } from '../components/AppShell.js';
import { Button } from '../components/Button.js';
import '../components/ErrorBoundary.css';
import { EditorTopbar } from './EditorTopbar.js';
import { SidebarRail, type ActivePanelKind } from './SidebarRail.js';
import { HistoryVersionsPanel, HistoryFilesPanel, HistoryDiffOverlay, useHistoryData } from './HistoryPanel.js';
import { FileTree } from './FileTree.js';
import { collectInputFiles } from './uploadEntries.js';
import { SearchPanel } from './SearchPanel.js';
import { OutlinePanel } from './OutlinePanel.js';
import { ProjectSettingsPanel } from './ProjectSettingsPanel.js';
import { CodeEditor, jumpToSourcePosition, type RemoteCursorView } from './CodeEditor.js';
import {
  PreviewPane,
  type PreviewClickOptions,
  type PreviewClickPayload,
  type PreviewPosition,
  type SourceJump,
} from './PreviewPane.js';
import { Presentation } from './Presentation.js';
import { clampColumnWidth, loadColumnWidth, saveColumnWidth } from '../components/ColumnResize.js';
import {
  TypstWasmCompiler,
  bootSharedCompiler,
  restartSharedCompiler,
  type CoreEdit,
  type OutlineEntry,
} from './TypstWasmCompiler.js';
import { PROJECT_FILES_QUERY, takeProjectPrefetch, takeYjsPrefetch } from './projectPrefetch.js';
import { SpellChecker } from './SpellChecker.js';

/** Minimal single-range replacement between two strings (common
 * prefix/suffix shrink) — the exact shape the core's `edit` op consumes. */
function diffEdits(prev: string, next: string): CoreEdit[] {
  if (prev === next) return [];
  let start = 0;
  const maxPrefix = Math.min(prev.length, next.length);
  while (start < maxPrefix && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  return [{ range: { start, end: endPrev }, replacement: next.slice(start, endNext) }];
}
import { EditingSocket, RefreshDomain } from './realtime.js';
import { type PeerPresence, groupPeers, peerColor } from './presence.js';
import {
  ImprovePanel,
  type DiagnosticItem,
  type MisspellingItem,
  type CompilerDiagnosticItem,
  type ImproveCommentItem,
} from './ImprovePanel.js';
import { decodeAnchor, encodeAnchor, type CommentView } from './commentAnchors.js';
import { createZip, downloadBytes } from './zip.js';

// Modals
import { VcsPushModal } from './modals/VcsPushModal.js';
import { ConnectVcsModal } from './modals/ConnectVcsModal.js';
import { ShareModal, type ProjectMembers, type ShareLinks, type SharedPackageView } from './modals/ShareModal.js';
import { AboutModal } from './modals/AboutModal.js';
import { TipsModal } from './modals/TipsModal.js';
import { ExportModal } from './modals/ExportModal.js';
import { DictionaryModal } from './modals/DictionaryModal.js';
import { InsertBibliographyModal } from './modals/InsertBibliographyModal.js';

import './EditorView.css';

export interface EditorViewProps {
  projectId: string;
  onBack: () => void;
  currentUser?: { id?: string; name: string; avatar_url?: string };
  popupOnly?: boolean;
}

interface ToastInfo {
  id: number;
  message: string;
  isError?: boolean;
}

/** File extensions the server treats as collaborative text documents. */
const TEXTY = /\.(typ|txt|json|toml|yaml|yml|csv|bib|md|html|js|py|rs)$/i;

/** GraphQL helper: one POST per operation, throws on transport failure. */
async function gql<T = any>(operationName: string, query: string, variables: Record<string, any>): Promise<T> {
  const json = await graphqlRequest<T>(operationName, query, variables);
  if (json?.errors?.length) {
    const first = json.errors[0];
    throw new Error(typeof first?.message === 'string' && first.message ? first.message : 'Request failed.');
  }
  return (json?.data ?? {}) as T;
}

export const EditorView: React.FC<EditorViewProps> = ({ projectId, onBack, currentUser, popupOnly }) => {
  const isPopup = popupOnly || new URLSearchParams(window.location.search).get('popup') === 'true';
  // The preview in a popup window. The main window's pane hides while the popup is open and comes
  // back when the popup hands the preview over or is closed; the popup lives as long as this editor
  // does — leaving the editor closes it. The two windows talk over a channel named for the project.
  const previewChannelName = `typst-preview:${projectId}`;
  const [previewInPopup, setPreviewInPopup] = useState(false);
  const previewPopupRef = useRef<Window | null>(null);
  const previewChannelRef = useRef<BroadcastChannel | null>(null);
  const [projectTitle, setProjectTitle] = useState('Loading project...');
  // the share links, for whoever may manage the project (null until loaded, and for everybody else)
  const [shareLinks, setShareLinks] = useState<ShareLinks | null>(null);
  // the owner's private packages as this project shares them with collaborators (its manager's view)
  const [sharedPackages, setSharedPackages] = useState<SharedPackageView[] | null>(null);
  // whom the project lets in — its owner, members, pending invitations — for whoever may manage it
  const [projectMembers, setProjectMembers] = useState<ProjectMembers | null>(null);
  const [compilerVersion, setCompilerVersion] = useState(TypstWasmCompiler.DEFAULT_COMPILER_VERSION);

  // Live editor settings (synced with ProjectSettingsPanel and CodeEditor)
  const [editorFontSize, setEditorFontSize] = useState<number>(() => {
    return parseInt(localStorage.getItem('typst:editor-font-size') || '14', 10);
  });
  const [editorLineNumbers, setEditorLineNumbers] = useState<string>(() => {
    return localStorage.getItem('typst:line-numbers') || 'normal';
  });
  const [editorFontFamily, setEditorFontFamily] = useState<string>(() => {
    return localStorage.getItem('typst:editor-font-family') || '"Cascadia Mono", monospace';
  });
  const [editorVimMode, setEditorVimMode] = useState<boolean>(() => {
    return localStorage.getItem('typst:vim-mode') === 'true';
  });
  const [editorWritingDirection, setEditorWritingDirection] = useState<'ltr' | 'rtl'>(() => {
    return (localStorage.getItem('typst:writing-direction') as 'ltr' | 'rtl') || 'ltr';
  });
  const [personalDictionary, setPersonalDictionary] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('typst-personal-dictionary') || '[]');
    } catch {
      return [];
    }
  });
  const [showDictionaryModal, setShowDictionaryModal] = useState(false);
  const [showSearchLineNumbers, setShowSearchLineNumbers] = useState(() => {
    return localStorage.getItem('typst:show-search-line-numbers') !== 'false';
  });
  const [disableSaveShortcut, setDisableSaveShortcut] = useState(() => {
    return localStorage.getItem('typst:disable-browser-save') !== 'false';
  });
  const [htmlExportEnabled, setHtmlExportEnabled] = useState(() => {
    return localStorage.getItem('typst:feature-html') === 'true';
  });
  const [accessibilityExtras, setAccessibilityExtras] = useState(() => {
    return localStorage.getItem('typst:accessibility-extras') === 'true';
  });
  const [vcsInfo, setVcsInfo] = useState<{
    connected: boolean;
    provider?: string;
    url?: string;
    branch?: string;
    aheadCommits?: number;
    behindCommits?: number;
  }>({ connected: false });

  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [selectedFolder, setSelectedFolder] = useState('');
  const [folderSelected, setFolderSelected] = useState(false);
  useEffect(() => {
    setSelectedFolder('');
    setFolderSelected(false);
  }, [projectId]);
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(`typst:folders:${projectId}`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Automatically keep folders updated with any directories discovered from files
  useEffect(() => {
    const discovered = new Set<string>(folders);
    for (const f of files) {
      const parts = (f.path || f.name).split('/').filter(Boolean);
      let accum = '';
      for (let i = 0; i < parts.length - 1; i++) {
        accum = accum ? `${accum}/${parts[i]}` : parts[i];
        discovered.add(accum);
      }
    }
    const nextArr = Array.from(discovered);
    if (nextArr.length !== folders.length || nextArr.some((x, i) => x !== folders[i])) {
      setFolders(nextArr);
      try {
        localStorage.setItem(`typst:folders:${projectId}`, JSON.stringify(nextArr));
      } catch {}
    }
  }, [files, projectId]);

  const handleCreateFolder = (folderPath: string) => {
    setFolders((prev) => {
      const next = Array.from(new Set([...prev, folderPath]));
      try {
        localStorage.setItem(`typst:folders:${projectId}`, JSON.stringify(next));
      } catch {}
      return next;
    });
    setSelectedFolder(folderPath);
    setFolderSelected(true);
    showToast(`Created folder "${folderPath}".`);
  };
  const [activeFile, setActiveFile] = useState<ProjectFile | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [activePanel, setActivePanel] = useState<ActivePanelKind>('files');
  const historyActive = activePanel === 'history';

  // Previewed file selection (default main.typ or first .typ)
  const [previewedFileId, setPreviewedFileId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(`typst:previewed-file:${projectId}`) || null;
    } catch {
      return null;
    }
  });

  const previewedFile = useMemo(() => {
    if (previewedFileId) {
      const found = files.find((f) => f.id === previewedFileId);
      if (found) return found;
    }
    return files.find((f) => f.name === 'main.typ') || files.find((f) => f.name.endsWith('.typ')) || files[0] || null;
  }, [files, previewedFileId]);

  const handleSetPreviewedFile = (file: ProjectFile) => {
    setPreviewedFileId(file.id);
    try {
      localStorage.setItem(`typst:previewed-file:${projectId}`, file.id);
    } catch {}
    showToast(`Set "${file.name}" as preview file.`);
  };

  const handleUpdateFileContent = (fileId: string, newContent: string) => {
    const target = files.find((f) => f.id === fileId);
    if (!target) return;
    target.content = newContent;
    if (activeFile?.id === fileId) {
      setFileContent(newContent);
    }
    void applyTextToDoc(target, newContent);
  };

  // Preview & compile state
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  /** Preview pipeline (the bundled app's Preview mode: paged is the default). */
  const [previewMode, setPreviewMode] = useState<'paged' | 'html'>('paged');
  /** Paged pages from the last compile (`pages` notification): geometry,
   * plus each page's raster fingerprint from the core. */
  const [pageMetas, setPageMetas] = useState<Array<{ width: number; height: number; hash?: string }>>([]);
  /**
   * Bumped when a `pages` notification reflects a VISIBLE change (file
   * content moved or page geometry changed — see the pages handler): the
   * preview pane redraws on this, not on `pageMetas` identity. Output-
   * identical compiles (the boot spellcheck configure) must not re-arm the
   * dirty flags — that was the boot-time double raster of the visible band.
   */
  const [previewRev, setPreviewRev] = useState(0);
  const pageMetasKeyRef = useRef('');
  /** The compiler revision of the page list handed to the preview. */
  const pageMetasRevisionRef = useRef(-1);
  /** Last-seen compiler content revision ( TypstWasmCompiler.getContentRev). */
  const contentRevRef = useRef(-1);
  /**
   * Hands the compiler's page list to the preview, and returns whether the
   * page GEOMETRY changed. Identical lists arrive from several call sites
   * around one compile (the pages notification, hydrate's post-load read,
   * preview-mode switches); the state only moves when the compiler
   * published a new list or the geometry did. The preview then asks the
   * core which pages in view changed, and re-rasterizes exactly those.
   */
  const updatePageMetas = (comp: TypstWasmCompiler): boolean => {
    const metas = comp.getPages();
    const geometry = `${metas.length}:${metas.map((p) => `${p.width}x${p.height}`).join(',')}`;
    const geometryChanged = geometry !== pageMetasKeyRef.current;
    pageMetasKeyRef.current = geometry;
    const revision = comp.getPagesRevision();
    const same = !geometryChanged && revision === pageMetasRevisionRef.current;
    pageMetasRevisionRef.current = revision;
    setPageMetas((prev) => (same ? prev : metas.map((p) => ({ width: p.width, height: p.height }))));
    return geometryChanged;
  };
  const [compileError, setCompileError] = useState<string | undefined>(undefined);
  const [isPresentation, setIsPresentation] = useState(false);
  const [loading, setLoading] = useState(true);
  // why the project could not be opened, when it could not: said on the page, not left blank
  const [loadFailure, setLoadFailure] = useState<string | null>(null);

  // Presentation (the fullscreen slideshow) + Speaker mode. `presentationStart`
  // seeds the opening page ("…from current slide"); visiblePageRef tracks the
  // preview's scrolled page so any Present entry can start there.
  const [presentationStart, setPresentationStart] = useState(0);
  const [presentationMode, setPresentationMode] = useState<'present' | 'speaker'>('present');
  const [releaseNonce, setReleaseNonce] = useState(0);
  const visiblePageRef = useRef(0);
  const startPresentation = useCallback((page = 0, mode: 'present' | 'speaker' = 'present') => {
    setPresentationStart(page);
    setPresentationMode(mode);
    setIsPresentation(true);
  }, []);

  // Editor/preview split: null = the pane flexes to the default 50/50;
  // a number = user-resized width (drag the pane's left divider), persisted.
  // Min 320 — the zoom dropdown opens into the pane and needs ~312px.
  const [previewWidth, setPreviewWidth] = useState<number | null>(
    () => loadColumnWidth('typst-preview-w', 0, 320, 10000) || null,
  );
  const previewWidthRef = useRef<number | null>(previewWidth);
  const previewMaxWidth = useCallback(() => Math.max(480, window.innerWidth - 560), []);
  const handlePreviewResize = useCallback(
    (dx: number) => {
      setPreviewWidth((prev) => {
        const base =
          prev ?? Math.round(document.querySelector('.typst-preview-pane')?.getBoundingClientRect().width ?? 644);
        // the handle sits on the pane's LEFT edge: dragging left (dx < 0)
        // moves that edge left and WIDENS the pane — the edge follows the
        // cursor, like every editor's splitter
        const next = clampColumnWidth(base - dx, 320, previewMaxWidth());
        previewWidthRef.current = next;
        return next;
      });
    },
    [previewMaxWidth],
  );
  const handlePreviewResizeEnd = useCallback(() => {
    saveColumnWidth('typst-preview-w', previewWidthRef.current);
  }, []);
  const handlePreviewResizeReset = useCallback(() => {
    previewWidthRef.current = null;
    saveColumnWidth('typst-preview-w', null);
    setPreviewWidth(null);
  }, []);

  // Modals state
  const [showVcsPushModal, setShowVcsPushModal] = useState(false);
  const [showConnectVcsModal, setShowConnectVcsModal] = useState(false);
  const [showInsertBibModal, setShowInsertBibModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [showTipsModal, setShowTipsModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportSection, setExportSection] = useState<'pdf' | 'png' | 'svg'>('pdf');
  const [isPulling, setIsPulling] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Toast notifications
  const lastToastRef = useRef<{ message: string; time: number } | null>(null);
  const [toasts, setToasts] = useState<ToastInfo[]>([]);
  const showToast = useCallback((message: string, isError = false) => {
    const now = Date.now();
    if (lastToastRef.current && lastToastRef.current.message === message && now - lastToastRef.current.time < 600) {
      return;
    }
    lastToastRef.current = { message, time: now };
    const id = now + Math.random();
    setToasts((prev) => [...prev, { id, message, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  // Project version history: one controller drives the three surfaces
  // (versions list in the preview slot, files panel in the side slot, diff
  // overlay over the editor).
  const history = useHistoryData(projectId, historyActive, { showToast });

  const socketRef = useRef<EditingSocket | null>(null);
  // The compiler instance is owned by an effect (not useState): React
  // StrictMode's simulated unmount would otherwise destroy the instance the
  // remounted view keeps using. coreNonce re-runs the effect on "Restart
  // compiler", tearing down the old core and booting a fresh one.
  const [compiler, setCompiler] = useState<TypstWasmCompiler | null>(null);
  const compilerRef = useRef<TypstWasmCompiler | null>(null);
  const [coreNonce, setCoreNonce] = useState(0);
  /** Set when the core's boot promise rejects — the banner's Retry re-runs
   * the adoption effect (coreNonce), tearing the broken core down. */
  const [coreBootError, setCoreBootError] = useState<string | null>(null);
  /** Set when the engine reports a crash mid-session: the same banner and
   * Retry as a failed boot (the restart rebuilds the core and the project
   * sync reloads it). */
  const [coreCrash, setCoreCrash] = useState<string | null>(null);
  /** Core mirror state: which project/file-set/main the core currently holds.
   * `core` is the exact instance that loaded it — a pinned-version switch
   * replaces the instance without bumping coreNonce, and the fresh core must
   * re-run the full loadProject (not a stray syncFile). */
  const coreLoadedRef = useRef<{
    projectId: string;
    fileSet: string;
    nonce: number;
    mainName: string;
    mainContent: string;
    core: TypstWasmCompiler;
  } | null>(null);
  /** Timestamp of the last edit pushed to the core → edit→preview latency. */
  const lastEditSentAtRef = useRef(0);
  /** Collaborative document per file id; edits flow through these. */
  const docsRef = useRef(new Map<string, Y.Doc>());
  const [commentEpoch, setCommentEpoch] = useState(0);
  /** Pending docForFile promises per file id (see docForFile: race-free hydration). */
  const docPromisesRef = useRef(new Map<string, Promise<Y.Doc>>());
  /** Mirror of activeFile for socket callbacks (avoids re-binding the socket). */
  const activeFileRef = useRef<ProjectFile | null>(null);
  const filesRef = useRef<ProjectFile[]>([]);
  const pendingAnchorRef = useRef<{ fileId: string; from: number; to: number; quote: string } | null>(null);
  /** Latest local caret (per file) so it can be re-announced proactively. */
  const lastCaretRef = useRef<{ fileId: string; head: number; anchor: number | null } | null>(null);
  /** Peer ids seen this connection, to detect newcomers (re-announce to them). */
  const knownPeersRef = useRef(new Set<string>());
  /** Previously active file id, to tell real file switches apart from re-renders. */
  const lastFileIdRef = useRef<string | null>(null);
  /** Live CodeMirror view (preview→editor jumps). */
  const editorViewRef = useRef<CodeMirrorView | null>(null);

  /** Preview scroll-to-cursor: the caret's anchor in the compiled html output
   * (the bundled app's preview.scrollToCursor feed — jumpFromCursor, html
   * positions only). */
  const getPreviewCursorPositions = useCallback(async (): Promise<PreviewPosition[]> => {
    const comp = compilerRef.current;
    const file = activeFileRef.current;
    const caret = lastCaretRef.current;
    if (!comp || !file || !caret || caret.fileId !== file.id) return [];
    return comp.jumpFromCursor(file.name, caret.head);
  }, []);

  /** Preview click → source position (the core's jumpFromClick with the html
   * element path + character offset), then move the editor caret there with
   * the bundled app's jump animation (jumpToSourcePosition). The html frame
   * passes `minDelayMs`/`signal`: the jump applies after a 200ms floor and is
   * skipped when a newer click supersedes it. */
  const handlePreviewClick = useCallback(
    async (payload: PreviewClickPayload, opts?: PreviewClickOptions): Promise<SourceJump | null> => {
      const comp = compilerRef.current;
      if (!comp) return null;
      try {
        const minDelay = opts?.minDelayMs ? new Promise<void>((resolve) => setTimeout(resolve, opts.minDelayMs)) : null;
        const [res] = await Promise.all([comp.jumpFromClick(payload) as Promise<SourceJump | null>, minDelay]);
        if (opts?.signal?.aborted) return null;
        if (!res) return null;
        if (res.kind === 'url' && typeof res.url === 'string') {
          window.open(res.url, '_blank', 'noopener,noreferrer');
          return res;
        }
        if (res.kind === 'position') {
          return res;
        }
        if (res.kind !== 'source' || typeof res.pos !== 'number') return null;
        const file = activeFileRef.current;
        const view = editorViewRef.current;
        const targetPath = res.path?.replace(/^\/+/, '');
        const activePath = file?.name.replace(/^\/+/, '');
        if (targetPath && activePath !== targetPath) {
          const targetFile = filesRef.current.find((f) => f.name.replace(/^\/+/, '') === targetPath);
          if (targetFile) {
            handleSelectFile(targetFile);
            setScrollRequest((prev) => ({ line: 1, offset: res.pos, nonce: (prev?.nonce ?? 0) + 1 }));
            return res;
          }
        }
        if (view && file && (!targetPath || targetPath === activePath)) {
          const target = Math.min(Math.max(res.pos, 0), view.state.doc.length);
          jumpToSourcePosition(view, target);
        }
        return res;
      } catch {
        return null;
      }
    },
    [],
  );
  /** Preview mode switch (the bundled app's Preview mode setting): flips the
   * core between the paged raster pipeline and the html document pipeline. */
  const handlePreviewModeChange = useCallback((mode: 'paged' | 'html') => {
    setPreviewMode(mode);
    const comp = compilerRef.current;
    if (!comp) return;
    void comp
      .setPreviewMode(mode)
      .then(() => {
        setPreviewHtml(comp.getPreviewHtml());
        if (!updatePageMetas(comp) && mode === 'paged') {
          setPageMetas((prev) => [...prev]);
        }
      })
      .catch(() => {});
  }, []);

  /** Rasterize one paged page for the preview canvases (stable identity: the
   * pane re-renders pages whenever this callback changes). */
  const renderPreviewPage = useCallback((index: number, zoom: number) => {
    const comp = compilerRef.current;
    if (!comp) return Promise.resolve(null);
    return comp.renderPage(index, zoom).catch(() => null);
  }, []);

  /** What the given pages' rasters draw, in the latest document (stable
   * identity, like `renderPreviewPage`). */
  const getPreviewPageFingerprints = useCallback((pages: number[]) => {
    const comp = compilerRef.current;
    if (!comp) return Promise.resolve(null);
    return comp.pageFingerprints(pages).catch(() => null);
  }, []);

  // Speaker notes (the bundled app's SpeakerNotes lookup): documents author
  // them as metadata labelled `speaker-note`; the same eval returns the note
  // string for a 1-indexed page, none when the page has no note.
  const evalSpeakerNotes = useCallback((page: number): Promise<string | null> => {
    const comp = compilerRef.current;
    if (!comp) return Promise.resolve(null);
    return comp
      .eval(`{
          let results = query(selector.and(metadata, <speaker-note>))
          let m = results.find(
            m => m.location().page() == ${page + 1}
          )
          if m != none and type(m.value) == str {
            m.value
          }
        }`)
      .then((r: unknown) => {
        const v = (r as { value?: unknown })?.value ?? r;
        return typeof v === 'string' && v.length > 0 ? v : null;
      })
      .catch(() => null);
  }, []);
  /** Bumped whenever a heading is picked in the outline panel. */
  const [scrollRequest, setScrollRequest] = useState<{ line: number; offset?: number; nonce: number } | null>(null);
  /** Outline entries pushed by the compiler core (headings + positions). */
  const [coreOutline, setCoreOutline] = useState<OutlineEntry[]>([]);
  /** Misspelling ranges from the core spellcheck pipeline (active doc). */
  const [misspellings, setMisspellings] = useState<Array<{ start: number; end: number }>>([]);
  // Diagnostics are filtered to the active path when received. Keep their
  // file ID too, so a switch cannot apply the previous file's ranges before
  // the next notification arrives.
  const [compiledFileId, setCompiledFileId] = useState<string | null>(null);
  // Error/warning diagnostics for the editor's severity underlines + error
  // hover cards (the bundled app's lint ranges).
  const [lintDiags, setLintDiags] = useState<
    Array<{
      start: number;
      end: number;
      severity: string;
      message: string;
      hints?: string[];
      path?: string;
      package?: string;
    }>
  >([]);
  /** Spellcheck on/off (the "Disable spellcheck" completion flips this). */
  const [spellcheckEnabled, setSpellcheckEnabled] = useState(true);
  /** Spellcheck value already applied to the core (null until this editor's
   * first pick-up): distinguishes the mount run — the adoption effect queued
   * the configure ahead of the first compile — from a user toggle, which must
   * re-issue the op. */
  const lastSpellcheckRef = useRef<boolean | null>(null);
  /** Client-side dictionary answering the core's spellcheck ask. */
  const spellCheckerRef = useRef<SpellChecker | null>(null);

  /** Other users currently connected to this project (editing socket presence). */
  const [peers, setPeers] = useState<PeerPresence[]>([]);
  /** Latest caret frame per peer (yjs relative positions). */
  const [peerCursors, setPeerCursors] = useState<Map<string, { mode: number; positions: Array<[number, number]> }>>(
    new Map(),
  );

  /** Project comments (loaded with ProjectFiles, refreshed via CommentRefresh). */
  const [comments, setComments] = useState<CommentView[]>([]);
  /** Selection awaiting a comment (set from the editor's 💬 button). */
  const [pendingAnchor, setPendingAnchor] = useState<{
    fileId: string;
    from: number;
    to: number;
    quote: string;
  } | null>(null);

  useEffect(() => {
    // App-lifetime shared core (GT parity): adopt the singleton booted at
    // entry; "Restart core" (coreNonce) tears it down and rebuilds. No
    // destroy on unmount — StrictMode remounts and project switches reuse
    // the warm core (the project sync below re-syncs its content).
    //
    // The pinned compiler version selects the actual core (the bundled
    // app's `pinnedVersion.subscribe(e => core.reconfigure(e))`): a warm
    // singleton is only adopted when it already runs the project's pin —
    // otherwise the topology is rebuilt with that version's vendored core.
    const wantedCore = TypstWasmCompiler.resolveCompilerVersion(compilerVersion);
    const instance =
      coreNonce === 0 && bootSharedCompiler().compilerVersion === wantedCore
        ? bootSharedCompiler()
        : restartSharedCompiler(wantedCore);
    // Surface boot failure: a dead core leaves rendering, highlighting,
    // spellcheck, outline and completions silently broken.
    instance
      .whenReady()
      .then(() => {
        setCoreBootError(null);
        setCoreCrash(null);
      })
      .catch((e) => {
        setCoreBootError(e instanceof Error ? e.message : 'The compiler core could not be loaded.');
      });
    // Fresh project context: drop the previous project's notification caches
    // BEFORE anything snapshots them (the whenReady pick-up below reads
    // misspellings/outline straight from the singleton) — otherwise the old
    // project's squiggles/banner/outline/pages flash into the new editor
    // until its first compile pushes fresh notifications.
    instance.resetProjectCaches();
    compilerRef.current = instance;
    setCompiler(instance);
    // The client-side dictionary answers the core's spellcheck ask (the
    // bundled app wires SpellChecker.check via updateAsk the same way).
    const checker = new SpellChecker();
    // Hot before the first compile's asks hit it (see preload) — scheduled
    // off the critical paint path by preload() itself.
    checker.preload();
    spellCheckerRef.current = checker;
    instance.setSpellcheckAsk((word, lang, region) => {
      const w = window as any;
      w.__spellAskCount = (w.__spellAskCount ?? 0) + 1;
      return checker.check(word, lang, region);
    });
    // Spellcheck configured AHEAD of the project's first compile (queued on
    // the op chain right after the adoption clear): the first compile already
    // runs spellcheck, so squiggle diagnostics ride the first pages push
    // instead of arriving a full re-compile after first paint. The mount
    // pick-up below skips its own configure accordingly.
    instance.configureSpellCheckEarly(spellcheckEnabled, checker.words() ?? []);
    // Devtools/testing hook for the dictionary (ask counter above).
    (window as any).__typstSpellChecker = checker;
    // Devtools/testing hook into the running core (tiny, read-mostly).
    (window as any).__typstCompiler = instance;
  }, [coreNonce, compilerVersion]);
  // The private packages `@local/` resolves to are the compiling project's — the server decides by
  // it — so the compiler is told which project it compiles for before anything asks it to compile.
  useEffect(() => {
    compiler?.setProjectContext(projectId);
  }, [compiler, projectId]);

  useEffect(
    () => () => {
      socketRef.current?.close();
      socketRef.current = null;
    },
    [],
  );

  // ---- Compiler notifications (the core pushes everything) -----------------

  useEffect(() => {
    if (!compiler) return;
    // Fresh compiler instance (language switch restarts the core): stale
    // dedupe keys would swallow the new compile's pages notification.
    pageMetasKeyRef.current = '';
    contentRevRef.current = -1;
    // Every edit makes the core compile and push pages; measure the
    // edit→preview latency for the topbar badge.
    const offPages = compiler.on('pages', () => {
      if (lastEditSentAtRef.current > 0) {
        lastEditSentAtRef.current = 0;
      }
      setPreviewHtml(compiler.getPreviewHtml());
      // Re-raster only when something VISIBLE changed: file content moved
      // (edit/load/sync) or page geometry changed. The core also pushes
      // `pages` after output-identical compiles (the boot-time spellcheck
      // configure re-compiles unchanged text) — re-arming the raster pass
      // for those used to cancel the page-0 blit mid-flight and repaint the
      // whole visible band ~140ms after the first paint.
      const metasChanged = updatePageMetas(compiler);
      const rev = compiler.getContentRev();
      if (metasChanged || rev !== contentRevRef.current) {
        contentRevRef.current = rev;
        setPreviewRev((r) => r + 1);
      }
    });
    const offDiag = compiler.on('diagnostics', () => {
      const errors = compiler.getErrorDiagnostics();
      setCompileError(
        errors.length > 0
          ? errors.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join('\n')
          : undefined,
      );
      // Tag the push with the file being compiled (the active one) so stale
      // offsets can never be rendered or applied against another document.
      setCompiledFileId(activeFileRef.current?.id ?? null);
      const path = activeFileRef.current?.name ?? '';
      setMisspellings(spellcheckEnabled ? compiler.getMisspellings(path) : []);
      setLintDiags(compiler.getLintDiagnostics(path));
    });
    const offOutline = compiler.on('outline', () => {
      setCoreOutline(compiler.getOutline());
    });
    // The engine reports a crash instead of going silent; from then on
    // every call fails, so offer the restart right away.
    const offCrash = compiler.on('crashed', (ev: any) => {
      setCoreCrash(String(ev?.message || 'The compiler engine stopped.'));
    });
    // Notifications may have arrived before this effect subscribed (the
    // hydration compile) — pick up the current snapshot immediately.
    compiler
      .whenReady()
      .then(() => {
        // Spellcheck config: the adoption effect already queued it ahead of the
        // project's first compile (configureSpellCheckEarly), so squiggle
        // diagnostics ride the first pages push. Only a spellcheck toggle after
        // mount re-issues the op (the bundled app's settings subscription).
        if (lastSpellcheckRef.current === null) {
          lastSpellcheckRef.current = spellcheckEnabled;
        } else if (lastSpellcheckRef.current !== spellcheckEnabled) {
          lastSpellcheckRef.current = spellcheckEnabled;
          compiler.configureSpellCheck(spellcheckEnabled, spellCheckerRef.current?.words() ?? []).catch(() => {});
        }
        setCoreOutline(compiler.getOutline());
        setCompiledFileId(activeFileRef.current?.id ?? null);
        const path = activeFileRef.current?.name ?? '';
        setMisspellings(spellcheckEnabled ? compiler.getMisspellings(path) : []);
        setLintDiags(compiler.getLintDiagnostics(path));
        setPreviewHtml(compiler.getPreviewHtml());
        const metasChanged = updatePageMetas(compiler);
        const rev = compiler.getContentRev();
        if (metasChanged || rev !== contentRevRef.current) {
          contentRevRef.current = rev;
          setPreviewRev((r) => r + 1);
        }
      })
      .catch(() => {});
    return () => {
      offPages();
      offDiag();
      offOutline();
      offCrash();
    };
  }, [compiler, spellcheckEnabled]);

  // ---- Collaborative documents -------------------------------------------

  /**
   * Load (and cache) the Yjs document for a file. The full state comes from
   * the yjs HTTP transport; a fresh file falls back to its seed text from the
   * project query. Local edits are sent as deltas over the editing socket.
   */
  const docForFile = useCallback(
    async (file: ProjectFile): Promise<Y.Doc> => {
      // Cache the *promise*, not the doc: a second caller (StrictMode remount,
      // file switch) must not resolve with the doc before its yjs fetch has
      // populated it — that race made reloads render an empty document even
      // though the server held the content.
      const pending = docPromisesRef.current.get(file.id);
      if (pending) return pending;
      const task = (async () => {
        const doc = new Y.Doc();
        docsRef.current.set(file.id, doc);
        try {
          // The boot prefetch may already have these bytes in flight (main file
          // on /project/:id loads); consuming it here turns the doc hydrate
          // into a pure await instead of a fresh network start. null = no
          // prefetch or it failed — fetch as before.
          const early = takeYjsPrefetch(file.id);
          const buffer = early !== null ? await early : null;
          const update =
            buffer ??
            (await fetch(`/v1/files/${projectId}/${file.id}/yjs`).then((r) => (r.ok ? r.arrayBuffer() : null)));
          if (update?.byteLength) Y.applyUpdate(doc, new Uint8Array(update));
        } catch {
          // offline: fall back to the seed snapshot below
        }
        const text = doc.getText('text');
        if (text.length === 0 && file.content) text.insert(0, file.content);
        // Every local (non-remote) change goes to the server: as a binary delta
        // over the editing socket, or through the yjs HTTP transport when the
        // socket is down. The server persists either way.
        let pendingHttpUpdates: Uint8Array[] = [];
        let httpFlushTimer: ReturnType<typeof setTimeout> | null = null;
        const flushHttpUpdates = () => {
          httpFlushTimer = null;
          if (!pendingHttpUpdates.length) return;
          const merged = pendingHttpUpdates.length === 1 ? pendingHttpUpdates[0] : Y.mergeUpdates(pendingHttpUpdates);
          pendingHttpUpdates = [];
          fetch(`/v1/files/${projectId}/${file.id}/yjs`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: merged.buffer as ArrayBuffer,
          }).catch(() => {});
        };
        doc.on('update', (update: Uint8Array, origin: unknown) => {
          if (origin === 'remote') return;
          const socket = socketRef.current;
          if (socket?.isConnected) {
            if (pendingHttpUpdates.length) flushHttpUpdates();
            socket.sendDocumentUpdate(file.id, update);
          } else {
            pendingHttpUpdates.push(update);
            if (httpFlushTimer === null) {
              httpFlushTimer = setTimeout(flushHttpUpdates, 300);
            }
          }
        });
        return doc;
      })();
      docPromisesRef.current.set(file.id, task);
      task.catch(() => docPromisesRef.current.delete(file.id));
      return task;
    },
    [projectId],
  );

  /** Push an incremental change into the compiler core — the ground-truth
   * workflow: the core recompiles by itself and pushes fresh pages. */
  const pushEditsToCore = useCallback((path: string, edits: CoreEdit[]) => {
    if (!edits.length) return;
    const instance = compilerRef.current;
    if (!instance) return;
    lastEditSentAtRef.current = performance.now();
    instance.applyEdits(path, edits).catch(() => {
      // The core doesn't hold this file yet (e.g. typed before hydration
      // finished); the hydration effect's syncFile will reconcile it.
    });
  }, []);

  const applyTextToDoc = useCallback(
    async (file: ProjectFile, nextValue: string) => {
      const doc = docsRef.current.get(file.id) ?? (await docForFile(file));
      const text = doc.getText('text');
      const prev = text.toString();
      if (prev === nextValue) return;
      // Shrink to a minimal delta (common prefix/suffix) so keystrokes stay tiny.
      let start = 0;
      const maxPrefix = Math.min(prev.length, nextValue.length);
      while (start < maxPrefix && prev.charCodeAt(start) === nextValue.charCodeAt(start)) start++;
      let endPrev = prev.length;
      let endNext = nextValue.length;
      while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === nextValue.charCodeAt(endNext - 1)) {
        endPrev--;
        endNext--;
      }
      doc.transact(() => {
        if (endPrev > start) text.delete(start, endPrev - start);
        if (endNext > start) text.insert(start, nextValue.slice(start, endNext));
      });
      // Mirror the same minimal change into the compiler core.
      if (file.name.endsWith('.typ')) {
        pushEditsToCore(file.name, [{ range: { start, end: endPrev }, replacement: nextValue.slice(start, endNext) }]);
      }
    },
    [docForFile, pushEditsToCore],
  );

  // ---- Project loading -----------------------------------------------------

  // the project whose loading screen was last shown: the first load of a project shows it, a
  // refresh of one already open (a socket refresh, a change made here) keeps the editor in place —
  // a dialog open over it used to close and reopen on every refresh
  const loadingShownForRef = useRef<string | null>(null);
  const loadProject = useCallback(() => {
    if (loadingShownForRef.current !== projectId) setLoading(true);
    // First load rides the boot-time prefetch (started in boot.ts at module
    // evaluation); later calls (socket refresh, file-tree events) run their
    // own query — takeProjectPrefetch is single-shot and returns null after.
    const early = takeProjectPrefetch();
    const source = early ?? gql<any>('ProjectFiles', PROJECT_FILES_QUERY, { id: projectId });
    source
      .then((data) => {
        const p = data?.project;
        if (!p) {
          setLoadFailure(data?.errors?.[0]?.message || 'The project could not be opened.');
          setLoading(false);
          return;
        }
        loadingShownForRef.current = projectId;
        setLoadFailure(null);
        setProjectTitle(p.name);
        // the share links, for whoever may manage the project; for anybody else there are none to show
        setShareLinks(p.access?.canManage ? { read: p.shareLinkReadOnly, review: p.shareLinkReviewOnly, write: p.shareLinkReadWrite } : null);
        setSharedPackages(p.access?.canManage && Array.isArray(p.sharedPackages) ? p.sharedPackages : null);
        setProjectMembers(
          p.access?.canManage
            ? { owner: p.owner ?? null, members: p.externalMembers ?? [], invitations: p.pendingInvitations ?? [], meId: data?.user?.id ?? null }
            : null,
        );
        if (p.compilerVersion) setCompilerVersion(p.compilerVersion);

        if (p.vcs) {
          setVcsInfo({
            connected: true,
            provider: p.vcs.provider,
            url: p.vcs.url,
            branch: p.vcs.branch || 'main',
            aheadCommits: p.vcs.aheadCommits || 0,
            behindCommits: p.vcs.behindCommits || 0,
          });
        } else {
          setVcsInfo({ connected: false });
        }

        const mappedFiles: ProjectFile[] = (p.files || []).map((f: any) => ({
          id: f.id,
          name: f.name,
          size: f.size || 0,
          content: f._seed || '',
          path: f.name,
          modified: f.lastChange?.date ?? Date.now(),
          isMultiplayable: f.isMultiplayable ?? TEXTY.test(f.name),
          version: f.version || '1',
          magicKind: f.magicKind ?? null,
        }));
        setFiles(mappedFiles);
        absorbComments(p);
        const mainFile = mappedFiles.find((f) => f.name === 'main.typ') || mappedFiles[0] || null;
        setActiveFile((current) => {
          // Keep the user's current selection across refreshes.
          const stillThere = current && mappedFiles.find((f) => f.id === current.id);
          return stillThere ?? mainFile;
        });
        // Drop documents for files that no longer exist (files deleted elsewhere).
        const live = new Set(mappedFiles.map((f) => f.id));
        for (const [fid, doc] of docsRef.current) {
          if (!live.has(fid)) {
            doc.destroy();
            docsRef.current.delete(fid);
            docPromisesRef.current.delete(fid);
          }
        }
        // Boot-stage overlap: warm the yjs document cache and the core's
        // fonts/packages now instead of letting the effect chain serialize
        // them behind the editor mount. Deliberately NO seed compile here:
        // the yjs text is the authority (graphql seeds lag collaborative
        // edits), so compiling seeds would only queue a second real compile
        // behind it. The hydrate pass runs the single real loadProject with
        // live text — one compile, fonts already warm.
        const comp = compilerRef.current;
        if (comp && mainFile?.name.endsWith('.typ')) {
          void comp.warmResources();
          void docForFile(mainFile).catch(() => {});
        }
        setLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load project files', err);
        setLoadFailure(err instanceof Error ? err.message : 'The project could not be opened.');
        setLoading(false);
      });
  }, [projectId, docForFile, coreNonce, compilerVersion]);

  // Initial project load. The editing socket's Refresh handler only covers
  // changes broadcast from *other* sessions — a fresh mount must fetch on its
  // own (regression: dropping this left the spinner "Opening ..." forever).
  useEffect(() => {
    loadProject();
  }, [loadProject]);

  // ---- Editing socket ------------------------------------------------------

  /**
   * Re-publish the local caret on the editing socket. Caret frames are
   * normally sent on movement, but a peer that hasn't moved their caret (or
   * joined/moved to this file) would stay invisible forever — the server only
   * replays the LAST stored frame to newcomers and never pushes it to peers
   * that were already connected. Used on connect, on a newcomer's presence
   * and after a document hydrates.
   */
  const announceCaret = useCallback(() => {
    const socket = socketRef.current;
    const file = activeFileRef.current;
    if (!socket?.isConnected || !file) return;
    const last =
      lastCaretRef.current?.fileId === file.id ? lastCaretRef.current : { fileId: file.id, head: 0, anchor: null };
    lastCaretRef.current = last;
    const doc = docsRef.current.get(file.id);
    if (!doc) return;
    const text = doc.getText('text');
    const pack = (offset: number): [number, number] => {
      const clamped = Math.max(0, Math.min(offset, text.length));
      const rel = Y.createRelativePositionFromTypeIndex(text, clamped);
      // Mirrors packRelativePosition() below: type-anchored positions (doc
      // start/end, empty doc) carry the absolute offset under client 0.
      return rel.item ? [rel.item.client, rel.item.clock] : [0, clamped];
    };
    if (last.anchor === null || last.anchor === last.head) {
      socket.sendCursor(1, [pack(last.head)]);
    } else {
      socket.sendCursor(2, [pack(last.anchor), pack(last.head)]);
    }
  }, []);

  useEffect(() => {
    const socket = new EditingSocket(projectId, {
      onConnected: () => {
        // Fresh connection: drop any stale collaboration state, re-announce.
        setPeers([]);
        setPeerCursors(new Map());
        knownPeersRef.current = new Set();
        socket.sendPresence(currentUser?.name || '', activeFileRef.current?.name ?? '');
        // A reconnect gets a fresh peer id: the caret must be re-sent or
        // peers would wait for a movement that may never come.
        announceCaret();
      },
      onDisconnected: () => {
        setPeers([]);
        setPeerCursors(new Map());
        knownPeersRef.current = new Set();
      },
      onPresence: (peer) => {
        // A peer that just connected only receives the LAST stored caret of
        // everyone already here (server Subscribe replay). They can't see our
        // caret until we move — so announce it to newcomers right away.
        const isNew = !knownPeersRef.current.has(peer.peerId);
        knownPeersRef.current.add(peer.peerId);
        if (isNew) announceCaret();
        setPeers((prev) => {
          const idx = prev.findIndex((p) => p.peerId === peer.peerId);
          if (idx < 0) return [...prev, peer];
          if (
            prev[idx].name === peer.name &&
            prev[idx].activeFile === peer.activeFile &&
            prev[idx].presenting === peer.presenting
          )
            return prev;
          const next = prev.slice();
          next[idx] = peer;
          return next;
        });
      },
      onCursor: (cursor) => {
        setPeerCursors((prev) => {
          const next = new Map(prev);
          next.set(cursor.peerId, { mode: cursor.mode, positions: cursor.positions });
          return next;
        });
      },
      onLeave: (peerId) => {
        knownPeersRef.current.delete(peerId);
        setPeers((prev) => (prev.some((p) => p.peerId === peerId) ? prev.filter((p) => p.peerId !== peerId) : prev));
        setPeerCursors((prev) => {
          if (!prev.has(peerId)) return prev;
          const next = new Map(prev);
          next.delete(peerId);
          return next;
        });
      },
      onDocumentUpdate: (fid, update) => {
        // A peer's edit: apply without re-sending (origin 'remote').
        const doc = docsRef.current.get(fid);
        if (!doc) return;
        const before = doc.getText('text').toString();
        Y.applyUpdate(doc, update, 'remote');
        const active = activeFileRef.current;
        if (active?.id === fid) {
          const text = doc.getText('text').toString();
          setFileContent(text);
          setCommentEpoch((n) => n + 1);
          // Mirror the peer's change into the compiler core as well.
          if (active.name.endsWith('.typ')) {
            pushEditsToCore(active.name, diffEdits(before, text));
          }
        }
      },
      onRefresh: (domain, action, ids) => {
        // File/project metadata changed elsewhere (rename, create, delete).
        if (domain === RefreshDomain.Comment) {
          void handleCommentRefresh(action, ids);
        } else {
          loadProject();
        }
      },
    });
    socketRef.current = socket;
    socket.connect();

    return () => {
      socket.close();
      socketRef.current = null;
    };
    // The socket lifetime is bound to the project, not to every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    activeFileRef.current = activeFile;
    filesRef.current = files;
    const socket = socketRef.current;
    if (!socket?.isConnected) return;
    socket.sendPresence(currentUser?.name || '', activeFile?.name ?? '');
    const previous = lastFileIdRef.current;
    lastFileIdRef.current = activeFile?.id ?? null;
    if (activeFile && (!previous || previous !== activeFile.id)) {
      if (previous && previous !== activeFile.id) {
        // Caret belongs to the old file; clear it until the new doc is active
        // (the hydration announce below then publishes the caret there).
        socket.sendCursor(0, []);
      }
      // The caret of record starts at the top of the new file.
      if (!lastCaretRef.current || lastCaretRef.current.fileId !== activeFile.id) {
        lastCaretRef.current = { fileId: activeFile.id, head: 0, anchor: null };
      }
    }
  }, [activeFile, files, currentUser?.name]);

  useEffect(() => {
    pendingAnchorRef.current = pendingAnchor;
  }, [pendingAnchor]);

  // Hydrate and show the active file's collaborative document. Switching files
  // (or renaming the active one) re-runs this; the doc cache makes it cheap.
  // The compiler core mirrors the project: a whole-project sync runs on load
  // and on file-set changes (other files are needed for imports), then each
  // file open syncs its exact content — afterwards typing flows to the core
  // through incremental `edit` ops only.
  useEffect(() => {
    if (!activeFile || !compiler) return;
    let cancelled = false;
    const activeCompiler = compiler;
    docForFile(activeFile).then(async (doc) => {
      if (cancelled) return;
      const text = doc.getText('text').toString();
      setFileContent(text);
      setCommentEpoch((n) => n + 1);
      // Once the collaborative content is in, publish the caret against the
      // hydrated doc (before this point a packed caret would be type-anchored
      // against an empty doc). Also covers switching back to a cached doc,
      // where the editor swap produces no caret report.
      announceCaret();

      // Keep the preview panel pinned to `previewedFile` rather than switching
      // the render target whenever another `.typ` file is opened for editing.
      const mainTarget = previewedFile?.name.endsWith('.typ')
        ? previewedFile
        : activeFile.name.endsWith('.typ')
          ? activeFile
          : null;
      if (!mainTarget) return;

      const mainText =
        mainTarget.id === activeFile.id ? text : (await docForFile(mainTarget)).getText('text').toString();
      if (cancelled) return;

      const fileSet = filesRef.current.map((f) => f.name).join('\u0000');
      const loaded = coreLoadedRef.current;
      const refreshPreview = () => {
        if (cancelled) return;
        setPreviewHtml(activeCompiler.getPreviewHtml());
        const metasChanged = updatePageMetas(activeCompiler);
        const rev = activeCompiler.getContentRev();
        if (metasChanged || rev !== contentRevRef.current) {
          contentRevRef.current = rev;
          setPreviewRev((r) => r + 1);
        }
      };

      if (
        loaded?.projectId !== projectId ||
        loaded?.fileSet !== fileSet ||
        loaded?.nonce !== coreNonce ||
        loaded?.core !== activeCompiler
      ) {
        const otherFiles = filesRef.current.filter((f) => f.id !== mainTarget.id);
        void Promise.all(
          otherFiles.map(async (f): Promise<{ name: string; content: string | Uint8Array } | null> => {
            if (f.isMultiplayable) {
              const liveText =
                f.id === activeFile.id
                  ? text
                  : (await docForFile(f).catch(() => null))?.getText('text').toString();
              return {
                name: f.name,
                // Prefer the live collaborative content over the query seed.
                content: liveText || f.content || '',
              };
            }
            try {
              const res = await fetch(`/v1/files/${projectId}/${f.id}`);
              if (!res.ok) return null;
              return { name: f.name, content: new Uint8Array(await res.arrayBuffer()) };
            } catch {
              return null;
            }
          }),
        )
          .then((resolved) => {
            if (cancelled) return;
            coreLoadedRef.current = {
              projectId,
              fileSet,
              nonce: coreNonce,
              mainName: mainTarget.name,
              mainContent: mainText,
              core: activeCompiler,
            };
            const others = resolved.filter((x): x is { name: string; content: string | Uint8Array } => x !== null);
            return activeCompiler
              .loadProject([...others, { name: mainTarget.name, content: mainText }], mainTarget.name)
              .then(refreshPreview);
          })
          .catch(() => {
            coreLoadedRef.current = null;
          });
      } else if (loaded.mainName !== mainTarget.name) {
        coreLoadedRef.current = { ...loaded, mainName: mainTarget.name, mainContent: mainText };
        void activeCompiler
          .syncFile(mainTarget.name, mainText, { setMain: true })
          .then(refreshPreview)
          .catch(() => {});
      } else if (activeFile.name.endsWith('.typ')) {
        if (activeFile.id === mainTarget.id && loaded.mainContent === text) {
          // The seed-prefetch already compiled exactly this content (same
          // project/file-set, same text) — re-syncing would queue a full
          // redundant recompile in front of the preview's first renderPage.
          return;
        }
        if (activeFile.id === mainTarget.id) {
          coreLoadedRef.current = { ...loaded, mainContent: text };
        }
        void activeCompiler
          .syncFile(activeFile.name, text, { setMain: activeFile.id === mainTarget.id })
          .then(refreshPreview)
          .catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeFile, previewedFile, docForFile, projectId, coreNonce, compiler, pushEditsToCore]);

  /**
   * Peer carets mapped to char offsets in the active file. The wire carries
   * packed yjs relative positions ([clientID, clock] of the item), which are
   * re-hydrated and resolved against the yjs doc, so a peer's caret stays
   * glued to the same characters while concurrent edits shift indices.
   * `fileContent` is a dependency on purpose: remote edits change it, and that
   * is exactly when offsets need re-resolving.
   */
  const remoteCursors = useMemo<RemoteCursorView[]>(() => {
    if (!activeFile || peerCursors.size === 0) return [];
    const doc = docsRef.current.get(activeFile.id);
    if (!doc) return [];
    const text = doc.getText('text');
    const normalizeName = (name?: string) => (name || '').replace(/^\/+/, '');
    const activeNorm = normalizeName(activeFile.name);

    // Mirrors the app bundle's unpackRelativePosition(): the root text type.
    // Client 0 is never a real yjs client ID: our packer marks type-anchored
    // positions (doc start/end, empty doc) with it and carries the absolute
    // offset in `clock`, since a bare item id could never be resolved back.
    // Plain app bundles send [0,0] here, which renders at the doc start.
    const unpack = ([client, clock]: [number, number]): { index: number } => {
      if (client === 0) return { index: Math.max(0, Math.min(clock, text.length)) };
      const pos = Y.createAbsolutePositionFromRelativePosition(
        new Y.RelativePosition(null, 'text', new Y.ID(client, clock)),
        doc,
      );
      if (pos) return { index: Math.max(0, Math.min(pos.index, text.length)) };
      // Graceful fallback: if the relative position cannot be resolved (item not yet
      // integrated locally or clock is absolute), clamp to text boundary so the peer's
      // cursor marker is never completely lost.
      return { index: Math.max(0, Math.min(clock, text.length)) };
    };
    const views: RemoteCursorView[] = [];
    for (const [peerId, cur] of peerCursors) {
      if (cur.mode === 0) continue;
      const peer = peers.find((p) => p.peerId === peerId);
      if (!peer) continue;
      if (peer.activeFile && normalizeName(peer.activeFile) !== activeNorm) continue;
      if (!cur.positions || cur.positions.length === 0) continue;
      const abs = cur.positions.map(unpack);
      const head = cur.mode === 2 && abs[1] ? abs[1] : abs[0];
      if (!head) continue;
      views.push({
        peerId,
        name: peer.name || 'Guest',
        color: peerColor(peer.uid || peerId),
        head: head.index,
        anchor: cur.mode === 2 && abs[0] ? abs[0].index : null,
      });
    }
    return views;
  }, [peerCursors, peers, activeFile?.id, activeFile?.name, fileContent]);

  // Devtools/testing mirror of the collaboration state (read-mostly).
  useEffect(() => {
    (window as any).__peerDebug = { peers, peerCursors, remoteCursors };
  }, [peers, peerCursors, remoteCursors]);

  /** Publish this user's caret as packed yjs relative positions. */
  const handleCaretChange = useCallback((head: number, anchor: number | null) => {
    const socket = socketRef.current;
    const file = activeFileRef.current;
    // Record FIRST: the caret is a fact even if it can't be sent yet (e.g.
    // the swap-in of a hydrated document racing the socket handshake) —
    // announceCaret() picks it up as soon as the socket is up.
    if (file) lastCaretRef.current = { fileId: file.id, head, anchor };
    if (!socket?.isConnected || !file) return;
    const doc = docsRef.current.get(file.id);
    if (!doc) return;
    const text = doc.getText('text');
    // Mirrors the app bundle's packRelativePosition(): keep the item ID the
    // position points at, so it survives concurrent edits. Type-anchored
    // positions (doc start/end, empty doc) have no item — the app bundle
    // packs those as [0,0], which no receiver can resolve (the caret would
    // silently disappear for peers exactly when it sits at the end of a
    // document), so the absolute offset is packed under client 0 instead.
    const pack = (offset: number): [number, number] => {
      const rel = Y.createRelativePositionFromTypeIndex(text, offset);
      return rel.item ? [rel.item.client, rel.item.clock] : [0, offset];
    };
    if (anchor === null || anchor === head) {
      socket.sendCursor(1, [pack(head)]);
    } else {
      socket.sendCursor(2, [pack(anchor), pack(head)]);
    }
  }, []);

  // ---- Comments -------------------------------------------------------------

  /** Light comment re-sync pushed by the server (Refresh domain Comment). */
  const handleCommentRefresh = useCallback(
    async (action: number, ids: string[]) => {
      if (ids.length === 0) return;
      if (action === 2) {
        // Deleted: prune locally, no round-trip.
        setComments((prev) => prev.filter((c) => !ids.includes(c.id)));
        return;
      }
      // Created/updated: fetch the changed comments and merge by id.
      try {
        const data = await gql<any>(
          'CommentRefresh',
          `query CommentRefresh($projectId: ID!, $ids: [ID!]!) {
          project(id: $projectId) { comments(ids: $ids) { id fileId createdBy { id name } created modified content resolved from to replies { id createdBy { id name } created modified content } } }
        }`,
          { projectId, ids },
        );
        const fresh: CommentView[] = data?.project?.comments ?? [];
        setComments((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          for (const c of fresh) byId.set(c.id, c);
          return [...byId.values()];
        });
      } catch (err) {
        console.error('Comment refresh failed', err);
      }
    },
    [projectId],
  );

  /** Re-fetch the full comment list alongside the rest of the project. */
  const absorbComments = useCallback((p: { comments?: CommentView[] }) => {
    if (Array.isArray(p.comments)) setComments(p.comments);
  }, []);

  const handleCreateComment = useCallback(
    async (content: string) => {
      const anchor = pendingAnchorRef.current;
      if (!anchor) return;
      const doc = docsRef.current.get(anchor.fileId);
      if (!doc) return;
      const text = doc.getText('text');
      try {
        const data = await gql<any>(
          'CreateCommentMutation',
          `mutation CreateCommentMutation($project: ID!, $file: ID!, $content: String!, $from: Bytes!, $to: Bytes!) {
          createComment(project: $project, file: $file, content: $content, from: $from, to: $to) { id fileId createdBy { id name } created modified content resolved from to replies { id createdBy { id name } created modified content } }
        }`,
          {
            project: projectId,
            file: anchor.fileId,
            content,
            // Anchors are yjs relative positions (from assoc +1, to assoc -1),
            // base64 encoded — matching the app bundle byte for byte.
            from: encodeAnchor(text, anchor.from, 1),
            to: encodeAnchor(text, anchor.to, -1),
          },
        );
        const created = data?.createComment;
        if (created) setComments((prev) => [...prev, created]);
        setPendingAnchor(null);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to create comment.', true);
      }
    },
    [projectId],
  );

  const handleResolveComment = useCallback(
    async (id: string, resolved: boolean) => {
      try {
        await gql(
          'ResolveCommentMutation',
          `mutation ResolveCommentMutation($project: ID!, $id: ID!, $resolved: Boolean!) { resolveComment(project: $project, id: $id, resolved: $resolved) { id resolved } }`,
          { project: projectId, id, resolved },
        );
        setComments((prev) => prev.map((c) => (c.id === id ? { ...c, resolved, modified: Date.now() } : c)));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to update comment.', true);
      }
    },
    [projectId],
  );

  const handleDeleteComment = useCallback(
    async (id: string) => {
      try {
        await gql(
          'DeleteCommentMutation',
          `mutation DeleteCommentMutation($project: ID!, $id: ID!) { deleteComment(project: $project, id: $id) }`,
          { project: projectId, id },
        );
        setComments((prev) => prev.filter((c) => c.id !== id));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to delete comment.', true);
      }
    },
    [projectId],
  );

  const handleReply = useCallback(
    async (commentId: string, content: string) => {
      try {
        const data = await gql<any>(
          'CreateCommentReplyMutation',
          `mutation CreateCommentReplyMutation($project: ID!, $comment: ID!, $content: String!) { createCommentReply(project: $project, comment: $comment, content: $content) { id createdBy { id name } created modified content } }`,
          { project: projectId, comment: commentId, content },
        );
        const reply = data?.createCommentReply;
        if (reply) {
          setComments((prev) => prev.map((c) => (c.id === commentId ? { ...c, replies: [...c.replies, reply] } : c)));
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to post reply.', true);
      }
    },
    [projectId],
  );

  // The main window: the popup's messages, and the popup's end when this editor's does.
  useEffect(() => {
    if (isPopup || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(previewChannelName);
    previewChannelRef.current = channel;
    const bringBack = () => {
      previewPopupRef.current = null;
      setPreviewInPopup(false);
    };
    channel.onmessage = (event: MessageEvent) => {
      const type = event.data?.type;
      // the popup's window was closed, or it was asked to hand the preview back
      if (type === 'closed' || type === 'return') bringBack();
      // a popup opened before this page was reloaded: it is still the preview, so the pane stays away
      else if (type === 'present' && !previewPopupRef.current) setPreviewInPopup(true);
    };
    // a popup gone without a word is noticed when this window has focus again
    const onFocus = () => {
      if (previewPopupRef.current?.closed) bringBack();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      try {
        channel.postMessage({ type: 'close' });
      } catch {
        /* closed already */
      }
      channel.close();
      previewChannelRef.current = null;
      try {
        previewPopupRef.current?.close();
      } catch {
        /* gone already */
      }
      previewPopupRef.current = null;
    };
  }, [isPopup, previewChannelName]);

  // The popup window: it says it is here, closes when the main window says so or goes away, and
  // says when it is closed.
  useEffect(() => {
    if (!isPopup || popupOnly || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(previewChannelName);
    previewChannelRef.current = channel;
    const announce = () => {
      try {
        channel.postMessage({ type: 'present' });
      } catch {
        /* closed already */
      }
    };
    announce();
    const ping = window.setInterval(announce, 1500);
    channel.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'close') window.close();
    };
    const gone = () => {
      try {
        channel.postMessage({ type: 'closed' });
      } catch {
        /* closed already */
      }
    };
    window.addEventListener('pagehide', gone);
    return () => {
      window.clearInterval(ping);
      window.removeEventListener('pagehide', gone);
      channel.close();
      previewChannelRef.current = null;
    };
  }, [isPopup, popupOnly, previewChannelName]);

  /** The main window's button: the preview moves to a popup window, and out of this one. */
  const openPreviewPopup = useCallback(() => {
    const popup = window.open(`/project/${projectId}?popup=true`, `typst-preview-${projectId}`, 'popup,width=900,height=1000');
    if (!popup) return; // the browser refused the window: the preview stays here
    previewPopupRef.current = popup;
    setPreviewInPopup(true);
  }, [projectId]);

  /** The main window, asking for the preview back: the popup closes, which brings the pane back. */
  const takePreviewBack = useCallback(() => {
    const popup = previewPopupRef.current;
    previewPopupRef.current = null;
    setPreviewInPopup(false);
    try {
      if (popup && !popup.closed) popup.close();
      else if (previewChannelRef.current) previewChannelRef.current.postMessage({ type: 'close' });
    } catch {
      /* gone already */
    }
  }, []);

  /** The popup's button: the preview goes back to the main window, and this window closes. */
  const returnPreviewToMain = useCallback(() => {
    try {
      previewChannelRef.current?.postMessage({ type: 'return' });
    } catch {
      /* closed already */
    }
    if (window.opener && !window.opener.closed) window.close();
    else window.location.replace(`/project/${projectId}`); // no main window left: this window becomes it
  }, [projectId]);

  /** Turns a share link on or off; the project's links come back as they are then. */
  const handleShareLinksChange = useCallback(
    async (next: { read: boolean; review: boolean; write: boolean }) => {
      const data = await gql<any>(
        'EditProject',
        `mutation EditProject($projectId: ID!, $read: Boolean, $review: Boolean, $write: Boolean) { __typename }`,
        { projectId, read: next.read, review: next.review, write: next.write },
      );
      const links = data?.updateProject
        ? { read: data.updateProject.shareLinkReadOnly, review: data.updateProject.shareLinkReviewOnly, write: data.updateProject.shareLinkReadWrite }
        : null;
      setShareLinks(links);
      return links;
    },
    [projectId],
  );

  /** Sets exactly which of the owner's private packages collaborators may use in this project. */
  const handleSharedPackagesChange = useCallback(
    async (names: string[]) => {
      const data = await gql<any>(
        'EditProject',
        `mutation EditProject($projectId: ID!, $sharedPackages: [String]) { __typename }`,
        { projectId, sharedPackages: names },
      );
      if (Array.isArray(data?.updateProject?.sharedPackages)) setSharedPackages(data.updateProject.sharedPackages);
    },
    [projectId],
  );

  /** A change to the project's members or invitations; the project is read again as it is then. */
  const changeMembers = useCallback(
    async (operation: 'UpdateProjectMember' | 'DeleteProjectMember' | 'DeleteProjectInvitation', variables: Record<string, unknown>) => {
      await gql<any>(operation, `mutation ${operation} { __typename }`, { projectId, ...variables });
      loadProject();
    },
    [projectId, loadProject],
  );
  const handleUpdateMember = useCallback(
    (userId: string, access: { canWrite: boolean; canReview: boolean }) => changeMembers('UpdateProjectMember', { userId, ...access }),
    [changeMembers],
  );
  const handleRemoveMember = useCallback((userId: string) => changeMembers('DeleteProjectMember', { userId }), [changeMembers]);
  const handleDeleteInvitation = useCallback((id: string) => changeMembers('DeleteProjectInvitation', { id }), [changeMembers]);

  /** Editor 💬 button: stash the selection and open the comments panel. */
  const handleCommentFromSelection = useCallback((from: number, to: number, quote: string) => {
    const file = activeFileRef.current;
    if (!file) return;
    setPendingAnchor({ fileId: file.id, from, to, quote });
    setActivePanel('improve');
  }, []);

  /** Jump to a collaborator's cursor, switching files first when needed. */
  const handleJumpToPeer = useCallback(
    (badge: { uid: string; name: string; activeFile: string }) => {
      const normalizeName = (name?: string) => (name || '').replace(/^\/+/, '');
      const matching = peers.filter((p) => (p.uid || p.peerId) === badge.uid);
      const targetPeer =
        matching.find((p) => {
          const cur = peerCursors.get(p.peerId);
          return cur && cur.mode !== 0 && cur.positions?.length > 0;
        }) ?? matching[0];
      if (!targetPeer) return;

      const targetFileName = normalizeName(targetPeer.activeFile || badge.activeFile);
      const targetFile = targetFileName
        ? filesRef.current.find((f) => normalizeName(f.name) === targetFileName)
        : activeFileRef.current;

      const jump = () => {
        const fileId = targetFile?.id ?? activeFileRef.current?.id;
        if (!fileId) return;
        const cur = peerCursors.get(targetPeer.peerId);
        if (!cur || cur.mode === 0 || !cur.positions?.length) {
          showToast(`${badge.name} has no active cursor in this file.`);
          return;
        }
        const doc = docsRef.current.get(fileId);
        if (!doc) return;
        const text = doc.getText('text');
        const headRaw = cur.mode === 2 && cur.positions[1] ? cur.positions[1] : cur.positions[0];
        if (!headRaw) return;
        const [client, clock] = headRaw;
        let offset = Math.max(0, Math.min(clock, text.length));
        if (client !== 0) {
          const pos = Y.createAbsolutePositionFromRelativePosition(
            new Y.RelativePosition(null, 'text', new Y.ID(client, clock)),
            doc,
          );
          if (pos) offset = Math.max(0, Math.min(pos.index, text.length));
        }
        const line = text.toString().slice(0, offset).split('\n').length;
        setScrollRequest({ line, offset, nonce: Date.now() });
      };

      if (targetFile && activeFileRef.current?.id !== targetFile.id) {
        setActiveFile(targetFile);
        window.setTimeout(jump, 350);
        return;
      }
      jump();
    },
    [peers, peerCursors, showToast],
  );

  /** Jump to a comment's anchor, switching files first when needed. */
  const handleJumpToComment = useCallback((c: CommentView) => {
    const jump = () => {
      const doc = docsRef.current.get(c.fileId);
      if (!doc) return;
      const idx = decodeAnchor(c.from, doc);
      if (idx == null) return;
      const line = doc.getText('text').toString().slice(0, idx).split('\n').length;
      setScrollRequest({ line, nonce: Date.now() });
    };
    if (activeFileRef.current?.id !== c.fileId) {
      const file = filesRef.current.find((f) => f.id === c.fileId);
      if (file) {
        setActiveFile(file);
        // Wait for the doc hydration effect before scrolling.
        window.setTimeout(jump, 350);
        return;
      }
    }
    jump();
  }, []);

  /** Comment anchors of the active file resolved to char offsets (recomputed on
   * file switch, hydration, comment list changes, or remote edits — local typing
   * is tracked synchronously by CodeMirror's `commentsField` via `deco.map`). */
  const commentRanges = useMemo(() => {
    if (!activeFile || comments.length === 0) return [];
    const doc = docsRef.current.get(activeFile.id);
    if (!doc) return [];
    const ranges: Array<{ id: string; from: number; to: number; resolved: boolean }> = [];
    for (const c of comments) {
      if (c.fileId !== activeFile.id) continue;
      const from = decodeAnchor(c.from, doc);
      const to = decodeAnchor(c.to, doc);
      if (from == null || to == null) continue;
      ranges.push({ id: c.id, from: Math.min(from, to), to: Math.max(from, to), resolved: c.resolved });
    }
    return ranges;
  }, [comments, activeFile?.id, commentEpoch]);

  // ---- Compilation (see TypstWasmCompiler + pushEditsToCore) ---------------
  // There is no explicit compile step anymore: every edit is mirrored into the
  // compiler core, which recompiles by itself and pushes a `pages`
  // notification carrying the preview HTML (the bundled app's workflow).

  // Content change handler: edit flows through the collaborative document,
  // which both updates the UI and persists to the server as binary deltas,
  // and is mirrored into the compiler core for the live preview.
  const handleContentChange = (newVal: string) => {
    setFileContent(newVal);
    if (activeFile) {
      if (activeFile.content !== undefined) activeFile.content = newVal;
      void applyTextToDoc(activeFile, newVal);
    }
  };

  // Switch active file
  const handleSelectFile = (file: ProjectFile) => {
    const slash = file.name.lastIndexOf('/');
    setSelectedFolder(slash < 0 ? '' : file.name.slice(0, slash));
    setFolderSelected(false);
    setActiveFile(file);
  };

  // ---- File mutations (server API) ----------------------------------------

  /** Upload bytes via the file REST endpoint; returns the created File. */
  const uploadFileBytes = async (name: string, data: Blob | string): Promise<any> => {
    const res = await fetch(`/v1/files/${projectId}?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      body: data,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error?.message || `Upload failed (${res.status}).`);
    }
    return res.json();
  };

  const handleNewFile = async (path?: string, initialContent = '', select = true): Promise<ProjectFile | undefined> => {
    const fileName = path?.trim().replace(/^\/+/, '') ?? '';
    if (!fileName) return undefined;
    try {
      const created = await uploadFileBytes(fileName, initialContent);
      const newPFile: ProjectFile = {
        id: created.id,
        name: created.name,
        path: created.name,
        size: created.size || 0,
        content: created._seed ?? initialContent,
        modified: Date.now(),
        isMultiplayable: created.isMultiplayable ?? true,
        version: created.version || '1',
      };
      setFiles((prev) => [...prev, newPFile]);
      if (select) handleSelectFile(newPFile);
      showToast(`Created file "${fileName}".`);
      return newPFile;
    } catch (err: any) {
      showToast(err.message || 'Could not create the file.', true);
      return undefined;
    }
  };

  const hasManifest = files.some((f) => f.name === 'typst.toml');

  // "Package project": add a default typst.toml (what makes a project publishable).
  const handlePackageProject = () => {
    const entrypoint = previewedFile?.name ?? files.find((f) => f.name.endsWith('.typ'))?.name ?? 'main.typ';
    const name = projectTitle.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '') || 'my-package';
    void handleNewFile(
      'typst.toml',
      `[package]\nname = "${name}"\nversion = "0.1.0"\nentrypoint = "${entrypoint}"\n`,
    );
  };

  const isManifestActive = activeFile?.name === 'typst.toml';
  const [manifestRich, setManifestRich] = useState(true);

  const handleDeleteRelease = async (release: { name: string; version: string }) => {
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'DeletePackage',
          query: 'mutation DeletePackage($projectId: ID!, $name: String!, $version: String!) { deletePackage(projectId: $projectId, name: $name, version: $version) { name version } }',
          variables: { projectId, ...release },
        }),
      });
      const json = await res.json();
      if (json?.errors) throw new Error(json.errors[0]?.message || 'Failed to delete release.');
      showToast(`Deleted release ${release.name}:${release.version}`);
    } catch (err: any) {
      showToast(err.message || 'Failed to delete release.', true);
    }
  };

  const handlePublishPackage = async () => {
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'PublishPackage',
          query: 'mutation PublishPackage($projectId: ID!) { publishPackage(projectId: $projectId) { name version created } }',
          variables: { projectId },
        }),
      });
      const json = await res.json();
      const published = json?.data?.publishPackage;
      if (!published) throw new Error(json?.errors?.[0]?.message || 'Failed to publish package.');
      setReleaseNonce((n) => n + 1);
      showToast(`Published ${published.name}:${published.version}`);
    } catch (err: any) {
      showToast(err.message || 'Failed to publish package.', true);
    }
  };

  const promptNewFile = () => {
    const promptMsg = selectedFolder
      ? `Enter new file name inside "${selectedFolder}/" (e.g. chapter1.typ):`
      : 'Enter new file name (e.g. chapter1.typ, notes.typ):';
    const entered = prompt(promptMsg);
    if (!entered) return;
    const clean = entered.trim().replace(/^\/+/, '');
    const path = selectedFolder && !clean.startsWith(`${selectedFolder}/`) ? `${selectedFolder}/${clean}` : clean;
    void handleNewFile(path);
  };

  const handleUploadFiles = async (
    items: Array<{ file: File; relativePath: string }>,
    targetFolder?: string,
    emptyDirs: string[] = [],
  ) => {
    if (items.length === 0 && emptyDirs.length === 0) return;
    const prefix = targetFolder ? `${targetFolder.replace(/\/+$/, '')}/` : '';
    for (const dir of emptyDirs) {
      const fullDir = `${prefix}${dir.replace(/^\/+|\/+$/g, '')}`;
      if (fullDir) handleCreateFolder(fullDir);
    }
    const CONCURRENCY = 4;
    let uploaded = 0;
    let failed = 0;
    let lastError = '';
    let idx = 0;
    const worker = async () => {
      while (idx < items.length) {
        const item = items[idx++];
        const rel = item.relativePath.replace(/^\/+/, '');
        const finalName = `${prefix}${rel}`;
        try {
          await uploadFileBytes(finalName, item.file);
          uploaded++;
        } catch (err: any) {
          failed++;
          lastError = err?.message || `Could not upload "${rel}".`;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
    if (uploaded > 0) loadProject();
    if (failed === 0 && uploaded > 0) {
      showToast(uploaded === 1 ? `Uploaded "${prefix}${items[0].relativePath}".` : `Uploaded ${uploaded} files.`);
    } else if (failed > 0) {
      showToast(
        uploaded > 0
          ? `Uploaded ${uploaded} files, ${failed} failed: ${lastError}`
          : lastError || `Could not upload ${failed} file(s).`,
        true,
      );
    }
  };

  const handleDuplicateFile = async (file: ProjectFile) => {
    const dotIdx = file.name.lastIndexOf('.');
    const ext = dotIdx > -1 ? file.name.slice(dotIdx) : '';
    const base = dotIdx > -1 ? file.name.slice(0, dotIdx) : file.name;
    const copyName = `${base}-copy${ext}`;
    try {
      const content = file.content ?? '';
      const created = await uploadFileBytes(copyName, content);
      const newPFile: ProjectFile = {
        id: created.id,
        name: created.name,
        path: created.name,
        size: created.size || content.length,
        content: created._seed || content,
        modified: Date.now(),
        isMultiplayable: created.isMultiplayable ?? true,
        version: created.version || '1',
      };
      setFiles((prev) => [...prev, newPFile]);
      handleSelectFile(newPFile);
      showToast(`Duplicated file as "${copyName}".`);
    } catch (err: any) {
      showToast(err.message || 'Duplicate failed.', true);
    }
  };

  const handleMoveFile = async (file: ProjectFile, targetFolder: string) => {
    const basename = file.name.split('/').pop() || file.name;
    const newName = targetFolder ? `${targetFolder}/${basename}` : basename;
    if (newName === file.name) return;
    await handleRenameFile(file, newName);
  };

  const handleRenameFolder = async (oldFolderPath: string, newFolderPath: string) => {
    const affected = files.filter(
      (f) => f.name.startsWith(oldFolderPath + '/') || f.path?.startsWith(oldFolderPath + '/'),
    );
    try {
      const updates = affected.map((f) => {
        const relative = f.name.slice(oldFolderPath.length + 1);
        const nextName = newFolderPath ? `${newFolderPath}/${relative}` : relative;
        return { id: f.id, fileName: nextName };
      });
      if (updates.length) {
        await gql(
          'UpdatesFileMutation',
          `mutation UpdatesFileMutation($updates: [FileUpdates!]!) {
            updateFiles(updates: $updates) { id name }
          }`,
          { updates },
        );
      }
      setFolders((prev) => {
        const next = prev.map((f) => {
          if (f === oldFolderPath) return newFolderPath;
          if (f.startsWith(oldFolderPath + '/')) return newFolderPath + f.slice(oldFolderPath.length);
          return f;
        });
        try {
          localStorage.setItem(`typst:folders:${projectId}`, JSON.stringify(next));
        } catch {}
        return next;
      });
      setSelectedFolder((prev) => {
        if (prev === oldFolderPath || prev.startsWith(`${oldFolderPath}/`)) {
          return newFolderPath + prev.slice(oldFolderPath.length);
        }
        return prev;
      });
      setFiles((prev) =>
        prev.map((f) => {
          const u = updates.find((x) => x.id === f.id);
          return u ? { ...f, name: u.fileName, path: u.fileName } : f;
        }),
      );
      showToast(`Renamed folder to "${newFolderPath}".`);
    } catch (err: any) {
      showToast(err.message || 'Folder rename failed.', true);
    }
  };

  const handleDeleteFolder = async (folderPath: string) => {
    setFolders((prev) => {
      const next = prev.filter((f) => f !== folderPath && !f.startsWith(folderPath + '/'));
      try {
        localStorage.setItem(`typst:folders:${projectId}`, JSON.stringify(next));
      } catch {}
      return next;
    });
    setSelectedFolder((prev) => {
      if (prev === folderPath || prev.startsWith(`${folderPath}/`)) {
        return folderPath.slice(0, Math.max(0, folderPath.lastIndexOf('/')));
      }
      return prev;
    });
    if (selectedFolder === folderPath || selectedFolder.startsWith(`${folderPath}/`)) {
      setFolderSelected(folderPath.includes('/'));
    }

    const affected = files.filter((f) => f.name.startsWith(folderPath + '/') || f.path?.startsWith(folderPath + '/'));
    if (!affected.length) {
      showToast(`Deleted folder "${folderPath}".`);
      return;
    }
    try {
      const ids = affected.map((f) => f.id);
      const result = await gql<{ deleteFiles: string[] }>(
        'DeleteFilesMutation',
        `mutation DeleteFilesMutation($ids: [ID!]!) {
          deleteFiles(ids: $ids)
        }`,
        { ids },
      );
      if (!Array.isArray(result.deleteFiles) || ids.some((id) => !result.deleteFiles.includes(id))) {
        throw new Error('Some files could not be deleted. Refresh the project and try again.');
      }
      for (const f of affected) {
        docsRef.current.delete(f.id);
        docPromisesRef.current.delete(f.id);
        compilerRef.current?.deleteFile(f.name).catch(() => {});
      }
      const affectedIds = new Set(ids);
      const nextFiles = files.filter((f) => !affectedIds.has(f.id));
      setFiles(nextFiles);
      if (activeFile && affectedIds.has(activeFile.id)) {
        setActiveFile(nextFiles[0] ?? null);
        if (!nextFiles.length) setPreviewHtml(null);
      }
      showToast(`Deleted folder "${folderPath}" and ${affected.length} file(s).`);
    } catch (err: any) {
      showToast(err.message || 'Delete folder failed.', true);
    }
  };

  const handleRenameFile = async (file: ProjectFile, newName: string) => {
    try {
      await gql(
        'UpdatesFileMutation',
        `mutation UpdatesFileMutation($updates: [FileUpdates!]!) {
          updateFiles(updates: $updates) { id name }
        }`,
        { updates: [{ id: file.id, fileName: newName }] },
      );
      setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, name: newName, path: newName } : f)));
      if (activeFile?.id === file.id) {
        setActiveFile((prev) => (prev ? { ...prev, name: newName, path: newName } : null));
      }
      showToast(`Renamed file to "${newName}".`);
    } catch (err: any) {
      showToast(err.message || 'Rename failed.', true);
    }
  };

  const handleDeleteFile = async (file: ProjectFile) => {
    try {
      const result = await gql<{ deleteFiles: string[] }>(
        'DeleteFilesMutation',
        `mutation DeleteFilesMutation($ids: [ID!]!) {
          deleteFiles(ids: $ids)
        }`,
        { ids: [file.id] },
      );
      if (!Array.isArray(result.deleteFiles) || !result.deleteFiles.includes(file.id)) {
        throw new Error('File was not deleted. Refresh the project and try again.');
      }
      docsRef.current.delete(file.id);
      docPromisesRef.current.delete(file.id);
      const nextFiles = files.filter((f) => f.id !== file.id);
      if (!nextFiles.some((f) => f.name === file.name)) {
        compilerRef.current?.deleteFile(file.name).catch(() => {});
      }
      setFiles(nextFiles);
      if (activeFile?.id === file.id) {
        // Selecting the next file re-hydrates its document and re-syncs the core.
        setActiveFile(nextFiles[0] ?? null);
        if (!nextFiles.length) setPreviewHtml(null);
      }
      showToast(`Deleted "${file.name}".`);
    } catch (err: any) {
      showToast(err.message || 'Delete failed.', true);
    }
  };

  // ---- Project mutations ---------------------------------------------------

  const handleRenameProject = async (newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === projectTitle) return;
    try {
      await gql(
        'EditProject',
        `mutation EditProject($projectId: ID!, $name: String!) {
          updateProject(projectId: $projectId, name: $name) { id name }
        }`,
        { projectId, name: trimmed },
      );
      setProjectTitle(trimmed);
      showToast('Renamed project.');
    } catch (err: any) {
      showToast(err.message || 'Rename failed.', true);
    }
  };

  // Git pull handler
  const handleVcsPull = async () => {
    setIsPulling(true);
    try {
      await gql(
        'VcsPullMutation',
        `mutation VcsPullMutation($project: ID!) {
          vcsPull(project: $project) { deletedFiles { id } updatedBlobs { id } createdTwice { id } }
        }`,
        { project: projectId },
      );
      showToast('Successfully pulled latest changes from remote Git.');
      loadProject();
    } catch (err: any) {
      showToast(`Pull failed: ${err.message}`, true);
    } finally {
      setIsPulling(false);
    }
  };

  // Git disconnect
  const handleVcsDisconnect = async () => {
    try {
      await gql(
        'DisconnectVcsMutation',
        `mutation DisconnectVcsMutation($project: ID!) {
          disconnectVcs(project: $project)
        }`,
        { project: projectId },
      );
      setVcsInfo({ connected: false });
      showToast('Disconnected project from Git.');
    } catch (err: any) {
      showToast(`Error: ${err.message}`, true);
    }
  };

  // Delete project handler
  const handleDeleteProject = async () => {
    try {
      await gql(
        'DeleteProjectMutation',
        `mutation DeleteProjectMutation($id: ID!) {
          deleteProject(id: $id)
        }`,
        { id: projectId },
      );
    } catch {
      // even if the call failed we leave the editor; the dashboard reflects truth
    }
    onBack();
  };

  // ---- Export (compiled in-browser, like typst.app) ------------------------

  const exportAs = async (
    format: 'pdf' | 'png' | 'svg' | 'html',
    options?: {
      version?: string;
      standards?: string[];
      tagged?: boolean;
      pretty?: boolean;
      pageRange?: string;
      ppi?: number;
    },
  ) => {
    const target = previewedFile || activeFile;
    if (!target?.name.endsWith('.typ')) {
      showToast('Select a Typst file to export.', true);
      return;
    }
    setExporting(true);
    showToast(`Exporting ${format.toUpperCase()}...`);
    try {
      if (!compilerRef.current) throw new Error('Compiler is not running yet.');
      const base = projectTitle.replace(/\.[a-z]+$/i, '') || 'document';

      // Parse page ranges if supplied
      let ranges: Array<{ start: number; end: number }> | undefined ;
      const rangeStr = options?.pageRange;
      if (rangeStr && rangeStr !== 'all') {
        if (rangeStr === 'current') {
          const cur = (visiblePageRef.current ?? 0) + 1;
          ranges = [{ start: cur, end: cur }];
        } else {
          const parsed: Array<{ start: number; end: number }> = [];
          for (const part of rangeStr.split(',')) {
            const trimmed = part.trim();
            if (trimmed.includes('-')) {
              const [s, e] = trimmed.split('-').map((n) => parseInt(n.trim(), 10));
              if (!Number.isNaN(s) && !Number.isNaN(e)) parsed.push({ start: s, end: e });
            } else {
              const n = parseInt(trimmed, 10);
              if (!Number.isNaN(n)) parsed.push({ start: n, end: n });
            }
          }
          if (parsed.length > 0) ranges = parsed;
        }
      }

      // The core exports the live document (same as the bundled app's Export
      // menu) — PDF directly, PNG/SVG through the paged layout.
      const result = await compilerRef.current.exportDocument({
        format,
        ppi: options?.ppi ?? (format === 'png' ? 144 : 300),
        basename: base.toLowerCase().replace(/\s+/g, '-') || 'document',
        standards: options?.standards,
        tagged: options?.tagged,
        pretty: options?.pretty,
        ranges,
      });
      if (result.mime === 'application/zip') {
        downloadBytes(result.data, result.mime, `${base}.zip`);
        showToast(`Exported ${base}.zip.`);
      } else {
        const ext =
          format === 'pdf' ? 'pdf' : format === 'html' ? 'html' : result.mime === 'application/zip' ? 'zip' : format;
        downloadBytes(result.data, result.mime, `${base}.${ext}`);
        showToast(`Exported ${base}.${ext}.`);
      }
    } catch (err: any) {
      showToast(err.message || `Export failed: ${format.toUpperCase()}.`, true);
    } finally {
      setExporting(false);
    }
  };

  // Compiler diagnostics & misspellings aggregated for ImprovePanel.
  // Only render while the compiled file is still the open one: a stale list
  // must never re-slice its offsets into another document's content.
  const coreMatchesActive = compiledFileId !== null && compiledFileId === activeFile?.id;
  const misspellingItems = useMemo<MisspellingItem[]>(() => {
    if (!coreMatchesActive) return [];
    return misspellings.map((m, i) => {
      const textBefore = fileContent.slice(0, Math.min(m.start, fileContent.length));
      const line = textBefore.split('\n').length;
      const word = fileContent.slice(m.start, m.end);
      return {
        id: `spell-${i}-${m.start}`,
        fileName: activeFile?.name || 'main.typ',
        fileId: activeFile?.id,
        start: m.start,
        end: m.end,
        line,
        word,
      };
    });
  }, [coreMatchesActive, misspellings, fileContent, activeFile]);

  const compilerDiagnostics = useMemo<CompilerDiagnosticItem[]>(() => {
    if (!coreMatchesActive) return [];
    return lintDiags.map((diag, i) => {
      const textBefore = fileContent.slice(0, Math.min(diag.start, fileContent.length));
      const line = textBefore.split('\n').length;
      return {
        id: `lint-${i}`,
        severity: diag.severity === 'error' ? 'error' : 'warning',
        fileName: diag.path || activeFile?.name || 'main.typ',
        line,
        message: diag.message,
        start: diag.start,
        end: diag.end,
      };
    });
  }, [lintDiags, fileContent, activeFile]);

  const improveComments = useMemo<ImproveCommentItem[]>(() => {
    return comments
      .filter((c) => !c.resolved)
      .map((c) => {
        let line = 1;
        const doc = docsRef.current.get(c.fileId);
        if (doc && c.from) {
          const idx = decodeAnchor(c.from, doc);
          if (idx != null) {
            line = doc.getText('text').toString().slice(0, idx).split('\n').length;
          }
        }
        const file = files.find((f) => f.id === c.fileId);
        return {
          id: c.id,
          fileId: c.fileId,
          fileName: file?.name || 'main.typ',
          authorName: c.createdBy?.name || 'Peer',
          created: c.created,
          line,
          content: c.content,
          resolved: c.resolved,
          replies: (c.replies ?? []).map((r) => ({
            id: r.id,
            authorName: r.createdBy?.name || 'Peer',
            created: r.created,
            content: r.content,
          })),
        };
      });
  }, [comments, files]);

  const handleApplyFix = useCallback(
    (fileName: string, start: number, end: number, replacement: string, word?: string) => {
      // Spell rows always describe the ACTIVE file (diagnostics are tagged
      // with the compiled file), so never dispatch into another document.
      if (fileName && activeFile && fileName !== activeFile.name) return;
      const view = editorViewRef.current;
      if (view && !view.state.readOnly) {
        const docText = view.state.doc.toString();
        let from = start;
        let to = end;
        if (docText.slice(from, to) !== word) {
          // Offsets went stale (the document changed since the compile):
          // re-locate the word instead of splicing at the wrong range —
          // this guard is what keeps a fix from ever damaging user text.
          if (!word) return;
          const idx = docText.indexOf(word);
          if (idx < 0) return;
          from = idx;
          to = idx + word.length;
        }
        view.dispatch({
          changes: { from, to, insert: replacement },
          selection: { anchor: from + replacement.length },
          scrollIntoView: true,
        });
        view.focus();
      } else {
        const target = activeFile;
        if (!target) return;
        const old = target.content || '';
        if (old.slice(start, end) !== word) {
          if (!word) return;
          const idx = old.indexOf(word);
          if (idx < 0) return;
          start = idx;
          end = idx + word.length;
        }
        const updated = old.slice(0, start) + replacement + old.slice(end);
        handleContentChange(updated);
      }
    },
    [activeFile, handleContentChange],
  );

  const handleAddToDictionary = useCallback(
    (word: string) => {
      spellCheckerRef.current?.add(word);
      if (compilerRef.current) {
        compilerRef.current.configureSpellCheckEarly(spellcheckEnabled, spellCheckerRef.current?.words() ?? []);
      }
      const current = fileContent;
      handleContentChange(current);
    },
    [spellcheckEnabled, fileContent, handleContentChange],
  );

  const diagnosticItems = useMemo<DiagnosticItem[]>(() => {
    const items: DiagnosticItem[] = [];
    if (coreMatchesActive)
      lintDiags.forEach((diag, i) => {
        const textBefore = fileContent.slice(0, Math.min(diag.start, fileContent.length));
        const line = textBefore.split('\n').length;
        items.push({
          id: `lint-${i}`,
          kind: diag.severity === 'error' ? 'error' : 'warning',
          fileName: diag.path || activeFile?.name || 'main.typ',
          line,
          message: diag.message,
        });
      });
    if (coreMatchesActive) {
      misspellings.forEach((m, i) => {
        const textBefore = fileContent.slice(0, Math.min(m.start, fileContent.length));
        const line = textBefore.split('\n').length;
        const word = fileContent.slice(m.start, m.end);
        items.push({
          id: `spell-${i}`,
          kind: 'spell',
          fileName: activeFile?.name || 'main.typ',
          line,
          message: `Misspelled: "${word}"`,
        });
      });
    }
    comments.forEach((c) => {
      if (!c.resolved) {
        const targetFile = files.find((f) => f.id === c.fileId);
        items.push({
          id: `comment-${c.id}`,
          kind: 'comment',
          fileName: targetFile?.name || 'document',
          line: 1,
          message: c.content || 'Unresolved comment',
        });
      }
    });
    return items;
  }, [coreMatchesActive, lintDiags, misspellings, comments, fileContent, activeFile, files]);

  /** Zip every project file's live content and download it. */
  const downloadProjectZip = async () => {
    setExporting(true);
    try {
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      for (const file of files) {
        if (file.isMultiplayable) {
          const doc = await docForFile(file);
          entries.push({ name: file.name, data: new TextEncoder().encode(doc.getText('text').toString()) });
        } else {
          const res = await fetch(`/v1/files/${projectId}/${file.id}`);
          if (res.ok) entries.push({ name: file.name, data: new Uint8Array(await res.arrayBuffer()) });
        }
      }
      const zip = createZip(entries);
      const base = projectTitle.replace(/\.[a-z]+$/i, '') || 'project';
      downloadBytes(zip, 'application/zip', `${base}.zip`);
      showToast(`Downloaded ${base}.zip.`);
    } catch (err: any) {
      showToast(err.message || 'Could not build the archive.', true);
    } finally {
      setExporting(false);
    }
  };

  // Outline heading: move the caret and scroll the editor.
  const handleSelectHeading = (line: number) => {
    setScrollRequest((prev) => ({ line, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  // Spellcheck toggles (mirrors the bundled app's disableSpellcheck /
  // addWordToDictionary): disabling hides squiggles and stops flagging;
  // adding a word re-syncs the file so the core re-runs its spellcheck pass.
  const disableSpellcheck = useCallback(() => {
    setSpellcheckEnabled(false);
    if (spellCheckerRef.current) spellCheckerRef.current.enabled = false;
    showToast('Spellcheck disabled.');
  }, [showToast]);

  const addSpellWord = (word: string) => {
    spellCheckerRef.current?.add(word);
    const newWords = spellCheckerRef.current?.words() ?? [];
    setPersonalDictionary(newWords);
    const comp = compilerRef.current;
    if (comp && activeFile) {
      // Hand the grown dictionary to the core, then re-sync so the spellcheck
      // pass re-runs and the squiggle clears.
      void comp.configureSpellCheck(spellcheckEnabled, newWords);
      void comp.syncFile(activeFile.name, fileContent);
    }
  };

  const handleUpdatePersonalDictionary = (newWords: string[]) => {
    setPersonalDictionary(newWords);
    spellCheckerRef.current?.updatePersonalDictionary(newWords);
    const comp = compilerRef.current;
    if (comp) {
      void comp.configureSpellCheck(spellcheckEnabled, newWords);
      if (activeFile) {
        void comp.syncFile(activeFile.name, fileContent);
      }
    }
  };

  const updateCompilerFeatures = useCallback(
    async (htmlEnabled: boolean, a11yEnabled: boolean, targetMode?: 'paged' | 'html') => {
      const features: string[] = [];
      if (htmlEnabled) features.push('html');
      if (a11yEnabled) features.push('a11y-extras');

      const effectiveTarget = targetMode ?? (htmlEnabled ? previewMode : 'paged');
      if (effectiveTarget !== previewMode) {
        setPreviewMode(effectiveTarget);
      }

      const comp = compilerRef.current;
      if (comp) {
        await comp.setFeatures(features);
        if (effectiveTarget !== comp.getPreviewMode()) {
          await comp.setPreviewMode(effectiveTarget);
        }
        const active = activeFileRef.current;
        if (active) {
          await comp.forceRecompile(active.name, fileContent);
        }
        const html = comp.getPreviewHtml();
        if (html) setPreviewHtml(html);
        updatePageMetas(comp);
      }
    },
    [previewMode, fileContent],
  );

  const handleHtmlExportChange = useCallback(
    (enabled: boolean) => {
      setHtmlExportEnabled(enabled);
      localStorage.setItem('typst:feature-html', enabled.toString());
      const nextMode = enabled ? 'html' : 'paged';
      void updateCompilerFeatures(enabled, accessibilityExtras, nextMode);
    },
    [accessibilityExtras, updateCompilerFeatures],
  );

  const handleAccessibilityExtrasChange = useCallback(
    (enabled: boolean) => {
      setAccessibilityExtras(enabled);
      localStorage.setItem('typst:accessibility-extras', enabled.toString());
      void updateCompilerFeatures(htmlExportEnabled, enabled);
    },
    [htmlExportEnabled, updateCompilerFeatures],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const modKey = isMac ? e.metaKey : e.ctrlKey;

      if (modKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        if (disableSaveShortcut) {
          e.preventDefault();
          showToast('Typst automatically saves your changes.');
        }
        return;
      }

      if (modKey && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void exportAs('pdf');
        return;
      }

      if (modKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        promptNewFile();
        return;
      }

      if (modKey && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setActivePanel('search');
        return;
      }

      if (modKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (editorViewRef.current) {
          openSearchPanel(editorViewRef.current);
        }
        return;
      }

      if (modKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        if (editorViewRef.current) {
          openSearchPanel(editorViewRef.current);
        }
        return;
      }

      if (modKey && e.shiftKey && e.key === 'Enter') {
        e.preventDefault();
        // ⇧⌘⌥⏎ is the bundled app's "Present from current slide" (the plain
        // ⇧⌘⏎ Present starts from the beginning).
        if (e.altKey) startPresentation(visiblePageRef.current);
        else startPresentation(0);
        return;
      }

      if (e.key === 'F2' && activeFile) {
        e.preventDefault();
        const newName = prompt('Rename file:', activeFile.name);
        if (newName && newName !== activeFile.name) {
          void handleRenameFile(activeFile, newName);
        }
        return;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [projectId, activeFile, fileContent, projectTitle, selectedFolder]);

  if (loading) {
    return (
      <div className="typst-editor-workspace">
        <div className="typst-editor-loading">
          <div className="typst-spinner-circle" />
          <span>Opening {projectTitle}...</span>
        </div>
      </div>
    );
  }

  if (loadFailure) {
    return (
      <div className="typst-editor-workspace">
        <div className="typst-error-boundary" role="alert" style={{ justifyContent: 'center', minHeight: '100%' }}>
          <h2>Could not open project</h2>
          <p>{loadFailure}</p>
          <pre className="typst-error-message">{projectId}</pre>
          {onBack && (
            <div className="typst-error-actions">
              <Button variant="primary" onClick={onBack}>
                Back to projects
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (isPopup) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--layer-2)',
        }}
      >
        <PreviewPane
          previewHtml={previewHtml}
          previewMode={previewMode}
          onPreviewModeChange={handlePreviewModeChange}
          pages={pageMetas}
          revision={previewRev}
          renderPage={renderPreviewPage}
          pageFingerprints={getPreviewPageFingerprints}
          getCursorPositions={getPreviewCursorPositions}
          onPreviewClick={handlePreviewClick}
          onPopupClick={popupOnly ? undefined : returnPreviewToMain}
          popupTitle="Show preview in main window"
          onShareClick={() => setShowShareModal(true)}
          onExportPdf={(opts) => void exportAs('pdf', opts)}
          onExportPng={(opts) => void exportAs('png', opts)}
          onExportSvg={(opts) => void exportAs('svg', opts)}
          onExportHtml={(opts) => void exportAs('html', opts)}
          htmlExportEnabled={htmlExportEnabled}
          onDownloadZip={() => void downloadProjectZip()}
          projectId={projectId}
          onPresent={startPresentation}
          onVisiblePageChange={(i) => {
            visiblePageRef.current = i;
          }}
        />
      </div>
    );
  }

  return (
    <AppShell
      className="typst-editor-workspace"
      onBack={onBack}
      header={
        /* Topbar matching typst.app */
        <EditorTopbar
          documentTitle={projectTitle}
          onTitleChange={handleRenameProject}
          vcsBranch={vcsInfo.branch}
          vcsAheadCommits={vcsInfo.aheadCommits}
          vcsBehindCommits={vcsInfo.behindCommits}
          currentUser={currentUser}
          peers={groupPeers(peers)}
          onPeerClick={handleJumpToPeer}
          onBack={onBack}
          onNewFile={promptNewFile}
          onUploadFile={() => {
            const input = document.createElement('input');
            input.type = 'file';
            input.multiple = true;
            input.onchange = (e: Event) => {
              const items = collectInputFiles((e.target as HTMLInputElement | null)?.files ?? null);
              if (items.length > 0) void handleUploadFiles(items, selectedFolder || undefined);
            };
            input.click();
          }}
          onRenameActiveFile={() => {
            if (activeFile) {
              const newName = prompt('Rename file:', activeFile.name);
              if (newName && newName !== activeFile.name) {
                void handleRenameFile(activeFile, newName);
              }
            }
          }}
          onDeleteActiveFile={activeFile && files.length > 1 ? () => handleDeleteFile(activeFile) : undefined}
          hasManifest={hasManifest}
          onPackageProject={handlePackageProject}
          onPublishPackage={() => void handlePublishPackage()}
          onQuickExportPdf={() => void exportAs('pdf')}
          onOpenExportModal={(section) => {
            setExportSection(section || 'pdf');
            setShowExportModal(true);
          }}
          onDownloadZip={() => void downloadProjectZip()}
          onFind={() => {
            if (editorViewRef.current) {
              openSearchPanel(editorViewRef.current);
            }
          }}
          onReplace={() => {
            if (editorViewRef.current) {
              openSearchPanel(editorViewRef.current);
            }
          }}
          onFindInProject={() => setActivePanel('search')}
          onSelectPanel={setActivePanel}
          onStartPresentation={(opts) =>
            startPresentation(opts?.fromCurrent ? visiblePageRef.current : 0, opts?.speaker ? 'speaker' : 'present')
          }
          onOpenSettings={() => setActivePanel('settings')}
          onOpenAbout={() => setShowAboutModal(true)}
          onOpenTips={() => setShowTipsModal(true)}
          onRestartCompiler={() => {
            showToast('Compiler restarted.');
            // Bumping the nonce tears the old core down (effect cleanup) and
            // boots a fresh one; the hydration effect then rebuilds its project.
            coreLoadedRef.current = null;
            setCoreNonce((n) => n + 1);
          }}
          onVcsPushClick={() => setShowVcsPushModal(true)}
          onVcsPullClick={handleVcsPull}
          isPulling={isPulling}
        />
      }
      aside={
        /* Leftmost Sidebar Rail */
        <SidebarRail
          activePanel={activePanel}
          onSelectPanel={setActivePanel}
          errorCount={
            compilerDiagnostics.filter((d) => d.severity === 'error').length +
            (compileError && compilerDiagnostics.length === 0 ? 1 : 0)
          }
          warningCount={compilerDiagnostics.filter((d) => d.severity === 'warning').length}
          commentCount={comments.filter((c) => !c.resolved).length}
        />
      }
    >
      {/* Main Workspace Layout */}
      <div className="typst-editor-main">
        {/* Expandable Side Panel */}
        {activePanel === 'files' && (
          <FileTree
            files={files}
            folders={folders}
            projectId={projectId}
            activeFileId={activeFile?.id}
            selectedFolder={selectedFolder}
            folderSelected={folderSelected}
            onSelectFolder={(path) => {
              setSelectedFolder(path);
              setFolderSelected(Boolean(path));
            }}
            previewedFileId={previewedFile?.id}
            onSetPreviewedFile={handleSetPreviewedFile}
            onSelectFile={handleSelectFile}
            onNewFile={handleNewFile}
            onNewFolder={handleCreateFolder}
            onDeleteFile={handleDeleteFile}
            onRenameFile={handleRenameFile}
            onDuplicateFile={handleDuplicateFile}
            onUploadFiles={handleUploadFiles}
            onMoveFile={handleMoveFile}
            onRenameFolder={handleRenameFolder}
            onDeleteFolder={handleDeleteFolder}
            onInsertReference={() => setShowInsertBibModal(true)}
          />
        )}

        {activePanel === 'search' && (
          <SearchPanel
            files={files}
            activeFileId={activeFile?.id}
            onSelectResult={(file, line) => {
              handleSelectFile(file);
              handleSelectHeading(line);
            }}
            onUpdateFileContent={handleUpdateFileContent}
            showLineNumbers={showSearchLineNumbers}
          />
        )}

        {activePanel === 'outline' && (
          <OutlinePanel
            content={fileContent}
            entries={coreOutline
              .filter((e) => !e.source?.path || e.source.path === (activeFile?.name || 'main.typ'))
              .map((e) => ({ title: e.title, level: e.level, offset: e.source?.range?.start ?? 0 }))}
            onSelectHeading={handleSelectHeading}
          />
        )}

        {activePanel === 'improve' && (
          <ImprovePanel
            comments={improveComments}
            misspellings={misspellingItems}
            compilerDiagnostics={compilerDiagnostics}
            diagnostics={diagnosticItems}
            compileError={compileError}
            spellChecker={spellCheckerRef.current}
            activeFileName={activeFile?.name || 'main.typ'}
            onSelectDiagnostic={(fName, line, start, end) => {
              const f = files.find((x) => x.name === fName);
              if (f && f.id !== activeFile?.id) {
                handleSelectFile(f);
              }
              if (typeof start === 'number' && editorViewRef.current) {
                editorViewRef.current.dispatch({
                  selection: { anchor: start, head: typeof end === 'number' ? end : start },
                  scrollIntoView: true,
                });
                editorViewRef.current.focus();
              } else {
                handleSelectHeading(line);
              }
            }}
            onApplyFix={handleApplyFix}
            onAddToDictionary={handleAddToDictionary}
            onResolveComment={(id) => void handleResolveComment(id, true)}
            onDeleteComment={(id) => void handleDeleteComment(id)}
            onReplyComment={(id, content) => void handleReply(id, content)}
            onJumpToComment={(item) => {
              const raw = comments.find((c) => c.id === item.id);
              if (raw) handleJumpToComment(raw);
            }}
          />
        )}

        {activePanel === 'settings' && (
          <ProjectSettingsPanel
            projectId={projectId}
            projectName={projectTitle}
            onProjectNameChange={handleRenameProject}
            compilerVersion={compilerVersion}
            onCompilerVersionChange={setCompilerVersion}
            files={files}
            previewedFileId={previewedFile?.id}
            onPreviewedFileChange={(id) => {
              const f = files.find((x) => x.id === id);
              if (f) handleSetPreviewedFile(f);
            }}
            vcsInfo={vcsInfo}
            onOpenConnectVcs={() => setShowConnectVcsModal(true)}
            onDisconnectVcs={handleVcsDisconnect}
            onDeleteProject={handleDeleteProject}
            showToast={showToast}
            fontSize={editorFontSize}
            onFontSizeChange={setEditorFontSize}
            lineNumbers={editorLineNumbers}
            onLineNumbersChange={setEditorLineNumbers}
            fontFamily={editorFontFamily}
            onFontFamilyChange={setEditorFontFamily}
            vimMode={editorVimMode}
            onVimModeChange={setEditorVimMode}
            writingDirection={editorWritingDirection}
            onWritingDirectionChange={setEditorWritingDirection}
            enableSpellcheck={spellcheckEnabled}
            onSpellcheckChange={(en) => {
              setSpellcheckEnabled(en);
              if (spellCheckerRef.current) spellCheckerRef.current.enabled = en;
            }}
            previewMode={previewMode}
            onPreviewModeChange={handlePreviewModeChange}
            htmlExport={htmlExportEnabled}
            onHtmlExportChange={handleHtmlExportChange}
            showSearchLineNumbers={showSearchLineNumbers}
            onShowSearchLineNumbersChange={setShowSearchLineNumbers}
            disableSaveShortcut={disableSaveShortcut}
            onDisableSaveShortcutChange={setDisableSaveShortcut}
            accessibilityExtras={accessibilityExtras}
            onAccessibilityExtrasChange={handleAccessibilityExtrasChange}
            onOpenDictionary={() => setShowDictionaryModal(true)}
          />
        )}

        {activePanel === 'history' && <HistoryFilesPanel controller={history} />}

        {/* Center: Code Editor */}
        <div className={`typst-editor-center${isManifestActive ? ' has-manifest-bar' : ''}`}>
          {/* The whole editor pipeline (rendering, highlighting, spellcheck,
              outline, completions) runs on the WASM core — if its boot ever
              fails, or the engine reports a crash, say so loudly with a way
              out instead of leaving a normal-looking app with everything
              silently dead. */}
          {(coreBootError || coreCrash) && (
            <div className="core-boot-banner" role="alert">
              <div>
                <div className="error-title">
                  {coreCrash && !coreBootError ? 'The Typst compiler stopped' : 'The Typst compiler failed to start'}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{coreBootError ?? coreCrash}</div>
              </div>
              <button
                type="button"
                className="typst-ctl typst-ctl-boxed"
                onClick={() => {
                  coreLoadedRef.current = null;
                  setCoreNonce((n) => n + 1);
                }}
              >
                Retry
              </button>
            </div>
          )}
          {isManifestActive && (
            <>
              <ManifestToolbar
                manifest={fileContent}
                files={files.map((f) => f.name)}
                rich={manifestRich}
                onToggleRich={() => setManifestRich((v) => !v)}
                onPublish={handlePublishPackage}
              />
              {manifestRich && (
                <ManifestForm
                  manifest={fileContent}
                  projectId={projectId}
                  files={files.map((f) => f.name)}
                  folders={folders}
                  releaseNonce={releaseNonce}
                  onToggleRich={() => setManifestRich(false)}
                  onCreateFolder={handleCreateFolder}
                  onCreateFile={async (path, content) => {
                    const created = await handleNewFile(path, content, false);
                    if (created) handleSetPreviewedFile(created);
                  }}
                  onChange={handleContentChange}
                  onDeleteRelease={handleDeleteRelease}
                />
              )}
            </>
          )}
          {activeFile?.magicKind && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '6px 12px',
                fontSize: 12,
                background: 'var(--layer-2, #f4f5f7)',
                borderBottom: '1px solid var(--border-secondary, #dcdfe4)',
                color: 'var(--text-secondary)',
              }}
            >
              <span>
                Read-only — synced with{' '}
                <strong>
                  {activeFile.magicKind === 'ZOTERO'
                    ? 'Zotero'
                    : activeFile.magicKind === 'MENDELEY'
                      ? 'Mendeley'
                      : 'remote source'}
                </strong>
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="typst-ctl"
                  style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                  onClick={async () => {
                    try {
                      const res = await gql<any>(
                        'ForceMagicFileSyncMutation',
                        'mutation ForceMagicFileSyncMutation($project: ID!, $id: ID!) { forceMagicFileSync(project: $project, id: $id) { id lastChange { date } } }',
                        { project: projectId, id: activeFile.id },
                      );
                      if (res.errors?.length) throw new Error(res.errors[0].message);
                      showToast('Synced bibliography.');
                      loadProject();
                    } catch (err: any) {
                      showToast(err?.message || 'Sync failed', true);
                    }
                  }}
                >
                  Sync file now
                </button>
                <button
                  type="button"
                  className="typst-ctl"
                  style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                  onClick={async () => {
                    try {
                      const res = await gql<any>(
                        'DisenchantFileMutation',
                        'mutation DisenchantFileMutation($project: ID!, $id: ID!) { disenchantFile(project: $project, id: $id) { id magicKind } }',
                        { project: projectId, id: activeFile.id },
                      );
                      if (res.errors?.length) throw new Error(res.errors[0].message);
                      showToast('Disconnected file; it is now editable.');
                      loadProject();
                    } catch (err: any) {
                      showToast(err?.message || 'Failed to disconnect file', true);
                    }
                  }}
                >
                  Disconnect
                </button>
              </div>
            </div>
          )}
          <CodeEditor
            value={fileContent}
            onChange={handleContentChange}
            fileName={activeFile?.name || 'main.typ'}
            isTypst={(activeFile?.name || 'main.typ').endsWith('.typ')}
            readOnly={Boolean(activeFile?.magicKind)}
            compiler={compiler}
            scrollRequest={scrollRequest}
            remoteCursors={remoteCursors}
            onCaretChange={handleCaretChange}
            comments={comments}
            commentRanges={commentRanges}
            onReplyComment={(id, content) => void handleReply(id, content)}
            onResolveComment={(id, resolved) => void handleResolveComment(id, resolved)}
            onDeleteComment={(id) => void handleDeleteComment(id)}
            activePanel={activePanel}
            onFocusCommentInPanel={() => {
              setActivePanel('improve');
            }}
            onCommentFromSelection={handleCommentFromSelection}
            // the comment is written in a tooltip at the text it is about, while there is one to write
            commentComposer={pendingAnchor && pendingAnchor.fileId === activeFile?.id ? pendingAnchor : null}
            onCreateComment={(content) => void handleCreateComment(content)}
            onDismissComposer={() => setPendingAnchor(null)}
            misspellings={coreMatchesActive ? misspellings : []}
            lintDiagnostics={coreMatchesActive ? lintDiags : []}
            viewRef={editorViewRef}
            fontSize={editorFontSize}
            lineNumbers={editorLineNumbers}
            fontFamily={editorFontFamily}
            vimMode={editorVimMode}
            writingDirection={editorWritingDirection}
            spellcheck={{
              enabled: spellcheckEnabled,
              suggest: (word, lang, region) =>
                spellCheckerRef.current?.suggest(word, lang, region) ?? Promise.resolve([]),
              addWord: addSpellWord,
              disable: disableSpellcheck,
            }}
          />

          {/* Version history diff: a read-only overlay ON TOP of the live
              editor (never unmounting it), so leaving history restores the
              editor with its scroll and cursor exactly as they were. */}
          {historyActive && history.focusVid && <HistoryDiffOverlay controller={history} />}
          {/* The preview is in its popup: say so, and offer to take it back. */}
          {previewInPopup && (
            <button type="button" className="preview-return-btn" onClick={takePreviewBack} title="Close the popup and show the preview here">
              Preview is in a popup · show it here
            </button>
          )}
        </div>

        {/* Right: Live Preview (paged canvases by default, HTML on demand).
            While browsing history the slot shows the version cards instead —
            but the pane stays MOUNTED underneath (hidden, not unmounted):
            remounting it flashed 'No preview yet' and repainted every page
            on the way back. The wrapper is display:contents when visible so
            the flex row lays the pane out exactly as before. */}
        {/* — and the same while the preview is shown in its popup window. */}
        <div style={{ display: historyActive || previewInPopup ? 'none' : 'contents' }}>
          <PreviewPane
            previewHtml={previewHtml}
            previewMode={previewMode}
            onPreviewModeChange={handlePreviewModeChange}
            pages={pageMetas}
            revision={previewRev}
            renderPage={renderPreviewPage}
            pageFingerprints={getPreviewPageFingerprints}
            getCursorPositions={getPreviewCursorPositions}
            onPreviewClick={handlePreviewClick}
            onPopupClick={openPreviewPopup}
            onShareClick={() => setShowShareModal(true)}
            width={previewWidth}
            onResizeDelta={handlePreviewResize}
            onResizeEnd={handlePreviewResizeEnd}
            onResizeReset={handlePreviewResizeReset}
            onExportPdf={(opts) => void exportAs('pdf', opts)}
            onExportPng={(opts) => void exportAs('png', opts)}
            onExportSvg={(opts) => void exportAs('svg', opts)}
            onExportHtml={(opts) => void exportAs('html', opts)}
            htmlExportEnabled={htmlExportEnabled}
            onDownloadZip={() => void downloadProjectZip()}
            onOpenSettings={() => setActivePanel('settings')}
            onOpenExportModal={(section) => {
              setExportSection(section || 'pdf');
              setShowExportModal(true);
            }}
            projectId={projectId}
            onPresent={startPresentation}
            onSpeakerMode={(page) => startPresentation(page, 'speaker')}
            onVisiblePageChange={(i) => {
              visiblePageRef.current = i;
            }}
            hidden={historyActive}
          />
        </div>
        {historyActive && <HistoryVersionsPanel controller={history} />}
      </div>

      {/* Fullscreen slideshow (the bundled app's PresentationPanel). Mounted
          at the workspace root so it covers panels, topbar and modals. */}
      {isPresentation && (
        <Presentation
          pages={pageMetas}
          renderPage={renderPreviewPage}
          htmlMode={previewMode === 'html'}
          startPage={presentationStart}
          speaker={presentationMode === 'speaker'}
          evalNotes={evalSpeakerNotes}
          onEnd={() => setIsPresentation(false)}
        />
      )}

      {/* Modals */}
      <VcsPushModal
        isOpen={showVcsPushModal}
        onClose={() => setShowVcsPushModal(false)}
        projectId={projectId}
        branch={vcsInfo.branch || 'main'}
        onSuccess={loadProject}
        showToast={showToast}
      />

      <ConnectVcsModal
        isOpen={showConnectVcsModal}
        onClose={() => setShowConnectVcsModal(false)}
        projectId={projectId}
        onSuccess={loadProject}
        showToast={showToast}
      />

      <InsertBibliographyModal
        isOpen={showInsertBibModal}
        onClose={() => setShowInsertBibModal(false)}
        projectId={projectId}
        showToast={showToast}
        onInsert={(bibFile) => {
          const view = editorViewRef.current;
          const insert = `#bibliography("${bibFile}")\n`;
          if (view) {
            const at = view.state.selection.main.head;
            view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
            view.focus();
          } else {
            showToast(`Created ${bibFile}. Add #bibliography("${bibFile}") to cite it.`);
          }
        }}
      />

      <ShareModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        projectId={projectId}
        projectName={projectTitle}
        showToast={showToast}
        shareLinks={shareLinks}
        onShareLinksChange={handleShareLinksChange}
        sharedPackages={sharedPackages}
        onSharedPackagesChange={handleSharedPackagesChange}
        members={projectMembers}
        onUpdateMember={handleUpdateMember}
        onRemoveMember={handleRemoveMember}
        onDeleteInvitation={handleDeleteInvitation}
      />

      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        projectName={projectTitle}
        defaultSection={exportSection}
        exporting={exporting}
        onExportPdf={(opts) => void exportAs('pdf', opts)}
        onExportPng={(opts) => void exportAs('png', opts)}
        onExportSvg={(opts) => void exportAs('svg', opts)}
        onExportHtml={(opts) => void exportAs('html', opts)}
        htmlExportEnabled={htmlExportEnabled}
        onDownloadZip={() => void downloadProjectZip()}
        onOpenSettings={() => setActivePanel('settings')}
        previewMode={previewMode}
        onSetPreviewMode={handlePreviewModeChange}
      />

      <AboutModal isOpen={showAboutModal} onClose={() => setShowAboutModal(false)} compilerVersion={compilerVersion} />

      <TipsModal isOpen={showTipsModal} onClose={() => setShowTipsModal(false)} />

      <DictionaryModal
        isOpen={showDictionaryModal}
        onClose={() => setShowDictionaryModal(false)}
        words={personalDictionary}
        onUpdateWords={handleUpdatePersonalDictionary}
      />

      {/* Toast Notifications */}
      <div className="typst-toast-container">
        {toasts.map((t) => (
          <div key={t.id} className={`typst-toast ${t.isError ? 'is-error' : ''}`}>
            {t.isError ? (
              <TriangleAlert size={13} style={{ verticalAlign: '-2px', marginRight: 6, flex: 'none' }} />
            ) : (
              <Check size={14} style={{ verticalAlign: '-2px', marginRight: 6, flex: 'none' }} />
            )}
            {t.message}
          </div>
        ))}
      </div>
    </AppShell>
  );
};
