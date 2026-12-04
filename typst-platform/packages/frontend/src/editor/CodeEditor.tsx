import DOMPurify from 'dompurify';
import { markdown } from '@codemirror/lang-markdown';
import { StreamLanguage } from '@codemirror/language';
import { COMPLETION_BOOSTS, loadTags, TYPST_LANGUAGE_DATA, typstHighlightStyle } from './extensions/typstSyntax.js';
import { Bold, Check, Code, Reply, Heading, Italic, Link2, List, ListOrdered, MessageSquarePlus, Redo2, Sigma, Trash2, Type, Undo2, X } from 'lucide-react';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { CommentView } from './commentAnchors.js';
import { useMenuClose } from '../components/Menu.js';
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  Transaction,
} from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  scrollPastEnd,
  showTooltip,
  tooltips,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import {
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  standardKeymap,
  toggleComment,
  undo,
} from '@codemirror/commands';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {
  search,
  searchKeymap,
  openSearchPanel,
  highlightSelectionMatches,
} from '@codemirror/search';
import { createCustomSearchPanel } from './EditorSearchPanel.js';
import { interactiveHoverTooltip } from './interactiveHoverTooltip.js';
import {
  defaultHighlightStyle,
  highlightingFor,
  indentOnInput,
  indentService,
  indentUnit,
  syntaxHighlighting,
  type IndentContext,
} from '@codemirror/language';
import type { Tag, } from '@lezer/highlight';
import type { TypstWasmCompiler } from './TypstWasmCompiler.js';
import { REFERENCE_URL, SPELL_LANGUAGES } from './spellLanguages.js';
import '../components/Controls.css';
import './CodeSurface.css';
import './CodeEditor.css';
// the comment card's look is the Improve panel's (the reference for every comment box)
import './ImprovePanel.css';

// The bundled app's help constants (its environment table): where the error
// card's fallback remedies point.
const DOCS_URL = 'https://typst.app/docs/';
const FORUM_URL = 'https://forum.typst.app';
const DISCORD_INVITE = 'https://discord.gg/2uDybryKPe';
const GITHUB_ISSUES_URL = 'https://github.com/typst/typst/issues/new/choose';

// ---- Jump navigation (the bundled app's jumpToPosition) --------------------
//
// The bundled app funnels every "go to this source position" interaction —
// preview clicks, outline clicks, diagnostics, peer cursors — through one
// primitive: dispatch the selection, then on the next frame focus the editor
// and measure the caret to (a) scroll it to a quarter of the scroller's
// height and (b) pop a 64px fading circle (`#jump-highlight`) at the caret.
// Ported with the same scroll algorithm, timing, and animation.

interface JumpToPositionOptions {
  highlight?: boolean;
  focus?: boolean;
}

/** Place the caret at `pos` (optionally extending to `anchor`), scroll it into
 * view, focus the editor, and pop the jump-highlight circle at the caret. */
export function jumpToSourcePosition(
  view: EditorView,
  pos: number,
  anchor?: number,
  opts?: JumpToPositionOptions,
): void {
  view.dispatch({ selection: EditorSelection.single(pos, anchor), scrollIntoView: true });
  if (opts?.highlight === false && opts?.focus === false) return;
  // Two frames, not one: the first frame applies CM's scrollIntoView, but a
  // jump into a not-yet-rendered block (long-distance jumps) is still using
  // extrapolated line heights there — coordsAtPos read that early sits tens
  // of px off, which would anchor the scroll AND the pop circle to the wrong
  // spot. The second frame runs after CM has measured the real block.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (opts?.focus !== false) view.focus();
      view.requestMeasure({
        read: () => ({
          cursor: view.coordsAtPos(pos),
          scroller: view.scrollDOM.getBoundingClientRect(),
        }),
        write: ({ cursor, scroller }) => {
          if (!cursor) return;
          // Caret center lands at a QUARTER of the scroller's height (not the
          // center); near the document top the scroll snaps to 0 instead.
          const quarter = (scroller.top + scroller.bottom) / 4;
          const caretCenter = (cursor.top + cursor.bottom) / 2;
          const contentTop = view.scrollDOM.scrollTop + cursor.top;
          // The highlight div is positioned relative to its offsetParent (the
          // editor host), while the measured rects are viewport-relative.
          // offsetParent is null while the circle is display:none — the mount
          // host is the positioned parent, so resolve through it directly.
          const jumpDiv = document.getElementById('jump-highlight');
          const hostEl = jumpDiv?.parentElement ?? jumpDiv?.offsetParent ?? null;
          const hostRect = hostEl?.getBoundingClientRect() ?? null;
          const hostLeft = hostRect?.left ?? 0;
          const hostTop = hostRect?.top ?? 0;
          if (contentTop < quarter) {
            view.scrollDOM.scrollTop = 0;
            if (opts?.highlight !== false) {
              showJumpHighlight(cursor.left - hostLeft, contentTop - hostTop);
            }
          } else {
            const delta = Math.abs(caretCenter - quarter) > 5 ? caretCenter - quarter : 0;
            view.scrollDOM.scrollTop += delta;
            if (opts?.highlight !== false) {
              showJumpHighlight(cursor.left - hostLeft, cursor.top - delta - hostTop);
            }
          }
        },
      });
    });
  });
}

/** Show the jump-highlight circle at host-relative (left, top), restarting
 * its pop animation via the `animation: none` → reflow trick (same hack the
 * bundled app uses so back-to-back jumps animate every time). */
function showJumpHighlight(left: number, top: number): void {
  const div = document.getElementById('jump-highlight');
  if (!div) return;
  div.style.left = `${left - 34}px`;
  div.style.top = `${4 + top - 32}px`;
  div.style.display = 'block';
  div.style.animation = 'none';
  void div.offsetHeight; // force a reflow so the animation actually restarts
  div.style.animation = '';
}

/** Create the (initially hidden) jump-highlight div, appended to the editor
 * host once per editor at mount — the bundled app does the same. */
function createHighlightDiv(id: string): HTMLDivElement {
  const div = document.createElement('div');
  div.id = id;
  div.className = 'highlight';
  div.style.display = 'none';
  return div;
}

export interface CodeEditorProps {
  value: string;
  onChange: (newValue: string) => void;
  fileName: string;
  /** Whether this file is a Typst file (enables the core-driven features). */
  isTypst?: boolean;
  /** The compiler core: completions, hover tooltips and semantic highlighting
   * all come from core ops (autocomplete/tooltip/highlight) — the same
   * extension sources the bundled app wires into its CodeMirror editor. */
  compiler?: TypstWasmCompiler | null;
  onSave?: () => void;
  readOnly?: boolean;
  /**
   * Request to scroll a line into view (outline panel navigation). The nonce
   * makes repeated requests to the same line still fire.
   */
  scrollRequest?: { line: number; offset?: number; nonce: number } | null;
  /** Other people's carets/selections in this file, rendered as overlays. */
  remoteCursors?: RemoteCursorView[];
  /** Fires on caret/selection moves with [head, anchor] char offsets. */
  onCaretChange?: (head: number, anchor: number | null) => void;
  /**
   * Comment anchors in this file, highlighted in the text. Offsets are plain
   * char positions resolved by the parent (which owns the yjs doc).
   */
  commentRanges?: Array<{ id: string; from: number; to: number; resolved: boolean }>;
  /** Full comment items for the active file, used to populate comment tooltips. */
  comments?: CommentView[];
  /** Handler to submit a reply to a comment. */
  onReplyComment?: (commentId: string, content: string) => void;
  /** Handler to resolve/unresolve a comment. */
  onResolveComment?: (commentId: string, resolved: boolean) => void;
  /** Handler to delete a comment. */
  onDeleteComment?: (commentId: string) => void;
  /** Currently active side panel kind. */
  activePanel?: string | null;
  /** Focus a comment thread in the Improve/Comments panel if open. */
  onFocusCommentInPanel?: (commentId: string) => void;
  /** Fires when the user asks to comment on the current selection. */
  onCommentFromSelection?: (from: number, to: number, quote: string) => void;
  /**
   * A comment being written on a selection of this file. It opens as a tooltip at that text —
   * the popup that shows a comment — and not as a card in the side panel.
   */
  commentComposer?: { from: number; to: number; quote: string } | null;
  /** The comment written in the composer. */
  onCreateComment?: (content: string) => void;
  /** The composer was dismissed. */
  onDismissComposer?: () => void;
  /** Misspelling ranges from the core spellcheck pipeline (squiggles). */
  misspellings?: Array<{ start: number; end: number }>;
  /** Error/warning diagnostics from the core (severity-colored wavy
   * underlines; hovering one opens the bundled app's error card). */
  lintDiagnostics?: Array<{
    start: number; end: number; severity: string; message: string;
    hints?: string[]; path?: string; package?: string;
  }>;
  /** Spellcheck services for the explicit-completion branch (suggestions,
   * add-to-dictionary, disable) — mirrors the bundled app's autocomplete
   * wrapper over its misspelling diagnostics. */
  spellcheck?: {
    enabled: boolean;
    suggest: (word: string, lang?: string, region?: string) => Promise<string[]>;
    addWord: (word: string) => void;
    disable: () => void;
  };
  /** Live editor settings from Project Settings */
  fontSize?: number;
  lineNumbers?: string;
  fontFamily?: string;
  vimMode?: boolean;
  writingDirection?: 'ltr' | 'rtl';
  /** Receives the live CodeMirror view (e.g. so jumps from the preview panel
   * can move the caret). Cleared on unmount. */
  viewRef?: React.MutableRefObject<import('@codemirror/view').EditorView | null>;
}

