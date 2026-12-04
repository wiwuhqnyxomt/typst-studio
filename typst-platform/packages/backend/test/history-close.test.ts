import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/auth/db.js';
import { createHistoryService } from '../src/history/history.js';

/**
 * What the history service does when a project's last session closes: the closing capture
 * is owed from that moment, taken shortly after rather than inside the close — so that ten
 * thousand sessions closing together never run ten thousand captures back to back.
 */
let dir: string;
let seq = 0;
const genId = () => `v${(++seq).toString(36)}`;

function world() {
  const projects = new Map<string, any>();
  const ydocs = new Map<string, Y.Doc>();
  const project = (id: string, text = '') => {
    projects.set(id, { id, files: [{ id: `${id}-f`, name: 'main.typ', isMultiplayable: true }], comments: [] });
    const doc = new Y.Doc();
    if (text) doc.getText('text').insert(0, text);
    ydocs.set(`${id}/${id}-f`, doc);
    return projects.get(id);
  };
  const history = createHistoryService({
    DATA: dir,
    Y,
    genId,
    log: () => {},
    projectById: (pid: string) => projects.get(pid) ?? null,
    ydocs,
    getAuthDb: () => db,
    // the service's second becomes a few milliseconds: the order is what is tested, not the wait
    closeCaptureDelayMs: 20,
  });
  const versions = (pid: string) =>
    (db.prepare('SELECT label, auto, author_id, created FROM versions WHERE project_id = ? ORDER BY created, rowid').all(pid) as any[]);
  return { history, project, versions, projects };
}

describe('the capture a closing session owes', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'history-close-'));
    db.exec('DELETE FROM versions');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is taken shortly after the close, not inside it', async () => {
    const { history, project, versions } = world();
    const p = project('p1', 'hello');
    p.comments = [{ id: 'c1', text: 'a comment added without typing' }];
    history.onProjectClosed('p1');
    // inside the close: nothing has run — the event loop is free for the next session
    expect(versions('p1')).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(versions('p1')).toEqual([{ label: null, auto: 1, author_id: null, created: expect.any(Number) }]);
    // a second close without any change adds nothing: the state is one the latest version holds
    history.onProjectClosed('p1');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(versions('p1')).toHaveLength(1);
  });

  it('is owed once for a project closed, changed and closed again before it is taken', async () => {
    const { history, project, versions } = world();
    const p = project('p2', 'first');
    history.onProjectClosed('p2');
    // the session comes back (a refresh), something changes, it closes again
    p.files[0].name = 'renamed.typ';
    history.onProjectClosed('p2');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(versions('p2')).toHaveLength(1);
    const row = db.prepare('SELECT files FROM versions WHERE project_id = ?').get('p2') as any;
    expect(JSON.parse(row.files)).toEqual([{ fid: 'p2-f', name: 'renamed.typ', present: true }]);
  });

  it('is taken at once when asked: a shutdown must not lose it', () => {
    const { history, project, versions } = world();
    project('p3', 'typed');
    history.onProjectClosed('p3');
    expect(versions('p3')).toEqual([]);
    history.flushClosingCaptures();
    expect(versions('p3')).toHaveLength(1);
    // nothing is left waiting: flushing again, or the timer firing, adds nothing
    history.flushClosingCaptures();
    expect(versions('p3')).toHaveLength(1);
  });

  it('is skipped for a project deleted while it waited', async () => {
    const { history, project, versions, projects } = world();
    project('p4', 'gone soon');
    history.onProjectClosed('p4');
    projects.delete('p4');
    history.flushClosingCaptures();
    expect(versions('p4')).toEqual([]);
  });

  it('is taken a few projects at a time, with a turn for the server in between', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate'] });
    try {
      const { history, project } = world();
      for (let i = 0; i < 70; i++) project(`many${i}`, `text ${i}`);
      for (let i = 0; i < 70; i++) history.onProjectClosed(`many${i}`);
      const count = () => (db.prepare('SELECT COUNT(*) AS n FROM versions').get() as any).n;
      vi.advanceTimersByTime(19);
      expect(count()).toBe(0); // not before its moment
      vi.advanceTimersByTime(1);
      expect(count()).toBe(25); // one stretch of captures, then the server gets its turn
      await vi.runOnlyPendingTimersAsync();
      expect(count()).toBe(50);
      await vi.runOnlyPendingTimersAsync();
      expect(count()).toBe(70);
      await vi.runOnlyPendingTimersAsync();
      expect(count()).toBe(70);
    } finally {
      vi.useRealTimers();
    }
  });
});
