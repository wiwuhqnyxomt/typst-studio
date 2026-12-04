import { describe, expect, it } from 'vitest';
import { readManifest, setManifestField, setManifestTemplate, setTemplateField, validateManifest } from '../src/editor/manifest';

describe('validateManifest', () => {
  it('accepts the default manifest', () => {
    expect(validateManifest('[package]\nname = "my-pkg"\nversion = "0.1.0"\nentrypoint = "main.typ"\n')).toEqual([]);
  });
  it('flags bad names and missing fields', () => {
    expect(validateManifest('[package]\nname = "My Pkg"\n').length).toBe(3);
    expect(validateManifest('name = "x"')).toEqual(['Missing [package] section.']);
  });
});

describe('manifest editing', () => {
  const base = '[package]\nname = "a"\nversion = "0.1.0"\nentrypoint = "main.typ"\n';
  it('sets, inserts and removes fields', () => {
    const edited = setManifestField(setManifestField(base, 'version', '0.2.0'), 'categories', ['x', 'y']);
    expect(readManifest(edited)).toMatchObject({ version: '0.2.0', categories: ['x', 'y'] });
    expect(readManifest(setManifestField(edited, 'categories', [])).categories).toEqual([]);
  });
  it('toggles the template section', () => {
    const on = setManifestTemplate(base, true);
    expect(readManifest(on).template).toEqual({ path: '', entrypoint: '', thumbnail: '' });
    expect(setManifestTemplate(on, false)).toBe(base);
  });
  it('edits template fields, keeping an empty thumbnail', () => {
    const on = setManifestTemplate(base, true, { path: 'tpl', entrypoint: 'main.typ' });
    const edited = setTemplateField(setTemplateField(on, 'thumbnail', 'a.png'), 'thumbnail', '');
    expect(readManifest(edited).template).toEqual({ path: 'tpl', entrypoint: 'main.typ', thumbnail: '' });
    expect(edited).toContain('thumbnail = ""');
  });
});