/** A peer's caret mapped to editor coordinates for rendering. */
export interface RemoteCursorView {
  peerId: string;
  name: string;
  color: string;
  /** Caret position as a char offset into the editor value. */
  head: number;
  /** Selection anchor as a char offset, or null for a collapsed caret. */
  anchor: number | null;
}

// ---- Effects/fields for props-driven decorations ---------------------------

const setCursorsEffect = StateEffect.define<RemoteCursorView[]>();
const setCommentsEffect = StateEffect.define<Array<{ id: string; from: number; to: number; resolved: boolean }>>();
const setHighlightDecosEffect = StateEffect.define<DecorationSet>();
const setMisspellingsEffect = StateEffect.define<Array<{ start: number; end: number }>>();

/** Zero-width peer caret with a hanging name tag. */
class PeerCursorWidget extends WidgetType {
  constructor(readonly name: string, readonly color: string) { super(); }
  override eq(other: PeerCursorWidget) { return other.name === this.name && other.color === this.color; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-peer-caret';
    wrap.style.position = 'relative';
    const bar = document.createElement('span');
    bar.style.cssText = `position:absolute;left:-1px;top:0;width:2px;height:17px;background:${this.color};border-radius:1px;`;
    const label = document.createElement('span');
    label.textContent = this.name;
    label.style.cssText = `position:absolute;left:-1px;bottom:calc(100% + 1px);padding:1px 5px;border-radius:3px;background:${this.color};color:#fff;font-size:10px;font-weight:600;line-height:14px;white-space:nowrap;z-index:2;`;
    wrap.append(bar, label);
    return wrap;
  }
  override ignoreEvent() { return true; }
}

function buildCursorDecorations(cursors: RemoteCursorView[], docLength: number): DecorationSet {
  const ranges: Array<import('@codemirror/state').Range<Decoration>> = [];
  for (const c of cursors) {
    const head = Math.max(0, Math.min(c.head, docLength));
    if (c.anchor !== null && c.anchor !== c.head) {
      const anchor = Math.max(0, Math.min(c.anchor, docLength));
      if (anchor !== head) {
        ranges.push(Decoration.mark({ class: 'cm-peer-selection', attrs: { style: `background-color: ${c.color}40` } }).range(
          Math.min(anchor, head), Math.max(anchor, head),
        ));
      }
    }
    ranges.push(Decoration.widget({ widget: new PeerCursorWidget(c.name, c.color), side: 1 }).range(head));
  }
  return Decoration.set(ranges, true);
}

function buildCommentDecorations(ranges: Array<{ id: string; from: number; to: number; resolved: boolean }>, docLength: number): DecorationSet {
  const marks: Array<import('@codemirror/state').Range<Decoration>> = [];
  for (const r of ranges) {
    const from = Math.max(0, Math.min(r.from, docLength));
    const to = Math.max(0, Math.min(r.to, docLength));
    if (from >= to) continue;
    marks.push(Decoration.mark({ class: r.resolved ? 'cm-comment-anchor-resolved' : 'cm-comment-anchor' }).range(from, to));
  }
  return Decoration.set(marks, true);
}

/**
 * Core `highlight` triples ([start, end, tagIndex]) → mark decorations whose
 * class comes from the registered highlight styles (same resolution as the
 * bundled app's createDecorations). Unknown tag indexes are skipped; ranges
 * are clamped to the document.
 */
function createHighlightDecorations(
  state: import('@codemirror/state').EditorState,
  data: ArrayLike<number>,
  tagMap: Array<Tag | undefined>,
): DecorationSet {
  const docLength = state.doc.length;
  const ranges: Array<import('@codemirror/state').Range<Decoration>> = [];
  for (let i = 0; i + 2 < data.length; i += 3) {
    const from = Math.min(data[i], docLength);
    const to = Math.min(data[i + 1], docLength);
    const tag = tagMap[data[i + 2]];
    if (!tag || from >= to) continue;
    const cls = highlightingFor(state, [tag]);
    if (cls) ranges.push(Decoration.mark({ class: cls }).range(from, to));
  }
  return Decoration.set(ranges, true);
}

const biblatexLanguage = StreamLanguage.define<{ inEntry: boolean; expectKey: boolean; braceDepth: number; inQuote: boolean }>({
  startState: () => ({ inEntry: false, expectKey: false, braceDepth: 0, inQuote: false }),
  token(stream, state) {
    if (state.inQuote) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
        } else if (ch === '"') {
          state.inQuote = false;
          break;
        }
      }
      return 'string';
    }
    if (stream.eatSpace()) return null;
    if (stream.peek() === '%' && state.braceDepth === 0) {
      stream.skipToEnd();
      return 'comment';
    }
    if (state.braceDepth === 0 && stream.match(/^@[a-zA-Z]+/)) {
      state.inEntry = true;
      state.expectKey = true;
      return 'keyword';
    }
    if (state.expectKey && stream.match(/^[^,\s{}()]+(?=\s*,)/)) {
      state.expectKey = false;
      return 'variableName';
    }
    if (stream.peek() === '{') {
      stream.next();
      state.braceDepth++;
      return 'bracket';
    }
    if (stream.peek() === '}') {
      stream.next();
      state.braceDepth = Math.max(0, state.braceDepth - 1);
      if (state.braceDepth === 0) {
        state.inEntry = false;
        state.expectKey = false;
      }
      return 'bracket';
    }
    if (stream.peek() === '"') {
      stream.next();
      state.inQuote = true;
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
        } else if (ch === '"') {
          state.inQuote = false;
          break;
        }
      }
      return 'string';
    }
    if (state.braceDepth >= 2) {
      if (stream.peek() === '\\') {
        stream.next();
        if (!stream.eol()) stream.next();
        return 'string';
      }
      if (stream.match(/^[^{}"\\]+/)) {
        return 'string';
      }
    }
    if (state.inEntry && state.braceDepth === 1 && stream.match(/^[a-zA-Z_][a-zA-Z0-9_-]*(?=\s*=)/)) {
      return 'propertyName';
    }
    if (stream.match(/^[0-9]+/)) return 'number';
    if (stream.eat('#') || stream.eat('=')) return 'operator';
    stream.next();
    return null;
  },
});

function getLanguageExtension(fileName: string, isTypst: boolean) {
  if (isTypst) return EditorState.languageData.of(() => [TYPST_LANGUAGE_DATA]);
  if (/\.(md|markdown|mdx)$/i.test(fileName)) return markdown();
  if (/\.(bib|biblatex|bibtex)$/i.test(fileName)) return biblatexLanguage;
  return [];
}

const cursorsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setCursorsEffect)) next = buildCursorDecorations(e.value, tr.state.doc.length);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const commentsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setCommentsEffect)) next = buildCommentDecorations(e.value, tr.state.doc.length);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const openCommentEffect = StateEffect.define<{ id: string; from: number; to: number }>();
const closeCommentEffect = StateEffect.define<void>();
const activeTooltipSubscribers = new Map<string, () => void>();
const viewPropsMap = new WeakMap<EditorView, React.MutableRefObject<any>>();

function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * A comment, as the Improve panel shows one — the reference for every comment box: the card with
 * its accent border, the author in the accent colour with the time beside, the text, the replies,
 * and the row of reply arrow, reply field and actions. The tooltip adds only its close button.
 */
const CommentTooltipCard: React.FC<{
  comment: CommentView;
  onClose: () => void;
  onReply: (content: string) => void;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
}> = ({ comment, onClose, onReply, onResolve, onDelete }) => {
  const [replyText, setReplyText] = useState('');

  const submitReply = () => {
    const content = replyText.trim();
    if (!content) return;
    onReply(content);
    setReplyText('');
  };

  const authorName = comment.createdBy?.name || 'Anonymous';

  return (
    <div
      className="improve-comment-card"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-label="Comment details"
    >
      <div className="improve-comment-top">
        <span className="improve-comment-author">{authorName}</span>
        <div className="improve-comment-meta">
          {comment.resolved && <span className="improve-comment-line">Resolved</span>}
          <span>{timeAgo(comment.created)}</span>
          <span className="cm-comment-tooltip-actions">
            <button
              type="button"
              className="improve-action-btn"
              title={comment.resolved ? 'Reopen comment' : 'Resolve comment'}
              aria-label={comment.resolved ? 'Reopen comment' : 'Resolve comment'}
              onClick={() => onResolve(!comment.resolved)}
            >
              <Check size={14} />
            </button>
            <button type="button" className="improve-action-btn" title="Delete comment" aria-label="Delete comment" onClick={onDelete}>
              <Trash2 size={14} />
            </button>
            <button type="button" className="improve-action-btn" title="Close" aria-label="Close" onClick={onClose}>
              <X size={14} />
            </button>
          </span>
        </div>
      </div>

      <div className="improve-comment-body">{comment.content}</div>

      {comment.replies && comment.replies.length > 0 && (
        <div className="improve-comment-replies">
          {comment.replies.map((reply) => (
            <div key={reply.id} className="improve-comment-reply-item">
              <span className="improve-reply-author">{reply.createdBy?.name || 'Anonymous'}: </span>
              <span>{reply.content}</span>
            </div>
          ))}
        </div>
      )}

      <div className="improve-comment-footer">
        <div className="improve-comment-reply-wrap">
          <Reply size={14} className="improve-reply-icon" />
          <input
            type="text"
            className="improve-comment-reply-input"
            placeholder="Reply..."
            value={replyText}
            autoFocus
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submitReply();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
              }
            }}
          />
        </div>
        <div className="improve-comment-btns">
          <button type="button" className="improve-action-btn" title="Send reply" aria-label="Send reply" disabled={!replyText.trim()} onClick={submitReply}>
            <Check size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};

