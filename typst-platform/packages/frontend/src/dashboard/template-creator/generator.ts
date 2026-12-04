/**
 * The template creator's generator, as typst.app's "Customize a template" has it: a document
 * configuration becomes two Typst files — `template.typ`, the `project` function that shapes the
 * document, and `main.typ`, the content that calls it — and a project made from those two files.
 * Transcribed from the app's bundle (`CreateProjectWizardModal`, mode `create`), so that a document
 * started here looks like one started there.
 */

export type TitleKind = 'page' | 'row' | null; // null: no title
export type AuthorInfo = 'email' | 'affiliation' | 'postal' | 'phone';
export type PaperSize = 'a4' | 'iso-b5' | 'a5' | 'us-letter' | 'us-legal';
export type Spacing = 'tight' | 'normal' | 'loose';
export type Font = 'serif' | 'sans-serif';

export interface Author {
  name: string;
  email: string;
  affiliation?: string;
  postal?: string;
  phone?: string;
}

export interface DocConfig {
  title: { kind: TitleKind; showDate: boolean; showAuthors: boolean };
  authors: { includedInfos: AuthorInfo[]; authors: Author[] };
  abstract: { singleColumn: boolean; ownPage: boolean } | null;
  toc: { maxHeadingLevel: number } | null;
  page: {
    paperSize: PaperSize;
    /** null: Typst's defaults; else the four margins */
    margins: Record<'top' | 'bottom' | 'left' | 'right', { value: number; unit: string }> | null;
    columns: 'single' | 'double';
    pageNumbers: { showTotal: boolean; alignment: 'start' | 'center' | 'end' } | null;
  };
  paragraph: { spacing: Spacing; separation: 'spacing'; justification: boolean; hyphenation: boolean };
  text: {
    language: string;
    font: Font;
    latexLike: boolean;
    sansSerifHeading: boolean;
    headingNumbering: string | null;
    runInSubheadings: { minLevel: number } | null;
  };
}

export const styleName = 'template.typ';
export const mainName = 'main.typ';

export const defaultMargins: NonNullable<DocConfig['page']['margins']> = {
  top: { value: 30, unit: 'mm' },
  bottom: { value: 30, unit: 'mm' },
  left: { value: 25, unit: 'mm' },
  right: { value: 25, unit: 'mm' },
};

/** The choices the creator offers, in the order it offers them. */
export const choices = {
  titleKind: [{ value: 'page', label: 'Title page' }, { value: 'row', label: 'Title row' }, { value: 'none', label: 'No title' }] as const,
  authorInfos: [{ value: 'email', label: 'Email' }, { value: 'affiliation', label: 'Affiliation' }, { value: 'postal', label: 'Postal address' }, { value: 'phone', label: 'Phone' }] as const,
  paperSize: [{ value: 'a4', label: 'DIN A4' }, { value: 'iso-b5', label: 'DIN B5' }, { value: 'a5', label: 'DIN A5' }, { value: 'us-letter', label: 'US Letter' }, { value: 'us-legal', label: 'US Legal' }] as const,
  columns: [{ value: 'single', label: 'Single' }, { value: 'double', label: 'Double' }] as const,
  spacing: [{ value: 'tight', label: 'Tight' }, { value: 'normal', label: 'Normal' }, { value: 'loose', label: 'Loose' }] as const,
  font: [{ value: 'serif', label: 'Serif' }, { value: 'sans-serif', label: 'Sans-serif' }] as const,
  headingNumbering: ['None', '1.1', '1.1.', '1.1)', '1.a', 'I.1'] as const,
  pageNumberAlignment: [{ value: 'start', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'end', label: 'Right' }] as const,
};

/** What a new custom template starts from: the signed-in user as its author. */
export function defaultConfig(name: string, email: string): DocConfig {
  return {
    title: { kind: 'row', showDate: false, showAuthors: true },
    authors: { includedInfos: [], authors: [{ name, email }] },
    abstract: null,
    toc: null,
    page: { paperSize: 'a4', margins: null, columns: 'single', pageNumbers: { showTotal: false, alignment: 'center' } },
    paragraph: { spacing: 'normal', separation: 'spacing', justification: true, hyphenation: true },
    text: { language: 'en', font: 'serif', latexLike: false, sansSerifHeading: false, headingNumbering: null, runInSubheadings: null },
  };
}

