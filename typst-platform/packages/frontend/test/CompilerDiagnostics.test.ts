import { describe, expect, it } from 'vitest';
import { TypstWasmCompiler } from '../src/editor/TypstWasmCompiler.js';

describe('compiler source diagnostics', () => {
  it('only returns ranged diagnostics for the requested file', () => {
    const compiler: TypstWasmCompiler = Object.create(TypstWasmCompiler.prototype);
    Reflect.set(compiler, 'diagnostics', [
      { severity: 'misspelling', path: 'chapter.typ', range: { start: 0, end: 9 }, message: 'chapter typo', payload: 'en' },
      { severity: 'misspelling', path: 'main.typ', range: { start: 10, end: 14 }, message: 'main typo', payload: 'en' },
      { severity: 'misspelling', range: { start: 0, end: 4 }, message: 'unknown source' },
      { severity: 'warning', path: 'chapter.typ', range: { start: 0, end: 5 }, message: 'chapter warning' },
      { severity: 'warning', path: 'main.typ', range: { start: 3, end: 7 }, message: 'main warning' },
      { severity: 'error', message: 'global error' },
    ]);

    expect(compiler.getMisspellings('main.typ')).toEqual([
      { start: 10, end: 14, payload: 'en', severity: 'misspelling', message: 'main typo' },
    ]);
    expect(compiler.getMisspellings('chapter.typ').map((diagnostic) => diagnostic.message)).toEqual(['chapter typo']);
    expect(compiler.getMisspellings('other.typ')).toEqual([]);
    expect(compiler.getLintDiagnostics('main.typ').map((diagnostic) => diagnostic.message)).toEqual(['main warning']);
    expect(compiler.getLintDiagnostics('chapter.typ').map((diagnostic) => diagnostic.message)).toEqual(['chapter warning']);
    expect(compiler.getErrorDiagnostics().map((diagnostic) => diagnostic.message)).toEqual(['global error']);
  });
});