/** A comment being written: the card's reply row alone — ↩  [ Enter comment… ]  ✓  ×. */
const CommentComposerCard: React.FC<{ onConfirm: (content: string) => void; onCancel: () => void }> = ({ onConfirm, onCancel }) => {
  const [text, setText] = useState('');
  const submit = () => {
    const content = text.trim();
    if (content) onConfirm(content);
  };
  return (
    <div
      className="improve-comment-card"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-label="New comment"
    >
      <div className="improve-comment-footer">
        <div className="improve-comment-reply-wrap">
          <Reply size={14} className="improve-reply-icon" />
          <input
            className="improve-comment-reply-input"
            type="text"
            value={text}
            autoFocus
            placeholder="Enter comment…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        </div>
        <div className="improve-comment-btns">
          <button type="button" className="improve-action-btn" title="Comment (Enter)" aria-label="Comment" disabled={!text.trim()} onClick={submit}>
            <Check size={14} />
          </button>
          <button type="button" className="improve-action-btn" title="Cancel (Esc)" aria-label="Cancel" onClick={onCancel}>
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};

const activeCommentTooltipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    for (const e of tr.effects) {
      if (e.is(openCommentEffect)) {
        const { id: commentId, from, to } = e.value;
        return {
          pos: from,
          end: to,
          above: true,
          arrow: true,
          strictSide: false,
          create(view) {
            const dom = document.createElement('div');
            dom.className = 'cm-comment-tooltip';
            const root = createRoot(dom);

            const render = () => {
              const props = viewPropsMap.get(view)?.current;
              const currentComment = props?.comments?.find((c: CommentView) => c.id === commentId);
              if (!currentComment) {
                // this also runs from the tooltip's creation, inside an update of the view: the
                // close goes out after it, never during it
                setTimeout(() => view.dispatch({ effects: closeCommentEffect.of() }), 0);
                return;
              }
              root.render(
                <CommentTooltipCard
                  comment={currentComment}
                  onClose={() => {
                    view.dispatch({ effects: closeCommentEffect.of() });
                    view.focus();
                  }}
                  onReply={(content) => {
                    props?.onReplyComment?.(commentId, content);
                  }}
                  onResolve={(resolved) => {
                    props?.onResolveComment?.(commentId, resolved);
                  }}
                  onDelete={() => {
                    props?.onDeleteComment?.(commentId);
                    view.dispatch({ effects: closeCommentEffect.of() });
                  }}
                />
              );
            };

            render();
            activeTooltipSubscribers.set(commentId, render);

            return {
              dom,
              destroy() {
                activeTooltipSubscribers.delete(commentId);
                setTimeout(() => root.unmount(), 0);
              },
            };
          },
        };
      }
      if (e.is(closeCommentEffect)) {
        return null;
      }
    }
    if (tr.docChanged && tooltip) {
      return {
        ...tooltip,
        pos: tr.changes.mapPos(tooltip.pos),
        end: tooltip.end != null ? tr.changes.mapPos(tooltip.end) : undefined,
      };
    }
    return tooltip;
  },
  provide: (f) => showTooltip.from(f),
});

/** The composer opens at the text it is about; it closes when the comment is sent or dismissed. */
const openComposerEffect = StateEffect.define<{ from: number; to: number }>();
const closeComposerEffect = StateEffect.define<void>();
const commentComposerTooltipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    for (const e of tr.effects) {
      if (e.is(openComposerEffect)) {
        const { from, to } = e.value;
        return {
          pos: from,
          end: to,
          above: true,
          arrow: true,
          strictSide: false,
          // Created inside an update of the view: nothing here may dispatch — the composer is
          // closed by the editor's own effect when its props say it is gone.
          create(view) {
            const dom = document.createElement('div');
            // the same chrome and type as a comment card: the tooltip element carries their class
            dom.className = 'cm-comment-tooltip cm-comment-composer';
            const root = createRoot(dom);
            const dismiss = () => {
              view.dispatch({ selection: { anchor: to }, scrollIntoView: false });
              viewPropsMap.get(view)?.current.onDismissComposer?.();
            };
            root.render(
              <CommentComposerCard
                onConfirm={(content) => {
                  // done with the selection: a cursor where the commented text ends
                  view.dispatch({ selection: { anchor: to }, scrollIntoView: false });
                  viewPropsMap.get(view)?.current.onCreateComment?.(content);
                }}
                onCancel={dismiss}
              />,
            );
            // A press anywhere else — in the text, in a panel, outside the window's content — dismisses
            // the composer, as any popover goes. Heard first, on the way down, so that nothing else
            // acts on a press the composer was still there for.
            const elsewhere = (event: PointerEvent) => {
              if (event.target instanceof Node && dom.contains(event.target)) return;
              dismiss();
            };
            document.addEventListener('pointerdown', elsewhere, true);
            return {
              dom,
              destroy() {
                document.removeEventListener('pointerdown', elsewhere, true);
                setTimeout(() => root.unmount(), 0);
              },
            };
          },
        };
      }
      if (e.is(closeComposerEffect)) return null;
    }
    if (tr.docChanged && tooltip) {
      return {
        ...tooltip,
        pos: tr.changes.mapPos(tooltip.pos),
        end: tooltip.end != null ? tr.changes.mapPos(tooltip.end) : undefined,
      };
    }
    return tooltip;
  },
  provide: (f) => showTooltip.from(f),
});

const commentClickHandlers = [
  EditorView.domEventHandlers({
    click(event, view) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      // a comment is being written at the text: the click is for it, not for opening a card there
      if (view.state.field(commentComposerTooltipField, false)) return false;
      const props = viewPropsMap.get(view)?.current;
      const ranges = props?.commentRanges;
      if (ranges && ranges.length > 0) {
        const hit = ranges.find((r: any) => r.from <= pos && pos <= r.to);
        if (hit) {
          view.dispatch({ effects: openCommentEffect.of({ id: hit.id, from: hit.from, to: hit.to }) });
          if (props?.activePanel === 'improve' || props?.activePanel === 'comments') {
            props?.onFocusCommentInPanel?.(hit.id);
          }
          return true;
        }
      }
      if (view.state.field(activeCommentTooltipField, false)) {
        view.dispatch({ effects: closeCommentEffect.of() });
      }
      return false;
    },
  }),
  Prec.highest(
    keymap.of([
      {
        key: 'Escape',
        run: (view) => {
          if (view.state.field(activeCommentTooltipField, false)) {
            view.dispatch({ effects: closeCommentEffect.of() });
            return true;
          }
          return false;
        },
      },
    ])
  ),
];

