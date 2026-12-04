export const PACKAGE_NAME_REGEX = /^[a-z][a-z0-9-]*$/;

// Same vocabularies as typst.app's manifest editor.
export const PACKAGE_CATEGORIES: Record<string, { label: string; icon: string }> = {
  components: { label: 'Components', icon: 'package' },
  visualization: { label: 'Visualization', icon: 'chart' },
  model: { label: 'Model', icon: 'list-unordered' },
  layout: { label: 'Layout', icon: 'layout' },
  text: { label: 'Text', icon: 'text' },
  languages: { label: 'Languages', icon: 'world' },
  scripting: { label: 'Scripting', icon: 'code' },
  integration: { label: 'Integration', icon: 'integration' },
  utility: { label: 'Utility', icon: 'hammer' },
  fun: { label: 'Fun', icon: 'smile' },
  book: { label: 'Book', icon: 'docs' },
  report: { label: 'Report', icon: 'speak' },
  paper: { label: 'Paper', icon: 'atom' },
  thesis: { label: 'Thesis', icon: 'mortarboard' },
  poster: { label: 'Poster', icon: 'pin' },
  flyer: { label: 'Flyer', icon: 'map' },
  presentation: { label: 'Presentation', icon: 'presentation' },
  cv: { label: 'CV', icon: 'user' },
  office: { label: 'Office', icon: 'envelope' },
};

export const PACKAGE_DISCIPLINES: Record<string, string> = {
  accounting: 'Accounting',
  agriculture: 'Agriculture',
  anthropology: 'Anthropology',
  archaeology: 'Archaeology',
  architecture: 'Architecture',
  biology: 'Biology',
  business: 'Business',
  chemistry: 'Chemistry',
  communication: 'Communication',
  'computer-science': 'Computer Science',
  design: 'Design',
  drawing: 'Drawing',
  economics: 'Economics',
  education: 'Education',
  engineering: 'Engineering',
  environment: 'Environment',
  fashion: 'Fashion',
  film: 'Film',
  finance: 'Finance',
  geography: 'Geography',
  geology: 'Geology',
  history: 'History',
  journalism: 'Journalism',
  law: 'Law',
  linguistics: 'Linguistics',
  literature: 'Literature',
  mathematics: 'Mathematics',
  medicine: 'Medicine',
  music: 'Music',
  painting: 'Painting',
  philosophy: 'Philosophy',
  photography: 'Photography',
  physics: 'Physics',
  politics: 'Politics',
  psychology: 'Psychology',
  sociology: 'Sociology',
  theater: 'Theater',
  theology: 'Theology',
  transportation: 'Transportation',
};

export interface TemplateFields {
  path: string;
  entrypoint: string;
  thumbnail: string;
}

export interface ManifestFields {
  name: string;
  version: string;
  description: string;
  entrypoint: string;
  compiler: string;
  categories: string[];
  disciplines: string[];
  template: TemplateFields | null;
}

export type ManifestIssues = Partial<
  Record<'name' | 'version' | 'entrypoint' | 'compiler' | 'templatePath' | 'templateEntrypoint' | 'templateThumbnail' | 'structure', string>
>;

const sectionRange = (lines: string[], header: string): [number, number] | null => {
  const start = lines.findIndex((l) => l.trim() === header);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  return [start, end];
};

const readSection = (text: string, header: string) => {
  const lines = text.split('\n');
  const range = sectionRange(lines, header);
  const body = range ? lines.slice(range[0] + 1, range[1]) : [];
  const raw = (key: string) =>
    body.find((l) => new RegExp(`^\\s*${key}\\s*=`).test(l))?.split('=').slice(1).join('=').trim() ?? '';
  return {
    exists: range !== null,
    str: (key: string) => raw(key).match(/^"((?:[^"\\]|\\.)*)"/)?.[1] ?? '',
    list: (key: string) => [...raw(key).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]),
  };
};

export function readManifest(text: string): ManifestFields {
  const pkg = readSection(text, '[package]');
  const tpl = readSection(text, '[template]');
  return {
    name: pkg.str('name'),
    version: pkg.str('version'),
    description: pkg.str('description'),
    entrypoint: pkg.str('entrypoint'),
    compiler: pkg.str('compiler'),
    categories: pkg.list('categories'),
    disciplines: pkg.list('disciplines'),
    template: tpl.exists ? { path: tpl.str('path'), entrypoint: tpl.str('entrypoint'), thumbnail: tpl.str('thumbnail') } : null,
  };
}

