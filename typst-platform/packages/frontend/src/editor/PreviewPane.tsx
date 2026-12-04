import { Check, ChevronDown, Crosshair, Download, Minus, MonitorSpeaker, Play, Plus } from 'lucide-react';
import { ColumnHandle } from '../components/ColumnResize.js';
import { useMenuClose } from '../components/Menu.js';
import { ExportMenu } from './ExportMenu.js';
import { createDebouncedThumbnailUploader } from './services/thumbnailService.js';
import '../components/Controls.css';
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './PreviewPane.css';

/**
 * A jump position produced by the core (`jumpFromCursor`), filtered to the
 * `html` kind: a path of child indexes through the preview document plus an
 * optional character offset inside the target element.
 */
export interface PreviewPosition {
  kind: string;
  element?: number[];
  inner?: { kind: string; character?: number } | null;
  /** Paged-kind positions: page index + point in pt (canvas coordinates). */
  index?: number;
  x?: number;
  y?: number;
}

/** Metadata for one paged-layout page (the core's `pages` notification). */
export interface PageMeta {
  width: number;
  height: number;
}

/** Rasterized page pixels from the core's `render` op (RGBA at `zoom` px/pt). */
export interface PagePixels {
  data: Uint8Array;
  width: number;
  height: number;
}

/** Preview pipeline: paged paper sheets (default) or the HTML document. */
export type PreviewMode = 'paged' | 'html';

/** Payload describing a click inside the preview (`jumpFromClick`): an html
 * element path + character offset in HTML mode, or a page point (in pt) on
 * the paged canvas. */
export type PreviewClickPayload =
  | { kind: 'html'; element: number[]; inner: { kind: string; character?: number } | null }
  | { kind: 'paged'; index: number; x: number; y: number };

/** Where a preview click landed in the source. */
export interface SourceJump {
  kind: string;
  path?: string;
  pos?: number;
  url?: string;
  index?: number;
  page?: number;
  x?: number;
  y?: number;
}

/** Jump options the pane may pass through (the bundled app's html frame
 * starts resolving immediately, applies the jump after a 200ms floor, and
 * cancels it when a newer click supersedes the request). */
export interface PreviewClickOptions {
  signal?: AbortSignal;
  minDelayMs?: number;
}