const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setHighlightDecosEffect)) next = e.value;
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const misspellingsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setMisspellingsEffect)) {
      const marks: Array<import('@codemirror/state').Range<Decoration>> = [];
      for (const m of e.value) {
        const from = Math.max(0, Math.min(m.start, tr.state.doc.length));
        const to = Math.max(0, Math.min(m.end, tr.state.doc.length));
        if (from >= to) continue;
        marks.push(Decoration.mark({ class: 'cm-spell-misspelling' }).range(from, to));
      }
      next = Decoration.set(marks, true);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const setLintDiagsEffect = StateEffect.define<Array<{
  start: number; end: number; severity: string; message: string;
  hints?: string[]; path?: string; package?: string;
}>>();

/** Error/warning diagnostic underlines (the bundled app's lint ranges: wavy
 * marks in the severity color — error red, warning amber). */
const lintField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setLintDiagsEffect)) {
      const marks: Array<import('@codemirror/state').Range<Decoration>> = [];
      for (const m of e.value) {
        const from = Math.max(0, Math.min(m.start, tr.state.doc.length));
        const to = Math.max(0, Math.min(m.end, tr.state.doc.length));
        if (from >= to) continue;
        marks.push(Decoration.mark({ class: `cm-diag-${m.severity}` }).range(from, to));
      }
      next = Decoration.set(marks, true);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ---- The misspelling hover card (the bundled app's Tooltip + determineHelp) -

function capitalizeFirst(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** The bundled app's TextWithCode: splits the text on backticks; odd segments
 * render as inline `code` chips, even segments stay plain. All tooltip text —
 * title and remedy lines alike — flows through this. */
function textWithCode(parent: HTMLElement, content: string) {
  const span = document.createElement('span');
  const parts = content.split('`');
  parts.forEach((part, i) => {
    if (i % 2 === 0) {
      span.appendChild(document.createTextNode(part));
    } else {
      const code = document.createElement('code');
      code.textContent = part;
      span.appendChild(code);
    }
  });
  parent.appendChild(span);
}

/** A remedy line's parts (the bundled app's help item shape: `long` texts and
 * `action` parts pointing into `remedy`). */
type SpellHelpPart = { kind: 'text'; content: string } | { kind: 'action'; content: string; remedyIdx?: number };
/** The bundled app's remedy kinds: a source change, a view callback, or a
 * reference-docs link. */
type SpellRemedy =
  | { type: 'changes'; from: number; to: number; insert: string }
  | { type: 'fn'; run: () => void }
  | { type: 'link'; href: string };
type SpellHelp = { long: SpellHelpPart[]; remedy: SpellRemedy[] };

/** The bundled app's renderHelp: text parts through TextWithCode; action
 * parts become docs `<a target="typstAssist">` links for link remedies and
 * `<button>`s (styled as inline links) for applied remedies. */
function renderSpellHelp(li: HTMLElement, help: SpellHelp, view: EditorView) {
  for (const part of help.long) {
    if (part.kind === 'text') {
      textWithCode(li, part.content);
      continue;
    }
    const remedy = help.remedy[part.remedyIdx ?? 0];
    if (remedy.type === 'link') {
      const a = document.createElement('a');
      a.href = remedy.href;
      a.target = 'typstAssist';
      a.rel = 'noreferrer noopener';
      textWithCode(a, part.content);
      li.appendChild(a);
    } else {
      const button = document.createElement('button');
      // preventDefault on mousedown keeps editor focus (a focus steal would
      // tear the tooltip down before the click lands).
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', () => {
        if (remedy.type === 'changes') view.dispatch({ changes: { from: remedy.from, to: remedy.to, insert: remedy.insert } });
        else remedy.run();
      });
      textWithCode(button, part.content);
      li.appendChild(button);
    }
  }
}

/**
 * The hover card the bundled app renders for lint diagnostics (its lint
 * `renderMessage` → Tooltip: `{capitalize(severity)}: {capitalize(message)}`
 * with the message through TextWithCode, plus a Remedy list built by
 * determineHelp). For misspellings that's determineHelp's misspelling branch:
 * one "Did you mean X?" per dictionary suggestion (click replaces the range),
 * the personal-dictionary save, the dialect note from the bundled app's
 * languages table with `text.lang`/`text.region` reference links (the region
 * line only for languages with several dictionaries), and the spellcheck
 * toggle. For errors/warnings it's the generic fallback: the core's own
 * hints capitalized first, then the docs/community/GitHub remedies (a
 * package diagnostic links the package's docs instead; its "Provide
 * feedback" overlay remedy routes to GitHub issues here). All link remedies
 * render as `<a target="typstAssist">`, exactly like its renderHelp.
 */
function buildDiagnosticTooltip(opts: {
  severity: string;
  message?: string;
  hints?: string[];
  package?: string;
  from: number;
  to: number;
  view: EditorView;
  // Misspelling-only extras (suggestions/dictionary/dialect/toggle).
  word?: string;
  suggestions?: string[];
  lang?: string;
  region?: string;
  onAdd?: () => void;
  onDisable?: () => void;
}): { dom: HTMLElement } {
  const { severity, message, hints, from, to, view, word, suggestions, lang, region, onAdd, onDisable } = opts;
  const pkg = opts.package;
  const dom = document.createElement('div');
  dom.className = `typst-spell-tooltip typst-diag-${severity}`;

  // Top section: "<Severity>: <message>" (the wasm diagnostic's own strings).
  const top = document.createElement('div');
  top.className = 'typst-spell-top';
  const label = document.createElement('strong');
  label.textContent = `${capitalizeFirst(severity)}: `;
  top.appendChild(label);
  textWithCode(top, capitalizeFirst(message ?? `the word "${word}" seems to be misspelled`));
  dom.appendChild(top);

  // Remedy list (the bundled app's determineHelp).
  const txt = (content: string): SpellHelpPart => ({ kind: 'text', content });
  const act = (content: string, remedyIdx?: number): SpellHelpPart => ({ kind: 'action', content, remedyIdx });

  // The core's own hints lead the list, capitalized, as plain bullets.
  const help: SpellHelp[] = (hints ?? []).map((h): SpellHelp => ({ long: [txt(capitalizeFirst(h))], remedy: [] }));

  const isSpell = typeof word === 'string' && Array.isArray(suggestions);
  if (isSpell) {
    const dialects = SPELL_LANGUAGES.filter((l) => l.lang === lang);
    const dialect = SPELL_LANGUAGES.find((l) => l.lang === lang && l.region === region) ?? dialects[0];
    const langDocs: SpellRemedy[] = [{ type: 'link', href: `${REFERENCE_URL}/text/text/#parameters-lang` }];
    const regionDocs: SpellRemedy[] = [{ type: 'link', href: `${REFERENCE_URL}/text/text/#parameters-region` }];
    help.push(
      ...suggestions!.map((s): SpellHelp => ({
        long: [txt('Did you mean '), act(s), txt('?')],
        remedy: [{ type: 'changes', from, to, insert: s }],
      })),
      {
        long: [txt('Save '), act(word!), txt(' in your personal dictionary.')],
        remedy: [{ type: 'fn', run: onAdd! }],
      },
      {
        long: [
          ...(dialect ? [txt(`This word was spellchecked in ${dialect.name}. `)] : []),
          txt('To adjust the '),
          act('language'),
          txt(', use `#set text(lang: "..")`.'),
        ],
        remedy: langDocs,
      },
      ...(dialects.length > 1 ? [{
        long: [
          txt('Words in this language are spelled differently in various parts of the world. To adjust the '),
          act('region'),
          txt(', use `#set text(region: "..")`.'),
        ],
        remedy: regionDocs,
      }] : []),
      {
        long: [txt('You can also '), act('disable spellcheck.')],
        remedy: [{ type: 'fn', run: onDisable! }],
      },
    );
  } else {
    // The generic error/warning fallback: package docs when the diagnostic
    // names one, else the general documentation, then community + GitHub.
    const pkgMatch = pkg?.match(/^@preview\/(\w+):([0-9.]+)$/);
    if (pkgMatch) {
      help.push({
        long: [act(`Check ${pkgMatch[1]}'s documentation`), txt(' to learn how to resolve this error.')],
        remedy: [{ type: 'link', href: `https://github.com/typst/packages/tree/main/packages/preview/${pkgMatch[1]}/${pkgMatch[2]}` }],
      });
    } else {
      help.push({
        long: [act('Check the documentation'), txt(' to learn how to resolve this error.')],
        remedy: [{ type: 'link', href: DOCS_URL }],
      });
    }
    help.push({
      long: [txt('Do you need help resolving this error? Ask the community on '), act('the Forum', 0), txt(' or on '), act('Discord', 1), txt('.')],
      remedy: [{ type: 'link', href: FORUM_URL }, { type: 'link', href: DISCORD_INVITE }],
    });
    help.push({
      long: [txt('Were you able to fix this error? '), act('Provide feedback', 0), txt(' or report it on '), act('GitHub', 0), txt(' if you think that it is a bug.')],
      remedy: [{ type: 'link', href: GITHUB_ISSUES_URL }, { type: 'link', href: GITHUB_ISSUES_URL }],
    });
  }

  const bottom = document.createElement('div');
  bottom.className = 'typst-spell-bottom';
  const remedy = document.createElement('div');
  remedy.className = 'typst-spell-remedy';
  const head = document.createElement('strong');
  head.textContent = 'How to fix this?';
  remedy.appendChild(head);
  const list = document.createElement('ul');
  for (const item of help) {
    const li = document.createElement('li');
    renderSpellHelp(li, item, view);
    list.appendChild(li);
  }
  remedy.appendChild(list);
  bottom.appendChild(remedy);
  dom.appendChild(bottom);
  return { dom };
}

/**
 * The bundled app's dollarExtension: a Space typed between the dollars of an
 * empty math span (`$|$`) is rewritten to two spaces (`$  $`) so the cursor
 * lands inside a real math body instead of glued to the closing delimiter.
 * Backspace between the two spaces is the exact inverse and removes both.
 * (Verbatim from the bundled app — this is how its math Space/Enter feel is
 * implemented; there is no language server involved.)
 */
const dollarExtension = () =>
  EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    let count = 0;
    let rewrite: { from: number; to: number; insert: string } | undefined;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      if (count > 1) return;
      if (
        fromA === toA &&
        inserted.length === 1 &&
        inserted.toString() === ' ' &&
        fromA >= 1 &&
        toA + 1 <= tr.startState.doc.length &&
        tr.startState.sliceDoc(fromA - 1, toA + 1) === '$$'
      ) {
        rewrite = { from: fromA, to: toA, insert: '  ' };
      } else if (
        inserted.length === 0 &&
        fromA + 1 === toA &&
        fromA >= 1 &&
        toA + 2 <= tr.startState.doc.length &&
        tr.startState.sliceDoc(fromA - 1, toA + 2) === '$  $'
      ) {
        rewrite = { from: fromA, to: toA + 1, insert: '' };
      }
      count += 1;
    });
    if (count !== 1 || !rewrite) return tr;
    return {
      changes: [rewrite],
      selection: tr.selection,
      scrollIntoView: tr.scrollIntoView,
      userEvent: tr.annotation(Transaction.userEvent),
    };
  });

/**
 * The bundled app's indentation logic (indentService consulted first for
 * every Enter via insertNewlineAndIndent and every indentOnInput re-indent):
 * continue the previous non-blank line's indent, +unit when that line ends
 * with an opener, -unit when the new position sits before a closer. Real
 * newlines measure the previous line; simulated breaks (re-indenting an
 * existing line at its start) measure the text up to the break position.
 */
function determineIndent(context: IndentContext, pos: number): number {
  const realBreak = context.simulatedBreak === null;
  const doc = context.state.doc;
  let lineNo = doc.lineAt(pos).number;
  if (realBreak) {
    if (lineNo === 1) return 0;
    lineNo -= 1;
  }
  let text = doc.line(lineNo).text;
  if (!realBreak) text = text.slice(0, pos - doc.line(lineNo).from);
  while (lineNo > 1 && text.trim().length === 0) {
    lineNo -= 1;
    text = doc.line(lineNo).text;
  }
  let indent = 0;
  const match = text.match(/^\s*/);
  if (match !== null) indent = match[0].length;
  if (text.match(/[[{(]$/)) indent += context.unit;
  if (context.textAfterPos(pos).match(/^\s*[\]})]/)) indent -= context.unit;
  return indent;
}

const indentExtension = () => [indentService.of(determineIndent), indentOnInput()];

