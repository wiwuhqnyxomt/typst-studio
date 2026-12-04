/**
 * Tiny, dependency-free XML parser.
 *
 * Good enough for the parts of OOXML (`.docx`) and OpenDocument (`.odt`) that
 * matter for text conversion: elements, attributes, text, comments, CDATA and
 * processing instructions. Namespace prefixes are kept verbatim (`w:p`,
 * `text:h`, ...), which is exactly how the document formats reference them.
 */

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', copy: '\u00a9',
  reg: '\u00ae', trade: '\u2122', laquo: '\u00ab', raquo: '\u00bb',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  bull: '\u2022', middot: '\u00b7', deg: '\u00b0', plusmn: '\u00b1',
  times: '\u00d7', divide: '\u00f7', frac12: '\u00bd', frac14: '\u00bc',
  frac34: '\u00be', sect: '\u00a7', para: '\u00b6', dagger: '\u2020',
  Dagger: '\u2021', permil: '\u2030', euro: '\u20ac', pound: '\u00a3',
  yen: '\u00a5', cent: '\u00a2', szlig: '\u00df', auml: '\u00e4',
  ouml: '\u00f6', uuml: '\u00fc', Auml: '\u00c4', Ouml: '\u00d6',
  Uuml: '\u00dc', eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0',
  ccedil: '\u00e7', ntilde: '\u00f1', aacute: '\u00e1', iacute: '\u00ed',
  oacute: '\u00f3', uacute: '\u00fa', shy: '\u00ad',
};

export function decodeEntities(text: string): string {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (all, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    const named = ENTITIES[body];
    return named === undefined ? all : named;
  });
}

function parseAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[m[1]] = decodeEntities(value);
  }
  return attrs;
}

function findTagEnd(src: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '>') return i;
  }
  return src.length;
}

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

/**
 * Parse an XML string into a tree of `{ name, attrs, children }` nodes.
 * Text nodes are plain strings; `children` mixes both.
 */
export function parseXml(src: string | Buffer): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const input = String(src);
  let i = 0;

  const addText = (text: string) => {
    if (!text) return;
    stack[stack.length - 1].children.push(decodeEntities(text));
  };

  while (i < input.length) {
    const lt = input.indexOf('<', i);
    if (lt < 0) { addText(input.slice(i)); break; }
    if (lt > i) addText(input.slice(i, lt));

    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4);
      i = end < 0 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9);
      addText(input.slice(lt + 9, end < 0 ? input.length : end));
      i = end < 0 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<?', lt)) {
      const end = input.indexOf('?>', lt + 2);
      i = end < 0 ? input.length : end + 2;
      continue;
    }
    if (input.startsWith('<!', lt)) {
      const end = input.indexOf('>', lt + 2);
      i = end < 0 ? input.length : end + 1;
      continue;
    }

    const end = findTagEnd(input, lt + 1);
    const raw = input.slice(lt + 1, end);
    i = end + 1;

    if (raw.startsWith('/')) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameEnd = body.search(/[\s/>]/);
    const name = (nameEnd < 0 ? body : body.slice(0, nameEnd)).trim();
    const attrs = parseAttrs(nameEnd < 0 ? '' : body.slice(nameEnd));
    const node: XmlNode = { name, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

export function child(node: XmlNode | null | undefined, name: string): XmlNode | null {
  if (!node) return null;
  for (const c of node.children) {
    if (typeof c !== 'string' && c.name === name) return c;
  }
  return null;
}

export function childrenOf(node: XmlNode | null | undefined, name?: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter((c): c is XmlNode => typeof c !== 'string' && (!name || c.name === name));
}

export function findAll(node: XmlNode | null | undefined, name: string, out: XmlNode[] = []): XmlNode[] {
  if (!node) return out;
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

export function find(node: XmlNode | null | undefined, name: string): XmlNode | null {
  if (!node) return null;
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (c.name === name) return c;
    const hit = find(c, name);
    if (hit) return hit;
  }
  return null;
}

/** Concatenated text of all descendant text nodes. */
export function textContent(node: XmlNode | string | null | undefined): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  let out = '';
  for (const c of node.children) out += textContent(c);
  return out;
}
