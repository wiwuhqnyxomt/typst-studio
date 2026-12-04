import type React from 'react';
import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, Decoration, lineNumbers } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { DiffRow } from './historyDiff.js';
import { typstTokens } from './typstTokens.js';
import './CodeSurface.css';

/**
 * The history diff as ONE real read-only CodeMirror.
 *
 * Everything structural — the gutter column, its divider, the number
 * sizing, line boxes, wrapping — is CodeMirror's own, themed by the same
 * CodeSurface metrics as the live editor, so the two surfaces cannot
 * drift: whatever CM draws for a file IS the editor look. The DIFF
 * presentation rides on decorations that put our classes on CM's dom:
 *
 *   • line decorations   → `.cm-line.diff-line-ins/.diff-line-del/.diff-line-note/.author-hue-N`
 *     (row tints; they paint the content column and structurally stop at
 *     the gutter) + the hover attributes (`data-off`/`data-del`) the
 *     panel's authorship box resolves via event delegation;
 *   • mark decorations   → `.diff-word-ins`/`.diff-word-del` around word-diff
 *     segments, and `typ-*` token spans from the shared tokenizer.
 *
 * The viewer grows naturally inside `.history-overlay-body` (the panel keeps
 * scrolling it), so every line is laid out — the same rows the React
 * viewer rendered, minus an entire hand-rolled gutter/strip layer.
 */

const VIEW_THEME = EditorView.theme({
  '&': { background: 'var(--layer-1)', color: 'var(--text-primary)' },
  '.cm-scroller': {
    fontFamily: 'var(--code-font)',
    fontSize: 'var(--code-size)',
    lineHeight: 'var(--code-lh, 1.55)',
  },
  '.cm-content': { padding: 'var(--code-content-pad)' },
  '.cm-line': { padding: '0 var(--code-line-pad-x)', lineHeight: 'var(--code-lh, 1.55)' },
  '.cm-gutters': {
    background: 'var(--layer-2)',
    borderRight: '1px solid var(--border-secondary)',
    color: 'var(--code-gutter-color)',
    fontFamily: 'var(--code-font)',
    fontSize: 'var(--code-size)',
    lineHeight: 'var(--code-lh, 1.55)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: 'var(--code-gutter-pad)',
    lineHeight: 'var(--code-lh, 1.55)',
    boxSizing: 'border-box',
  },
});

/** The text a row contributes to the document: pair rows show the MERGED
 * line (eq + struck del + tinted ins flowing inline), every other row its
 * own text. (`r.text` of a pair row is the old-side line — not visible.) */
const rowText = (r: DiffRow): string =>
  r.k === 'pair' && r.segs ? r.segs.map((g) => g.s).join('') : r.text;

function buildDecorations(rows: readonly DiffRow[], delAu: number | null): DecorationSet {
  const ranges: Array<{ from: number; to: number; deco: Decoration }> = [];
  let pos = 0;
  for (const r of rows) {
    const at = pos;
    const text = rowText(r);
    pos += text.length + 1; // the join '\n' (the last one is absent — harmless)

    // line level: tint + hover attributes on CM's own .cm-line
    const cls: string[] = [];
    const attrs: Record<string, string> = {};
    if (r.k === 'ins') {
      cls.push('diff-line-ins');
      if (r.au !== undefined) cls.push(`author-hue-${r.au}`);
      if (r.off !== undefined) attrs['data-off'] = String(r.off);
    } else if (r.k === 'del') {
      cls.push('diff-line-del');
      if (delAu !== null) cls.push(`author-hue-${delAu}`);
      attrs['data-del'] = '';
    } else if (r.k === 'note') {
      cls.push('diff-line-note');
    }
    if (cls.length) {
      ranges.push({ from: at, to: at, deco: Decoration.line({ class: cls.join(' '), attributes: attrs }) });
    }

    // mark level: word-diff wraps on the merged pair rows
    if (r.k === 'pair' && r.segs) {
      let segFrom = at;
      for (const g of r.segs) {
        const segTo = segFrom + g.s.length;
        if (g.t !== 'eq' && segFrom < segTo) {
          const segCls: string[] = [g.t === 'del' ? 'diff-word-del' : 'diff-word-ins'];
          const segAttrs: Record<string, string> = {};
          if (g.t === 'ins') {
            if (g.au !== undefined) segCls.push(`author-hue-${g.au}`);
            if (g.off !== undefined) segAttrs['data-off'] = String(g.off);
          } else {
            if (delAu !== null) segCls.push(`author-hue-${delAu}`);
            segAttrs['data-del'] = '';
          }
          ranges.push({ from: segFrom, to: segTo, deco: Decoration.mark({ class: segCls.join(' '), attributes: segAttrs }) });
        }
        segFrom = segTo;
      }
    }

    // syntax tokens — per row, and per SEGMENT on pair rows, exactly like
    // the renderers before (stateless tokenizer: segments never share state)
    const segs = r.k === 'pair' && r.segs ? r.segs : [{ t: 'eq' as const, s: text }];
    let tokAt = at;
    for (const seg of segs) {
      for (const tk of typstTokens(seg.s)) {
        if (tk.from < tk.to) {
          ranges.push({ from: tokAt + tk.from, to: tokAt + tk.to, deco: Decoration.mark({ class: tk.cls }) });
        }
      }
      tokAt += seg.s.length;
    }
  }
  const validRanges = ranges
    .filter(({ from, to, deco }) => ((deco as any).point ? from <= to : from < to))
    .map(({ from, to, deco }) => deco.range(from, to));
  return Decoration.set(validRanges, true);
}

export const HistoryCodeView: React.FC<{ rows: DiffRow[]; delAu: number | null }> = ({ rows, delAu }) => {
  const host = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lineNumbersComp = useRef(new Compartment());
  const decosComp = useRef(new Compartment());

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: rows.map(rowText).join('\n'),
        extensions: [
          VIEW_THEME,
          lineNumbersComp.current.of(
            lineNumbers({
              // unified-diff numbering: each line shows the number of the file
              // side it came from (CM sizes the column from these itself)
              formatNumber: (n: number) => {
                const r = rows[n - 1];
                return String(r ? (r.bNo ?? r.aNo ?? '') : '');
              },
            }),
          ),
          EditorView.lineWrapping,
          EditorView.editable.of(false),
          EditorState.readOnly.of(true),
          decosComp.current.of(EditorView.decorations.of(buildDecorations(rows, delAu))),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const nextDoc = rows.map(rowText).join('\n');
    const curDoc = view.state.doc.toString();
    view.dispatch({
      ...(nextDoc !== curDoc ? { changes: { from: 0, to: curDoc.length, insert: nextDoc } } : {}),
      effects: [
        lineNumbersComp.current.reconfigure(
          lineNumbers({
            formatNumber: (n: number) => {
              const r = rows[n - 1];
              return String(r ? (r.bNo ?? r.aNo ?? '') : '');
            },
          }),
        ),
        decosComp.current.reconfigure(EditorView.decorations.of(buildDecorations(rows, delAu))),
      ],
    });
  }, [rows, delAu]);

  return <div className="history-diff-viewer" ref={host} />;
};