class NumberMarker extends GutterMarker {
  constructor(readonly text: string) {
    super();
  }
  toDOM() {
    return document.createTextNode(this.text);
  }
}

function relativeLineNumbersGutter() {
  return gutter({
    class: 'cm-lineNumbers',
    renderEmptyElements: false,
    lineMarker(view, line, others) {
      if (others.some((m) => m.toDOM)) return null;
      const curLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      const lineNo = view.state.doc.lineAt(line.from).number;
      const text = lineNo === curLine ? `${lineNo}\u00A0` : Math.abs(lineNo - curLine).toString();
      return new NumberMarker(text);
    },
    lineMarkerChange(update) {
      return update.docChanged || update.selectionSet;
    },
    initialSpacer(view) {
      return new NumberMarker(view.state.doc.lines.toString());
    },
    updateSpacer(spacer, update) {
      const max = update.view.state.doc.lines.toString();
      return (spacer as NumberMarker).text === max ? spacer : new NumberMarker(max);
    },
  });
}

function getLineNumberExtensions(setting?: string) {
  if (setting === 'disabled' || setting === 'off' || setting === 'none') {
    return [];
  }
  if (setting === 'relative') {
    return [relativeLineNumbersGutter(), highlightActiveLineGutter()];
  }
  return [lineNumbers(), highlightActiveLineGutter()];
}

