import { HighlightStyle } from '@codemirror/language';
import { Tag, tags as baseTags } from '@lezer/highlight';
import type { TypstWasmCompiler } from '../TypstWasmCompiler.js';

/** Typst language configuration mirroring the bundled editor setup. */
export const TYPST_LANGUAGE_DATA = {
  closeBrackets: {
    brackets: ['(', '[', '{', '"', '`', '$'],
    before: ')]}"`$,;',
  },
  commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
  wordChars: '-_',
  indentOnInput: /^\s*[[\]{}()]$/,
};

/** Completion sort boosts, mirroring the bundled app's ordering. */
export const COMPLETION_BOOSTS: Record<string, number> = {
  symbol: 0, constant: 1, type: 2, func: 3, param: 4,
  syntax: 95, label: 96, font: 97, package: 98, path: 99,
};

const typstTags = {
  ...baseTags,
  func: baseTags.function(baseTags.variableName),
  math: Tag.define(),
  mathDelimiter: Tag.define(),
  listMarker: Tag.define(),
  interpolated: Tag.define(),
};

const nameToTag: Record<string, Tag> = {
  'typ-comment': typstTags.comment,
  'typ-punct': typstTags.punctuation,
  'typ-escape': typstTags.escape,
  'typ-strong': typstTags.strong,
  'typ-emph': typstTags.emphasis,
  'typ-link': typstTags.link,
  'typ-raw': typstTags.monospace,
  'typ-label': typstTags.escape,
  'typ-ref': typstTags.escape,
  'typ-heading': typstTags.heading,
  'typ-marker': typstTags.listMarker,
  'typ-term': typstTags.strong,
  'typ-math-delim': typstTags.mathDelimiter,
  'typ-math-op': typstTags.escape,
  'typ-key': typstTags.keyword,
  'typ-op': typstTags.operator,
  'typ-num': typstTags.number,
  'typ-str': typstTags.string,
  'typ-func': typstTags.func,
  'typ-pol': typstTags.interpolated,
  'typ-error': typstTags.invalid,
};

/** Theme-variable-backed HighlightStyle matching the bundled Typst editor. */
export const typstHighlightStyle = HighlightStyle.define([
  { tag: typstTags.comment, color: 'var(--text-c-comment)' },
  { tag: typstTags.monospace, color: 'var(--text-c-monospace)' },
  { tag: typstTags.mathDelimiter, color: 'var(--text-c-math-delim)' },
  { tag: typstTags.listMarker, color: 'var(--text-c-list-marker)' },
  { tag: typstTags.escape, color: 'var(--text-c-escape)' },
  { tag: typstTags.labelName, color: 'var(--text-c-escape)' },
  { tag: typstTags.keyword, color: 'var(--text-c-keyword)' },
  { tag: typstTags.null, color: 'var(--text-c-null)' },
  { tag: typstTags.atom, color: 'var(--text-c-atom)' },
  { tag: typstTags.bool, color: 'var(--text-c-bool)' },
  { tag: typstTags.number, color: 'var(--text-c-number)' },
  { tag: typstTags.string, color: 'var(--text-c-string)' },
  { tag: typstTags.func, color: 'var(--text-c-func)' },
  { tag: typstTags.interpolated, color: 'var(--text-c-interpolated)' },
  { tag: typstTags.propertyName, color: 'var(--text-c-interpolated)' },
]);

const tagsCache = new WeakMap<TypstWasmCompiler, Promise<Array<Tag | undefined>>>();

/** Resolve `typ-*` names to Lezer tags, cached per compiler instance. */
export function loadTags(compiler: TypstWasmCompiler) {
  let cached = tagsCache.get(compiler);
  if (!cached) {
    cached = compiler.tags().then((r: any) => (r?.names ?? []).map((n: string) => nameToTag[n]));
    tagsCache.set(compiler, cached);
  }
  return cached;
}