/** Checks mirroring what publishing (and typst.app's manifest editor) requires. */
export function manifestIssues(text: string, files: string[] = [], versions: string[] = []): ManifestIssues {
  const issues: ManifestIssues = {};
  if (!/^\s*\[package\]\s*$/m.test(text)) return { structure: 'Missing [package] section.' };
  const m = readManifest(text);
  if (!m.name) issues.name = 'Missing package name.';
  else if (!PACKAGE_NAME_REGEX.test(m.name)) issues.name = 'Names can only contain lowercase letters, digits and hyphens, and must start with a letter.';
  if (!m.version) issues.version = 'Missing version.';
  else if (!/^\d+\.\d+\.\d+$/.test(m.version)) issues.version = 'Version must look like 0.1.0.';
  if (!m.entrypoint) issues.entrypoint = 'Missing entrypoint.';
  else if (files.length && !files.includes(m.entrypoint)) issues.entrypoint = `Entrypoint "${m.entrypoint}" does not exist.`;
  if (m.compiler && versions.length && !versions.includes(m.compiler) && !/^\d+\.\d+\.\d+$/.test(m.compiler)) {
    issues.compiler = `"${m.compiler}" is not a valid Typst version.`;
  }
  if (m.template) {
    const dir = m.template.path;
    if (!dir) issues.templatePath = 'Missing template directory.';
    else if (files.length && !files.some((f) => f.startsWith(`${dir}/`))) issues.templatePath = `Directory "${dir}" has no files.`;
    if (!m.template.entrypoint) issues.templateEntrypoint = 'Missing template entrypoint.';
    else if (files.length && !files.includes(`${dir}/${m.template.entrypoint}`)) {
      issues.templateEntrypoint = `"${dir}/${m.template.entrypoint}" does not exist.`;
    }
    if (m.template.thumbnail && files.length && !files.includes(m.template.thumbnail)) {
      issues.templateThumbnail = `Thumbnail "${m.template.thumbnail}" does not exist.`;
    }
  }
  return issues;
}

export function validateManifest(text: string, files: string[] = [], versions: string[] = []): string[] {
  return Object.values(manifestIssues(text, files, versions));
}

const format = (value: string | string[]) =>
  Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(', ')}]` : JSON.stringify(value);

function setSectionField(text: string, header: string, key: string, value: string | string[], keepEmpty: boolean): string {
  const lines = text.split('\n');
  const range = sectionRange(lines, header);
  if (!range) return text;
  const empty = Array.isArray(value) ? value.length === 0 : value === '';
  const remove = empty && !keepEmpty;
  const at = lines.findIndex((l, i) => i > range[0] && i < range[1] && new RegExp(`^\\s*${key}\\s*=`).test(l));
  if (at >= 0) {
    if (remove) lines.splice(at, 1);
    else lines[at] = `${key} = ${format(value)}`;
  } else if (!remove) {
    let insertAt = range[1];
    while (insertAt > range[0] + 1 && lines[insertAt - 1].trim() === '') insertAt--;
    lines.splice(insertAt, 0, `${key} = ${format(value)}`);
  }
  return lines.join('\n');
}

/** Set (or, when empty, remove) one key of the [package] section. */
export const setManifestField = (text: string, key: string, value: string | string[]) =>
  setSectionField(text, '[package]', key, value, false);

/** Set one key of the [template] section; an empty thumbnail means "use the project thumbnail". */
export const setTemplateField = (text: string, key: keyof TemplateFields, value: string) =>
  setSectionField(text, '[template]', key, value, true);

/** Tick/untick "This package is a template": adds or drops the whole [template] section. */
export function setManifestTemplate(text: string, enabled: boolean, defaults?: Partial<TemplateFields>): string {
  const lines = text.split('\n');
  const range = sectionRange(lines, '[template]');
  if (!enabled) {
    if (!range) return text;
    lines.splice(range[0], range[1] - range[0]);
    return lines.join('\n').replace(/\n+$/, '\n');
  }
  if (range) return text;
  const tpl = {
    path: defaults?.path ?? '',
    entrypoint: defaults?.entrypoint ?? '',
    thumbnail: defaults?.thumbnail ?? '',
  };
  return `${text.replace(/\n*$/, '\n')}\n[template]\npath = ${JSON.stringify(tpl.path)}\nentrypoint = ${JSON.stringify(tpl.entrypoint)}\nthumbnail = ${JSON.stringify(tpl.thumbnail)}\n`;
}

/** Top-level folders derived from file paths plus explicitly created (possibly empty) ones. */
export function listFolders(files: string[], created: string[]): string[] {
  const out = new Set<string>(created);
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join('/'));
  }
  return [...out].sort();
}

export const compareVersions = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};
