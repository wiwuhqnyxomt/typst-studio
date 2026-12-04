import { describe, expect, it } from 'vitest';
import { escHtml } from '../src/common/html.js';
import { isAllowedOrigin, resolveSafePath, safeId, sameOriginPath } from '../src/common/security.js';
import { createZip, readZip } from '../src/editor/zip.js';
import { createProjectService } from '../src/editor/services/project.service.js';

describe('security helpers', () => {
  it('validates safeId', () => {
    expect(safeId('abc-123_XYZ')).toBe(true);
    expect(safeId('../etc/passwd')).toBe(false);
    expect(safeId('a/b')).toBe(false);
    expect(safeId('')).toBe(false);
  });

  it('prevents path traversal in resolveSafePath', () => {
    expect(resolveSafePath('/var/data', 'proj', 'main.typ')).toBe('/var/data/proj/main.typ');
    expect(resolveSafePath('/var/data', '../etc/passwd')).toBeNull();
    expect(resolveSafePath('/var/data', 'a/../../etc/passwd')).toBeNull();
  });

  it('sanitizes sameOriginPath redirects', () => {
    expect(sameOriginPath('/project/123?foo=1')).toBe('/project/123?foo=1');
    expect(sameOriginPath('//evil.com')).toBe('/');
    expect(sameOriginPath('https://evil.com')).toBe('/');
    expect(sameOriginPath('/\x00bad')).toBe('/');
  });

  it('checks allowed origins', () => {
    expect(isAllowedOrigin('http://localhost:3000', 3000)).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:5173', 3000)).toBe(true);
    expect(isAllowedOrigin('https://evil.example', 3000)).toBe(false);
  });
});

describe('html helpers', () => {
  it('escapes html and attributes', () => {
    expect(escHtml('<script>"a" & \'b\'</script>')).toBe('&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;');
  });
});

describe('zip helpers (fflate)', () => {
  it('round-trips stored and deflated entries', () => {
    const buf = createZip([
      { name: 'hello.txt', data: 'hello world'.repeat(50) },
      { name: 'tiny.bin', data: Buffer.from([1, 2, 3, 4]), store: true },
    ]);
    const entries = readZip(buf);
    expect(entries).toHaveLength(2);
    expect(entries[0].name).toBe('hello.txt');
    expect(entries[0].data.toString('utf8')).toBe('hello world'.repeat(50));
    expect(entries[1].data).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  describe('project access', () => {
    const state = { projects: [] as any[] };
    const projectService = createProjectService({
      state,
      getAuthDb: () => null,
      profileFor: () => ({ teams: [] }),
      userEmails: () => [],
      DATA: '/tmp',
      log: () => {},
      lookup: () => null,
      byId: () => null,
    });

    it('allows only explicitly granted writes to external members', () => {
      const project = {
        id: 'project-1',
        owner: { id: 'owner-1', __typename: 'User' },
        externalMembers: [
          {
            user: { id: 'viewer-1', email: 'viewer@example.com' },
            canWrite: false,
            canReview: false,
          },
          {
            user: { id: 'editor-1', email: 'editor@example.com' },
            canWrite: true,
            canReview: true,
          },
        ],
      };

      expect(projectService.accessFor(project, null, { id: 'viewer-1', is_admin: false })).toMatchObject({
        canWrite: false,
        canReview: false,
        canManage: false,
      });
      expect(projectService.accessFor(project, null, { id: 'editor-1', is_admin: false })).toMatchObject({
        canWrite: true,
        canReview: true,
        canManage: false,
      });
    });

    it('returns no access for users outside the project', () => {
      const access = projectService.accessFor(
        { id: 'project-1', owner: { id: 'owner-1' }, externalMembers: [] },
        null,
        { id: 'stranger-1', is_admin: false },
      );
      expect(access).toMatchObject({ canWrite: false, canReview: false, canManage: false });
    });

    it('answers a token from the lookup, with the project the index holds', () => {
      const project = { id: 'project-index', files: [{ id: 'file-index' }], shareLinkReadWrite: 'write-token' };
      state.projects = [project];
      // what the store and the index answer for this list
      const lookup = (key: string) => {
        if (project.id === key) return { projectId: project.id, kind: 'id' };
        if (project.shareLinkReadWrite === key) return { projectId: project.id, kind: 'write' };
        if (project.files.some((f) => f.id === key)) return { projectId: project.id, kind: 'file' };
        return null;
      };
      const service = createProjectService({
        state,
        getAuthDb: () => null,
        profileFor: () => ({ teams: [] }),
        userEmails: () => [],
        DATA: '/tmp',
        log: () => {},
        lookup,
        byId: (id) => state.projects.find((p) => p.id === id) ?? null,
      });

      expect(service.resolveToken('write-token')).toMatchObject({ project, share: 'write' });
      expect(service.projectOwningFile('file-index')).toBe(project);
      expect(service.projectOwningFile('write-token')).toBeNull();
      // a file id leads to the project, but is nobody's token
      expect(service.resolveToken('file-index')).toBeNull();
      expect(service.resolveToken('unknown')).toBeNull();
    });
  });

  it('rejects non-zip input', () => {
    expect(() => readZip(Buffer.from('not a zip archive at all.....'))).toThrow(/not a zip/);
  });
});
