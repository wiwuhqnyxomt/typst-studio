import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateTemplate, defaultConfig, type DocConfig } from '../../frontend/src/dashboard/template-creator/generator.js';

/**
 * The template creator's generator — typst.app's, transcribed — makes the two files a custom
 * template is: `template.typ` and `main.typ`. They are checked for shape here always, and compiled
 * with the `typst` CLI where one is installed (the project pins 0.15, which the CLI here is).
 */

const base = () => defaultConfig('Alice Example', 'alice@example.edu');

const cases: Record<string, (c: DocConfig) => DocConfig> = {
  default: (c) => c,
  'title page, everything on': (c) => ({
    ...c,
    title: { kind: 'page', showDate: true, showAuthors: true },
    authors: {
      includedInfos: ['email', 'affiliation', 'postal', 'phone'],
      authors: [
        { name: 'Alice "A" Example', email: 'a@example.com', affiliation: 'Example University', postal: 'City', phone: '+100' },
        { name: 'Ann', email: 'a@x.org' },
      ],
    },
    abstract: { singleColumn: false, ownPage: true },
    toc: { maxHeadingLevel: 3 },
    page: { ...c.page, paperSize: 'us-letter', margins: { top: { value: 1, unit: 'in' }, bottom: { value: 1, unit: 'in' }, left: { value: 2.5, unit: 'cm' }, right: { value: 2.5, unit: 'cm' } }, columns: 'double', pageNumbers: { showTotal: false, alignment: 'end' } },
    paragraph: { ...c.paragraph, spacing: 'tight', justification: false, hyphenation: false },
    text: { ...c.text, language: 'de', font: 'serif', latexLike: true, sansSerifHeading: true, headingNumbering: '1.a', runInSubheadings: { minLevel: 3 } },
  }),
  'no title, abstract in column, loose': (c) => ({
    ...c,
    title: { kind: null, showDate: true, showAuthors: false },
    abstract: { singleColumn: true, ownPage: false },
    paragraph: { ...c.paragraph, spacing: 'loose' },
    text: { ...c.text, headingNumbering: 'I.1', runInSubheadings: { minLevel: 2 } },
  }),
  'sans-serif, title row, run-in at 2': (c) => ({
    ...c,
    title: { kind: 'row', showDate: true, showAuthors: true },
    page: { ...c.page, paperSize: 'a5', pageNumbers: { showTotal: false, alignment: 'start' } },
    text: { ...c.text, font: 'sans-serif', headingNumbering: '1.1.', runInSubheadings: { minLevel: 2 } },
  }),
  'title page, abstract beside, toc, no authors': (c) => ({
    ...c,
    authors: { includedInfos: [], authors: [] },
    title: { kind: 'page', showDate: false, showAuthors: true },
    abstract: { singleColumn: false, ownPage: false },
    toc: { maxHeadingLevel: 1 },
    text: { ...c.text, headingNumbering: '1.1)' },
  }),
};

const typst = (() => {
  try {
    execFileSync('typst', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

describe('the template creator generates the two files of a custom template', () => {
  it('main.typ calls the project function of template.typ with the title and the authors', () => {
    const { main, styles } = generateTemplate('My "Doc"', { ...base(), authors: { includedInfos: ['email'], authors: [{ name: 'Ann', email: 'a@x.org' }] } });
    expect(main).toMatch(/^#import "template\.typ": \*/);
    expect(main).toContain('#show: project.with(');
    expect(main).toContain('title: "My \\"Doc\\"",');
    expect(main).toContain('(name: "Ann", email: "a@x.org")');
    expect(styles).toContain('#let project(');
    expect(styles.trimEnd().endsWith('body\n}')).toBe(true);
  });

  it('with no authors writes the empty array, not the app\'s `( , )`', () => {
    const { main } = generateTemplate('X', cases['title page, abstract beside, toc, no authors'](base()));
    expect(main).toContain('authors: (),');
    expect(main).not.toMatch(/\(\s*,/);
  });

  it('escapes quotes and backslashes in the title and the authors', () => {
    const { main } = generateTemplate('A \\ B', base());
    expect(main).toContain('title: "A \\\\ B"');
    expect(generateTemplate('', base()).main).toContain('title: "Project Title"');
  });

  it('makes a table of contents Typst 0.15 compiles (no `indent: true`)', () => {
    const { styles } = generateTemplate('X', { ...base(), title: { kind: 'page', showDate: false, showAuthors: true }, toc: { maxHeadingLevel: 3 } });
    expect(styles).toContain('outline(depth: 3)');
    expect(styles).not.toContain('indent: true');
  });

  it.skipIf(!typst)('compiles every combination the creator offers, with the typst CLI', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-creator-'));
    try {
      for (const [label, shape] of Object.entries(cases)) {
        const { main, styles } = generateTemplate(`Doc ${label}`, shape(base()));
        const d = path.join(dir, label.replace(/[^a-z0-9]+/gi, '-'));
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'main.typ'), main);
        fs.writeFileSync(path.join(d, 'template.typ'), styles);
        let failed: string | null = null;
        try {
          execFileSync('typst', ['compile', 'main.typ', 'out.pdf'], { cwd: d, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e: any) {
          failed = String(e.stderr ?? e.message);
        }
        expect(failed, `${label}: ${failed ?? ''}`).toBeNull();
        expect(fs.statSync(path.join(d, 'out.pdf')).size).toBeGreaterThan(1000);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
