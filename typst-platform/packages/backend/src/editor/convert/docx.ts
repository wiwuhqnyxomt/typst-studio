/**
 * DOCX (Word) -> Typst conversion (fallback for when pandoc is unavailable).
 *
 * A `.docx` is a ZIP with `word/document.xml` (body), `word/styles.xml` (style
 * names), `word/numbering.xml` (bullet vs. numbered) and `word/_rels/*.rels`
 * (hyperlink targets + image parts). Images are returned as project assets so
 * the generated `#image("media/…")` calls actually resolve — the hosted app
 * leaves them behind, which is why its DOCX conversions report "file not found".
 */
import { parseXml, child, childrenOf, findAll, textContent, type XmlNode } from './xml.js';
import { readZip } from './unzip.js';
import { escapeMarkup, joinBlocks, typstString, codeSpan } from './typst.js';

const isOn = (node?: XmlNode | null) => {
  if (!node) return false;
  const val = node.attrs?.['w:val'];
  return val === undefined || !['0', 'false', 'off'].includes(String(val).toLowerCase());
};

interface DocxRelations {
  external: Map<string, string>;
  image: Map<string, string>;
}

function readRelations(zip: Map<string, Buffer>): DocxRelations {
  const out: DocxRelations = { external: new Map(), image: new Map() };
  for (const name of zip.keys()) {
    if (!/^word\/_rels\/[^/]+\.rels$/.test(name)) continue;
    const root = parseXml(zip.get(name)!.toString('utf8'));
    for (const rel of findAll(root, 'Relationship')) {
      const id = rel.attrs.Id;
      const target = rel.attrs.Target ?? '';
      const type = rel.attrs.Type ?? '';
      if (!id) continue;
      if (rel.attrs.TargetMode === 'External') out.external.set(id, target);
      else if (type.endsWith('/image')) out.image.set(id, target.replace(/^\.\.\//, '').replace(/^\//, ''));
    }
  }
  return out;
}

interface DocxStyleItem {
  name: string;
  basedOn: string | null;
  node: XmlNode;
}

function readStyles(zip: Map<string, Buffer>): Map<string, DocxStyleItem> {
  const styles = new Map<string, DocxStyleItem>();
  const raw = zip.get('word/styles.xml');
  if (!raw) return styles;
  const root = parseXml(raw.toString('utf8'));
  for (const style of findAll(root, 'w:style')) {
    const id = style.attrs['w:styleId'];
    if (!id) continue;
    const name = child(style, 'w:name')?.attrs['w:val'] ?? id;
    const basedOn = child(style, 'w:basedOn')?.attrs['w:val'] ?? null;
    styles.set(id, { name, basedOn, node: style });
  }
  return styles;
}

function readNumbering(zip: Map<string, Buffer>): Map<string, string[]> {
  const numbering = new Map<string, string[]>(); // numId -> [fmt]
  const raw = zip.get('word/numbering.xml');
  if (!raw) return numbering;
  const root = parseXml(raw.toString('utf8'));
  const abstract = new Map<string, string[]>();
  for (const node of findAll(root, 'w:abstractNum')) {
    const id = node.attrs['w:abstractNumId'];
    const levels: string[] = [];
    for (const lvl of childrenOf(node, 'w:lvl')) {
      const ilvl = Number(lvl.attrs['w:ilvl'] ?? 0);
      levels[ilvl] = child(lvl, 'w:numFmt')?.attrs['w:val'] ?? 'bullet';
    }
    abstract.set(id, levels);
  }
  for (const node of findAll(root, 'w:num')) {
    const numId = node.attrs['w:numId'];
    const abs = child(node, 'w:abstractNumId')?.attrs['w:val'];
    numbering.set(numId, (abs ? abstract.get(abs) : undefined) ?? []);
  }
  return numbering;
}

function readFootnotes(zip: Map<string, Buffer>): Map<string, string> {
  const notes = new Map<string, string>();
  const raw = zip.get('word/footnotes.xml');
  if (!raw) return notes;
  const root = parseXml(raw.toString('utf8'));
  for (const note of findAll(root, 'w:footnote')) {
    const id = note.attrs['w:id'];
    if (id === undefined) continue;
    const text = findAll(note, 'w:t').map((t) => textContent(t)).join('');
    if (text.trim()) notes.set(id, text.trim());
  }
  return notes;
}

const BULLET_GLYPHS = '•◦▪▫●○■□‣⁃∙·';

function stripBold(text: string): string {
  const m = /^#strong\[(.*)\]$/s.exec(text.trim());
  return m ? m[1] : text;
}

const MONO_FONTS = /^(consolas|courier|mono|menlo|lucida console|source code|dejavu sans mono|liberation mono)/i;

function runSize(run: XmlNode): number {
  const sz = child(child(run, 'w:rPr'), 'w:sz')?.attrs['w:val'];
  const n = Number(sz);
  return Number.isFinite(n) && n > 0 ? n / 2 : 0;
}

function paragraphSize(p: XmlNode): number {
  let max = 0;
  for (const run of findAll(p, 'w:r')) max = Math.max(max, runSize(run));
  return max;
}

function headingSizes(body: XmlNode): Map<number, number> {
  const counts = new Map<number, number>();
  for (const p of findAll(body, 'w:p')) {
    const text = findAll(p, 'w:t').map((t) => textContent(t)).join('');
    if (!text.trim()) continue;
    const size = paragraphSize(p);
    if (!size) continue;
    const weight = Math.max(1, text.trim().length);
    counts.set(size, (counts.get(size) ?? 0) + weight);
  }
  if (!counts.size) return new Map();
  let bodySize = 0;
  let best = -1;
  for (const [size, weight] of counts) {
    if (weight > best) { best = weight; bodySize = size; }
  }
  const bigger = [...counts.keys()]
    .filter((size) => size > bodySize * 1.12)
    .sort((a, b) => b - a);
  const levels = new Map<number, number>();
  bigger.forEach((size, i) => {
    levels.set(size, Math.min(6, i + 1));
  });
  return levels;
}

function styleInfo(styleId: string | null | undefined, styles: Map<string, DocxStyleItem>): { kind: string; level: number; name: string } {
  if (!styleId) return { kind: 'normal', level: 0, name: '' };
  const seen = new Set<string>();
  let cur = styles.get(styleId);
  const names: string[] = [];
  while (cur && !seen.has(cur.name)) {
    seen.add(cur.name);
    names.push(cur.name);
    cur = cur.basedOn ? styles.get(cur.basedOn) : undefined;
  }
  const joined = names.join('|').toLowerCase();
  const heading = /heading\s*([1-9])/.exec(joined) ?? /überschrift\s*([1-9])/.exec(joined);
  if (heading) return { kind: 'heading', level: Number(heading[1]), name: joined };
  if (/^title\b|(^|\|)title$/.test(joined)) return { kind: 'title', level: 0, name: joined };
  if (/subtitle/.test(joined)) return { kind: 'subtitle', level: 0, name: joined };
  if (/quote|block text|intense quote/.test(joined)) return { kind: 'quote', level: 0, name: joined };
  if (/caption/.test(joined)) return { kind: 'caption', level: 0, name: joined };
  if (/code|preformatted|source code|html preformatted/.test(joined)) return { kind: 'code', level: 0, name: joined };
  if (/list paragraph|list bullet|list number/.test(joined)) return { kind: 'list', level: 0, name: joined };
  return { kind: 'normal', level: 0, name: joined };
}

interface DocxContext {
  zip: Map<string, Buffer>;
  rels: DocxRelations;
  styles: Map<string, DocxStyleItem>;
  numbering: Map<string, string[]>;
  footnotes: Map<string, string>;
  footnoteSeq: number;
  pendingNotes: string[];
  assets: Map<string, Buffer>;
}

function runText(run: XmlNode, ctx: DocxContext): string {
  const rPr = child(run, 'w:rPr');
  const bold = isOn(child(rPr, 'w:b'));
  const italic = isOn(child(rPr, 'w:i'));
  const strike = isOn(child(rPr, 'w:strike')) || isOn(child(rPr, 'w:dstrike'));
  const underline = child(rPr, 'w:u') && (child(rPr, 'w:u')!.attrs['w:val'] ?? 'single') !== 'none';
  const vertAlign = child(rPr, 'w:vertAlign')?.attrs['w:val'];
  const fonts = child(rPr, 'w:rFonts');
  const fontName = fonts?.attrs['w:ascii'] ?? '';
  const mono = MONO_FONTS.test(fontName);
  const rStyle = child(rPr, 'w:rStyle')?.attrs['w:val'];
  const codeStyle = rStyle ? /code|verbatim|source/i.test(rStyle) : false;

  let out = '';
  let hasNote = false;
  for (const node of run.children) {
    if (typeof node === 'string') { out += escapeMarkup(node); continue; }
    switch (node.name) {
      case 'w:t': out += escapeMarkup(textContent(node)); break;
      case 'w:tab': out += '\t'; break;
      case 'w:br': case 'w:cr': out += ' \\\n'; break;
      case 'w:noBreakHyphen': out += '-'; break;
      case 'w:softHyphen': break;
      case 'w:footnoteReference': {
        const note = ctx.footnotes.get(node.attrs['w:id']);
        ctx.pendingNotes.push(note ?? '');
        out += `\u0000FN${ctx.footnoteSeq++}\u0000`;
        hasNote = true;
        break;
      }
      case 'w:drawing': case 'w:pict': case 'w:object': {
        out += imageFromDrawing(node, ctx);
        break;
      }
      case 'm:oMath': case 'm:oMathPara': {
        const math = textContent(node).trim();
        if (math) out += `$${texLike(math)}$`;
        break;
      }
      default: break;
    }
  }

  if (!out) return '';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is the converter's own marker: it cannot occur in a document's text.
  if (codeStyle || mono) return codeSpan(out.replace(/\u0000FN\d+\u0000/g, ''));
  if (strike) out = `#strike[${out}]`;
  if (underline) out = `#underline[${out}]`;
  if (italic) out = `#emph[${out}]`;
  if (bold) out = `#strong[${out}]`;
  if (!hasNote && vertAlign === 'superscript') out = `#super[${out}]`;
  if (!hasNote && vertAlign === 'subscript') out = `#sub[${out}]`;
  return out;
}

function texLike(text: string): string {
  return String(text).replace(/[\\"$]/g, (c) => `\\${c}`);
}

function imageFromDrawing(node: XmlNode, ctx: DocxContext): string {
  const blips = findAll(node, 'a:blip');
  const embeds = blips.map((b) => b.attrs['r:embed'] ?? b.attrs['r:link']).filter(Boolean);
  if (!embeds.length) {
    const imagedata = findAll(node, 'v:imagedata')[0];
    const id = imagedata?.attrs['r:id'];
    if (id) embeds.push(id);
  }
  const out: string[] = [];
  for (const id of embeds) {
    const target = ctx.rels.image.get(id);
    if (!target) continue;
    const data = ctx.zip.get(`word/${target}`) ?? ctx.zip.get(target);
    if (!data) continue;
    const name = `media/${target.split('/').pop()}`;
    if (!ctx.assets.has(name)) ctx.assets.set(name, data);
    out.push(`#image(${typstString(name)})`);
  }
  return out.join(' ');
}

function paragraphText(p: XmlNode, ctx: DocxContext): string {
  let out = '';
  for (const node of p.children) {
    if (typeof node === 'string') continue;
    switch (node.name) {
      case 'w:r': out += runText(node, ctx); break;
      case 'w:hyperlink': {
        const rid = node.attrs['r:id'];
        const anchor = node.attrs['w:anchor'];
        const inner = childrenOf(node, 'w:r').map((r) => runText(r, ctx)).join('')
          .replace(/^#underline\[(.*)\]$/s, '$1');
        const href = rid ? ctx.rels.external.get(rid) : anchor ? `#${anchor}` : null;
        out += href ? `#link(${typstString(href)})[${inner}]` : inner;
        break;
      }
      case 'w:fldSimple': {
        const inner = childrenOf(node, 'w:r').map((r) => runText(r, ctx)).join('');
        out += inner;
        break;
      }
      case 'w:smartTag': case 'w:ins': case 'w:sdt': case 'w:sdtContent': {
        out += paragraphText(node, ctx);
        break;
      }
      case 'm:oMath': {
        const math = textContent(node).trim();
        if (math) out += `$${escapeMarkup(math)}$`;
        break;
      }
      default: break;
    }
  }
  return out;
}

function tableToTypst(tbl: XmlNode, ctx: DocxContext): string {
  const grid: Array<{ cells: string[]; headerRow: boolean }> = [];
  const rows = findAll(tbl, 'w:tr');
  for (const tr of rows) {
    const cells: string[] = [];
    let headerRow = false;
    const trPr = child(tr, 'w:trPr');
    if (trPr && isOn(child(trPr, 'w:tblHeader'))) headerRow = true;
    for (const tc of childrenOf(tr, 'w:tc')) {
      const tcPr = child(tc, 'w:tcPr');
      const span = Number(child(tcPr, 'w:gridSpan')?.attrs['w:val'] ?? 1);
      const paragraphs = childrenOf(tc, 'w:p').map((p) => paragraphText(p, ctx).trim()).filter(Boolean);
      const text = paragraphs.join(' \\ ');
      if (findAll(tc, 'w:r').some((run) => isOn(child(child(run, 'w:rPr'), 'w:b')))) headerRow = true;
      cells.push(text);
      for (let k = 1; k < span; k++) cells.push('');
    }
    grid.push({ cells, headerRow });
  }
  if (!grid.length) return '';
  const columns = Math.max(1, ...grid.map((r) => r.cells.length));

  const useHeader = grid.length > 1 && (grid[0].headerRow || grid.slice(1).every((r) => !r.headerRow));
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

export interface ConvertDocxResult {
  text: string;
  assets: Array<{ name: string; data: Buffer }>;
}

/**
 * Convert a .docx buffer to Typst.
 */
export function convertDocx(buffer: Buffer): ConvertDocxResult {
  const zip = readZip(buffer);
  const docXml = zip.get('word/document.xml');
  if (!docXml) throw new Error('word/document.xml missing (not a Word document?)');

  const ctx: DocxContext = {
    zip,
    rels: readRelations(zip),
    styles: readStyles(zip),
    numbering: readNumbering(zip),
    footnotes: readFootnotes(zip),
    footnoteSeq: 0,
    pendingNotes: [],
    assets: new Map(),
  };

  const root = parseXml(docXml.toString('utf8'));
  const body = findAll(root, 'w:body')[0] ?? root;
  const blocks: string[] = [];
  let titleEmitted = false;
  const sizeLevels = headingSizes(body);

  const walk = (node: XmlNode, listLevel = 0) => {
    for (const el of node.children) {
      if (typeof el === 'string') continue;
      switch (el.name) {
        case 'w:p': {
          const pPr = child(el, 'w:pPr');
          const style = styleInfo(child(pPr, 'w:pStyle')?.attrs['w:val'], ctx.styles);
          const text = paragraphText(el, ctx).trim();
          const numPr = child(pPr, 'w:numPr');
          const ilvl = Number(child(numPr, 'w:ilvl')?.attrs['w:val'] ?? 0);
          const numId = child(numPr, 'w:numId')?.attrs['w:val'];
          const outline = child(pPr, 'w:outlineLvl')?.attrs['w:val'];

          if (!text) { blocks.push(''); continue; }

          if (style.kind === 'heading') {
            blocks.push(`${'='.repeat(Math.min(6, style.level))} ${stripBold(text)}`);
            continue;
          }
          const sizeLevel = sizeLevels.get(paragraphSize(el));
          if (sizeLevel && text.replace(/[#*_`]/g, '').length <= 200) {
            blocks.push(`${'='.repeat(sizeLevel)} ${stripBold(text)}`);
            continue;
          }
          if (style.kind === 'title') {
            if (!titleEmitted) {
              blocks.push(`#align(center)[\n  #text(1.4em, weight: "bold")[${text}]\n]`);
              titleEmitted = true;
            } else blocks.push(`= ${text}`);
            continue;
          }
          if (style.kind === 'subtitle') { blocks.push(`#align(center)[${text}]`); continue; }
          if (style.kind === 'quote') { blocks.push(`#quote(block: true)[${text}]`); continue; }
          if (style.kind === 'caption') { blocks.push(`#text(size: 0.9em)[${text}]`); continue; }
          if (style.kind === 'code') { blocks.push(`#block(fill: luma(240), inset: 6pt, radius: 2pt)[${text}]`); continue; }

          if (numPr && numId !== undefined && numId !== '0') {
            const formats = ctx.numbering.get(numId) ?? [];
            const fmt = formats[ilvl] ?? 'bullet';
            const ordered = !/bullet|none/i.test(fmt);
            const level = Math.max(listLevel, ilvl);
            blocks.push(`${'  '.repeat(level)}${ordered ? '+' : '-'} ${text}`);
            continue;
          }

          const flat = text.replace(/^\s+/, '');
          const ind = Number(child(pPr, 'w:ind')?.attrs['w:left'] ?? 0);
          const hanging = child(pPr, 'w:ind')?.attrs['w:first-line']?.startsWith('-')
            || child(pPr, 'w:ind')?.attrs['w:hanging'] !== undefined;
          const bullet = BULLET_GLYPHS.includes(flat[0] ?? '') ? 1 : 0;
          const numbered = /^\d+[.)]?(?:\t|\s+)/.test(flat) && !/^\d{4}\s/.test(flat);
          if ((bullet || numbered) && (hanging || /^.{1,2}[\t\u00a0]/.test(flat))) {
            const level = Math.max(0, Math.round(ind / 720) - 1);
            const rest = flat.replace(/^.{1,3}?[\t\u00a0\s]*/, '').trim();
            if (rest) {
              blocks.push(`${'  '.repeat(level)}${numbered ? '+' : '-'} ${rest}`);
              continue;
            }
          }

          if (outline !== undefined) {
            const level = Number(outline) + 1;
            if (level >= 1 && level <= 6) { blocks.push(`${'='.repeat(level)} ${text}`); continue; }
          }

          blocks.push(text);
          break;
        }
        case 'w:tbl': blocks.push(tableToTypst(el, ctx)); break;
        case 'w:sdt': case 'w:sdtContent': walk(el, listLevel); break;
        case 'w:sectPr': break;
        default: break;
      }
    }
  };

  walk(body);

  let text = joinBlocks(blocks).trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is the converter's own marker: it cannot occur in a document's text.
  text = text.replace(/\u0000FN(\d+)\u0000/g, (_, n) => {
    const note = ctx.pendingNotes[Number(n)] ?? '';
    return note ? `#footnote[${escapeMarkup(note)}]` : '';
  });
  text = text.replace(/\n{3,}/g, '\n\n');

  const assets = [...ctx.assets].map(([name, data]) => ({ name, data }));
  return { text: text + '\n', assets };
}