function createEditorTheme(fontSize?: number, fontFamily?: string) {
  const family = fontFamily || '"Cascadia Mono", monospace';
  const size = `${fontSize || 14}px`;
  return EditorView.theme({
    '&': { background: 'var(--layer-1)', color: 'var(--text-primary)' },
    // The tooltip portal shares theme classes but must not fill the viewport.
    '&.cm-editor': { height: '100%' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: family,
      fontSize: size,
      lineHeight: 'var(--code-lh, 1.55)',
      overflow: 'auto',
    },
    '.cm-content': { padding: 'var(--code-content-pad)', caretColor: 'var(--text-primary)' },
    '.cm-line': {
      padding: '0 var(--code-line-pad-x)',
      lineHeight: 'var(--code-lh, 1.55)',
    },
    '.cm-gutters': {
      background: 'var(--layer-2)',
      borderRight: '1px solid var(--border-secondary)',
      color: 'var(--code-gutter-color)',
      fontFamily: family,
      fontSize: size,
      lineHeight: 'var(--code-lh, 1.55)',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: 'var(--code-gutter-pad)',
      lineHeight: 'var(--code-lh, 1.55)',
      boxSizing: 'border-box',
    },
    '.cm-activeLineGutter': { background: 'transparent', color: 'var(--text-primary)' },
    '.cm-activeLine': { background: 'var(--selection-active-line)' },
    '.cm-selectionBackground': { backgroundColor: 'var(--selection-background) !important' },
    '.cm-cursor': { borderLeftColor: 'var(--text-primary)' },
    '.cm-tooltip': {
      background: 'var(--layer-2, #fff)',
      border: '1px solid var(--border-secondary)',
      borderRadius: 6,
      boxShadow: '0 6px 20px rgba(0,0,0,0.2)',
      fontFamily: 'var(--monospace)',
      fontSize: 12,
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 8px 4px 4px', lineHeight: 1.1 },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--layer-3, rgba(0,0,0,0.06))', color: 'var(--text-primary)' },
    '.cm-completionLabel': { fontWeight: 600 },
    '.cm-completionDetail': { color: 'var(--text-secondary)', fontStyle: 'normal', fontSize: 11 },
    '.cm-comment-anchor': {
      backgroundColor: 'color-mix(in srgb, var(--text-warning) 18%, transparent)',
      borderBottom: '2px solid var(--text-warning)',
      cursor: 'pointer',
    },
    '.cm-comment-anchor-resolved': {
      backgroundColor: 'color-mix(in srgb, var(--text-success) 16%, transparent)',
      cursor: 'pointer',
    },
    '.cm-peer-selection': {},
    '.cm-spell-misspelling': {
      textDecoration: 'underline wavy var(--text-critical) 1px',
      textUnderlineOffset: '3px',
    },
    '.cm-diag-error': {
      textDecoration: 'underline wavy var(--text-critical) 1px',
      textUnderlineOffset: '3px',
    },
    '.cm-diag-warning': {
      textDecoration: 'underline wavy var(--text-warning) 1px',
      textUnderlineOffset: '3px',
    },
  });
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  onChange,
  fileName,
  isTypst = false,
  compiler = null,
  onSave,
  readOnly = false,
  scrollRequest,
  remoteCursors = [],
  onCaretChange,
  comments = [],
  commentRanges = [],
  onReplyComment,
  onResolveComment,
  onDeleteComment,
  activePanel,
  onFocusCommentInPanel,
  onCommentFromSelection,
  commentComposer,
  onCreateComment,
  onDismissComposer,
  misspellings = [],
  lintDiagnostics = [],
  spellcheck,
  fontSize,
  lineNumbers: lineNumbersSetting,
  fontFamily,
  vimMode,
  writingDirection,
  // The parent's view slot (preview→editor jumps); aliased so the local
  // `viewRef` below keeps its name.
  viewRef: parentViewRef,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Latest props for the (created-once) CM extensions to read.
  const propsRef = useRef({
    fileName,
    isTypst,
    compiler,
    onSave,
    onCaretChange,
    onChange,
    spellcheck,
    viewRef: parentViewRef,
    comments,
    commentRanges,
    onReplyComment,
    onResolveComment,
    onDeleteComment,
    commentComposer,
    onCreateComment,
    onDismissComposer,
    activePanel,
    onFocusCommentInPanel,
  });
  propsRef.current = {
    fileName,
    isTypst,
    compiler,
    onSave,
    onCaretChange,
    onChange,
    spellcheck,
    viewRef: parentViewRef,
    comments,
    commentRanges,
    onReplyComment,
    onResolveComment,
    onDeleteComment,
    commentComposer,
    onCreateComment,
    onDismissComposer,
    activePanel,
    onFocusCommentInPanel,
  };
  const readOnlyComp = useRef(new Compartment());
  const langComp = useRef(new Compartment());
  const typstExtComp = useRef(new Compartment());
  const lineNumbersComp = useRef(new Compartment());
  const vimComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const skipNextChangeRef = useRef(false);
  const cursorStatusRef = useRef<HTMLSpanElement>(null);

  const previewFontsPromiseRef = useRef<Promise<Array<{ family: string; file: string }>> | null>(null);
  const ensurePreviewFonts = (): Promise<Array<{ family: string; file: string }>> => {
    if (previewFontsPromiseRef.current) return previewFontsPromiseRef.current;
    const job = fetch('/v1/fonts')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!Array.isArray(data?.fonts)) {
          previewFontsPromiseRef.current = null;
          return [];
        }
        const list = data.fonts as Array<{ family: string; file: string }>;
        for (const { family, file } of list) {
          if (loadedFontFacesRef.current.has(file)) continue;
          loadedFontFacesRef.current.add(file);
          const encoded = file.split('/').map(encodeURIComponent).join('/');
          const face = new FontFace(`typst-preview-${family}`, `url("/assets/fonts/${encoded}")`);
          document.fonts.add(face);
          void face.load().catch(() => {});
        }
        return list;
      })
      .catch(() => {
        previewFontsPromiseRef.current = null;
        return [];
      });
    previewFontsPromiseRef.current = job;
    return job;
  };

  // ---- Completion source: the core's autocomplete op -----------------------
  const completionSource = (context: CompletionContext): Promise<CompletionResult | null> => {
    const { spellcheck: spell } = propsRef.current;
    // The bundled app's autocomplete wrapper: on an explicit trigger with
    // spellcheck on, a misspelling under the cursor offers dictionary
    // suggestions plus "Add to dictionary" / "Disable spellcheck".
    if (context.explicit && spell?.enabled) {
      const diags = propsRef.current.compiler?.getMisspellings(propsRef.current.fileName) ?? [];
      for (const o of diags) {
        if (!o.payload) continue;
        // Trim the diagnostic range like the bundled app's trimmedRange.
        let from = o.start;
        let to = o.end;
        const doc = context.state.doc;
        while (from < to && /\s/.test(doc.sliceString(from, from + 1))) from++;
        while (to > from && /\s/.test(doc.sliceString(to - 1, to))) to--;
        if (from <= context.pos && context.pos <= to) {
          const word = doc.sliceString(from, to);
          const [lang, region] = String(o.payload).split('-');
          return spell.suggest(word, lang, region).then((suggestions) => {
            const suggestionItems: Completion[] = suggestions.map((s) => ({ label: s }));
            const options: Completion[] = [
              ...suggestionItems,
              {
                label: 'Add to dictionary',
                detail: suggestions.length > 0 ? undefined : 'No completions could be found',
                section: 'Options',
                apply: (_view: EditorView, _completion: Completion, f: number, t: number) => {
                  spell.addWord(word.length > 0 ? word : doc.sliceString(f, t));
                  closeCompletion(_view);
                },
              },
              {
                label: 'Disable spellcheck',
                section: 'Options',
                apply: (view: EditorView) => {
                  spell.disable();
                  closeCompletion(view);
                },
              },
            ];
            return { from, to, options, filter: false };
          });
        }
      }
    }
    const { compiler: comp, isTypst: typst, fileName: name } = propsRef.current;
    if (!comp || !typst) return Promise.resolve(null);
    return comp.autocomplete(name, context.pos, context.explicit)
      .then((res: any) => {
        const comps: Array<any> = res?.completions ?? [];
        if (!comps.length) return null;
        // The bundled app's completion mapping: object kinds present as
        // `symbol`; template applies route through snippet() so `${}`
        // placeholders become cursor tab stops (a raw string would insert
        // the markup literally); and an apply whose FIRST placeholder is
        // empty (`${}`) re-opens completions after insertion — the
        // "import (file)" flow lands the cursor between the quotes and
        // immediately offers the file list. Boosts follow the app's table
        // with `syntax` stepping down per entry.
        let syntaxSeq = 0;
        let hasFont = false;
        const options: Completion[] = comps.map((c: any) => {
          const kind: string = typeof c.kind === 'object' ? 'symbol' : c.kind;
          if (kind === 'font') hasFont = true;
          const option: Completion = { type: kind, label: c.label, detail: c.detail, apply: c.apply };
          if (typeof option.apply === 'string' && option.apply.includes('$')) {
            // the literal text `${}`: an emptied placeholder, which reopening restores
            const reopen = /\$\{\w*\}/.exec(option.apply)?.[0] === '$' + '{}'
              && !(c.kind === 'syntax' && c.label === 'linebreak');
            const applySnippet = snippet(option.apply);
            option.apply = (view: EditorView, completion: Completion, from: number, to: number) => {
              applySnippet(view, completion, from, to);
              if (reopen) startCompletion(view);
            };
          }
          option.boost = kind === 'syntax'
            ? COMPLETION_BOOSTS.syntax - syntaxSeq++
            : COMPLETION_BOOSTS[kind];
          return option;
        });
        if (hasFont) void ensurePreviewFonts();
        return { from: res.from, options, validFor: /[\w:-]*/ };
      })
      .catch(() => null);
  };

  useEffect(() => {
    if (!hostRef.current) return;
    const startState = EditorState.create({
      doc: value,
      extensions: [
        lineNumbersComp.current.of(getLineNumberExtensions(lineNumbersSetting)),
        vimComp.current.of([]),
        drawSelection(),
        history(),
        // The bundled app's scrollPastEnd: pads the content bottom by about
        // one editor height so the last lines can scroll up to the jump
        // highlight's quarter-height anchor instead of clamping at the
        // bottom edge (the pop circle then sits ON the caret, not in empty
        // space below it).
        scrollPastEnd(),
        EditorView.lineWrapping,
        indentUnit.of('  '),
        cursorsField,
        commentsField,
        activeCommentTooltipField,
        commentComposerTooltipField,
        commentClickHandlers,
        highlightField,
        syntaxHighlighting(typstHighlightStyle),
        syntaxHighlighting(defaultHighlightStyle),
        misspellingsField,
        lintField,
        // The bundled app's indentation rules (its determineIndent service +
        // indentOnInput re-indent), pushed for every format like it does.
        indentExtension(),
        // Math Space/Backspace niceties live in a compartment: only typst
        // files carry the bundled app's dollarExtension.
        typstExtComp.current.of([]),
        langComp.current.of(getLanguageExtension(propsRef.current.fileName, propsRef.current.isTypst)),
        closeBrackets(),
        autocompletion({
          maxRenderedOptions: 350,
          override: [completionSource],
          addToOptions: [
            {
              render(completion) {
                if (completion.type !== 'font') return null;
                const el = document.createElement('span');
                el.textContent = 'AaBb';
                el.style.cssText = `margin-left:auto;padding-left:12px;font-size:14px;opacity:0.85;font-family:"typst-preview-${completion.label.replace(/"/g, '')}",sans-serif`;
                return el;
              },
              position: 80,
            },
          ],
        }),
        tooltips({
          position: 'fixed',
          parent: document.body,
          tooltipSpace: () => ({
            top: 8,
            left: 8,
            right: window.innerWidth - 8,
            bottom: window.innerHeight - 8,
          }),
        }),
        interactiveHoverTooltip(async (view, pos, side) => {
          const { compiler: comp, isTypst: typst, fileName: name, spellcheck: spell } = propsRef.current;
          // GT parity: hovering a misspelled word opens the spell window —
          // candidate suggestions (click to replace) plus "Add to dictionary".
          // The core's semantic tooltip never applies inside a misspelling
          // range, so the spell hover takes precedence there.
          if (spell?.enabled && comp) {
            const doc = view.state.doc;
            for (const o of comp.getMisspellings(name) ?? []) {
              if (!o.payload) continue;
              // Trim the diagnostic range like the completion source does.
              let from = Math.max(0, Math.min(o.start, doc.length));
              let to = Math.max(0, Math.min(o.end, doc.length));
              while (from < to && /\s/.test(doc.sliceString(from, from + 1))) from++;
              while (to > from && /\s/.test(doc.sliceString(to - 1, to))) to--;
              if (from <= pos && pos <= to) {
                const word = doc.sliceString(from, to);
                const [lang, region] = String(o.payload).split('-');
                const suggestions = await spell.suggest(word, lang, region).catch(() => [] as string[]);
                return {
                  pos: from,
                  end: to,
                  // Replacing the word invalidates this window (the squiggle
                  // clears on the next compile) — hide on any doc change.
                  hideOnChange: true,
                  create: () => buildDiagnosticTooltip({
                    severity: o.severity ?? 'misspelling',
                    message: o.message,
                    word,
                    suggestions,
                    from,
                    to,
                    view,
                    lang,
                    region,
                    onAdd: () => spell.addWord(word),
                    onDisable: () => spell.disable(),
                  }),
                };
              }
            }
          }
          // Hovering an error/warning underline opens the bundled app's error
          // card (its linter hover): the wasm diagnostic's own severity,
          // message and hints, plus the docs/community/GitHub remedies. The
          // bundled app shows these below the caret (its linter sets
          // `above: lineAt(pos).to < range.end`, false for single-line
          // ranges).
          if (comp) {
            const doc = view.state.doc;
            for (const o of comp.getLintDiagnostics(name) ?? []) {
              const from = Math.max(0, Math.min(o.start, doc.length));
              const to = Math.max(0, Math.min(o.end, doc.length));
              if (from <= pos && pos <= to) {
                return {
                  pos: from,
                  end: to,
                  above: false,
                  hideOnChange: true,
                  create: () => buildDiagnosticTooltip({
                    severity: o.severity,
                    message: o.message,
                    hints: o.hints,
                    package: o.package,
                    from,
                    to,
                    view,
                  }),
                };
              }
            }
          }
          if (!comp || !typst) return null;
          try {
            const res = await comp.tooltip(name, pos, side);
            if (!res?.html) return null;
            const wordRange = view.state.wordAt(pos);
            const tokenFrom = wordRange ? wordRange.from : pos;
            const tokenTo = wordRange ? wordRange.to : pos + 1;
            return {
              pos: tokenFrom,
              end: tokenTo,
              // The bundled app pins the core tooltip above the caret.
              above: true,
              create: () => {
                const dom = document.createElement('div');
                dom.className = 'typst-hover-tooltip';
                // The core renders tooltip HTML itself (same as the bundled app); sanitize before DOM insertion.
                dom.innerHTML = DOMPurify.sanitize(res.html);
                return { dom };
              },
            };
          } catch {
            return null;
          }
        }, { hoverTime: 300, graceTime: 40 }),
        search({
          top: true,
          createPanel: (view) => createCustomSearchPanel(view),
        }),
        highlightSelectionMatches(),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              if (propsRef.current.onSave) {
                propsRef.current.onSave();
                return true;
              }
              return false;
            },
          },
          { key: 'Mod-/', run: toggleComment },
          { key: 'Ctrl-Space', run: startCompletion },
          ...searchKeymap,
          { key: 'Mod-h', run: openSearchPanel },
          { key: 'Mod-Alt-f', run: openSearchPanel },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...historyKeymap,
          // standardKeymap = defaultKeymap + Home/End/PageUp/PageDown (the
          // bundled app's editor carries the standard bindings too).
          ...standardKeymap,
          indentWithTab,
        ]),
        // Cmd/Ctrl-click jumps to the definition of the thing under the caret
        // (the core's `definition` op resolves refs/labels/links to a source
        // position — the same op the bundled app's editor wires).
        EditorView.domEventHandlers({
          mousedown: (event, view) => {
            if (!(event.metaKey || event.ctrlKey)) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos == null) return false;
            const { compiler: comp, isTypst: typst, fileName: name } = propsRef.current;
            if (!comp || !typst) return false;
            void comp.definition(name, pos, 1).then((res: any) => {
              if (res?.kind !== 'source' || typeof res.pos !== 'number') return;
              if (res.path && res.path !== name) return; // other file: not wired
              const target = Math.min(Math.max(res.pos, 0), view.state.doc.length);
              view.dispatch({
                selection: { anchor: target },
                effects: EditorView.scrollIntoView(target, { y: 'center' }),
              });
              view.focus();
            }).catch(() => { });
            return true;
          },
        }),
        readOnlyComp.current.of(EditorState.readOnly.of(readOnly)),
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) {
            if (skipNextChangeRef.current) {
              skipNextChangeRef.current = false;
            } else {
              propsRef.current.onChange(update.state.doc.toString());
            }
          }
          const main = update.state.selection.main;
          const line = update.state.doc.lineAt(main.head);
          const col = main.head - line.from + 1;
          if (cursorStatusRef.current) {
            cursorStatusRef.current.textContent = `Ln ${line.number}, Col ${col}`;
          }
          if (update.selectionSet || update.docChanged) {
            const report = propsRef.current.onCaretChange;
            if (report) report(main.head, main.head === main.anchor ? null : main.anchor);
          }
        }),
        // Semantic highlighting from the core's highlight op — the bundled
        // app's highlightExtension: run on every doc change (plus once at
        // mount), re-run if the doc moved during the async round-trip. Old
        // decorations are mapped through edits by highlightField, so text
        // never loses its color while a refresh is in flight.
        ViewPlugin.fromClass(class HighlightPlugin {
          private tagMap: Promise<Array<import('@lezer/highlight').Tag | undefined>>;
          private waits = 0;
          private blocked = false;
          private lastEmpty = false;
          private dirty = false;
          private appliedOnce = false;
          private runId = 0;
          private timer: ReturnType<typeof setTimeout> | null = null;
          private offPages: (() => void) | null = null;
          private offEdited: (() => void) | null = null;
          private offSynced: (() => void) | null = null;
          private offProjectFiles: (() => void) | null = null;
          constructor(private readonly view: EditorView) {
            this.tagMap = Promise.resolve([]);
            this.schedule(0);
            const { compiler: comp } = propsRef.current;
            if (comp) {
              this.offPages = comp.on('pages', () => {
                if (this.blocked || this.lastEmpty || this.dirty) this.schedule(0);
              });
              this.offEdited = comp.on('edited', (ev: any) => {
                if (!ev?.path || ev.path === propsRef.current.fileName) this.schedule(0);
              });
              this.offSynced = comp.on('synced', (ev: any) => {
                if (!ev?.path || ev.path === propsRef.current.fileName) this.schedule(0);
              });
              this.offProjectFiles = comp.on('projectFiles', () => {
                if (this.blocked || this.lastEmpty || this.dirty) this.schedule(0);
              });
            }
          }
          destroy() {
            this.runId++;
            if (this.timer !== null) clearTimeout(this.timer);
            this.offPages?.();
            this.offEdited?.();
            this.offSynced?.();
            this.offProjectFiles?.();
            this.offPages = null;
            this.offEdited = null;
            this.offSynced = null;
            this.offProjectFiles = null;
          }
          update(u: ViewUpdate) {
            if (u.docChanged) {
              this.dirty = true;
              this.schedule(16);
            }
          }
          private schedule(delayMs: number) {
            if (this.timer !== null) clearTimeout(this.timer);
            this.timer = setTimeout(() => {
              this.timer = null;
              void this.run();
            }, delayMs);
          }
          private async run() {
            const { compiler: comp, isTypst: typst, fileName: name } = propsRef.current;
            if (!comp || !typst) {
              this.dirty = false;
              return;
            }
            const id = ++this.runId;
            performance.mark('typst:highlight-attempt');
            if (!comp.hasCoreFile(name)) {
              this.blocked = true;
              if (this.waits < 60) {
                this.waits++;
                this.schedule(200);
              }
              return;
            }
            this.blocked = false;
            this.waits = 0;
            const before = this.view.state.doc;
            this.tagMap = loadTags(comp);
            try {
              const [res, tagMap] = await Promise.all([comp.highlight(name, before.toString()), this.tagMap]);
              if (id !== this.runId) return;
              if (this.view.state.doc !== before) {
                this.dirty = true;
                this.schedule(16);
                return;
              }
              const data = res?.data ?? [];
              this.lastEmpty = data.length === 0;
              this.dirty = false;
              if (data.length > 0 && !this.appliedOnce) {
                this.appliedOnce = true;
                performance.mark('typst:highlight-applied');
              }
              this.view.dispatch({ effects: setHighlightDecosEffect.of(createHighlightDecorations(this.view.state, data, tagMap)) });
            } catch {
              // highlighting is best-effort; the next doc change or compile re-runs
            }
          }
        }),
        themeComp.current.of(createEditorTheme(fontSize, fontFamily)),
      ],
    });
    const view = new EditorView({ state: startState, parent: hostRef.current });
    viewPropsMap.set(view, propsRef);
    if (propsRef.current.viewRef) propsRef.current.viewRef.current = view;
    viewRef.current = view;
    const initialMain = view.state.selection.main;
    propsRef.current.onCaretChange?.(initialMain.head, initialMain.head === initialMain.anchor ? null : initialMain.anchor);
    // Jump-highlight target for preview/outline/diagnostics navigation
    // (created once per editor at mount, like the bundled app).
    const host = hostRef.current;
    if (host && !host.querySelector('#jump-highlight')) {
      host.appendChild(createHighlightDiv('jump-highlight'));
    }
    // Devtools/testing hook into the live editor instance (mirrors the
    // compiler hook; tiny and read-mostly).
    (window as any).__typstEditor = view;
    return () => {
      view.destroy();
      viewRef.current = null;
      if (propsRef.current.viewRef?.current === view) propsRef.current.viewRef.current = null;
      if ((window as any).__typstEditor === view) (window as any).__typstEditor = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Prop sync ------------------------------------------------------------

  // External value changes (peer edits, file switches, hydration): replace the
  // doc without polluting the undo stack. Editor-originated changes round-trip
  // through the parent and match the doc — no dispatch then.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      skipNextChangeRef.current = true;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: isolateHistory.of('full'),
      });
    }
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setCursorsEffect.of(remoteCursors) });
  }, [remoteCursors]);

  // the composer: a tooltip at the text being commented, while there is one to write
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const composer = commentComposer ?? null;
    if (composer) {
      // one tooltip at the text: a comment card opened by the click that made the selection goes
      view.dispatch({ effects: [closeCommentEffect.of(), openComposerEffect.of({ from: composer.from, to: composer.to })] });
    }
    else if (view.state.field(commentComposerTooltipField, false)) view.dispatch({ effects: closeComposerEffect.of() });
  }, [commentComposer]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setCommentsEffect.of(commentRanges) });
  }, [commentRanges]);

  useEffect(() => {
    activeTooltipSubscribers.forEach((rerender) => {
    rerender();
  });
  }, [comments]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setMisspellingsEffect.of(misspellings) });
  }, [misspellings]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setLintDiagsEffect.of(lintDiagnostics ?? []) });
  }, [lintDiagnostics]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        langComp.current.reconfigure(getLanguageExtension(fileName, isTypst)),
        typstExtComp.current.reconfigure(isTypst ? dollarExtension() : []),
        ...(!isTypst ? [setHighlightDecosEffect.of(Decoration.none)] : []),
      ],
    });
  }, [fileName, isTypst]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyComp.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: lineNumbersComp.current.reconfigure(getLineNumberExtensions(lineNumbersSetting)),
    });
  }, [lineNumbersSetting]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!vimMode) {
      view.dispatch({ effects: vimComp.current.reconfigure([]) });
      return;
    }
    let cancelled = false;
    void import('@replit/codemirror-vim').then(({ vim }) => {
      if (!cancelled) {
        viewRef.current?.dispatch({ effects: vimComp.current.reconfigure(vim()) });
      }
    });
    return () => { cancelled = true; };
  }, [vimMode]);

  // Dynamic theme reconfiguration and remeasure whenever font metrics change
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeComp.current.reconfigure(createEditorTheme(fontSize, fontFamily)),
    });
    view.requestMeasure();
  }, [fontSize, fontFamily]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dom.style.direction = writingDirection === 'rtl' ? 'rtl' : 'ltr';
    view.requestMeasure();
  }, [writingDirection]);

  useEffect(() => {
    if (typeof document !== 'undefined' && (document as any).fonts) {
      (document as any).fonts.ready?.then(() => {
        viewRef.current?.requestMeasure();
      });
    }
  }, []);

  // Outline / peer navigation: jump to the requested offset or line and put the caret there.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !scrollRequest) return;
    const pos =
      scrollRequest.offset !== undefined
        ? Math.min(Math.max(scrollRequest.offset, 0), view.state.doc.length)
        : view.state.doc.line(Math.min(Math.max(scrollRequest.line, 1), view.state.doc.lines)).from;
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollRequest?.nonce]);

  // ---- Toolbar actions (dispatched through CodeMirror) ----------------------

  const wrapSelection = (prefix: string, suffix: string = prefix, defaultText = 'text') => {
    const view = viewRef.current;
    if (!view) return;
    const main = view.state.selection.main;
    const selected = view.state.sliceDoc(main.from, main.to) || defaultText;
    view.dispatch({
      changes: { from: main.from, to: main.to, insert: prefix + selected + suffix },
      selection: { anchor: main.from + prefix.length, head: main.from + prefix.length + selected.length },
    });
    view.focus();
  };

  const insertLinePrefix = (prefix: string) => {
    const view = viewRef.current;
    if (!view) return;
    const line = view.state.doc.lineAt(view.state.selection.main.from);
    view.dispatch({
      changes: { from: line.from, to: line.from, insert: prefix },
      selection: { anchor: view.state.selection.main.head + prefix.length },
    });
    view.focus();
  };

  // Heading dropdown (the shared typst-menu template — see Controls.css).
  const [headingOpen, setHeadingOpen] = useState(false);
  const headingBtnRef = useRef<HTMLButtonElement>(null);
  const headingMenuRef = useRef<HTMLDivElement>(null);
  useMenuClose(headingOpen, () => setHeadingOpen(false), [headingBtnRef, headingMenuRef], { closeOnScroll: true });
  // The panel portals to <body>: pin it under the trigger. Computed when the
  // menu is open ONLY — this component re-renders per keystroke, and a
  // getBoundingClientRect per keystroke would force layout on the hot path.
  const headingPanelStyle = !headingOpen ? undefined : (() => {
    const r = headingBtnRef.current?.getBoundingClientRect();
    return r ? { position: 'fixed' as const, top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 188)), minWidth: 180 } : undefined;
  })();

  // Font preview dropdown: loads available fonts from /v1/fonts and renders each
  // family name in its own typeface via FontFace when opened.
  const [fontOpen, setFontOpen] = useState(false);
  const [fontChoices, setFontChoices] = useState<Array<{ family: string; file: string }>>([]);
  const [fontLoading, setFontLoading] = useState(false);
  const loadedFontFacesRef = useRef<Set<string>>(new Set());
  const fontBtnRef = useRef<HTMLButtonElement>(null);
  const fontMenuRef = useRef<HTMLDivElement>(null);
  useMenuClose(fontOpen, () => setFontOpen(false), [fontBtnRef, fontMenuRef], { closeOnScroll: true });
  const fontPanelStyle = !fontOpen ? undefined : (() => {
    const r = fontBtnRef.current?.getBoundingClientRect();
    return r ? { position: 'fixed' as const, top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 228)), minWidth: 220, maxHeight: 320, overflowY: 'auto' as const } : undefined;
  })();

  useEffect(() => {
    if (!fontOpen || fontChoices.length > 0) return;
    let cancelled = false;
    setFontLoading(true);
    void ensurePreviewFonts()
      .then((list) => {
        if (!cancelled && list.length > 0) setFontChoices(list);
      })
      .finally(() => {
        if (!cancelled) setFontLoading(false);
      });
    return () => { cancelled = true; };
  }, [fontOpen, fontChoices.length]);

  const insertFont = (family: string) => {
    const view = viewRef.current;
    if (!view) return;
    const main = view.state.selection.main;
    const escaped = family.replace(/"/g, '\\"');
    if (main.from !== main.to) {
      wrapSelection(`#text(font: "${escaped}")[`, ']', 'text');
    } else {
      const insert = `#set text(font: "${escaped}")\n`;
      view.dispatch({
        changes: { from: main.from, to: main.to, insert },
        selection: { anchor: main.from + insert.length },
      });
      view.focus();
    }
  };

  const lineCount = useMemo(() => {
    let count = 1;
    for (let i = 0; i < value.length; i++) {
      if (value.charCodeAt(i) === 10) count++;
    }
    return count;
  }, [value]);

  return (
    <div style={{
      flex: 1,
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--layer-1)',
      position: 'relative',
      minWidth: 0,
      userSelect: 'text',
    }}>
      {/* Format Toolbar — hidden on read-only files */}
      {!readOnly && (
      <div style={{
        height: 36,
        padding: '0 8px',
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        borderBottom: '1px solid var(--border-secondary)',
        background: 'var(--layer-2)',
        fontSize: 12,
        userSelect: 'none',
        flexWrap: 'nowrap',
        overflowX: 'auto',
      }}>
        {/* Heading — the shared button-based dropdown (typst-menu template).
            The panel portals to <body> with fixed positioning: the format
            toolbar scrolls horizontally (overflow-x), which would clip an
            in-place absolute panel. */}
        <span className="typst-menu-anchor">
          <button
            ref={headingBtnRef}
            type="button"
            className="typst-ctl typst-ctl-icon"
            title="Heading"
            aria-label="Heading level"
            aria-haspopup="menu"
            aria-expanded={headingOpen}
            onClick={() => setHeadingOpen((open) => !open)}
          >
            <Heading size={14} />
          </button>
          {headingOpen && createPortal(
            <div ref={headingMenuRef} className="typst-menu" role="menu" aria-label="Heading level" style={headingPanelStyle}>
              {([['Heading 1', '='], ['Heading 2', '=='], ['Heading 3', '===']] as const).map(([label, prefix]) => (
                <button
                  key={prefix}
                  type="button"
                  role="menuitem"
                  className="typst-menuitem typst-ctl-menuitem"
                  onClick={() => {
                    setHeadingOpen(false);
                    insertLinePrefix(prefix + ' ');
                  }}
                >
                  <span className="typst-menuitem-label">{label}</span>
                  <span className="typst-menuitem-key">{prefix}</span>
                </button>
              ))}
            </div>,
            document.body,
          )}
        </span>

        {/* Font preview dropdown */}
        {isTypst && (
          <span className="typst-menu-anchor">
            <button
              ref={fontBtnRef}
              type="button"
              className="typst-ctl typst-ctl-icon"
              title="Font"
              aria-label="Font"
              aria-haspopup="menu"
              aria-expanded={fontOpen}
              onClick={() => setFontOpen((open) => !open)}
            >
              <Type size={14} />
            </button>
            {fontOpen && createPortal(
              <div ref={fontMenuRef} className="typst-menu" role="menu" aria-label="Font" style={fontPanelStyle}>
                {fontLoading ? (
                  <div className="typst-menuitem typst-ctl-menuitem" style={{ opacity: 0.6, cursor: 'default' }}>
                    <span className="typst-menuitem-label">Loading fonts…</span>
                  </div>
                ) : fontChoices.length === 0 ? (
                  <div className="typst-menuitem typst-ctl-menuitem" style={{ opacity: 0.6, cursor: 'default' }}>
                    <span className="typst-menuitem-label">No fonts available</span>
                  </div>
                ) : fontChoices.map(({ family }) => (
                  <button
                    key={family}
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setFontOpen(false);
                      insertFont(family);
                    }}
                  >
                    <span
                      className="typst-menuitem-label"
                      style={{ fontFamily: `"typst-preview-${family}", sans-serif`, fontSize: 14 }}
                    >
                      {family}
                    </span>
                  </button>
                ))}
              </div>,
              document.body,
            )}
          </span>
        )}

        <div style={{ width: 1, height: 16, background: 'var(--border-secondary)', margin: '0 2px' }} />

        {/* Bold */}
        <button className="typst-ctl typst-ctl-icon" onClick={() => wrapSelection('*', '*', 'bold')} title="Bold (*text*)" aria-label="Bold">
          <Bold size={14} />
        </button>

        {/* Italic */}
        <button className="typst-ctl typst-ctl-icon" onClick={() => wrapSelection('_', '_', 'italic')} title="Italic (_text_)" aria-label="Italic">
          <Italic size={14} />
        </button>

        {/* Code */}
        <button
          className="typst-ctl typst-ctl-icon"
          onClick={() => wrapSelection('`', '`', 'code')}
          title="Code (`code`)"
          aria-label="Inline code"
        >
          <Code size={14} />
        </button>

        {/* Math */}
        <button
          className="typst-ctl typst-ctl-icon"
          onClick={() => wrapSelection('$ ', ' $', 'x^2')}
          title="Math ($x^2$)"
          aria-label="Math"
        >
          <Sigma size={14} />
        </button>

        <div style={{ width: 1, height: 16, background: 'var(--border-secondary)', margin: '0 2px' }} />

        {/* Bullet List */}
        <button className="typst-ctl typst-ctl-icon" onClick={() => insertLinePrefix('- ')} title="Bullet List (- item)" aria-label="Bullet list">
          <List size={14} />
        </button>

        {/* Numbered List */}
        <button className="typst-ctl typst-ctl-icon" onClick={() => insertLinePrefix('+ ')} title="Numbered List (+ item)" aria-label="Numbered list">
          <ListOrdered size={14} />
        </button>

        {/* Link */}
        <button
          className="typst-ctl typst-ctl-icon"
          onClick={() => wrapSelection('#link("https://example.com")[', ']', 'link text')}
          title="Link (#link)"
          aria-label="Link"
        >
          <Link2 size={14} />
        </button>

        {/* Comment on selection */}
        {onCommentFromSelection && (
          <button
            className="typst-ctl typst-ctl-icon"
            onClick={() => {
              const view = viewRef.current;
              if (!view) return;
              const main = view.state.selection.main;
              if (main.from === main.to) return;
              onCommentFromSelection(main.from, main.to, view.state.sliceDoc(main.from, main.to));
            }}
            title="Comment on selection"
            aria-label="Comment on selection"
          >
            <MessageSquarePlus size={14} />
          </button>
        )}

        <div style={{ flex: 1 }} />

        {/* Undo / Redo */}
        <button
          className="typst-ctl typst-ctl-icon"
          onClick={() => { const v = viewRef.current; if (v) { undo(v); v.focus(); } }}
          title="Undo (Cmd+Z)"
          aria-label="Undo"
        >
          <Undo2 size={14} />
        </button>
        <button
          className="typst-ctl typst-ctl-icon"
          onClick={() => { const v = viewRef.current; if (v) { redo(v); v.focus(); } }}
          title="Redo (Shift+Cmd+Z)"
          aria-label="Redo"
        >
          <Redo2 size={14} />
        </button>
      </div>
      )}

      {/* Editor Main Canvas: CodeMirror mounts here (gutter + content).
          typst-code-surface = shared CodeSurface.css metric template. */}
      <div
        ref={hostRef}
        className="typst-code-surface"
        style={{
          flex: 1,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          '--code-size': `${fontSize || 14}px`,
          '--code-lh': '1.55',
          '--code-font': fontFamily || '"Cascadia Mono", monospace',
          direction: writingDirection === 'rtl' ? 'rtl' : 'ltr',
        } as React.CSSProperties}
      />

      {/* Bottom Status Bar */}
      <div style={{
        height: 22,
        padding: '0 12px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'var(--layer-2)',
        borderTop: '1px solid var(--border-secondary)',
        fontSize: 11,
        color: 'var(--text-secondary)',
        fontFamily: 'var(--monospace)',
        userSelect: 'none',
      }}>
        <div>
          <span ref={cursorStatusRef}>Ln 1, Col 1</span>
        </div>
        <div style={{ display: 'flex', gap: 12 }}>
          <span>{value.length.toLocaleString()} bytes</span>
          <span>UTF-8</span>
          <span>{lineCount} lines</span>
          <span>Typst</span>
        </div>
      </div>
    </div>
  );
};
