import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HistoryDiffOverlay, HistoryFilesPanel, type HistoryController } from '../src/editor/HistoryPanel.js';

const createController = (): HistoryController => ({
      active: true,
      apiPid: 'project',
      versions: [],
      loading: false,
      loadedOnce: true,
      focusVid: 'version',
      targetVid: null,
      selectedFid: 'deleted',
      canWrite: true,
      selectVersion: () => {},
      compareFrom: () => {},
      setSelectedFid: () => {},
      saveLabel: async () => {},
      restore: async () => {},
      fileEntries: [],
      changedFor: () => [],
      getAuthorship: () => null,
      authorshipRev: 0,
      dotsFor: (fid) => fid === 'new' ? [['author', 'Author']] : null,
      comparison: null,
      liveTextFor: async () => '',
      liveTextRev: 0,
      toast: () => {},
      apiError: null,
});

describe('HistoryFilesPanel', () => {
  it('groups historical files by path and preserves selection and change indicators', () => {
    const controller = createController();
    controller.fileEntries = [
      { fid: 'new', name: 'a/nested/main.typ', mark: 'new', binary: false, degraded: false },
      { fid: 'deleted', name: 'b/main.typ', mark: 'deleted', binary: false, degraded: false },
      { fid: 'edited', name: 'a/image.png', mark: 'edited', binary: true, degraded: true },
    ];
    const html = renderToStaticMarkup(<HistoryFilesPanel controller={controller} />);
    expect(html).toContain('title="a/nested"');
    expect(html).toContain('title="a/nested/main.typ"');
    expect(html).toContain('title="b/main.typ — Deleted in this comparison"');
    expect(html.match(/>main\.typ<\/span>/g)).toHaveLength(2);
    expect(html).toContain('filetree-item is-selected is-gone');
    expect(html).toContain('aria-label="Author"');
    for (const badge of ['new', 'edited', 'deleted', 'binary']) {
      expect(html).toContain(`>${badge}</span>`);
    }
    expect(html).toContain('lucide-triangle-alert');
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(3);
  });
});

describe('HistoryDiffOverlay', () => {
  it.each([
    ['new', false],
    ['new', true],
    ['deleted', false],
    ['deleted', true],
  ] as const)('shows the %s text diff (range: %s) without redundant controls or notices', (mark, isRange) => {
    const controller = createController();
    controller.selectedFid = 'file';
    controller.fileEntries = [{ fid: 'file', name: 'main.typ', mark, binary: false, degraded: false }];
    const file = { fid: 'file', name: 'main.typ', text: 'Example', degraded: false, truncated: false };
    const body = { id: 'version', label: null, authorId: null, auto: false, created: 0, comments: [] };
    controller.comparison = {
      fromVid: 'before',
      toVid: 'version',
      fromBody: { ...body, files: mark === 'deleted' ? [file] : [] },
      toBody: { ...body, files: mark === 'new' ? [file] : [] },
      loading: false,
      isRange,
    };
    const html = renderToStaticMarkup(<HistoryDiffOverlay controller={controller} />);
    expect(html).toContain('history-diff-viewer');
    expect(html).not.toContain('Show live file');
    expect(html).not.toContain('history-notice-line');
  });
});