export function sanitizeTypstString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * A Typst call, written on one line when it fits, else one argument a line.
 * `indent` is the base indentation; `initialIndent` whether the first line gets it; `omit` whether
 * a call without arguments is left out; `newline` whether a line break follows; `limit` the width.
 */
export function typstCall(
  head: string,
  args: string[],
  opts: { indent?: number; initialIndent?: boolean; omit?: boolean; newline?: boolean; limit?: number } = {},
): string {
  const indent = opts.indent ?? 2;
  const initialIndent = opts.initialIndent ?? true;
  const omit = opts.omit ?? true;
  const newline = opts.newline ?? true;
  if (omit && args.length === 0) return '';
  const pad = ' '.repeat(initialIndent ? indent : 0);
  const tail = newline ? '\n' : '';
  const oneLine = `${pad}${head}(${args.join(', ')})${tail}`;
  if (oneLine.length < (opts.limit ?? 80)) return oneLine;
  return `${pad}${head}(\n${args.map((a) => ' '.repeat(indent + 2) + a).join(',\n')},\n${' '.repeat(indent)})${tail}`;
}

const INFO_ORDER: AuthorInfo[] = ['email', 'affiliation', 'postal', 'phone'];

/** The two files of a custom template, from the project's name and its configuration. */
export function generateTemplate(name: string, config: DocConfig): { main: string; styles: string } {
  const { title, authors, abstract, toc, page, paragraph, text } = config;
  const em = (tight: string, normal: string, loose: string) => (paragraph.spacing === 'tight' ? tight : paragraph.spacing === 'loose' ? loose : normal);

  let main = `#import "${styleName}": *\n\n`;
  main += '// Take a look at the file `template.typ` in the file panel\n// to customize this template and discover how it works.\n\n';
  main += '#show: project.with(\n';
  main += `  title: "${name ? sanitizeTypstString(name) : 'Project Title'}",\n`;
  // (the app writes `authors: ( , )` when there are none — which does not compile; the empty array does)
  main += authors.authors.length === 0 ? '  authors: (),' : '  authors: (\n    ';
  if (authors.authors.length > 0) {
    main += (
      authors.includedInfos.length === 0
        ? authors.authors.map((a) => `"${sanitizeTypstString(a.name)}"`)
        : authors.authors.map((a) => {
            let part = `name: "${sanitizeTypstString(a.name)}"`;
            [...authors.includedInfos].sort((x, y) => INFO_ORDER.indexOf(x) - INFO_ORDER.indexOf(y)).forEach((info) => {
              part += `, ${info}: "${sanitizeTypstString(a[info] ?? '')}"`;
            });
            return `(${part})`;
          })
    ).join(',\n    ');
    main += ',\n  ),';
  }
  if (abstract) {
    main += '\n  // Insert your abstract after the colon, wrapped in brackets.\n  // Example: `abstract: [This is my abstract...]`\n';
    main += '  abstract: lorem(59),';
  }
  if (title.showDate && title.kind !== null) {
    main += `\n  date: "${new Date().toLocaleDateString('en-US', { dateStyle: 'long' })}",`;
  }
  main += '\n)';
  main += '\n\n// We generated the example code below so you can see how\n// your document will look. Go ahead and replace it with\n// your own content!\n\n';
  main += '= Introduction\n#lorem(60)\n\n== In this paper\n#lorem(20)\n\n=== Contributions\n#lorem(40)\n\n= Related Work\n#lorem(500)\n';

  let styles = '// The project function defines how your document looks.\n// It takes your content and some metadata and formats it.\n// Go ahead and customize it to your liking!\n';
  styles += typstCall('#let project', ['title: ""', ...(abstract ? ['abstract: []'] : []), 'authors: ()', ...(title.showDate && title.kind !== null ? ['date: none'] : []), ...(title.kind === 'page' ? ['logo: none'] : []), 'body'], { indent: 0, newline: false, limit: 60 });
  styles += ' = {\n';
  styles += '  // Set the document\'s basic properties.\n';
  styles += typstCall('set document', [authors.includedInfos.length > 0 ? 'author: authors.map(a => a.name)' : 'author: authors', 'title: title']);
  styles += typstCall('set page', [
    ...(page.paperSize === 'a4' ? [] : [`paper: "${page.paperSize}"`]),
    ...(page.margins ? [`margin: (${(['left', 'right', 'top', 'bottom'] as const).map((side) => `${side}: ${Math.round(page.margins![side].value * 1e3) / 1e3}${page.margins![side].unit}`).join(', ')})`] : []),
    ...(page.pageNumbers ? ['numbering: "1"', `number-align: ${page.pageNumbers.alignment}`] : []),
  ]);
  if (text.font === 'serif' && text.sansSerifHeading) {
    styles += '  // Save heading and body font families in variables.\n';
    const body = text.latexLike ? 'New Computer Modern' : 'Libertinus Serif';
    const sans = text.latexLike ? 'New Computer Modern Sans' : 'Inria Sans';
    styles += `  let body-font = "${body}"\n`;
    styles += `  let sans-font = "${sans}"\n\n`;
    styles += '  // Set body font family.\n';
  }
  styles += typstCall('set text', [
    `font: ${text.font === 'serif' && text.sansSerifHeading ? 'body-font' : text.font === 'serif' ? (text.latexLike ? '"New Computer Modern"' : '"Libertinus Serif"') : text.latexLike ? '"New Computer Modern Sans"' : '"Source Sans Pro"'}`,
    `lang: "${text.language}"`,
  ]);
  if (text.latexLike) styles += typstCall('show math.equation: set text', ['weight: 400']);
  if (paragraph.spacing !== 'normal') {
    styles += '  // Set paragraph spacing.\n';
    styles += typstCall('show par: set block', [
      ...(paragraph.spacing === 'tight' ? ['above: 0.75em', 'below: 0.75em'] : []),
      ...(paragraph.spacing === 'loose' ? ['above: 1.2em', 'below: 1.2em'] : []),
    ]);
  }
  if (text.font === 'serif' && text.sansSerifHeading) styles += typstCall('show heading: set text', ['font: sans-font']);
  if (text.headingNumbering) styles += typstCall('set heading', [`numbering: "${text.headingNumbering}"`]);
  if (text.runInSubheadings) {
    styles += `  // Set run-in subheadings, starting at level ${text.runInSubheadings.minLevel}.\n`;
    styles += '  show heading: it => {\n';
    styles += text.runInSubheadings.minLevel <= 2
      ? '    if it.level == 2 {\n      parbreak()\n      text(11pt, weight: "bold", it.body + ".")\n    } else '
      : '    ';
    styles += `if it.level > ${Math.max(2, text.runInSubheadings.minLevel - 1)} {\n      parbreak()\n      text(11pt, style: "italic", weight: "regular", it.body + ".")\n    } else {\n      it\n    }\n`;
    styles += '  }\n\n';
  }
  styles += typstCall('set par', [
    ...(paragraph.spacing === 'tight' ? ['leading: 0.58em'] : []),
    ...(paragraph.spacing === 'loose' ? ['leading: 0.75em'] : []),
    ...(paragraph.justification && !title.kind ? ['justify: true'] : []),
  ]);
  styles += '\n';

  const abstractHeading = (opts: Parameters<typeof typstCall>[2], hashed = false) =>
    typstCall(hashed ? 'heading' : '#heading', ['outlined: false', 'numbering: none', text.font === 'serif' ? 'text(0.85em, smallcaps[Abstract])' : 'text(0.85em)[Abstract]'], opts);

  if (title.kind) {
    const authorBlock = (align: string, pad: Record<string, string | undefined>) =>
      '  // Author information.\n' +
      typstCall('pad', [
        ...(pad.top ? [`top: ${pad.top}`] : []),
        ...(pad.bottom ? [`bottom: ${pad.bottom}`] : []),
        ...(pad.x ? [`x: ${pad.x}`] : []),
        ...(pad.end ? [`right: ${pad.end}`] : []),
        typstCall(
          'grid',
          [
            'columns: (1fr,) * calc.min(3, authors.len())',
            'gutter: 1em',
            authors.includedInfos.length === 0
              ? `..authors.map(author => align(${align}, strong(author)))`
              : `..authors.map(author => align(${align})[\n        *#author.name* \\\n${authors.includedInfos.map((info, i) => `        #author.${info}${i + 1 === authors.includedInfos.length ? '\n' : ' \\\n'}`).join('')}      ])`,
          ],
          { initialIndent: false, newline: false, indent: 4 },
        ),
      ]);
    if (title.kind === 'row') {
      styles += '  // Title row.\n';
      styles += '  align(center)[\n';
      styles += typstCall('#block(text', [...(text.font === 'serif' && text.sansSerifHeading ? ['font: sans-font'] : []), 'weight: 700', '1.75em', 'title'], { indent: 4, newline: false });
      styles += ')\n';
      if (title.showDate) {
        styles += typstCall('#v', [em('0.8em', '1em', '1.2em'), 'weak: true'], { indent: 4 });
        styles += '    #date\n';
      }
      styles += '  ]\n';
      if (authors.authors.length > 0 && title.showAuthors) {
        styles += '\n';
        styles += authorBlock('center', { x: '2em', top: em('0.3em', '0.5em', '0.8em'), bottom: abstract?.singleColumn ? undefined : em('0.3em', '0.5em', '0.8em') });
      }
      if (abstract?.singleColumn) {
        styles += '  // Abstract.\n';
        styles += typstCall('pad', ['x: 2em', `top: ${paragraph.spacing === 'tight' ? '0.5em' : '1em'}`, `bottom: ${em('1em', '1.1em', '1.5em')}`, `align(center)[\n${abstractHeading({ indent: 6 })}      #abstract\n    ]`]);
      }
    } else if (title.kind === 'page') {
      styles += '  // Title page.\n';
      styles += '  // The page can contain a logo if you pass one with `logo: "logo.png"`.\n';
      styles += typstCall('v', ['0.6fr']);
      styles += '  if logo != none {\n';
      styles += typstCall('align', ['right', typstCall('image', ['logo', 'width: 26%'], { newline: false, initialIndent: false })], { indent: 4 });
      styles += '  }\n';
      styles += typstCall('v', ['9.6fr']);
      styles += '\n';
      if (title.showDate) {
        styles += typstCall('text', ['1.1em', 'date']);
        styles += typstCall('v', ['1.2em', 'weak: true']);
      }
      styles += typstCall('text', [...(text.font === 'serif' && text.sansSerifHeading ? ['font: sans-font'] : []), '2em', 'weight: 700', 'title']);
      if (title.showAuthors) {
        styles += '\n';
        styles += authorBlock('start', { top: '0.7em', end: '20%' });
        styles += '\n';
      }
      styles += typstCall('v', ['2.4fr']);
      styles += typstCall('pagebreak', [], { omit: false });
      styles += '\n';
      if (abstract && (abstract.ownPage || toc)) {
        styles += '  // Abstract page.\n';
        if (abstract.ownPage) styles += typstCall('v', ['1fr']);
        styles += 'align(center)[\n';
        styles += abstractHeading({ indent: 4 });
        styles += '    #abstract\n';
        styles += '  ]\n';
        if (abstract.ownPage) {
          styles += typstCall('v', ['1.618fr']);
          styles += typstCall('pagebreak', [], { omit: false });
        } else if (toc) {
          styles += typstCall('v', ['6em', 'weak: true']);
        }
      }
      if (toc) {
        styles += '  // Table of contents.\n';
        // (the app also writes `indent: true` past the first level; Typst 0.15 takes a length, a
        // function or auto there, and `auto` — the default — already indents by level)
        styles += typstCall('outline', [`depth: ${toc.maxHeadingLevel}`]);
        styles += typstCall('pagebreak', [], { omit: false });
        styles += '\n';
      }
    }
    styles += '\n  // Main body.\n';
    styles += typstCall('set par', paragraph.justification ? ['justify: true'] : []);
  }
  styles += typstCall('set text', [
    ...(paragraph.justification && !paragraph.hyphenation ? ['hyphenate: false'] : []),
    ...(!paragraph.justification && paragraph.hyphenation ? ['hyphenate: true'] : []),
  ]);
  if (page.columns === 'double') styles += typstCall('show: columns.with', ['2', `gutter: ${em('1em', '1.3em', '2em')}`]);
  styles += '\n';
  if (abstract && !(abstract.ownPage && title.kind === 'page') && !(abstract.singleColumn && title.kind === 'row') && !(toc && title.kind === 'page')) {
    styles += abstractHeading({ indent: 2 }, true);
    styles += '  abstract\n';
  }
  styles += '  body\n';
  styles += '}';
  return { main, styles };
}
