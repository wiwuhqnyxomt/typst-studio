import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AArrowDown, AArrowUp, ChevronLeft, ChevronRight, MonitorX, RotateCcw, X } from 'lucide-react';
import type { PageMeta, PagePixels } from './PreviewPane.js';
import '../components/Controls.css';
import './Presentation.css';

/**
 * Presentation — the fullscreen slideshow (the bundled app's
 * PresentationPanel / PresentingSlide pair) plus the reference's Speaker
 * mode (its SpeakerPanel): current slide + a right sidebar carrying the
 * upcoming slide preview, local time, a talk timer, and the speaker notes
 * (documents author them as `#metadata("…") <speaker-note>`; the app evals
 * a metadata query per page — same as the bundled app).
 *
 * Mirrors the reference mechanics: entering requests document fullscreen
 * and LEAVING fullscreen ends the presentation; the slide is the current
 * page rasterized at a contain-fit zoom, centered on black; left-click /
 * forward keys advance, right-click / backward keys go back; `B` or `.`
 * blacks the screen out; the stop + navigation overlays (and the cursor)
 * auto-hide after 3s without mouse movement; the next slide prefetches
 * while the current one shows.
 */

const HIDE_TIME = 3000; // the bundled app's overlay auto-hide delay
const MAX_DPR = 2; // raster cap — a 3x display doesn't need 3x pages
/* The bundled SpeakerNotes' font controls: 1.5em default, ±0.2 steps,
   clamped to [1.1, 3.1]. */
const NOTE_FONT = { base: 1.5, step: 0.2, min: 1.1, max: 3.1 };

export interface PresentationProps {
  /** Page sizes in pt from the core's `pages` notification. */
  pages: PageMeta[];
  /** Rasterize one page (the core's `render` op), px per pt like the preview. */
  renderPage: (index: number, zoom: number) => Promise<PagePixels | null>;
  /** HTML preview has no slides — the bundled app's gate screen. */
  htmlMode: boolean;
  /** Page to open on (the bundled app's "…from current slide"). */
  startPage?: number;
  /** Speaker mode: the bundled SpeakerPanel sidebar (upcoming, clocks, notes). */
  speaker?: boolean;
  /** The bundled app's per-page note lookup (the `<speaker-note>` query). */
  evalNotes?: (page: number) => Promise<string | null>;
  onEnd: () => void;
}

const clampPage = (p: number, count: number) => Math.min(Math.max(0, Math.floor(p)), Math.max(0, count - 1));

