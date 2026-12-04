/**
 * Small helpers for emitting Typst markup.
 *
 * The converters produce Typst *markup* (not code), so everything that comes
 * from the source document has to be escaped. Keeping this in one place makes
 * the individual converters much easier to read.
 */

// Characters that mean something in Typst markup and must be escaped in text.
const SPECIAL = /[\\#$*_`@<>[\]~^{}]/g;

export function escapeMarkup(text?: string | null): string {
  return String(text ?? '').replace(SPECIAL, (c) => `\\${c}`);
}

/** A Typst string literal (double quoted) with the correct escapes. */
export function typstString(value?: string | number | null): string {
  const s = String(value ?? '');
  let out = '"';
  for (const ch of s) {
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else out += ch;
  }
  return `${out}"`;
}

/** Inline raw text (code span), using enough backticks to stay intact. */
export function codeSpan(text?: string | null): string {
  const s = String(text ?? '');
  const runs: string[] = s.match(/`+/g) ?? [];
  const longest = runs.reduce<number>((m, r) => Math.max(m, r.length), 0);
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** Fenced raw block; `lang` is optional. */
export function rawBlock(lang?: string | null, code?: string | null): string {
  const body = String(code ?? '').replace(/^\n+/, '').replace(/\s+$/, '');
  const runs: string[] = body.match(/`{3,}/g) ?? [];
  const longest = runs.reduce<number>((m, r) => Math.max(m, r.length), 2);
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang || ''}\n${body}\n${fence}`;
}

export interface ImageCallOptions {
  width?: string | null;
  exists?: boolean;
  code?: boolean;
}

/**
 * An `#image(...)` call, or a placeholder that still compiles.
 */
export function imageCall(path: string, { width = null, exists = false, code = false }: ImageCallOptions = {}): string {
  const target = typstString(path);
  const args = width ? `${target}, width: ${width}` : target;
  if (exists) return code ? `image(${args})` : `#image(${args})`;

  const placeholder = [
    'block(fill: luma(235), inset: 8pt, radius: 3pt, width: 100%)[',
    `    #text(size: 0.9em)[Missing image: \`${path}\`]`,
    '  ]',
  ].join('\n');
  return code ? placeholder : `#${placeholder}`;
}

/** Indent every line of a block. */
export function indentBlock(text: string, spaces = 2): string {
  const pad = ' '.repeat(spaces);
  return String(text)
    .split('\n')
    .map((line) => (line.trim() ? pad + line : ''))
    .join('\n');
}

const LIST_LINE = /^(\s*)([-+]|\d+\.)\s/;

function listKind(line: string) {
  const m = LIST_LINE.exec(line);
  if (!m) return null;
  return { indent: m[1].length, ordered: /\d/.test(m[2]) };
}

/**
 * Join block strings. Consecutive list items are joined with a single newline
 * so they form one Typst list; everything else is separated by a blank line.
 */
export function joinBlocks(blocks: Array<string | null | undefined>): string {
  let out = '';
  for (const raw of blocks) {
    const block = String(raw ?? '').replace(/^\n+/, '').replace(/\s+$/, '');
    if (!block.trim()) continue;
    if (!out) { out = block; continue; }
    const prevLine = out.slice(out.lastIndexOf('\n') + 1);
    const firstLine = block.split('\n')[0];
    const prev = listKind(prevLine);
    const next = listKind(firstLine);
    const bothLists = prev && next && prev.ordered === next.ordered;
    out += (bothLists ? '\n' : '\n\n') + block;
  }
  return out;
}
