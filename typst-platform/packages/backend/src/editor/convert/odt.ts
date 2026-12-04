/**
 * ODT (OpenDocument Text) -> Typst conversion (fallback for when pandoc is
 * unavailable).
 *
 * `content.xml` carries the body, `styles.xml` + the automatic styles in
 * `content.xml` carry the character/paragraph formatting, and embedded images
 * live under `Pictures/`. Images are returned as project assets.
 */
import { parseXml, child, childrenOf, findAll, textContent, type XmlNode } from './xml.js';
import { readZip } from './unzip.js';
import { escapeMarkup, joinBlocks, typstString, codeSpan } from './typst.js';

// ODT encodes spaces in style names as _20_ (and other chars as _xx_).
function decodeName(name?: string | null): string {
  return String(name ?? '').replace(/_([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

interface OdtStyle {
  name: string;
  family: string;
  parent: string | null;
  displayName: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  mono: boolean;
  background: string | null;
  align: string | null;
  size: number;
}

function readStyleMap(roots: Array<XmlNode | null>): Map<string, OdtStyle> {
  const map = new Map<string, OdtStyle>();
  for (const root of roots) {
    if (!root) continue;
    for (const style of findAll(root, 'style:style')) {
      const name = style.attrs['style:name'];
      if (!name) continue;
      const props = child(style, 'style:text-properties');
      const para = child(style, 'style:paragraph-properties');
      map.set(name, {
        name,
        family: style.attrs['style:family'] ?? '',
        parent: style.attrs['style:parent-style-name'] ?? null,
        displayName: style.attrs['style:display-name'] ?? decodeName(name),
        bold: props?.attrs['fo:font-weight'] === 'bold',
        italic: props?.attrs['fo:font-style'] === 'italic',
        underline: Boolean(props?.attrs['style:text-underline-style']
          && props.attrs['style:text-underline-style'] !== 'none'),
        strike: Boolean(props?.attrs['style:text-line-through-style']
          && props.attrs['style:text-line-through-style'] !== 'none'),
        mono: /mono|courier|consolas/i.test(props?.attrs['style:font-name'] ?? ''),
        background: props?.attrs['fo:background-color'] ?? null,
        align: para?.attrs['fo:text-align'] ?? null,
        size: Number.parseFloat(props?.attrs['fo:font-size'] ?? '') || 0,
      });
    }
  }
  return map;
}

interface ResolvedOdtStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  mono?: boolean;
  background?: string | null;
  align?: string | null;
  size?: number;
  displayName?: string;
  names?: string[];
}

function resolveStyle(name: string | null | undefined, styles: Map<string, OdtStyle>, seen = new Set<string>()): ResolvedOdtStyle {
  if (!name || seen.has(name)) return {};
  seen.add(name);
  const style = styles.get(name);
  if (!style) return {};
  const parent = style.parent ? resolveStyle(style.parent, styles, seen) : {};
  return {
    bold: style.bold || parent.bold,
    italic: style.italic || parent.italic,
    underline: style.underline || parent.underline,
    strike: style.strike || parent.strike,
    mono: style.mono || parent.mono,
    background: style.background ?? parent.background,
    align: style.align ?? parent.align,
    size: style.size || parent.size || 0,
    displayName: style.displayName,
    names: [style.displayName, ...(parent.names ?? [])],
  };
}

// `<text:list-style>` entries: which levels are numbered vs bulleted.
function readListStyles(roots: Array<XmlNode | null>): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const root of roots) {
    if (!root) continue;
    for (const style of findAll(root, 'text:list-style')) {
      const name = style.attrs['style:name'];
      if (!name) continue;
      const levels: string[] = [];
      for (const lvl of style.children) {
        if (typeof lvl === 'string') continue;
        const m = /^text:list-level-style-(number|bullet|image)$/.exec(lvl.name);
        if (!m) continue;
        const ilvl = Number(lvl.attrs['text:level'] ?? levels.length + 1);
        levels[ilvl - 1] = m[1];
      }
      map.set(name, levels);
    }
  }
  return map;
}

// Flattened exports carry no heading styles: recover levels from font sizes.
function headingSizes(body: XmlNode, styles: Map<string, OdtStyle>): Map<number, number> {
  const counts = new Map<number, number>();
  for (const p of findAll(body, 'text:p')) {
    const text = findAll(p, 'text:s').length >= 0 ? textContent(p) : '';
    if (!text.trim()) continue;
    const size = resolveStyle(p.attrs['text:style-name'], styles).size;
    if (!size) continue;
    counts.set(size, (counts.get(size) ?? 0) + Math.max(1, text.trim().length));
  }
  if (!counts.size) return new Map();
  let bodySize = 0;
  let best = -1;
  for (const [size, weight] of counts) if (weight > best) { best = weight; bodySize = size; }
  const levels = new Map<number, number>();
  [...counts.keys()]
    .filter((size) => size > bodySize * 1.12)
    .sort((a, b) => b - a)
    .forEach((size, i) => {
    levels.set(size, Math.min(6, i + 1));
  });
  return levels;
}

function stripStrong(text: string): string {
  const m = /^#strong\[(.*)\]$/s.exec(text.trim());
  return m ? m[1] : text;
}

function paragraphKind(styleName: string | null | undefined, styles: Map<string, OdtStyle>): { kind: string; level?: number } {
  const resolved = resolveStyle(styleName, styles);
  const chain = (resolved.names ?? []).join('|').toLowerCase();
  const own = (resolved.names?.[0] ?? '').toLowerCase();
  const heading = /heading\s*([1-9])/.exec(chain) ?? /überschrift\s*([1-9])/.exec(chain);
  if (heading) return { kind: 'heading', level: Number(heading[1]) };
  if (/^title$/.test(own) || /^document title$/.test(own)) return { kind: 'title' };
  if (/^subtitle$/.test(own)) return { kind: 'subtitle' };
  if (/quotation|block\s*text|^quote$/.test(own)) return { kind: 'quote' };
  if (/^caption$/.test(own)) return { kind: 'caption' };
  if (/preformatted|^code$|source\s*text/.test(own)) return { kind: 'code' };
  if (/^list\b/.test(own)) return { kind: 'list' };
  return { kind: 'normal' };
}

interface OdtContext {
  zip: Map<string, Buffer>;
  styles: Map<string, OdtStyle>;
  listStyles: Map<string, string[]>;
  assets: Map<string, Buffer>;
}

function inlineNodes(node: XmlNode, ctx: OdtContext, depth = 0): string {
  let out = '';
  for (const el of node.children) {
    if (typeof el === 'string') { out += escapeMarkup(el); continue; }
    switch (el.name) {
      case 'text:span': {
        const inner = inlineNodes(el, ctx, depth + 1);
        const st = resolveStyle(el.attrs['text:style-name'], ctx.styles);
        let wrapped = inner;
        if (st.strike) wrapped = `#strike[${wrapped}]`;
        if (st.underline) wrapped = `#underline[${wrapped}]`;
        if (st.italic) wrapped = `#emph[${wrapped}]`;
        if (st.bold) wrapped = `#strong[${wrapped}]`;
        if (st.mono) wrapped = codeSpan(stripTypst(inner));
        out += wrapped;
        break;
      }
      case 'text:s': {
        const count = Number(el.attrs['text:c'] ?? 1);
        out += ' '.repeat(Math.max(1, count));
        break;
      }
      case 'text:tab': out += '\t'; break;
      case 'text:line-break': out += ' \\\n'; break;
      case 'text:a': {
        const href = el.attrs['xlink:href'] ?? '';
        const inner = inlineNodes(el, ctx, depth + 1).replace(/^#underline\[(.*)\]$/s, '$1');
        out += `#link(${typstString(href)})[${inner}]`;
        break;
      }
      case 'text:note': {
        const body = child(el, 'text:note-body');
        out += `#footnote[${body ? inlineNodes(body, ctx, depth + 1).trim() : ''}]`;
        break;
      }
      case 'text:bookmark': case 'text:bookmark-start': {
        const name = el.attrs['text:name'];
        if (name) out += `<${name}>`;
        break;
      }
      case 'text:soft-page-break': break;
      case 'draw:frame': case 'draw:custom-shape': {
        out += frameToTypst(el, ctx);
        break;
      }
      case 'office:annotation': break;
      case 'text:meta': case 'text:meta-field': out += inlineNodes(el, ctx, depth + 1); break;
      default: out += inlineNodes(el, ctx, depth + 1);
    }
  }
  return out;
}

function stripTypst(s: string): string {
  return String(s).replace(/\\/g, '');
}

function frameToTypst(frame: XmlNode, ctx: OdtContext): string {
  const images = findAll(frame, 'draw:image');
  const out: string[] = [];
  for (const image of images) {
    const href = image.attrs['xlink:href'] ?? '';
    if (!href) continue;
    const data = ctx.zip.get(href);
    if (!data) continue;
    const name = `media/${href.split('/').pop()}`;
    if (!ctx.assets.has(name)) ctx.assets.set(name, data);
    out.push(`#image(${typstString(name)})`);
  }
  return out.join(' ');
}

function listToTypst(list: XmlNode, ctx: OdtContext, level: number): string {
  const items = childrenOf(list, 'text:list-item');
  const levels = ctx.listStyles.get(list.attrs['text:style-name']) ?? [];
  const marker = levels[level] === 'number' ? '+' : '-';
  const rendered = items.map((item) => {
    const parts: string[] = [];
    for (const el of item.children) {
      if (typeof el === 'string') continue;
      if (el.name === 'text:list') { parts.push(listToTypst(el, ctx, level + 1)); continue; }
      if (el.name === 'text:h' || el.name === 'text:p') {
        const text = inlineNodes(el, ctx).trim();
        if (text) parts.push(text);
      }
    }
    const first = parts.shift() ?? '';
    const bullet = `${'  '.repeat(level)}${marker} `;
    const rest = parts.join('\n');
    return rest ? `${bullet}${first}\n${rest}` : `${bullet}${first}`;
  });
  return rendered.join('\n');
}

function tableToTypst(table: XmlNode, ctx: OdtContext): string {
  const grid: Array<{ cells: string[]; headerRow: boolean }> = [];
  const headerRowsNode = child(table, 'table:table-header-rows');
  const headerRows = new Set(headerRowsNode ? childrenOf(headerRowsNode, 'table:table-row') : []);
  for (const tr of findAll(table, 'table:table-row')) {
    const cells: string[] = [];
    for (const tc of childrenOf(tr, 'table:table-cell')) {
      const span = Number(tc.attrs['table:number-columns-spanned'] ?? 1);
      const text = findAll(tc, 'text:p').map((p) => inlineNodes(p, ctx).trim()).filter(Boolean).join(' \\ ');
      cells.push(text);
      for (let k = 1; k < span; k++) cells.push('');
    }
    grid.push({ cells, headerRow: headerRows.has(tr) });
  }
  if (!grid.length) return '';
  const columns = Math.max(1, ...grid.map((r) => r.cells.length));
  const useHeader = grid.length > 1 && (grid[0].headerRow || !grid.some((r) => r.headerRow));
  const toRow = (row: { cells: string[] }) => {
    const padded = row.cells.slice();
    while (padded.length < columns) padded.push('');
    return padded.map((c) => `[${c}]`).join(', ');
  };

  const lines = [`  columns: ${columns},`];
  let body = grid;
  if (useHeader) {
    lines.push(`  table.header(${toRow(grid[0])}),`);
    body = grid.slice(1);
  }
  for (const row of body) lines.push(`  ${toRow(row)},`);
  return `#table(\n${lines.join('\n')}\n)`;
}

export interface ConvertOdtResult {
  text: string;
  assets: Array<{ name: string; data: Buffer }>;
}

/**
 * Convert an .odt buffer to Typst.
 */
export function convertOdt(buffer: Buffer): ConvertOdtResult {
  const zip = readZip(buffer);
  const contentXml = zip.get('content.xml');
  if (!contentXml) throw new Error('content.xml missing (not an OpenDocument text?)');

  const contentRoot = parseXml(contentXml.toString('utf8'));
  const stylesRoot = zip.get('styles.xml') ? parseXml(zip.get('styles.xml')!.toString('utf8')) : null;
  const ctx: OdtContext = {
    zip,
    styles: readStyleMap([stylesRoot, contentRoot]),
    listStyles: readListStyles([stylesRoot, contentRoot]),
    assets: new Map(),
  };

  const body = findAll(contentRoot, 'office:text')[0] ?? contentRoot;
  const blocks: string[] = [];
  let titleEmitted = false;
  const sizeLevels = headingSizes(body, ctx.styles);

  const walk = (node: XmlNode) => {
    for (const el of node.children) {
      if (typeof el === 'string') continue;
      switch (el.name) {
        case 'text:h': {
          const level = Number(el.attrs['text:outline-level'] ?? 1);
          const text = inlineNodes(el, ctx).trim();
          if (text) blocks.push(`${'='.repeat(Math.min(6, Math.max(1, level)))} ${text}`);
          break;
        }
        case 'text:p': {
          const text = inlineNodes(el, ctx).trim();
          if (!text) { blocks.push(''); break; }
          const kind = paragraphKind(el.attrs['text:style-name'], ctx.styles);
          if (kind.kind === 'normal') {
            const size = resolveStyle(el.attrs['text:style-name'], ctx.styles).size;
            const level = size ? sizeLevels.get(size) : undefined;
            if (level && text.replace(/[#*_`]/g, '').length <= 200) {
              blocks.push(`${'='.repeat(level)} ${stripStrong(text)}`);
              break;
            }
          }
          if (kind.kind === 'heading') {
            blocks.push(`${'='.repeat(Math.min(6, kind.level ?? 1))} ${stripStrong(text)}`);
            break;
          }
          if (kind.kind === 'title') {
            if (!titleEmitted) {
              blocks.push(`#align(center)[\n  #text(1.4em, weight: "bold")[${text}]\n]`);
              titleEmitted = true;
            } else blocks.push(`= ${text}`);
            break;
          }
          if (kind.kind === 'subtitle') { blocks.push(`#align(center)[${text}]`); break; }
          if (kind.kind === 'quote') { blocks.push(`#quote(block: true)[${text}]`); break; }
          if (kind.kind === 'caption') { blocks.push(`#text(size: 0.9em)[${text}]`); break; }
          if (kind.kind === 'code') { blocks.push(`#block(fill: luma(240), inset: 6pt, radius: 2pt)[${text}]`); break; }
          blocks.push(text);
          break;
        }
        case 'text:list': blocks.push(listToTypst(el, ctx, 0)); break;
        case 'table:table': blocks.push(tableToTypst(el, ctx)); break;
        case 'text:section': case 'text:list-item': walk(el); break;
        case 'draw:frame': case 'draw:custom-shape': {
          const image = frameToTypst(el, ctx);
          if (image) blocks.push(image);
          break;
        }
        case 'office:annotation': break;
        default: walk(el);
      }
    }
  };

  walk(body);

  let text = joinBlocks(blocks).trim();
  text = text.replace(/\n{3,}/g, '\n\n');
  const assets = [...ctx.assets].map(([name, data]) => ({ name, data }));
  return { text: text + '\n', assets };
}
