/**
 * Markdown -> Typst conversion (fallback for when pandoc is unavailable).
 *
 * Handles CommonMark + GitHub extensions: fenced and indented code,
 * headings (ATX + setext), lists (nested, ordered, task lists),
 * block quotes, pipe tables, images, links (inline + reference), footnotes,
 * emphasis, strikethrough, math and YAML front matter.
 */
import {
  escapeMarkup,
  codeSpan,
  rawBlock,
  typstString,
  joinBlocks,
  indentBlock,
  imageCall,
} from './typst.js';
import { texMath } from './latex.js';

const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;

function stripHtml(text: string): string {
  return String(text).replace(/<br\s*\/?>/gi, '\n').replace(HTML_TAG, '');
}

// ------------------------------------------------------------- inline -------

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[\p{L}\p{N}]/u.test(c);
}

export interface MdInlineContext {
  refs: Map<string, string>;
  footnotes: Map<string, string>;
}

export function mdInline(
  text: string,
  ctx: MdInlineContext = { refs: new Map(), footnotes: new Map() }
): string {
  const input = String(text ?? '');
  let out = '';
  let i = 0;

  const findClose = (delim: string, from: number): number => {
    let j = from;
    while (j < input.length) {
      if (input[j] === '\\') { j += 2; continue; }
      if (input.startsWith(delim, j)) return j;
      j++;
    }
    return -1;
  };

  while (i < input.length) {
    const c = input[i];

    // backslash escapes
    if (c === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!|~$<>"]/.test(input[i + 1])) {
      out += escapeMarkup(input[i + 1]);
      i += 2;
      continue;
    }
    // hard line break: backslash at end of line
    if (c === '\\' && input[i + 1] === '\n') { out += ' \\\n'; i += 2; continue; }

    // code span
    if (c === '`') {
      let run = 0;
      while (input[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const end = input.indexOf(fence, i + run);
      if (end < 0) { out += escapeMarkup(fence); i += run; continue; }
      let code = input.slice(i + run, end);
      if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
      out += codeSpan(code);
      i = end + run;
      continue;
    }

    // math
    if (c === '$') {
      const display = input[i + 1] === '$';
      const open = display ? 2 : 1;
      const closer = display ? '$$' : '$';
      const end = input.indexOf(closer, i + open);
      if (end > i + open) {
        const body = input.slice(i + open, end);
        const math = texMath(body);
        out += display ? `$ ${math} $` : `$${math}$`;
        i = end + closer.length;
        continue;
      }
      out += '\\$';
      i++;
      continue;
    }

    // image
    if (c === '!' && input[i + 1] === '[') {
      const close = input.indexOf(']', i + 2);
      if (close > 0) {
        const alt = input.slice(i + 2, close);
        let src: string | null = null;
        let next = close + 1;
        if (input[close + 1] === '(') {
          const endParen = input.indexOf(')', close + 2);
          if (endParen > 0) {
            src = input.slice(close + 2, endParen).trim().split(/\s+/)[0];
            next = endParen + 1;
          }
        } else if (input[close + 1] === '[') {
          const endRef = input.indexOf(']', close + 2);
          if (endRef > 0) {
            const key = (input.slice(close + 2, endRef) || alt).trim().toLowerCase();
            src = ctx.refs.get(key) ?? null;
            next = endRef + 1;
          }
        } else if (ctx.refs.has(alt.trim().toLowerCase())) {
          src = ctx.refs.get(alt.trim().toLowerCase()) ?? null;
        }
        if (src) {
          const altText = mdInline(alt, ctx).replace(/\s+/g, ' ').trim();
          if (altText) {
            out += `#figure(\n  ${imageCall(src, { code: true })},\n  caption: [${altText}],\n)`;
          } else {
            out += imageCall(src);
          }
          i = next;
          continue;
        }
      }
    }

    // link / footnote reference
    if (c === '[') {
      // footnote
      if (input[i + 1] === '^') {
        const close = input.indexOf(']', i + 2);
        if (close > 0) {
          const key = input.slice(i + 2, close).trim();
          const note = ctx.footnotes.get(key);
          if (note !== undefined) {
            out += `#footnote[${mdInline(note, ctx)}]`;
            i = close + 1;
            continue;
          }
        }
      }
      const close = input.indexOf(']', i + 1);
      if (close > 0) {
        const label = input.slice(i + 1, close);
        let src: string | null = null;
        let next = close + 1;
        if (input[close + 1] === '(') {
          const endParen = input.indexOf(')', close + 2);
          if (endParen > 0) {
            const raw = input.slice(close + 2, endParen).trim();
            const m = /^<?([^\s>]+)>?(?:\s+["'(](.*)["')])?$/.exec(raw);
            src = m ? m[1] : raw;
            next = endParen + 1;
          }
        } else if (input[close + 1] === '[') {
          const endRef = input.indexOf(']', close + 2);
          if (endRef > 0) {
            const key = (input.slice(close + 2, endRef) || label).trim().toLowerCase();
            src = ctx.refs.get(key) ?? null;
            next = endRef + 1;
          }
        } else if (ctx.refs.has(label.trim().toLowerCase())) {
          src = ctx.refs.get(label.trim().toLowerCase()) ?? null;
        }
        if (src) {
          out += `#link(${typstString(src)})[${mdInline(label, ctx)}]`;
          i = next;
          continue;
        }
      }
    }

    // autolink / html tag
    if (c === '<') {
      const close = input.indexOf('>', i + 1);
      if (close > 0) {
        const inner = input.slice(i + 1, close);
        if (/^(https?|mailto):/i.test(inner) || /^[\w.+-]+@[\w.-]+$/.test(inner)) {
          const href = /^[\w.+-]+@/.test(inner) ? `mailto:${inner}` : inner;
          out += `#link(${typstString(href)})[${escapeMarkup(inner.replace(/^mailto:/, ''))}]`;
          i = close + 1;
          continue;
        }
        if (/^\/?[a-zA-Z][\w:-]*/.test(inner)) {
          // raw HTML tag: <br> is a line break, everything else is dropped
          if (/^br\s*\/?$/i.test(inner)) out += ' \\\n';
          i = close + 1;
          continue;
        }
      }
    }

    // emphasis / strong / strike
    if (c === '*' || c === '_' || c === '~') {
      const prev = input[i - 1];
      const wordBoundaryOk = c === '_' ? !isWordChar(prev) : true;
      const run = c === '~' ? (input.startsWith('~~', i) ? 2 : 0) : (input.startsWith(c + c, i) ? 2 : 1);
      if (run > 0 && wordBoundaryOk) {
        const delim = c.repeat(run);
        const end = findClose(delim, i + run);
        const content = end > 0 ? input.slice(i + run, end) : '';
        const trailingOk = end > 0 && (c !== '_' || !isWordChar(input[end + run]));
        if (content.trim() && trailingOk) {
          const inner = mdInline(content, ctx);
          if (run === 2) out += c === '~' ? `#strike[${inner}]` : `#strong[${inner}]`;
          else out += `#emph[${inner}]`;
          i = end + run;
          continue;
        }
      }
      out += escapeMarkup(c);
      i++;
      continue;
    }

    if (c === '&') {
      const m = /^&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/.exec(input.slice(i));
      if (m) {
        const body = m[1];
        let ch: string | null = null;
        if (body[0] === '#') {
          ch = String.fromCodePoint(body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10));
        } else if (body === 'amp') ch = '&';
        else if (body === 'lt') ch = '<';
        else if (body === 'gt') ch = '>';
        else if (body === 'quot') ch = '"';
        else if (body === 'nbsp') ch = '\u00a0';
        else if (body === 'copy') ch = '\u00a9';
        else if (body === 'mdash') ch = '\u2014';
        else if (body === 'ndash') ch = '\u2013';
        else if (body === 'hellip') ch = '\u2026';
        if (ch) { out += escapeMarkup(ch); i += m[0].length; continue; }
      }
    }

    out += escapeMarkup(c);
    i++;
  }

  return out;
}

// ------------------------------------------------------------- blocks -------

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let i = 0;
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  while (i < trimmed.length) {
    const c = trimmed[i];
    if (c === '\\' && trimmed[i + 1] === '|') { cur += '|'; i += 2; continue; }
    if (c === '|') { cells.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
    i++;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function isBlockStart(line: string, nextLine?: string): boolean {
  if (!line.trim()) return true;
  if (/^\s{0,3}(#{1,6})\s/.test(line)) return true;
  if (/^\s{0,3}(```|~~~)/.test(line)) return true;
  if (/^\s{0,3}>/.test(line)) return true;
  if (LIST_RE.test(line)) return true;
  if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) return true;
  if (/^\s*\|.*\|\s*$/.test(line)) return true;
  if (nextLine !== undefined && /^\s{0,3}(=+|-+)\s*$/.test(nextLine) && line.trim()) return true;
  if (/^\s{0,3}<[a-zA-Z!/]/.test(line)) return true;
  return false;
}

function parseList(lines: string[], start: number, ctx: MdInlineContext): { text: string; next: number } {
  const first = LIST_RE.exec(lines[start])!;
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: string[][] = [];
  let i = start;

  while (i < lines.length) {
    const m = LIST_RE.exec(lines[i]);
    if (!m || m[1].length !== baseIndent) break;
    if (/\d/.test(m[2]) !== ordered) break;
    const contentIndent = baseIndent + m[2].length + 1;
    const itemLines = [m[3]];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length && (lines[j].match(/^\s*/)?.[0].length ?? 0) >= contentIndent
          || (LIST_RE.test(lines[j]) && LIST_RE.exec(lines[j])![1].length === baseIndent)) {
          itemLines.push('');
          i++;
          continue;
        }
        break;
      }
      const indent = line.match(/^\s*/)?.[0].length ?? 0;
      if (indent >= contentIndent) {
        itemLines.push(line.slice(contentIndent));
        i++;
        continue;
      }
      if (LIST_RE.test(line) && LIST_RE.exec(line)![1].length === baseIndent) break;
      if (indent > baseIndent) {
        itemLines.push(line.slice(Math.min(indent, contentIndent)));
        i++;
        continue;
      }
      break;
    }
    items.push(itemLines);
  }

  const marker = ordered ? '+' : '-';
  const rendered = items.map((itemLines) => {
    const body = itemLines.slice();
    let prefix = '';
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(body[0] ?? '');
    if (taskMatch) {
      prefix = taskMatch[1].trim() ? '\u2611 ' : '\u2610 ';
      body[0] = taskMatch[2];
    }
    const content = joinBlocks(parseBlocks(body, ctx)).trim();
    const lines2 = content.split('\n');
    const head = `${marker} ${prefix}${lines2[0] ?? ''}`;
    const tail = lines2.slice(1).map((l) => (l.trim() ? `  ${l}` : '')).join('\n');
    return tail ? `${head}\n${tail}` : head;
  });

  return { text: rendered.join('\n'), next: i };
}

function parseBlocks(lines: string[], ctx: MdInlineContext): string[] {
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    // fenced code
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2] ?? '';
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s{0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence
      blocks.push(rawBlock(lang, body.join('\n')));
      continue;
    }

    // indented code block
    if (/^ {4,}\S/.test(line) && !LIST_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (/^ {4,}/.test(lines[i]) || !lines[i].trim())) {
        body.push(lines[i].replace(/^ {4}/, ''));
        i++;
      }
      while (body.length && !body[body.length - 1].trim()) body.pop();
      blocks.push(rawBlock('', body.join('\n')));
      continue;
    }

    // ATX heading
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push(`${'='.repeat(heading[1].length)} ${mdInline(heading[2], ctx)}`);
      i++;
      continue;
    }

    // setext heading
    if (i + 1 < lines.length && line.trim() && /^\s{0,3}(=+|-+)\s*$/.test(lines[i + 1])) {
      const level = lines[i + 1].trim()[0] === '=' ? 1 : 2;
      blocks.push(`${'='.repeat(level)} ${mdInline(line.trim(), ctx)}`);
      i += 2;
      continue;
    }

    // thematic break
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push('#line(length: 100%)');
      i++;
      continue;
    }

    // block quote
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (/^\s{0,3}>/.test(lines[i]) || (lines[i].trim() && body.length))) {
        body.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      blocks.push(`#quote(block: true)[\n${indentBlock(joinBlocks(parseBlocks(body, ctx)))}\n]`);
      continue;
    }

    // pipe table
    if (/\|/.test(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const columns = Math.max(header.length, ...rows.map((r) => r.length));
      const headCells: string[] = [];
      for (let c2 = 0; c2 < columns; c2++) headCells.push(`[${mdInline(header[c2] ?? '', ctx)}]`);
      const cells = [`  table.header(${headCells.join(', ')}),`];
      for (const row of rows) {
        for (let c2 = 0; c2 < columns; c2++) cells.push(`  [${mdInline(row[c2] ?? '', ctx)}],`);
      }
      blocks.push(`#table(\n  columns: ${columns},\n${cells.join('\n')}\n)`);
      continue;
    }

    // list
    if (LIST_RE.test(line)) {
      const { text, next } = parseList(lines, i, ctx);
      blocks.push(text);
      i = next;
      continue;
    }

    // raw HTML block
    if (/^\s{0,3}<(div|table|p|section|figure|ul|ol|details|center|span)\b/i.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim()) { body.push(lines[i]); i++; }
      const text = stripHtml(body.join('\n')).trim();
      if (text) blocks.push(mdInline(text, ctx));
      continue;
    }

    // paragraph
    const body: string[] = [];
    while (i < lines.length && !isBlockStart(lines[i], lines[i + 1])) {
      body.push(lines[i]);
      i++;
    }
    if (!body.length) { i++; continue; }
    const joined = body
      .map((l) => l.replace(/\s+$/, ''))
      .map((l, idx, arr) => (idx < arr.length - 1 && / {2,}$/.test(body[idx]) ? `${l} \\` : l))
      .join('\n');
    blocks.push(mdInline(joined, ctx));
  }

  return blocks;
}

// ---------------------------------------------------------------- entry -----

function parseFrontMatter(src: string): { meta: Record<string, string>; rest: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { meta: {}, rest: src };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim().replace(/^["']|["']$/g, '');
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).join(', ');
    }
    meta[kv[1].toLowerCase()] = value;
  }
  return { meta, rest: src.slice(m[0].length) };
}

/**
 * Convert Markdown to Typst.
 */
export function convertMarkdown(source: Buffer | string): string {
  let src = Buffer.isBuffer(source) ? source.toString('utf8') : String(source ?? '');
  src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  const { meta, rest } = parseFrontMatter(src);

  // collect reference definitions and footnote definitions
  const refs = new Map<string, string>();
  const footnotes = new Map<string, string>();
  const kept: string[] = [];
  for (const line of rest.split('\n')) {
    const ref = /^\s{0,3}\[([^\]]+)\]:\s*(\S+)(?:\s+["'(](.*)["')])?\s*$/.exec(line);
    if (ref && !ref[1].startsWith('^')) {
      refs.set(ref[1].trim().toLowerCase(), ref[2]);
      continue;
    }
    const note = /^\s{0,3}\[\^([^\]]+)\]:\s*(.*)$/.exec(line);
    if (note) {
      footnotes.set(note[1].trim(), note[2].trim());
      continue;
    }
    kept.push(line);
  }

  const ctx: MdInlineContext = { refs, footnotes };
  const body = joinBlocks(parseBlocks(kept, ctx)).trim();

  const head: string[] = [];
  if (meta.title) head.push(`#set document(title: ${typstString(meta.title)})`);
  if (meta.author) head.push(`#set document(author: ${typstString(meta.author)})`);
  if (meta.lang) head.push(`#set text(lang: ${typstString(meta.lang)})`);

  const titleBlock = meta.title
    ? [`#align(center)[\n  #text(1.4em, weight: "bold")[${mdInline(meta.title, ctx)}]\n${meta.author ? `\n  #text(1em)[${mdInline(meta.author, ctx)}]\n` : ''}]`]
    : [];

  return [head.join('\n'), ...titleBlock, body].filter(Boolean).join('\n\n') + '\n';
}
