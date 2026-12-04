// Makes a world to load-test: users with signed-in sessions, teams, and projects.
//
// The sessions are named so that a load generator can sign in as any of them: user u's
// cookie is `typst-session=tok-<u>`. User u owns the projects p(i) with i = u (mod users),
// every fifth of them owned by a team instead.
//
// usage: seed.mjs --yes --users 10000 --teams 500 --projects 250000 [--same-project p0/f0] [--build <dir>]
//   --yes              this database is for testing (the script writes into it)
//   --same-project     every user is made a member of the team that owns this project, and the
//                      team's editor quota is lifted: for the "everyone in one document" run
//   --build            where the backend is built (default: packages/backend/dist)
// env AUTH_DB, AUTH_DATA_DIR: the scratch database and data directory. Required, and refused
//     when they point at the backend's own data directory: that one holds real data.
//     Runs under node (the container's runtime) or bun.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const backend = path.join(here, '../../packages/backend');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const USERS = +option('--users', 10000);
const TEAMS = +option('--teams', 500);
const PROJECTS = +option('--projects', 250000);
const SAME = option('--same-project', null);
const BUILD = path.resolve(option('--build', path.join(backend, 'dist')));

// ---- never the real database --------------------------------------------------------------------
const real = path.join(backend, 'data');
const within = (a, b) => a === b || a.startsWith(b + path.sep);
if (!process.env.AUTH_DB || !process.env.AUTH_DATA_DIR) {
  console.error('seed: set AUTH_DB and AUTH_DATA_DIR to a scratch database and directory (see run.sh, or the README for a server).');
  process.exit(1);
}
if (within(path.resolve(process.env.AUTH_DB), real) || within(path.resolve(process.env.AUTH_DATA_DIR), real)) {
  console.error(`seed: refusing: AUTH_DB / AUTH_DATA_DIR point into ${real}, which holds real data.`);
  process.exit(1);
}
if (!args.includes('--yes')) {
  console.error('seed: pass --yes to say this database is for testing: the script writes users, teams and projects into it.');
  process.exit(1);
}

const { db } = await import(path.join(BUILD, 'auth/db.js'));
const { createEditorStore } = await import(path.join(BUILD, 'editor/store.js'));
const admin = db.prepare('SELECT * FROM users WHERE is_admin = 1 ORDER BY created LIMIT 1').get()
  ?? db.prepare('SELECT * FROM users ORDER BY created LIMIT 1').get();
if (!admin) throw new Error('no account to clone: create the first account first (POST /api/setup, see run.sh)');
if (db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n > 1 && db.prepare('SELECT COUNT(*) AS n FROM users').get().n > USERS / 10) {
  console.error('seed: refusing: this database already holds many accounts; it is not a scratch database.');
  process.exit(1);
}

const now = Date.now();
db.exec('BEGIN');
try {
  const user = db.prepare('INSERT INTO users (id,name,avatar,password_hash,password_salt,mfa_enabled,status,created,modified) VALUES (?,?,?,?,?,0,?,?,?)');
  const email = db.prepare('INSERT INTO emails (id,user_id,address,verified,primary_,created) VALUES (?,?,?,?,1,?)');
  const session = db.prepare('INSERT INTO sessions (id,user_id,token_hash,created,last_seen,expires,user_agent,ip) VALUES (?,?,?,?,?,?,?,?)');
  for (let u = 0; u < USERS; u++) {
    const id = `u${u}`;
    user.run(id, `User ${u}`, null, admin.password_hash, admin.password_salt, 'active', now, now);
    email.run(`e${u}`, id, `user${u}@example.invalid`, 1, now);
    session.run(`s${u}`, id, createHash('sha256').update(`tok-${u}`).digest('hex'), now, now, now + 86_400_000, 'loadtest', '127.0.0.1');
  }
  const team = db.prepare('INSERT INTO teams (id,name,created,modified) VALUES (?,?,?,?)');
  const member = db.prepare('INSERT OR IGNORE INTO team_members (team_id,user_id,is_admin,created) VALUES (?,?,?,?)');
  const tproj = db.prepare('INSERT OR IGNORE INTO team_projects (team_id,project_id,created) VALUES (?,?,?)');
  for (let t = 0; t < TEAMS; t++) {
    team.run(`t${t}`, `Team ${t}`, now, now);
    for (let k = 0; k < 3; k++) member.run(`t${t}`, `u${(t * 7 + k * 101) % USERS}`, k === 0 ? 1 : 0, now);
  }
  if (SAME) {
    const [pid, fid] = SAME.split('/');
    const owner = db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(pid);
    const index = Number(String(pid).slice(1)) % TEAMS;
    const teamId = `t${index}`;
    const project = { id: pid, name: pid, created: now, modified: now, owner: { id: teamId, __typename: 'Team' }, access: { canReview: true, canWrite: true, canManage: true, __typename: 'Access' }, files: [{ id: fid, name: 'main.typ', size: 0 }], comments: [], __typename: 'Project' };
    createEditorStore(db, () => {}).importLegacy({ projects: [project], invitations: [], teamInvitations: [], profiles: {}, teams: [], user: null, project: null });
    db.prepare('UPDATE teams SET custom_max_editors = 100000 WHERE id = ?').run(teamId);
    for (let u = 0; u < USERS; u++) member.run(teamId, `u${u}`, 0, now);
  }
  // one file of text a project, as a document with content
  const seed = '= tiny\n';
  const projects = [];
  for (let i = 0; i < PROJECTS; i++) {
    const teamOwned = i % 5 === 0;
    const owner = teamOwned ? `t${i % TEAMS}` : `u${i % USERS}`;
    if (teamOwned) tproj.run(owner, `p${i}`, now);
    projects.push({
      id: `p${i}`, name: `Project ${i}`, created: now, modified: now,
      owner: teamOwned ? { id: owner, __typename: 'Team' } : { id: owner, name: `User ${i % USERS}`, avatar: null, __typename: 'User' },
      access: { canReview: true, canWrite: true, canManage: true, __typename: 'Access' }, thumbnail: null, packages: [], folder: null,
      externalMembers: [], previewed: `f${i}`, pinnedVersion: null, sharedPackages: [], pendingInvitations: [], settings: '{}',
      files: [{ id: `f${i}`, name: 'main.typ', isMultiplayable: true, size: seed.length, version: '1' }],
      comments: [], __typename: 'Project',
    });
  }
  createEditorStore(db, () => {}).importLegacy({ projects, teams: [], invitations: [], teamInvitations: [], profiles: {}, user: null, project: null });
  db.exec('COMMIT');
  console.log(`seeded ${USERS.toLocaleString()} users with sessions (cookie typst-session=tok-<u>), ${TEAMS.toLocaleString()} teams, ${PROJECTS.toLocaleString()} projects${SAME ? `; every user may edit ${SAME}` : ''}`);
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
} finally {
  db.close();
}
