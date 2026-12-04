/**
 * Conversion tests for `POST /v1/projects?convert=true` ("Start from a file").
 *
 *   node convert/test.mjs            # converters only
 *   node convert/test.mjs --compile  # also compile the output with `typst`
 *
 * Fixtures are generated on the fly (a styled .docx/.odt plus markdown and
 * LaTeX sources), so this needs nothing but Node. When a `typst` binary is on
 * PATH the generated Typst is compiled to prove it is valid, which is the part
 * that actually matters for the user opening the new project.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { convertToTypst, conversionFormat, pandocStatus } from '../dist/editor/convert/index.js';
import { createZip, readZip } from '../dist/editor/zip.js';
import { texMath } from '../dist/editor/convert/latex.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-convert-'));
const COMPILE = process.argv.includes('--compile');

let failures = 0;
let checks = 0;

function check(name, fn) {
  checks++;
  try {
    const problem = fn();
    if (problem) { failures++; console.log(`  FAIL ${name}: ${problem}`); }
    else console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}: ${e.message}`);
  }
}

const typstBin = (() => {
  for (const bin of ['typst', '/opt/homebrew/bin/typst', '/usr/local/bin/typst']) {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (!r.error && r.status === 0) return bin;
  }
  return null;
})();

function compiles(text, label, assets = []) {
  const dir = fs.mkdtempSync(path.join(TMP, 'proj-'));
  fs.writeFileSync(path.join(dir, 'main.typ'), text);
  // extracted images become project files, exactly like the created project
  for (const asset of assets) {
    const target = path.join(dir, asset.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  const r = spawnSync(typstBin, ['compile', 'main.typ', 'out.pdf'], { cwd: dir, encoding: 'utf8' });
  if (r.status === 0) return null;
  return `${label}: ${String(r.stderr || r.stdout).split('\n').filter(Boolean).slice(0, 3).join(' | ')}`;
}

// ------------------------------------------------------------- fixtures ----

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

function docxFixture() {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const p = (style, inner) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
  const run = (text, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const numPr = (id, lvl) => `<w:pPr><w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr></w:pPr>`;

  const document = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
${p('Title', run('A Word Document'))}
${p('Heading1', run('First Section'))}
${p(null, run('Text with ') + run('bold', '<w:b/>') + run(' and ') + run('italic', '<w:i/>') + run(' plus a footnote') + '<w:r><w:footnoteReference w:id="1"/></w:r>' + run('.') + `<w:hyperlink r:id="rId5">${run('link')}</w:hyperlink>`)}
${p('Heading2', run('A Subsection'))}
<w:p>${numPr(1, 0)}${run('First bullet')}</w:p>
<w:p>${numPr(1, 0)}${run('Second bullet')}</w:p>
<w:p>${numPr(1, 1)}${run('Nested bullet')}</w:p>
<w:p>${numPr(2, 0)}${run('First numbered')}</w:p>
${p('Quote', run('A quoted paragraph.'))}
${p(null, run('Inline ') + run('code', '<w:rStyle w:val="VerbatimChar"/>') + run(' span.'))}
<w:tbl>
<w:tr><w:tc>${p(null, run('Name'))}</w:tc><w:tc>${p(null, run('Value'))}</w:tc></w:tr>
<w:tr><w:tc>${p(null, run('alpha'))}</w:tc><w:tc>${p(null, run('1'))}</w:tc></w:tr>
</w:tbl>
${p(null, '<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId4"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>')}
${p('Heading3', run('Deep Heading'))}
</w:body></w:document>`;

  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}">
<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="character" w:styleId="VerbatimChar"><w:name w:val="Verbatim Char"/><w:rPr><w:rFonts w:ascii="Consolas"/></w:rPr></w:style>
</w:styles>`;

  const numbering = `<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="${W}">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  const footnotes = `<?xml version="1.0" encoding="UTF-8"?><w:footnotes xmlns:w="${W}">
<w:footnote w:id="1"><w:p><w:r><w:t>The footnote text.</w:t></w:r></w:p></w:footnote></w:footnotes>`;

  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId4" Type="${R}/image" Target="media/image1.png"/>
<Relationship Id="rId5" Type="${R}/hyperlink" Target="https://typst.app/" TargetMode="External"/>
</Relationships>`;

  return createZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/footnotes.xml', data: footnotes },
    { name: 'word/_rels/document.xml.rels', data: rels },
    { name: 'word/media/image1.png', data: PNG },
  ]);
}

function odtFixture() {
  const O = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  const T = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const S = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  const F = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
  const TB = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
  const D = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';

  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles xmlns:office="${O}" xmlns:style="${S}" xmlns:text="${T}" xmlns:fo="${F}" office:version="1.3"><office:styles>
<style:style style:name="Standard" style:family="paragraph"/>
<style:style style:name="Heading_20_1" style:display-name="Heading 1" style:family="paragraph" style:parent-style-name="Standard"/>
<style:style style:name="Heading_20_2" style:display-name="Heading 2" style:family="paragraph" style:parent-style-name="Standard"/>
<style:style style:name="Title" style:display-name="Title" style:family="paragraph" style:parent-style-name="Standard"/>
<style:style style:name="Quotations" style:display-name="Quotations" style:family="paragraph" style:parent-style-name="Standard"/>
<style:style style:name="Text_20_body" style:display-name="Text body" style:family="paragraph" style:parent-style-name="Standard"/>
<style:style style:name="Strong_20_Emphasis" style:display-name="Strong Emphasis" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
<style:style style:name="Emphasis" style:display-name="Emphasis" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
<style:style style:name="Source_20_Text" style:display-name="Source Text" style:family="text"><style:text-properties style:font-name="Courier"/></style:style>
<text:list-style style:name="L1"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/><text:list-level-style-bullet text:level="2" text:bullet-char="◦"/></text:list-style>
<text:list-style style:name="L2"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>
</office:styles></office:document-styles>`;

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="${O}" xmlns:style="${S}" xmlns:text="${T}" xmlns:fo="${F}" xmlns:table="${TB}" xmlns:draw="${D}" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3"><office:body><office:text>
<text:p text:style-name="Title">An ODT Document</text:p>
<text:h text:style-name="Heading_20_1" text:outline-level="1">First Section</text:h>
<text:p text:style-name="Text_20_body">Text with <text:span text:style-name="Strong_20_Emphasis">bold</text:span>, <text:span text:style-name="Emphasis">italic</text:span>, <text:span text:style-name="Source_20_Text">code</text:span>, a footnote<text:note text:note-class="footnote"><text:note-body><text:p>Note body.</text:p></text:note-body></text:note> and a <text:a xlink:href="https://typst.app/">link</text:a>.</text:p>
<text:h text:style-name="Heading_20_2" text:outline-level="2">A Subsection</text:h>
<text:list text:style-name="L1"><text:list-item><text:p>First bullet</text:p></text:list-item><text:list-item><text:p>Second bullet</text:p><text:list text:style-name="L1"><text:list-item><text:p>Nested bullet</text:p></text:list-item></text:list></text:list-item></text:list>
<text:list text:style-name="L2"><text:list-item><text:p>First numbered</text:p></text:list-item></text:list>
<text:p text:style-name="Quotations">A quoted paragraph.</text:p>
<table:table table:name="T1"><table:table-row><table:table-cell><text:p>Name</text:p></table:table-cell><table:table-cell><text:p>Value</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell><text:p>alpha</text:p></table:table-cell><table:table-cell><text:p>1</text:p></table:table-cell></table:table-row></table:table>
<text:p><draw:frame><draw:image xlink:href="Pictures/image1.png"/></draw:frame></text:p>
</office:text></office:body></office:document-content>`;

  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`;

  return createZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text', store: true },
    { name: 'META-INF/manifest.xml', data: manifest },
    { name: 'content.xml', data: content },
    { name: 'styles.xml', data: styles },
    { name: 'Pictures/image1.png', data: PNG },
  ]);
}

const MARKDOWN = `# Title

Text with **bold**, *italic*, \`code\`, a [link](https://typst.app) and a footnote[^1].

## Lists

- one
- two
  - nested
- [x] done

1. first
2. second

| Name | Value |
|------|-------|
| a    | 1     |

\`\`\`rust
fn main() { println!("hi"); }
\`\`\`

Inline $a^2 + b^2 = c^2$ and display:

$$\\int_0^1 \\frac{x}{\\sqrt{1+x}} dx = \\infty$$

> A quote.

[^1]: The footnote.
`;

const LATEX = `\\documentclass{article}
\\usepackage{amsmath}
\\usepackage{graphicx}
\\newcommand{\\R}{\\mathbb{R}}
\\title{A LaTeX Document}
\\author{Jane Doe}
\\begin{document}
\\maketitle
\\section{Intro}\\label{sec:intro}
Function $f \\colon \\R \\to \\R$ and $\\alpha + \\beta \\leq \\gamma$,
plus \\emph{emphasis}, \\textbf{strong} and \\texttt{code}.

See Section~\\ref{sec:intro} and \\cite{key1}.

\\begin{equation}\\label{eq:one}
  \\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}
\\end{equation}

\\begin{align}
  a &= b + c \\\\
  d &= e - f
\\end{align}

\\begin{itemize}
  \\item First
  \\item Second
    \\begin{enumerate}
      \\item Nested
    \\end{enumerate}
\\end{itemize}

\\begin{figure}[ht]
  \\centering
  \\includegraphics[width=0.5\\textwidth]{pic.png}
  \\caption{A figure.}
  \\label{fig:one}
\\end{figure}

\\begin{tabular}{lc}
\\hline
Name & Value \\\\
\\hline
a & 1 \\\\
\\hline
\\end{tabular}

Special: 50\\% of \\$5, a\\_b, x\\^2, \\{braces\\}.
\\end{document}
`;

// ---------------------------------------------------------------- tests ----

console.log(`pandoc: ${pandocStatus().available ? pandocStatus().version : 'not installed (built-in converters)'}`);
if (!typstBin) console.log('typst: not installed (pass --compile with typst on PATH to verify output)');

const fixtures = [
  { name: 'markdown', file: 'note.md', data: Buffer.from(MARKDOWN) },
  { name: 'latex', file: 'paper.tex', data: Buffer.from(LATEX) },
  { name: 'docx', file: 'word.docx', data: docxFixture() },
  { name: 'odt', file: 'odt-text.odt', data: odtFixture() },
];

for (const f of fixtures) {
  console.log(`\n${f.name} (${f.file})`);
  let result;
  check('converts', () => {
    result = convertToTypst(f.data, f.file);
    return result.text.trim() ? null : 'empty output';
  });
  if (!result) continue;

  check('has no leftover LaTeX commands', () => {
    const bad = result.text.match(/\\(?:begin|end|section|emph|textbf|cite|ref|frac|label)\{/);
    return bad ? `found ${bad[0]}` : null;
  });
  check('escapes markup in body text', () => {
    // an unbalanced '#' or unescaped '$' would break the document
    const dollar = (result.text.match(/(?<!\\)\$/g) ?? []).length;
    return dollar % 2 === 0 ? null : 'unbalanced $ delimiters';
  });

  if (f.name === 'markdown') {
    check('emits headings', () => (/^= Title$/m.test(result.text) ? null : 'missing "= Title"'));
    check('emits a table', () => (/#table\(/.test(result.text) ? null : 'missing #table'));
    check('emits a raw code block', () => (/```rust/.test(result.text) ? null : 'missing fenced block'));
    check('converts math to Typst syntax', () => (/frac\(x, sqrt\(1\+x\)\)/.test(result.text) ? null : 'math not converted'));
  }
  if (f.name === 'latex') {
    check('emits headings + labels', () => (/^= Intro <sec:intro>$/m.test(result.text) ? null : 'missing heading label'));
    check('keeps math references working', () => (/#set math\.equation\(numbering/.test(result.text) ? null : 'missing equation numbering'));
    check('converts \\frac / \\R macro', () => (/frac\(sqrt\(pi\), 2\)/.test(result.text) && /bb\(R\)/.test(result.text) ? null : 'macro/frac not converted'));
    check('keeps \\% \\$ \\{ literal', () => (/50% of \\\$5/.test(result.text) && /\\\{braces\\\}/.test(result.text) ? null : 'escapes lost'));
    check('placeholder for the missing image', () => (/Missing image: `pic\.png`/.test(result.text) ? null : 'no placeholder'));
  }
  if (f.name === 'docx' || f.name === 'odt') {
    check('splits headings from body text', () => (/^= First Section$/m.test(result.text) ? null : 'missing heading'));
    check('keeps list nesting', () => (/- Nested bullet/.test(result.text) ? null : 'missing nested item'));
    check('detects ordered lists', () => (/^\+ First numbered$/m.test(result.text) ? null : 'missing ordered item'));
    check('extracts the image as a project asset', () => (
      result.assets.some((a) => a.name === 'media/image1.png') ? null : 'image asset missing'));
    check('references the extracted image', () => (/#image\("media\/image1\.png"\)/.test(result.text) ? null : 'no #image call'));
  }

  if (COMPILE && typstBin) {
    check('compiles with typst', () => compiles(result.text, f.file, result.assets));
  }
}

console.log('\nerror handling');
check('rejects unsupported extensions', () => {
  try { convertToTypst(Buffer.from('x'), 'a.pdf'); return 'did not throw'; }
  catch (e) { return e.code === 'FILE_CONVERSION_UNSUPPORTED' ? null : `wrong code ${e.code}`; }
});
check('rejects empty uploads', () => {
  try { convertToTypst(Buffer.alloc(0), 'a.md'); return 'did not throw'; }
  catch (e) { return e.code === 'FILE_CONVERSION_FAILED' ? null : `wrong code ${e.code}`; }
});
check('rejects a broken .docx', () => {
  try { convertToTypst(Buffer.from('not a zip'), 'a.docx'); return 'did not throw'; }
  catch { return null; }
});
check('maps extensions to pandoc readers', () => {
  const expected = { 'a.md': 'md', 'a.markdown': 'markdown', 'a.tex': 'tex', 'a.latex': 'latex', 'a.docx': 'docx', 'a.odt': 'odt' };
  for (const [name, ext] of Object.entries(expected)) {
    if (conversionFormat(name) !== ext) return `${name} -> ${conversionFormat(name)}`;
  }
  return conversionFormat('a.pdf') === null ? null : 'pdf should not convert';
});
check('math: greek letters are spaced', () => {
  const out = texMath('\\alpha\\beta');
  return out === 'alpha beta' ? null : out;
});
check('math: \\over becomes frac', () => {
  const out = texMath('{a \\over b}');
  return out === 'frac(a, b)' ? null : out;
});

// ---- readZip: the takeout importer's reader (inverse of createZip) ----
check('zip: deflate + stored round-trip', () => {
  const txt = 'hello takeout '.repeat(20);
  const bin = Buffer.from([0, 1, 2, 3, 255]);
  const z = createZip([
    { name: 'Personal Projects/Projects/Demo/main.typ', data: txt },
    { name: 'x/bin.dat', data: bin, store: true },
  ]);
  const entries = readZip(z);
  if (entries.length !== 2) return `expected 2 entries, got ${entries.length}`;
  if (entries[0].name !== 'Personal Projects/Projects/Demo/main.typ' || entries[0].data.toString() !== txt) return 'deflate entry mismatch';
  if (!entries[1].data.equals(bin)) return 'stored entry mismatch';
  return null;
});
check('zip: garbage is rejected', () => {
  try { readZip(Buffer.from('this is not a zip archive at all.....')); return 'garbage accepted'; }
  catch (e) { return String(e.message).includes('not a zip') ? null : e.message; }
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
