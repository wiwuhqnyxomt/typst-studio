import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FileTree } from '../src/editor/FileTree.js';
import { collectDropEntries, collectInputFiles } from '../src/editor/uploadEntries.js';
import type { ProjectFile } from '@typst/shared';

describe('FileTree', () => {
  it('keeps new files after existing siblings at the root and in nested folders', () => {
    const files = ['root-z.typ', 'folder/nested/z.typ', 'folder/nested/a.typ', 'root-a.typ'].map(
      (name, index): ProjectFile => ({
        id: String(index),
        name,
        path: name,
        size: 0,
        modified: 0,
      }),
    );
    const html = renderToStaticMarkup(
      <FileTree files={files} selectedFolder="folder/nested" folderSelected onSelectFolder={() => {}} onSelectFile={() => {}} />,
    );
    expect(html.indexOf('title="folder/nested/z.typ"')).toBeLessThan(html.indexOf('title="folder/nested/a.typ"'));
    expect(html.indexOf('title="root-z.typ"')).toBeLessThan(html.indexOf('title="root-a.typ"'));
  });

  it('highlights either the folder or the open file, not both', () => {
    const files: ProjectFile[] = [{ id: '1', name: 'folder/main.typ', path: 'folder/main.typ', size: 0, modified: 0 }];
    const render = (folderSelected: boolean) => renderToStaticMarkup(
      <FileTree files={files} activeFileId="1" selectedFolder="folder" folderSelected={folderSelected}
        onSelectFolder={() => {}} onSelectFile={() => {}} />,
    );
    const folderHtml = render(true);
    expect(folderHtml.match(/filetree-item is-selected/g)).toHaveLength(1);
    expect(folderHtml).not.toContain('filetree-item is-active');
    const fileHtml = render(false);
    expect(fileHtml.match(/filetree-item is-active/g)).toHaveLength(1);
    expect(fileHtml).not.toContain('filetree-item is-selected');
  });

  it('keeps explicitly registered empty nested folders', () => {
    const html = renderToStaticMarkup(
      <FileTree files={[]} folders={['empty/nested']} onSelectFolder={() => {}} onSelectFile={() => {}} />,
    );
    expect(html).toContain('>empty</span>');
    expect(html).toContain('>nested</span>');
  });

  it('collects folder input files with relative paths and filters OS junk', () => {
    const f1 = new File(['a'], 'intro.typ');
    Object.defineProperty(f1, 'webkitRelativePath', { value: 'chapters/intro.typ' });
    const junk = new File(['x'], '.DS_Store');
    Object.defineProperty(junk, 'webkitRelativePath', { value: 'chapters/.DS_Store' });
    const fakeList = Object.assign([f1, junk], { item: (i: number) => [f1, junk][i] ?? null }) as unknown as FileList;
    const collected = collectInputFiles(fakeList);
    expect(collected).toHaveLength(1);
    expect(collected[0].relativePath).toBe('chapters/intro.typ');
  });

  it('traverses dropped directory entries and preserves empty subfolders', async () => {
    const img = new File(['png'], 'fig.png');
    const emptySubdir = {
      isFile: false,
      isDirectory: true,
      name: 'empty-dir',
      createReader: () => {
        let called = false;
        return {
          readEntries: (cb: (entries: any[]) => void) => {
            cb(called ? [] : []);
            called = true;
          },
        };
      },
    };
    const fileEntry = {
      isFile: true,
      isDirectory: false,
      name: 'fig.png',
      file: (cb: (f: File) => void) => cb(img),
    };
    const rootDir = {
      isFile: false,
      isDirectory: true,
      name: 'assets',
      createReader: () => {
        let done = false;
        return {
          readEntries: (cb: (entries: any[]) => void) => {
            if (done) return cb([]);
            done = true;
            cb([fileEntry, emptySubdir]);
          },
        };
      },
    };
    const fakeTransfer = {
      items: [{ kind: 'file', webkitGetAsEntry: () => rootDir }],
      files: [],
    } as unknown as DataTransfer;

    const result = await collectDropEntries(fakeTransfer);
    expect(result.files.map((f) => f.relativePath)).toEqual(['assets/fig.png']);
    expect(result.emptyDirs).toEqual(['assets/empty-dir']);
  });
});
