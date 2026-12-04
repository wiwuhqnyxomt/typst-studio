/**
 * "Start from a file" conversion.
 *
 * The hosted app converts uploads server-side; the client's format table uses
 * pandoc's reader names, so pandoc is the reference implementation and is used
 * whenever a `pandoc` binary is available. When it is not installed, the
 * bundled converters below produce the same kind of Typst source so the feature
 * still works out of the box.
 *
 *   pandoc:   pandoc -f <reader> -t typst --wrap=none
 *   fallback: convert/{markdown,latex,docx,odt}.ts
 */
import { convertWithPandoc, findPandoc, pandocStatus, PANDOC_READERS } from './pandoc.js';
import { convertMarkdown } from './markdown.js';
import { convertLatex } from './latex.js';
import { convertDocx } from './docx.js';
import { convertOdt } from './odt.js';
import { readZip } from './unzip.js';

export class ConversionError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function conversionFormat(fileName?: string): string | null {
  const ext =
    String(fileName ?? '')
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  return PANDOC_READERS[ext] ? ext : null;
}

/** Media parts of a ZIP-based document, keyed by `media/<basename>`. */
function zipMedia(buffer: Buffer, pattern: RegExp): Map<string, Buffer> {
  const assets = new Map<string, Buffer>();
  try {
    const zip = readZip(buffer);
    for (const [name, data] of zip) {
      const m = pattern.exec(name);
      if (m) assets.set(`media/${m[1]}`, data);
    }
  } catch {
    /* not a zip - nothing to extract */
  }
  return assets;
}

function builtinConvert(buffer: Buffer, ext: string): { text: string; assets: Map<string, Buffer> } {
  switch (ext) {
    case 'md':
    case 'markdown':
      return { text: convertMarkdown(buffer), assets: new Map() };
    case 'tex':
    case 'latex':
      return { text: convertLatex(buffer), assets: new Map() };
    case 'docx': {
      const { text, assets } = convertDocx(buffer);
      return { text, assets: new Map(assets.map((a: any) => [a.name, a.data])) };
    }
    case 'odt': {
      const { text, assets } = convertOdt(buffer);
      return { text, assets: new Map(assets.map((a: any) => [a.name, a.data])) };
    }
    default:
      throw new ConversionError('FILE_CONVERSION_UNSUPPORTED', `unsupported format .${ext}`);
  }
}

export interface ConvertedDocument {
  text: string;
  assets: Array<{ name: string; data: Buffer }>;
  engine: 'pandoc' | 'builtin';
  note: string | null;
}

/**
 * Convert an uploaded document to Typst source.
 */
export function convertToTypst(buffer: Buffer, fileName: string): ConvertedDocument {
  const ext = conversionFormat(fileName);
  if (!ext) {
    throw new ConversionError(
      'FILE_CONVERSION_UNSUPPORTED',
      `cannot convert "${fileName}" (supported: .docx, .md, .tex, .odt)`,
    );
  }
  if (!buffer?.length) throw new ConversionError('FILE_CONVERSION_FAILED', 'the uploaded file is empty');

  // Images referenced by ZIP-based documents, whichever engine converts them.
  let assets = new Map<string, Buffer>();
  if (ext === 'docx') assets = zipMedia(buffer, /^word\/media\/(.+)$/);
  if (ext === 'odt') assets = zipMedia(buffer, /^Pictures\/(.+)$/);

  let note: string | null = null;
  let text: string | null = null;
  let engine: 'pandoc' | 'builtin' = 'builtin';

  if (findPandoc()) {
    const result = convertWithPandoc(buffer, ext);
    if (!result.ok) {
      note = `pandoc failed (${result.error}), used the built-in converter`;
    } else {
      text = result.text;
      engine = 'pandoc';
    }
  } else {
    note = 'pandoc is not installed, used the built-in converter';
  }

  if (text === null) {
    const builtin = builtinConvert(buffer, ext);
    text = builtin.text;
    for (const [name, data] of builtin.assets) assets.set(name, data);
  }

  // Make sure every image the generated source refers to actually exists:
  // alias assets by basename so `media/image1.png` and `image1.png` both work.
  const byBase = new Map<string, Buffer>();
  for (const [name, data] of assets) byBase.set(name.split('/').pop()!, data);
  for (const m of text.matchAll(/image\(\s*"([^"]+)"/g)) {
    const ref = m[1];
    if (assets.has(ref)) continue;
    const hit = byBase.get(ref.split('/').pop()!);
    if (hit) assets.set(ref, hit);
  }

  return {
    text: text.replace(/\r\n/g, '\n'),
    assets: [...assets].map(([name, data]) => ({ name, data })),
    engine,
    note,
  };
}

export { pandocStatus };