export const Presentation: React.FC<PresentationProps> = ({
  pages,
  renderPage,
  htmlMode,
  startPage = 0,
  speaker = false,
  evalNotes,
  onEnd,
}) => {
  const [page, setPage] = useState(() => clampPage(startPage, pages.length));
  const [blackout, setBlackout] = useState(false);
  const [idle, setIdle] = useState(false);
  const [zoom, setZoom] = useState(0); // CSS px per pt that fits the screen
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const upcomingRef = useRef<HTMLCanvasElement>(null);
  const cacheRef = useRef<Map<number, PagePixels>>(new Map());
  const idleTimer = useRef<number>(0);
  // Speaker sidebar state: wall clock tick, talk timer, note text + size.
  const [now, setNow] = useState(() => new Date());
  const [seconds, setSeconds] = useState(0);
  const [noteFont, setNoteFont] = useState(NOTE_FONT.base);
  const [note, setNote] = useState<string | null>(null);

  const count = pages.length;

  const goNext = useCallback(() => setPage((p) => clampPage(p + 1, count)), [count]);
  const goPrev = useCallback(() => setPage((p) => clampPage(p - 1, count)), [count]);
  const stop = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    onEnd();
  }, [onEnd]);

  // Fullscreen: request it on entry; the user leaving fullscreen (Esc,
  // F11, window switch) ends the presentation, like the bundled app.
  useEffect(() => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
    const onFs = () => {
      if (!document.fullscreenElement) onEnd();
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, [onEnd]);

  // A recompile can shrink/grow the deck — keep the page in range.
  useEffect(() => {
    setPage((p) => clampPage(p, count));
  }, [count]);

  // Contain-fit zoom for the current page, recomputed on viewport changes.
  useEffect(() => {
    const compute = () => {
      const m = pages[page];
      if (!m || m.width <= 0 || m.height <= 0) return;
      setZoom(Math.min(window.innerWidth / m.width, window.innerHeight / m.height));
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [pages, page]);

  // Raster the current slide (cache-warm when possible) and prefetch the
  // next one at the same zoom.
  useEffect(() => {
    const m = pages[page];
    const canvas = canvasRef.current;
    if (!m || zoom <= 0 || !canvas) return;
    let cancelled = false;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const rasterZoom = zoom * dpr;
    const draw = (px: PagePixels) => {
      if (cancelled) return;
      const cv = canvasRef.current;
      if (!cv) return;
      cv.width = px.width;
      cv.height = px.height;
      cv.style.width = `${m.width * zoom}px`;
      cv.style.height = `${m.height * zoom}px`;
      const ctx = cv.getContext('2d');
      if (ctx) {
        const bytes = px.data instanceof Uint8ClampedArray ? px.data : new Uint8ClampedArray(px.data);
        ctx.putImageData(new ImageData(bytes, px.width, px.height), 0, 0);
      }
    };
    const cached = cacheRef.current.get(page);
    if (cached && Math.abs(cached.width / m.width - rasterZoom) <= rasterZoom * 0.02) {
      draw(cached);
    } else {
      void renderPage(page, rasterZoom).then((px) => {
        if (!px || cancelled) return;
        cacheRef.current.set(page, px);
        if (cacheRef.current.size > 6) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest !== undefined && oldest !== page && oldest !== page + 1) cacheRef.current.delete(oldest);
        }
        draw(px);
      });
    }
    if (pages[page + 1] && !cacheRef.current.has(page + 1)) {
      void renderPage(page + 1, rasterZoom).then((px) => {
        if (px && !cancelled) cacheRef.current.set(page + 1, px);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [pages, page, zoom, renderPage]);

  // Keybindings — the bundled app's presentation scope.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      if (k === 'Escape') {
        e.preventDefault();
        if (document.fullscreenElement) void document.exitFullscreen();
        else onEnd();
        return;
      }
      const backward =
        k === 'ArrowLeft' ||
        k === 'ArrowUp' ||
        k === 'Backspace' ||
        k === 'Delete' ||
        k === 'PageUp' ||
        k === 'p' ||
        k === 'P' ||
        (e.shiftKey && (k === ' ' || k === 'Enter'));
      const forward =
        k === 'ArrowRight' ||
        k === 'ArrowDown' ||
        k === 'PageDown' ||
        k === 'n' ||
        k === 'N' ||
        ((k === ' ' || k === 'Enter') && !e.shiftKey);
      if (backward) {
        e.preventDefault();
        goPrev();
      } else if (forward) {
        e.preventDefault();
        goNext();
      } else if (k === 'b' || k === 'B' || k === '.') {
        e.preventDefault();
        setBlackout((b) => !b);
      } else if (k === 'Home') {
        e.preventDefault();
        setPage(0);
      } else if (k === 'End') {
        e.preventDefault();
        setPage(clampPage(count - 1, count));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev, count, onEnd]);

  // ---- Speaker mode (the bundled SpeakerPanel) ----
  // Wall clock + talk timer, both ticking once a second.
  useEffect(() => {
    if (!speaker) return;
    const t = window.setInterval(() => {
      setNow(new Date());
      setSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(t);
  }, [speaker]);

  // Speaker notes: the bundled app's eval — a metadata query filtered to
  // the current page (documents author `#metadata("…") <speaker-note>`).
  useEffect(() => {
    if (!speaker || !evalNotes) {
      setNote(null);
      return;
    }
    let cancelled = false;
    void evalNotes(page)
      .then((text) => {
        if (!cancelled) setNote(text && text.length > 0 ? text : null);
      })
      .catch(() => {
        if (!cancelled) setNote(null);
      });
    return () => {
      cancelled = true;
    };
  }, [speaker, evalNotes, page]);

  // The upcoming-slide preview (sidebar) — same raster pipeline, CSS-fit.
  useEffect(() => {
    if (!speaker) return;
    const next = page + 1;
    const m = pages[next];
    const canvas = upcomingRef.current;
    if (!m || zoom <= 0 || !canvas) return;
    let cancelled = false;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const paint = (px: PagePixels) => {
      if (cancelled) return;
      const cv = upcomingRef.current;
      if (!cv) return;
      cv.width = px.width;
      cv.height = px.height;
      const ctx = cv.getContext('2d');
      if (ctx) {
        const bytes = px.data instanceof Uint8ClampedArray ? px.data : new Uint8ClampedArray(px.data);
        ctx.putImageData(new ImageData(bytes, px.width, px.height), 0, 0);
      }
    };
    const cached = cacheRef.current.get(next);
    if (cached && Math.abs(cached.width / m.width - zoom * dpr) <= zoom * dpr * 0.02) {
      paint(cached);
    } else {
      void renderPage(next, zoom * dpr).then((px) => {
        if (!px || cancelled) return;
        cacheRef.current.set(next, px);
        paint(px);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [speaker, pages, page, zoom, renderPage]);

  // Overlays + cursor auto-hide after HIDE_TIME of no mouse movement.
  useEffect(() => {
    const bump = () => {
      setIdle(false);
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(() => setIdle(true), HIDE_TIME);
    };
    bump();
    window.addEventListener('mousemove', bump);
    return () => {
      window.removeEventListener('mousemove', bump);
      window.clearTimeout(idleTimer.current);
    };
  }, []);

  if (htmlMode) {
    // The bundled app's noPresentationMode screen.
    return (
      <div className="presentation-overlay">
        <div className="presentation-gate">
          <MonitorX size={56} aria-hidden="true" />
          <p>Presentation mode is not available with HTML preview.</p>
          <button type="button" className="typst-ctl typst-ctl-boxed" onClick={stop}>
            Go back
          </button>
        </div>
      </div>
    );
  }

  const fmtClock = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const fmtTimer =
    seconds >= 3600
      ? `${Math.floor(seconds / 3600)}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
      : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <div
      className={`presentation-overlay${idle ? ' is-idle' : ''}${blackout ? ' is-blackout' : ''}${speaker ? ' is-speaker' : ''}`}
      onClick={(e) => {
        if (!blackout && e.button === 0) goNext();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        goPrev();
      }}
    >
      <div className="presentation-body">
        <div className="presentation-stage">
          {count === 0 ? (
            <div className="presentation-loading">Loading presentation</div>
          ) : (
            <canvas ref={canvasRef} className="presentation-slide" />
          )}
        </div>

        {/* Speaker sidebar (the bundled SpeakerPanel): upcoming slide, clocks,
            notes. Its clicks don't advance the deck. */}
        {speaker && (
          <aside
            className="presentation-sidebar"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
          >
            <figure className="presentation-upcoming">
              <figcaption>Up next</figcaption>
              {pages[page + 1] ? (
                <canvas ref={upcomingRef} className="presentation-upcoming-slide" />
              ) : (
                <div className="presentation-upcoming-empty">Last slide</div>
              )}
            </figure>
            <div className="presentation-clocks">
              <div className="presentation-clock">
                <p>Local time</p>
                <div>{fmtClock}</div>
              </div>
              <div className="presentation-clock">
                <p>Timer</p>
                <div className="presentation-timer">
                  {fmtTimer}
                  <button
                    type="button"
                    className="typst-ctl typst-ctl-icon presentation-tool"
                    onClick={() => setSeconds(0)}
                    title="Reset timer"
                    aria-label="Reset timer"
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>
              </div>
            </div>
            {note !== null && (
              <div className="presentation-notes">
                <div className="presentation-note-content" style={{ fontSize: `${noteFont}em` }}>
                  {note}
                </div>
                <div className="presentation-note-controls">
                  <button
                    type="button"
                    className="typst-ctl typst-ctl-icon presentation-tool"
                    onClick={() => setNoteFont((f) => Math.max(NOTE_FONT.min, f - NOTE_FONT.step))}
                    title="Decrease font size"
                    aria-label="Decrease note font size"
                  >
                    <AArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="typst-ctl typst-ctl-icon presentation-tool"
                    onClick={() => setNoteFont((f) => Math.min(NOTE_FONT.max, f + NOTE_FONT.step))}
                    title="Increase font size"
                    aria-label="Increase note font size"
                  >
                    <AArrowUp size={13} />
                  </button>
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Progress bar (the SpeakerPanel's `progressbar` role) */}
        {speaker && count > 0 && (
          <div
            className="presentation-progress"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={count}
            aria-valuenow={page + 1}
          >
            <div className="presentation-progress-fill" style={{ width: `${((page + 1) / count) * 100}%` }} />
          </div>
        )}
      </div>

      {/* Stop overlay (bundled app's `.close` group) */}
      <div className={`presentation-tools presentation-tools--close${idle ? ' is-hidden' : ''}`}>
        <button
          type="button"
          className="typst-ctl typst-ctl-icon presentation-tool"
          onClick={stop}
          title="Stop presentation (Esc)"
          aria-label="Stop presentation"
        >
          <X size={15} />
        </button>
      </div>

      {/* Navigation overlay (bundled app's `.controls` group) */}
      <div className={`presentation-tools presentation-tools--controls${idle ? ' is-hidden' : ''}`}>
        <button
          type="button"
          className="typst-ctl typst-ctl-icon presentation-tool"
          onClick={(e) => {
            e.stopPropagation();
            goPrev();
          }}
          disabled={page <= 0}
          title="Previous slide (←)"
          aria-label="Previous slide"
        >
          <ChevronLeft size={15} />
        </button>
        <span className="presentation-counter">{count === 0 ? '–' : `${page + 1} / ${count}`}</span>
        <button
          type="button"
          className="typst-ctl typst-ctl-icon presentation-tool"
          onClick={(e) => {
            e.stopPropagation();
            goNext();
          }}
          disabled={page >= count - 1}
          title="Next slide (→)"
          aria-label="Next slide"
        >
          <ChevronRight size={15} />
        </button>
        <span className="presentation-divider" aria-hidden="true" />
        <button
          type="button"
          className={`typst-ctl typst-ctl-icon presentation-tool${blackout ? ' is-active' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            setBlackout((b) => !b);
          }}
          title="Blackout (B)"
          aria-label="Blackout"
          aria-pressed={blackout}
        >
          <span className="presentation-blackout-dot" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