export interface PreviewPaneProps {
  /** The rendered document HTML pushed by the compiler core (HTML mode).
   * Written into a persistent iframe (head → contentDocument.head, body →
   * contentDocument.body) exactly like the bundled app's HtmlFrame — never
   * via srcdoc, which would rebuild the document (and reset scroll) on every
   * keystroke. */
  previewHtml: string | null;
  /** Active preview pipeline. `paged` (the bundled app's default) renders
   * each page of the paged layout as a canvas via the core's `render` op;
   * `html` is the opt-in HtmlFrame document. */
  previewMode: PreviewMode;
  /** Switch the preview pipeline (the bundled app's Preview mode setting). */
  onPreviewModeChange?: (mode: PreviewMode) => void;
  /** Page geometry from the last paged compile (`pages` notification). */
  pages: PageMeta[];
  /**
   * Compile revision: bumped by the editor on every `pages` notification.
   * Dirty flags re-arm when THIS changes (a real compile) — not when the
   * `pages` array identity changes, which duplicate metas updates used to
   * trigger (boot-time double raster of the visible band).
   */
  revision?: number;
  /** Rasterize one page (the core's `render` op) for the paged view. */
  renderPage?: (index: number, zoom: number) => Promise<PagePixels | null>;
  /**
   * Fingerprints of what the given pages' rasters draw, in the latest
   * document: while a page's is unchanged, its pixels cannot have moved,
   * so the page is not rasterized again. The core hashes a page when it
   * is asked, so the pane asks only about the pages in view. Absent (or
   * answering null) — then pages always re-render.
   */
  pageFingerprints?: (pages: number[]) => Promise<Array<string | null> | null>;
  onOpenExportModal?: (section?: 'pdf' | 'png' | 'svg') => void;
  zoom?: number;
  onZoomChange?: (newZoom: number) => void;
  /** True while the version-history panel occupies this slot: the pane stays
   * MOUNTED (its canvases keep their bitmaps — no 'No preview yet' flash on
   * the way back) but display:none, which resets scrollTop; the last known
   * scroll is restored the moment it is shown again. */
  hidden?: boolean /** Core positions for the editor caret — drives scroll-to-cursor after each
   * compile (the bundled app's preview.scrollToCursor). */;
  getCursorPositions?: () => Promise<PreviewPosition[]>;
  /** Resolves a preview click to a source position (preview→editor jump). */
  onPreviewClick?: (payload: PreviewClickPayload, opts?: PreviewClickOptions) => Promise<SourceJump | null>;
  /** Column width in px; when set the pane stops flexing (editor/preview
   * split becomes user-controlled — see the ColumnResize handle). */
  width?: number | null;
  /** Fired on the drag handle; EditorView owns state + persistence. */
  onResizeDelta?: (dx: number) => void;
  /** Drag ended — persist here. Double-click handled by the parent reset. */
  onResizeEnd?: () => void;
  /** Double-click on the handle — reset the split here. */
  onResizeReset?: () => void;
  /** Quick-export PDF (one-click download or full options). */
  onExportPdf?: (options?: {
    version?: string;
    standards?: string[];
    tagged?: boolean;
    pretty?: boolean;
    pageRange?: string;
  }) => void;
  /** Optional export modal opener for PNG/SVG or options. */
  /** Export PNG callback with custom PPI / pageRange. */
  onExportPng?: (options?: { ppi?: number; pageRange?: string }) => void;
  /** Export SVG callback with custom pretty / pageRange. */
  onExportSvg?: (options?: { pretty?: boolean; pageRange?: string }) => void;
  /** Export HTML callback with custom pretty. */
  onExportHtml?: (options?: { pretty?: boolean }) => void;
  /** Whether HTML export feature is enabled in project settings. */
  htmlExportEnabled?: boolean;
  /** Download project archive (ZIP). */
  onDownloadZip?: () => void;
  /** Share button clicked. */
  onShareClick?: () => void;
  /** Open settings. */
  onOpenSettings?: () => void;
  /** Project ID for popup window. */
  projectId?: string;
  /**
   * The popup button's action, and so whether there is one: the main window opens the preview in
   * a popup; the popup hands the preview back to its main window. Absent: no button.
   */
  onPopupClick?: () => void;
  /** What the popup button says; "Show preview in popup" by default. */
  popupTitle?: string;
  /** Start the fullscreen slideshow; the argument is the page to open on
   * (the bundled app's Present / "Present from current slide" pair). */
  onPresent?: (startPage: number) => void;
  /** Start Speaker mode (the bundled SpeakerPanel), same page argument. */
  onSpeakerMode?: (startPage: number) => void;
  /** First visible page (scrolled) — EditorView keeps it for "from current slide". */
  onVisiblePageChange?: (index: number) => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
// GT renders the `Mod` keybind as ⌘ on macOS, Ctrl elsewhere.
const ZOOM_MOD =
  typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl+';

/** Walk a child-index path from `root` down (the core's element addresses). */
function walkElementPath(root: Element, path: number[]): Element | null {
  let node: Element | null = root;
  for (const idx of path) {
    node = node?.children.item(idx) ?? null;
  }
  return node;
}

/** Mirror of the bundled app's selectionToPosition: a click position as an
 * element path (index into non-blank-text-or-element childNodes per level)
 * plus the character offset when the anchor is a text node. */
function selectionToPosition(doc: Document): { element: number[]; character: number | null } {
  const sel = doc.getSelection();
  if (!sel) return { element: [], character: null };
  let node: Node | null = sel.anchorNode;
  const character = node?.nodeType === Node.TEXT_NODE ? sel.anchorOffset : null;
  const element: number[] = [];
  while (node && node.nodeName.toLowerCase() !== 'html') {
    const children = node.parentNode?.childNodes;
    if (!children) break;
    const meaningful = Array.from(children).filter(
      (c) =>
        (c.nodeType === Node.TEXT_NODE && (c.textContent?.trim() ?? '') !== '') || c.nodeType === Node.ELEMENT_NODE,
    );
    element.push(meaningful.indexOf(node as ChildNode));
    node = node.parentNode;
  }
  return { element: element.reverse(), character };
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  previewHtml,
  previewMode,
  onPreviewModeChange,
  pages,
  revision = 0,
  renderPage,
  pageFingerprints,
  zoom = 1.0,
  onZoomChange,
  getCursorPositions,
  onPreviewClick,
  width = null,
  onResizeDelta,
  onResizeEnd,
  onResizeReset,
  onPopupClick,
  popupTitle,
  onExportPdf,
  onExportPng,
  onExportSvg,
  onExportHtml,
  htmlExportEnabled,
  onDownloadZip,
  onShareClick,
  onOpenSettings,
  projectId,
  onPresent,
  onSpeakerMode,
  onVisiblePageChange,
  hidden = false,
}) => {
  const [currentZoom, setCurrentZoom] = useState(zoom);
  const currentZoomRef = useRef(currentZoom);
  currentZoomRef.current = currentZoom;
  const previewPaneRef = useRef<HTMLElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const lastHtmlRef = useRef<string | null>(null);
  /** Latest props through the (once-attached) iframe event handlers. */
  const clickHandlerRef = useRef(onPreviewClick);
  /** Paged view: scroll container + per-page canvases. */
  const pagesViewportRef = useRef<HTMLDivElement | null>(null);
  // Last scroll of the pages viewport. display:none (history mode) resets
  // scrollTop to 0 — this is restored before the paint that re-shows the pane.
  const lastScrollRef = useRef(0);
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  /** Guards against stale async page renders (mode/zoom/pages changed mid-flight). */
  const renderGenRef = useRef(0);
  /** GT rescale(): the zoom ratio + the viewport-center anchor captured before
      a zoom change so the centermost page stays put after the sheets resize. */
  const prevZoomRef = useRef(currentZoom);
  // Which control last set the zoom ('custom' for +/- and numeric presets) —
  // drives the tick in the zoom menu exactly like GT (checked only when the
  // mode matches AND the ratio matches a preset to the cent).
  type ZoomMode = 'custom' | 'fitWidth' | 'fitHeight' | 'fitPage';
  const zoomModeRef = useRef<ZoomMode>('custom');
  // Thumbnail uploader for first page
  const thumbnailUploaderRef = useRef(
    projectId
      ? createDebouncedThumbnailUploader({
          projectId,
          apiBaseUrl: typeof window !== 'undefined' ? window.location.origin : '',
          getAuthToken: () => null, // Auth is handled via cookies
        })
      : null
  );
  // Un-hiding the pane (history mode ends): put the viewport back on the page
  // the user was reading, BEFORE that paint (layout effect).
  useLayoutEffect(() => {
    if (hidden) return;
    const vp = pagesViewportRef.current;
    if (vp && lastScrollRef.current > 0 && vp.scrollTop !== lastScrollRef.current) {
      vp.scrollTop = lastScrollRef.current;
    }
  }, [hidden]);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const zoomMenuRef = useRef<HTMLDivElement>(null);
  const zoomBtnRef = useRef<HTMLButtonElement>(null);
  useMenuClose(zoomMenuOpen, () => setZoomMenuOpen(false), [zoomMenuRef, zoomBtnRef]);
  // The Present group's chevron menu ("Present from current slide") — same
  // outside-click pattern as the zoom menu.
  const [presentMenuOpen, setPresentMenuOpen] = useState(false);
  const presentMenuRef = useRef<HTMLDivElement>(null);
  const presentBtnRef = useRef<HTMLButtonElement>(null);
  useMenuClose(presentMenuOpen, () => setPresentMenuOpen(false), [presentMenuRef, presentBtnRef]);

  // The export dropdown menu (PDF, PNG, SVG).
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const exportBtnRef = useRef<HTMLButtonElement>(null);
  useMenuClose(exportMenuOpen, () => setExportMenuOpen(false), [exportMenuRef, exportBtnRef]);

  /** The page covering the viewport's center (the bundled app's
      RenderView.getCurrentPage — drives "Present from current slide").
      The 20px matches the viewport's flex `gap`. */
  const currentVisiblePage = useCallback(() => {
    const viewport = pagesViewportRef.current;
    if (!viewport || pages.length === 0) return 0;
    const target = viewport.scrollTop + viewport.clientHeight / 2;
    let acc = 0;
    for (let i = 0; i < pages.length; i++) {
      acc += Math.round(pages[i].height * currentZoom);
      if (acc >= target) return i;
      acc += 20;
    }
    return pages.length - 1;
  }, [pages, currentZoom]);
  // Keep EditorView informed (cheap arithmetic on scroll) so Present-mode
  // entries outside this pane can start from the current slide.
  const reportVisiblePage = useCallback(() => {
    onVisiblePageChange?.(currentVisiblePage());
  }, [onVisiblePageChange, currentVisiblePage]);
  // GT keybinds: Mod +/- zoom, Mod 0 resets to 100%.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        handleZoom(1);
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoom(-1);
      } else if (e.key === '0') {
        e.preventDefault();
        handleSetPreset(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const zoomAnchorRef = useRef<{
    index: number;
    dx: number;
    dy: number;
    viewportX: number;
    viewportY: number;
  } | null>(null);

  /**
   * Capture zoom anchor point: either around the cursor position (pointerX, pointerY)
   * for pinch-to-zoom / Ctrl+wheel, or the viewport center for keyboard / buttons.
   */
  const captureZoomAnchor = (targetClientX?: number, targetClientY?: number) => {
    const viewport = pagesViewportRef.current;
    if (!viewport) return;
    const sheets = viewport.querySelectorAll<HTMLElement>('.preview-paper-sheet');
    if (!sheets.length) return;
    const vr = viewport.getBoundingClientRect();
    const cx = targetClientX !== undefined ? targetClientX : vr.left + viewport.clientWidth / 2;
    const cy = targetClientY !== undefined ? targetClientY : vr.top + viewport.clientHeight / 2;
    let best = 0;
    let bestDist = Infinity;
    sheets.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      const dist = Math.abs(r.left + r.width / 2 - cx) + Math.abs(r.top + r.height / 2 - cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    const r = sheets[best].getBoundingClientRect();
    zoomAnchorRef.current = {
      index: best,
      dx: cx - r.left,
      dy: cy - r.top,
      viewportX: cx - vr.left,
      viewportY: cy - vr.top,
    };
  };

  const handleZoom = (delta: number) => {
    // GT zoomStep: finer steps at the extremes, 0.25 in the working range.
    // `delta` is the DIRECTION (sign) — the step itself is applied in full,
    // like GT's nextZoomIn/nextZoomOut (zoom + zoomStep(zoom)).
    const step =
      currentZoom < 0.1
        ? 0.01
        : currentZoom < 0.25
          ? 0.05
          : currentZoom < 0.5
            ? 0.1
            : currentZoom < 2
              ? 0.25
              : currentZoom < 4
                ? 0.5
                : 1;
    const dir = delta >= 0 ? 1 : -1;
    const next = Math.min(Math.max(Math.round((currentZoom + dir * step) * 100) / 100, MIN_ZOOM), MAX_ZOOM);
    captureZoomAnchor();
    zoomModeRef.current = 'custom';
    setCurrentZoom(next);
    onZoomChange?.(next);
  };

  const handleSetPreset = (preset: number | 'fitWidth' | 'fitHeight' | 'fitPage') => {
    captureZoomAnchor();
    // GT determineZoomLevel: FitWidth = 0.93 × panel width over the page
    // width; FitHeight = panel height over page height + gap; FitPage fits
    // the tighter axis (0.93 on width, none on height).
    const clamp = (z: number) => Math.min(Math.max(Math.round(z * 100) / 100, MIN_ZOOM), MAX_ZOOM);
    const meta = pages[0];
    const apply = (z: number, mode: ZoomMode) => {
      zoomModeRef.current = mode;
      setCurrentZoom(z);
      onZoomChange?.(z);
    };
    if (preset === 'fitWidth' && meta?.width) {
      const viewport = pagesViewportRef.current;
      apply(clamp((0.93 * (viewport?.clientWidth ?? 618)) / meta.width), 'fitWidth');
    } else if (preset === 'fitHeight' && meta?.height) {
      const viewport = pagesViewportRef.current;
      const gap = Math.max(32, 20 * currentZoom);
      apply(clamp((viewport?.clientHeight ?? 800) / (meta.height + gap)), 'fitHeight');
    } else if (preset === 'fitPage' && meta?.width && meta?.height) {
      const viewport = pagesViewportRef.current;
      const vw = viewport?.clientWidth ?? 618;
      const vh = viewport?.clientHeight ?? 800;
      const gap = Math.max(32, 20 * currentZoom);
      if (meta.width / meta.height > vw / vh) {
        apply(clamp((0.93 * vw) / meta.width), 'fitPage');
      } else {
        apply(clamp(vh / (meta.height + gap)), 'fitPage');
      }
    } else {
      apply(typeof preset === 'number' ? preset : currentZoom, 'custom');
    }
  };

  /** GT rescale(): after the sheets have been resized to the new zoom, restore
      the captured anchor — the point under the cursor (or viewport center)
      stays in the exact same screen position so zooming is completely stationary. */
  useLayoutEffect(() => {
    const prev = prevZoomRef.current;
    prevZoomRef.current = currentZoom;
    const anchor = zoomAnchorRef.current;
    zoomAnchorRef.current = null;
    const viewport = pagesViewportRef.current;
    if (!anchor || !viewport || currentZoom === prev) return;
    const sheet = viewport.querySelectorAll<HTMLElement>('.preview-paper-sheet')[anchor.index];
    if (!sheet) return;
    const d = currentZoom / prev;
    viewport.scrollLeft = Math.round(sheet.offsetLeft - viewport.offsetLeft + anchor.dx * d - anchor.viewportX);
    viewport.scrollTop = Math.round(sheet.offsetTop - viewport.offsetTop + anchor.dy * d - anchor.viewportY);
  }, [currentZoom]);

  // Trackpad pinch-to-zoom, Apple WebKit native GestureEvent pinch zoom, and Ctrl/Cmd+wheel zoom on the preview pane
  useEffect(() => {
    const pane = previewPaneRef.current;
    if (!pane) return;

    const onWheel = (e: WheelEvent) => {
      // Trackpad pinch on macOS sends WheelEvent with ctrlKey = true.
      // Ctrl+wheel and Cmd+wheel also send ctrlKey or metaKey.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      // Continuous exponential zoom factor for symmetric zoom in/out
      const factor = Math.exp(-e.deltaY * 0.008);
      const next = Math.min(Math.max(Math.round(currentZoomRef.current * factor * 1000) / 1000, MIN_ZOOM), MAX_ZOOM);
      if (Math.abs(next - currentZoomRef.current) < 0.001) return;

      captureZoomAnchor(e.clientX, e.clientY);
      zoomModeRef.current = 'custom';
      currentZoomRef.current = next;
      setCurrentZoom(next);
      onZoomChange?.(next);
    };

    // Apple WebKit (Safari / macOS) native GestureEvent API:
    // Safari fires gesturestart / gesturechange / gestureend on trackpad pinch,
    // providing e.scale (and e.rotation, which we explicitly ignore as requested).
    let gestureStartZoom: number | null = null;

    const onGestureStart = (e: Event) => {
      const ge = e as UIEvent & { scale: number; rotation: number; clientX: number; clientY: number };
      ge.preventDefault();
      gestureStartZoom = currentZoomRef.current;
      captureZoomAnchor(ge.clientX, ge.clientY);
    };

    const onGestureChange = (e: Event) => {
      const ge = e as UIEvent & { scale: number; rotation: number; clientX: number; clientY: number };
      ge.preventDefault();
      if (gestureStartZoom == null) return;

      const next = Math.min(Math.max(Math.round(gestureStartZoom * ge.scale * 1000) / 1000, MIN_ZOOM), MAX_ZOOM);
      if (Math.abs(next - currentZoomRef.current) < 0.001) return;

      captureZoomAnchor(ge.clientX, ge.clientY);
      zoomModeRef.current = 'custom';
      currentZoomRef.current = next;
      setCurrentZoom(next);
      onZoomChange?.(next);
    };

    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      gestureStartZoom = null;
    };

    let touchStartDist = 0;
    let touchStartZoom = 1;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        touchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        touchStartZoom = currentZoomRef.current;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && touchStartDist > 0) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        if (dist > 0) {
          const factor = dist / touchStartDist;
          const next = Math.min(Math.max(Math.round(touchStartZoom * factor * 1000) / 1000, MIN_ZOOM), MAX_ZOOM);
          if (Math.abs(next - currentZoomRef.current) < 0.001) return;
          const midX = (t1.clientX + t2.clientX) / 2;
          const midY = (t1.clientY + t2.clientY) / 2;
          captureZoomAnchor(midX, midY);
          zoomModeRef.current = 'custom';
          currentZoomRef.current = next;
          setCurrentZoom(next);
          onZoomChange?.(next);
        }
      }
    };

    const onTouchEnd = () => {
      touchStartDist = 0;
    };

    pane.addEventListener('wheel', onWheel, { passive: false });
    pane.addEventListener('gesturestart', onGestureStart, { passive: false });
    pane.addEventListener('gesturechange', onGestureChange, { passive: false });
    pane.addEventListener('gestureend', onGestureEnd, { passive: false });
    pane.addEventListener('touchstart', onTouchStart, { passive: true });
    pane.addEventListener('touchmove', onTouchMove, { passive: false });
    pane.addEventListener('touchend', onTouchEnd, { passive: true });

    return () => {
      pane.removeEventListener('wheel', onWheel);
      pane.removeEventListener('gesturestart', onGestureStart);
      pane.removeEventListener('gesturechange', onGestureChange);
      pane.removeEventListener('gestureend', onGestureEnd);
      pane.removeEventListener('touchstart', onTouchStart);
      pane.removeEventListener('touchmove', onTouchMove);
      pane.removeEventListener('touchend', onTouchEnd);
    };
  }, [onZoomChange]);

  /**
   * Scroll the iframe's viewport so the given core position is visible.
   * Positions are element paths from `jumpFromCursor`; a `character` inner
   * resolves to a collapsed text range like the bundled app's
   * positionCoordinates. Returns whether a scroll happened.
   */
  const scrollToPosition = useCallback((pos: PreviewPosition): boolean => {
    const iframe = iframeRef.current;
    const cdoc = iframe?.contentDocument;
    const win = iframe?.contentWindow;
    if (!iframe || !cdoc || !win || !pos.element?.length) return false;
    const node = walkElementPath(cdoc.documentElement, pos.element);
    if (!node) return false;
    let top: number;
    if (pos.inner?.kind === 'character' && typeof pos.inner.character === 'number') {
      const range = cdoc.createRange();
      range.setStart(node.firstChild ?? node, pos.inner.character);
      range.setEnd(node.firstChild ?? node, pos.inner.character);
      const rect = range.getBoundingClientRect();
      top = rect.top;
    } else {
      top = node.getBoundingClientRect().top;
    }
    // Center the target in the frame's viewport (like scrollToPosition).
    const target = top + win.scrollY - win.innerHeight / 2;
    const clamped = Math.max(0, target);
    if (Math.abs(clamped - win.scrollY) < 8) return false;
    win.scrollTo({ top: clamped, behavior: 'smooth' });
    return true;
  }, []);

  const scrollToCursor = useCallback(async () => {
    if (!getCursorPositions) return false;
    try {
      const positions = (await getCursorPositions()).filter((p) => p.kind === 'html');
      if (positions.length === 0) return false;
      return scrollToPosition(positions[0]);
    } catch {
      return false;
    }
  }, [getCursorPositions, scrollToPosition]);

  const scrollPagedToPosition = useCallback(
    (pos: { index?: number; page?: number; x?: number; y?: number }): boolean => {
      const idx = pos.index ?? pos.page;
      if (typeof idx !== 'number' || typeof pos.y !== 'number') return false;
      const viewport = pagesViewportRef.current;
      const sheet = viewport?.querySelectorAll('.preview-paper-sheet')[idx] as HTMLElement | undefined;
      if (!viewport || !sheet) return false;
      const meta = pages[idx];
      const cssPerPt = meta?.width ? sheet.clientWidth / meta.width : 1;
      const top = sheet.offsetTop + pos.y * cssPerPt - viewport.clientHeight / 2;
      const clamped = Math.max(0, top);
      if (Math.abs(clamped - viewport.scrollTop) < 8) return false;
      viewport.scrollTo({ top: clamped, behavior: 'smooth' });
      return true;
    },
    [pages],
  );

  /** Paged view: scroll the caret's page point to the viewport center. The
   * core's paged `jumpFromCursor` answers `{kind:'paged', index, x, y}` in
   * page pt; canvases are rendered at `currentZoom` px per pt. */
  const scrollPagedToCursor = useCallback(async () => {
    if (!getCursorPositions) return false;
    try {
      const positions = (await getCursorPositions()).filter((p) => p.kind === 'paged');
      const pos = positions[0];
      if (!pos) return false;
      return scrollPagedToPosition(pos);
    } catch {
      return false;
    }
  }, [getCursorPositions, scrollPagedToPosition]);

  // Paged pipeline (the bundled app's render loop): only pages inside the
  // viewport's visible range are rasterized through the core's `render` op —
  // off-screen pages stay blank and render lazily when scrolled into view
  // (GT `determineVisibleRange` + `render` with per-page dirty flags). The
  // raster is taken at zoom × devicePixelRatio like the bundled app
  // (`core.render(page, zoomLevel * devicePixelRatio)`) so the backing store
  // is display-density — at raw zoom a HiDPI display would upscale the 1x
  // pixels and blur the page. Re-runs on page/zoom changes; the scroll
  // listener below drives it while reading.
  //
  // Dirty is decided per page, by content: a canvas is re-rasterized only
  // when its page's fingerprint moved (or the zoom did). An edit that
  // reflows one page no longer re-rasterizes every visible page after it.
  // (`renderedRef` holds the fingerprint each canvas was drawn from.)
  const renderedRef = useRef<Array<string | null | undefined>>([]);
  const renderedZoomRef = useRef<number | null>(null);
  const renderPassRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    if (previewMode !== 'paged') {
      renderedRef.current = [];
      renderedZoomRef.current = null;
      return;
    }
    if (pages.length === 0 || !renderPage || hidden) return;
    const dpr = window.devicePixelRatio || 1;
    // A zoom change moves every pixel of every page.
    const all = renderedZoomRef.current !== currentZoom;
    renderedZoomRef.current = currentZoom;
    const gen = ++renderGenRef.current;
    let cancelled = false;
    // GT determineVisibleRange: walk the pages' layout box (gap + zoomed
    // height), collecting the pages that intersect the viewport band.
    const pass = async () => {
      const viewport = pagesViewportRef.current;
      if (!viewport || cancelled || renderGenRef.current !== gen) return;
      const vh =
        viewport.clientHeight > 0 ? viewport.clientHeight : typeof window !== 'undefined' ? window.innerHeight : 800;
      const top = viewport.scrollTop;
      const bottom = top + vh;
      const PAD_TOP = 24;
      const GAP = 20;
      let acc = PAD_TOP;
      let first = -1;
      let end = pages.length;
      for (let i = 0; i < pages.length; i++) {
        if (acc >= bottom) {
          end = i;
          break;
        }
        acc += Math.round(pages[i].height * currentZoom);
        if (acc >= top && first === -1) first = i;
        acc += GAP;
      }
      if (first === -1) first = 0;
      if (end < first + 1) end = Math.min(pages.length, first + 1);
      // What the pages in view draw now. Hashing a page costs by its
      // content, and the core does it only for the pages asked about.
      const band = Array.from({ length: end - first }, (_, k) => first + k);
      const fingerprints = pageFingerprints ? ((await pageFingerprints(band)) ?? []) : [];
      if (cancelled || renderGenRef.current !== gen) return;
      let anyFailed = false;
      for (let i = first; i < end; i++) {
        if (cancelled || renderGenRef.current !== gen) return;
        const hash = fingerprints[i - first];
        if (!all && hash != null && renderedRef.current[i] === hash && (canvasRefs.current[i]?.width ?? 0) > 0) {
          continue;
        }
        renderedRef.current[i] = undefined; // in flight; a failure leaves it dirty
        try {
          const pixels = await renderPage(i, currentZoom * dpr);
          if (cancelled || renderGenRef.current !== gen) return;
          const canvas = canvasRefs.current[i];
          if (canvas && pixels?.data) {
            canvas.width = pixels.width;
            canvas.height = pixels.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              const bytes = pixels.data instanceof Uint8ClampedArray ? pixels.data : new Uint8ClampedArray(pixels.data);
              ctx.putImageData(new ImageData(bytes, pixels.width, pixels.height), 0, 0);
              renderedRef.current[i] = hash;
              if (i === 0) {
                performance.mark('typst:paint-page-0');
                // Upload first page as project thumbnail (debounced)
                thumbnailUploaderRef.current?.scheduleUpload(canvas);
              }
            }
          }
        } catch {
          // a failed page stays dirty; retry once mode switch / compile settles
          anyFailed = true;
        }
      }
      if (anyFailed && !cancelled && renderGenRef.current === gen && retryCount < 4) {
        retryCount++;
        retryTimer = window.setTimeout(() => {
          if (!cancelled && renderGenRef.current === gen) void pass();
        }, 180);
      }
    };
    let retryCount = 0;
    let retryTimer: number | null = null;
    renderPassRef.current = pass;
    // Coalesce same-frame re-arms: at boot, the first pages AND the zoom-fit
    // state change can land within one frame — two full passes (the second
    // cancelling the first mid-raster) used to run for what is one visible
    // band. One pass per animation frame for the newest state is enough.
    const raf = requestAnimationFrame(() => {
      if (!cancelled) void pass();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      renderGenRef.current++;
    };
  }, [previewMode, pages, revision, currentZoom, renderPage, pageFingerprints, hidden]);

  // Viewport resize (initial container layout, column split resize, window resize):
  // rasterize newly revealed pages.
  useEffect(() => {
    if (previewMode !== 'paged') return;
    const viewport = pagesViewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          if (raf) cancelAnimationFrame(raf);
          raf = requestAnimationFrame(() => {
            raf = 0;
            void renderPassRef.current();
          });
        }
      }
    });
    ro.observe(viewport);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [previewMode]);

  // GT onScroll: after each scroll frame, rasterize pages newly scrolled
  // into view (their dirty flags are still set — clean pages skip fast).
  useEffect(() => {
    if (previewMode !== 'paged') return;
    const viewport = pagesViewportRef.current;
    if (!viewport) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        void renderPassRef.current();
      });
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [previewMode, pages.length]);

  // Follow the caret after each paged compile (the bundled app's preview
  // follows the caret once its core answers). The core answers jumpFromCursor
  // within a few hundred ms of a compile for in-text carets, but a caret
  // resting exactly on a paragraph boundary resolves to no page position —
  // the retries stay short and stop on the first success.
  useEffect(() => {
    if (previewMode !== 'paged' || pages.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const wait of [300, 700, 1500, 3000]) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (cancelled) return;
        if (await scrollPagedToCursor()) return;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [previewMode, pages, scrollPagedToCursor]);

  /** Paged canvas click → core source position (jumpFromClick, pt space).
   * A click that resolves to nothing (empty margin) leaves the jump to the
   * preview panel: it takes keyboard focus instead, like the bundled app. */
  const handlePagedClick = async (index: number, e: React.MouseEvent<HTMLCanvasElement>) => {
    const meta = pages[index];
    if (!meta?.width) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const cssPerPt = rect.width / meta.width;
    if (cssPerPt <= 0) return;
    const x = (e.clientX - rect.left) / cssPerPt;
    const y = (e.clientY - rect.top) / cssPerPt;
    const res = await onPreviewClick?.({ kind: 'paged', index, x, y });
    if (res?.kind === 'position') {
      scrollPagedToPosition(res);
      return;
    }
    if (!res) pagesViewportRef.current?.focus({ preventScroll: true });
  };

  // The persistent document model: the iframe starts empty (about:blank) and
  // the core's html is IMPORTED into it head-first / body-first on every
  // compile. The document — including scroll state and listeners — survives.
  useEffect(() => {
    if (previewMode !== 'html') {
      lastHtmlRef.current = null;
      return;
    }
    if (previewHtml === null) return;
    const iframe = iframeRef.current;
    const cdoc = iframe?.contentDocument;
    if (!iframe || !cdoc?.body) return;
    if (previewHtml === lastHtmlRef.current && cdoc.body.childNodes.length > 0) return;
    lastHtmlRef.current = previewHtml;
    const win = iframe.contentWindow;
    const scrollY = win?.scrollY ?? 0;
    const scrollX = win?.scrollX ?? 0;
    try {
      const parsed = new DOMParser().parseFromString(previewHtml, 'text/html');
      parsed.querySelectorAll('script').forEach((s) => {
    s.remove();
  });
      cdoc.head.replaceChildren(
        ...Array.from(parsed.head.childNodes).map((n) => cdoc.importNode(n, true) as ChildNode),
      );
      cdoc.body.replaceChildren(
        ...Array.from(parsed.body.childNodes).map((n) => cdoc.importNode(n, true) as ChildNode),
      );
    } catch {
      return;
    }
    // Follow the caret into freshly compiled output; fall back to keeping the
    // reader's scroll position when the caret has no html anchor.
    void scrollToCursor().then((didScroll) => {
      if (!didScroll && win) win.scrollTo(scrollX, scrollY);
    });
  }, [previewMode, previewHtml, scrollToCursor]);

  // Preview→editor jumps + mouse forwarding inside the frame. The document is
  // persistent, so listeners attach once per iframe load.
  useEffect(() => {
    clickHandlerRef.current = onPreviewClick;
  }, [onPreviewClick]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let detach: (() => void) | null = null;
    const attach = () => {
      const cdoc = iframe.contentDocument;
      const ownerDoc = iframe.ownerDocument;
      if (!cdoc || !ownerDoc) return null;
      const forward = (type: string) => (e: MouseEvent) => {
        ownerDoc.dispatchEvent(new MouseEvent(type, e));
      };
      const onMouseMove = forward('mousemove');
      const onMouseUp = forward('mouseup');
      // In-flight jump request; a new click supersedes (aborts) it. The
      // bundled app's HtmlFrame keeps this on the instance for the same
      // reason: constant recompiles would otherwise race caret jumps.
      let jumpRequest: AbortController | null = null;
      const onClick = () => {
        jumpRequest?.abort();
        const sel = cdoc.getSelection();
        if (!sel?.isCollapsed) return; // user is selecting, not jumping
        const { element, character } = selectionToPosition(cdoc);
        if (element.length === 0) return;
        const ctrl = new AbortController();
        jumpRequest = ctrl;
        void clickHandlerRef.current?.(
          {
            kind: 'html',
            element,
            inner: character !== null ? { kind: 'character', character } : null,
          },
          // The jump applies after a 200ms floor and is skipped entirely if a
          // newer click has superseded this request (bundled-app timing).
          { signal: ctrl.signal, minDelayMs: 200 },
        );
      };
      cdoc.addEventListener('mousemove', onMouseMove);
      cdoc.addEventListener('mouseup', onMouseUp);
      cdoc.addEventListener('click', onClick);

      // Forward trackpad pinch and native gesture events from inside the iframe
      const onIframeWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.008);
        const next = Math.min(Math.max(Math.round(currentZoomRef.current * factor * 1000) / 1000, MIN_ZOOM), MAX_ZOOM);
        if (Math.abs(next - currentZoomRef.current) < 0.001) return;
        const rect = iframe.getBoundingClientRect();
        captureZoomAnchor(rect.left + e.clientX, rect.top + e.clientY);
        zoomModeRef.current = 'custom';
        currentZoomRef.current = next;
        setCurrentZoom(next);
        onZoomChange?.(next);
      };

      let iframeGestureStartZoom: number | null = null;
      const onIframeGestureStart = (e: Event) => {
        const ge = e as UIEvent & { scale: number; rotation: number; clientX: number; clientY: number };
        ge.preventDefault();
        iframeGestureStartZoom = currentZoomRef.current;
        const rect = iframe.getBoundingClientRect();
        captureZoomAnchor(rect.left + ge.clientX, rect.top + ge.clientY);
      };

      const onIframeGestureChange = (e: Event) => {
        const ge = e as UIEvent & { scale: number; rotation: number; clientX: number; clientY: number };
        ge.preventDefault();
        if (iframeGestureStartZoom == null) return;
        const next = Math.min(
          Math.max(Math.round(iframeGestureStartZoom * ge.scale * 1000) / 1000, MIN_ZOOM),
          MAX_ZOOM,
        );
        if (Math.abs(next - currentZoomRef.current) < 0.001) return;
        const rect = iframe.getBoundingClientRect();
        captureZoomAnchor(rect.left + ge.clientX, rect.top + ge.clientY);
        zoomModeRef.current = 'custom';
        currentZoomRef.current = next;
        setCurrentZoom(next);
        onZoomChange?.(next);
      };

      const onIframeGestureEnd = (e: Event) => {
        e.preventDefault();
        iframeGestureStartZoom = null;
      };

      cdoc.addEventListener('wheel', onIframeWheel, { passive: false });
      cdoc.addEventListener('gesturestart', onIframeGestureStart, { passive: false });
      cdoc.addEventListener('gesturechange', onIframeGestureChange, { passive: false });
      cdoc.addEventListener('gestureend', onIframeGestureEnd, { passive: false });

      return () => {
        cdoc.removeEventListener('mousemove', onMouseMove);
        cdoc.removeEventListener('mouseup', onMouseUp);
        cdoc.removeEventListener('click', onClick);
        cdoc.removeEventListener('wheel', onIframeWheel);
        cdoc.removeEventListener('gesturestart', onIframeGestureStart);
        cdoc.removeEventListener('gesturechange', onIframeGestureChange);
        cdoc.removeEventListener('gestureend', onIframeGestureEnd);
      };
    };
    const onLoad = () => {
      detach?.();
      detach = attach();
    };
    iframe.addEventListener('load', onLoad);
    detach = attach(); // the initial about:blank document
    return () => {
      iframe.removeEventListener('load', onLoad);
      detach?.();
    };
    // The iframe only exists in html mode (paged renders canvases instead) —
    // re-run when the mode flips so the listeners attach to the mounted frame.
  }, [previewMode]);

  return (
    <section
      ref={previewPaneRef}
      className="typst-preview-pane"
      style={width != null ? { flex: 'none', width, minWidth: width } : undefined}
    >
      {/* Drag handle on the editor/preview divider — always live so the
          split is resizable from the default flex layout too; the first
          drag pins the width (EditorView measures the pane). Presentation
          mode covers the whole screen, so no handle there. */}
      <ColumnHandle
        edge="left"
        onDelta={onResizeDelta ?? (() => {})}
        onDragEnd={onResizeEnd}
        onReset={onResizeReset}
        label="Resize preview column"
      />
      {/* Top Preview Toolbar */}
      <div className="preview-toolbar">
        {/* Left: Zoom Controls + Popout Preview */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="preview-zoom-controls">
            <button
              className="preview-tool-btn typst-ctl typst-ctl-icon"
              onClick={() => handleZoom(-1)}
              title="Zoom Out (Cmd -)"
              aria-label="Zoom out"
            >
              <Minus size={13} />
            </button>
            <div className="typst-menu-anchor" ref={zoomMenuRef}>
              <button
                ref={zoomBtnRef}
                type="button"
                className="preview-zoom-button typst-ctl"
                onClick={() => setZoomMenuOpen((open) => !open)}
                title="Zoom"
                aria-haspopup="menu"
                aria-expanded={zoomMenuOpen}
              >
                {Math.round(currentZoom * 100)}%
                <svg className="preview-zoom-chevron" width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                  <path
                    d="M1.5 3l2.5 2.5L6.5 3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              {zoomMenuOpen && (
                <div className="typst-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      handleZoom(-1);
                    }}
                  >
                    <span className="typst-menuitem-tick" />
                    <span className="typst-menuitem-label">Zoom out</span>
                    <span className="typst-menuitem-key">{ZOOM_MOD}−</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      handleZoom(1);
                    }}
                  >
                    <span className="typst-menuitem-tick" />
                    <span className="typst-menuitem-label">Zoom in</span>
                    <span className="typst-menuitem-key">{ZOOM_MOD}+</span>
                  </button>
                  <div className="typst-menu-separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      handleSetPreset('fitWidth');
                    }}
                  >
                    <span className="typst-menuitem-tick">
                      {zoomModeRef.current === 'fitWidth' && <Check size={13} />}
                    </span>
                    <span className="typst-menuitem-label">Fit to width</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      handleSetPreset('fitHeight');
                    }}
                  >
                    <span className="typst-menuitem-tick">
                      {zoomModeRef.current === 'fitHeight' && <Check size={13} />}
                    </span>
                    <span className="typst-menuitem-label">Fit to height</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      handleSetPreset('fitPage');
                    }}
                  >
                    <span className="typst-menuitem-tick">
                      {zoomModeRef.current === 'fitPage' && <Check size={13} />}
                    </span>
                    <span className="typst-menuitem-label">Fit to page</span>
                  </button>
                  <div className="typst-menu-separator" />
                  {[0.25, 0.5, 0.75, 1, 2, 3].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      role="menuitem"
                      className="typst-menuitem typst-ctl-menuitem"
                      onClick={() => {
                        setZoomMenuOpen(false);
                        handleSetPreset(preset);
                      }}
                    >
                      <span className="typst-menuitem-tick">
                        {zoomModeRef.current === 'custom' && Math.round(currentZoom * 100) / 100 === preset && (
                          <Check size={13} />
                        )}
                      </span>
                      <span className="typst-menuitem-label">{Math.round(preset * 100)}%</span>
                      {preset === 1 && <span className="typst-menuitem-key">{ZOOM_MOD}0</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              className="preview-tool-btn typst-ctl typst-ctl-icon"
              onClick={() => handleZoom(1)}
              title="Zoom In (Cmd +)"
              aria-label="Zoom in"
            >
              <Plus size={13} />
            </button>
          </div>

          {/* Scroll preview to current editor cursor */}
          {getCursorPositions && (
            <button
              type="button"
              className="preview-tool-btn typst-ctl typst-ctl-icon"
              title="Scroll preview to cursor position"
              aria-label="Scroll preview to cursor position"
              onClick={() => {
                if (previewMode === 'html') {
                  void scrollToCursor();
                } else {
                  void scrollPagedToCursor();
                }
              }}
            >
              <Crosshair size={13} />
            </button>
          )}

          {/* The popup button: open the preview in a popup, or — in the popup — bring it back */}
          {onPopupClick && (
          <button
            type="button"
            className="preview-popup-btn"
            title={popupTitle ?? 'Show preview in popup'}
            aria-label={popupTitle ?? 'Show preview in popup'}
            onClick={onPopupClick}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
              <path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm2 1v8h8V4H4z" />
              <path d="M4 4h8v2H4z" opacity="0.6" />
            </svg>
          </button>
          )}
        </div>

        {/* Center: Compiling State */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            pointerEvents: 'none',
          }}
        ></div>

        {/* Right: Presentation entry, Share, then Split Export */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {onPresent && (
            <div className="preview-present-split-btn" ref={presentMenuRef}>
              <button
                type="button"
                className="preview-present-split-left"
                onClick={() => onPresent(0)}
                title="Present (Shift+Cmd+Enter)"
                aria-label="Present (Shift+Cmd+Enter)"
              >
                <Play size={13} fill="currentColor" />
              </button>
              <div className="preview-split-divider" />
              <button
                ref={presentBtnRef}
                type="button"
                className="preview-present-split-right"
                onClick={() => setPresentMenuOpen((open) => !open)}
                title="More present options"
                aria-haspopup="menu"
                aria-expanded={presentMenuOpen}
              >
                <ChevronDown size={11} />
              </button>
              {presentMenuOpen && (
                <div className="typst-menu typst-menu-align-right" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setPresentMenuOpen(false);
                      onPresent(currentVisiblePage());
                    }}
                  >
                    <span className="typst-menuitem-tick" />
                    <span className="typst-menuitem-label">Present from current slide</span>
                  </button>
                  {onSpeakerMode && (
                    <>
                      <div className="typst-menu-separator" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="typst-menuitem typst-ctl-menuitem"
                        onClick={() => {
                          setPresentMenuOpen(false);
                          onSpeakerMode(0);
                        }}
                      >
                        <MonitorSpeaker size={13} style={{ marginRight: 6, flex: 'none' }} />
                        <span className="typst-menuitem-label">Speaker Mode</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="typst-menuitem typst-ctl-menuitem"
                        onClick={() => {
                          setPresentMenuOpen(false);
                          onSpeakerMode(currentVisiblePage());
                        }}
                      >
                        <span className="typst-menuitem-tick" />
                        <span className="typst-menuitem-label">…from current slide</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {onShareClick && (
            <button type="button" className="preview-share-btn" onClick={onShareClick} title="Share and collaborate">
              Share
            </button>
          )}

          {/* Split Export Button */}
          {onExportPdf && (
            <div className="preview-export-split-btn" ref={exportMenuRef}>
              <button
                type="button"
                className="preview-split-left"
                onClick={() => onExportPdf?.()}
                title="Quick export (⇧⌘S)"
              >
                <Download size={13} />
              </button>
              <div className="preview-split-divider" />
              <button
                ref={exportBtnRef}
                type="button"
                className="preview-split-right"
                onClick={() => setExportMenuOpen((open) => !open)}
                title="Export…"
                aria-haspopup="dialog"
                aria-expanded={exportMenuOpen}
              >
                <ChevronDown size={12} />
              </button>
              {exportMenuOpen && (
                <div style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 1000 }}>
                  <ExportMenu
                    onExportPdf={onExportPdf}
                    onExportPng={onExportPng}
                    onExportSvg={onExportSvg}
                    onExportHtml={onExportHtml}
                    htmlExportEnabled={htmlExportEnabled}
                    onDownloadZip={onDownloadZip}
                    onOpenSettings={onOpenSettings}
                    previewMode={previewMode}
                    onSetPreviewMode={onPreviewModeChange}
                    onClose={() => setExportMenuOpen(false)}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Document Viewport: paged (default) draws one canvas per page from
          the core's `render` op into paper sheets, like the bundled app's
          paperSheet; HTML mode keeps the bundled app's HtmlFrame — a sandboxed,
          persistent iframe whose head/body are written by the core's html.
          Each frame stays mounted so its content survives compiles. */}
      {previewMode === 'html' ? (
        <div className="preview-canvas-viewport">
          <div
            className="preview-frame-wrapper"
            style={{
              display: previewHtml ? undefined : 'none',
              transform: `scale(${currentZoom})`,
              transformOrigin: 'top center',
              width: `${100 / currentZoom}%`,
              height: `${100 / currentZoom}%`,
            }}
          >
            <div className="preview-highlight" style={{ display: 'none' }} ref={highlightRef} />
            <iframe
              title="Typst preview"
              sandbox="allow-same-origin allow-scripts"
              className="preview-sheet-frame"
              ref={iframeRef}
              onLoad={() => {
                lastHtmlRef.current = null;
                const iframe = iframeRef.current;
                const cdoc = iframe?.contentDocument;
                if (!iframe || !cdoc?.body || previewMode !== 'html' || !previewHtml) return;
                try {
                  const parsed = new DOMParser().parseFromString(previewHtml, 'text/html');
                  parsed.querySelectorAll('script').forEach((s) => {
    s.remove();
  });
                  cdoc.head.replaceChildren(
                    ...Array.from(parsed.head.childNodes).map((n) => cdoc.importNode(n, true) as ChildNode),
                  );
                  cdoc.body.replaceChildren(
                    ...Array.from(parsed.body.childNodes).map((n) => cdoc.importNode(n, true) as ChildNode),
                  );
                  lastHtmlRef.current = previewHtml;
                } catch {}
              }}
            />
          </div>
          {!previewHtml && <div className="preview-empty-sheet">No preview yet</div>}
        </div>
      ) : (
        <div
          className="preview-pages-viewport"
          ref={pagesViewportRef}
          tabIndex={-1}
          onScroll={(e) => {
            lastScrollRef.current = (e.target as HTMLElement).scrollTop;
            reportVisiblePage();
          }}
        >
          {pages.map((meta, index) => (
            <div
              className="preview-paper-sheet"
              // biome-ignore lint/suspicious/noArrayIndexKey: a preview's pages are positional: page n is page n.
key={`${index}-${meta.width}x${meta.height}`}
              style={{ width: Math.round(meta.width * currentZoom), height: Math.round(meta.height * currentZoom) }}
            >
              <canvas
                ref={(el) => {
                  canvasRefs.current[index] = el;
                }}
                onClick={(e) => handlePagedClick(index, e)}
              />
            </div>
          ))}
          {pages.length === 0 && <div className="preview-empty-sheet">No pages rendered</div>}
        </div>
      )}
    </section>
  );
};
