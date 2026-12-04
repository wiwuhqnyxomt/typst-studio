/**
 * Avatars (`/v1/avatar/:id`): a user's or a team's picture, read by anyone, changed by its owner,
 * an administrator, or one of the team's administrators. A change is carried into every place
 * the picture is shown from — the owner's projects, the team, its members' profiles.
 */
import { Hono } from 'hono';
import path from 'node:path';
import type fsType from 'node:fs';
import type { AppEnv } from '../../types/context.js';
import { StorageService } from '../../common/storage.js';
import { safeId, resolveSafePath } from '../../common/security.js';
import type { ProjectIndex } from '../project-index.js';
import { ownerWith } from '../project-shape.js';
import { editorUser, json, empty, readBody, declaredOver, tooLarge, type EditorContext } from './reply.js';

/** The avatar routes' JSON: `application/json`, as the client has always read it. */
const answer = (c: EditorContext, status: number, payload: unknown) => json(c, status, payload, { 'Content-Type': 'application/json' });

const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MiB
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface AvatarRoutesDeps {
  DATA: string;
  fs: typeof fsType;
  USER_ID: string;
  state: any;
  persistState: () => void;
  log: (msg: string) => void;
  profileFor: (id: string) => any;
  authUserRow: (id: string | null) => any;
  getAuthDb: () => any;
  /** Projects by owner, without walking the list. */
  projectIndex: ProjectIndex;
  /** The team object of a team the editor has seen, by id. */
  teamWithId: (id: string) => any;
  /** Reports a project this route changed. */
  markProject: (project: any) => void;
}

export function createAvatarRoutes(deps: AvatarRoutesDeps): Hono<AppEnv> {
  const { DATA, fs, USER_ID, state, persistState, log, profileFor, authUserRow, getAuthDb, projectIndex, teamWithId, markProject } = deps;
  const app = new Hono<AppEnv>();

  /** The picture's file, or the refusal to answer for this id. */
  const fileFor = (c: any, id: string): string | Response => {
    if (!safeId(id)) return json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid avatar ID.' } });
    const file = resolveSafePath(path.join(DATA, 'avatars'), id);
    return file ?? json(c, 400, { error: { code: 'INVALID_ID', message: 'Invalid avatar path.' } });
  };

  // The picture itself is served by the app's own route (app.ts), which answers with the
  // person's initials where there is none; only the head of it is answered here.
  app.on(['HEAD'], '/v1/avatar/:id', (c) => {
    const file = fileFor(c, c.req.param('id'));
    if (typeof file !== 'string') return file;
    if (fs.existsSync(file)) return empty(c, 200, { 'Content-Type': 'image/png' });
    return empty(c, 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '0', 'Cache-Control': 'no-store' });
  });

  const mayChange = async (c: any, id: string): Promise<Response | { isTeam: boolean }> => {
    const uid = editorUser(c);
    if (!uid) return json(c, 401, { code: ['SIGNIN_NEEDED'], message: 'You need to sign in.' });
    const actor = authUserRow(uid);
    let isTeam = false;
    let isTeamAdmin = false;
    const db = getAuthDb();
    if (db) {
      isTeam = Boolean(db.prepare('SELECT id FROM teams WHERE id = ?').get(id));
      if (isTeam) {
        isTeamAdmin = Boolean(db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? AND is_admin = 1').get(id, uid));
      }
    }
    if (uid !== id && !actor?.is_admin && !isTeamAdmin) {
      return json(c, 403, { error: { code: 'FORBIDDEN', message: 'You cannot modify this avatar.' } });
    }
    return { isTeam };
  };

  // The avatar is embedded by reference in the owner's projects: keep those true, and report them.
  // An owner is a value shared by every project that carries it: it is replaced, never edited.
  const setOwnerAvatar = (id: string, avatar: string | null): void => {
    for (const project of projectIndex.ownedBy(id)) {
      if (project.owner?.id !== id) continue;
      ownerWith(project, { avatar });
      markProject(project);
    }
  };
  const updateTeamAvatar = (id: string, isTeam: boolean, url: string | null): void => {
    if (!isTeam) return;
    const connection = getAuthDb();
    if (!connection) throw new Error('Unable to update the team avatar.');
    connection.prepare('UPDATE teams SET avatar = ?, modified = ? WHERE id = ?').run(url, Date.now(), id);
    const team = teamWithId(id);
    if (team) team.avatar = url;
    for (const profile of Object.values(state.profiles ?? {}) as any[]) {
      for (const team of profile.teams ?? []) if (team.id === id) team.avatar = url;
    }
    setOwnerAvatar(id, url);
  };
  /** What the owner's own records say of the picture, after a change. */
  const mirror = (id: string, url: string | null): void => {
    if (id === USER_ID || id === state.user?.id) {
      state.user.avatar = url;
      if (state.project?.owner?.id === id) ownerWith(state.project, { avatar: url });
    }
    setOwnerAvatar(id, url);
    const profile = profileFor(id);
    if (profile) profile.avatar = url;
  };

  app.on(['POST', 'PUT'], '/v1/avatar/:id', async (c) => {
    const id = c.req.param('id');
    const file = fileFor(c, id);
    if (typeof file !== 'string') return file;
    const right = await mayChange(c, id);
    if (right instanceof Response) return right;
    const { isTeam } = right;
    if (declaredOver(c, MAX_AVATAR_BYTES)) return tooLarge(c, 'The avatar is too large.');
    const body = await readBody(c, MAX_AVATAR_BYTES);
    if (!body) return tooLarge(c, 'The avatar is too large.');
    try {
      if (isTeam && !body.subarray(0, 8).equals(PNG_MAGIC)) {
        return answer(c, 400, { error: { code: 'INVALID_AVATAR', message: 'The team avatar must be a PNG image.' } });
      }
      fs.mkdirSync(path.join(DATA, 'avatars'), { recursive: true });
      await StorageService.atomicWrite(file, body);
      // the address ends in a slash, as the client has always stored it
      const url = `/v1/avatar/${id}/${isTeam ? `?v=${Date.now()}` : ''}`;
      mirror(id, url);
      updateTeamAvatar(id, isTeam, url);
      persistState();
      log(`  avatar stored: ${id}`);
      return answer(c, 200, { url });
    } catch (error: any) {
      log(`  avatar upload failed: ${error.message}`);
      return answer(c, 500, { error: { code: 'AVATAR_UPLOAD_FAILED', message: 'Unable to save the avatar.' } });
    }
  });

  app.delete('/v1/avatar/:id', (c) => {
    const id = c.req.param('id');
    const file = fileFor(c, id);
    if (typeof file !== 'string') return file;
    return (async () => {
      const right = await mayChange(c, id);
      if (right instanceof Response) return right;
      try {
        fs.rmSync(file, { force: true });
        mirror(id, null);
        updateTeamAvatar(id, right.isTeam, null);
        persistState();
        return empty(c, 200);
      } catch (error: any) {
        log(`  avatar deletion failed: ${error.message}`);
        return answer(c, 500, { error: { code: 'AVATAR_DELETE_FAILED', message: 'Unable to delete the avatar.' } });
      }
    })();
  });

  return app;
}
