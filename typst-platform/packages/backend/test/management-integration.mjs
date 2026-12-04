import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('setup, administration and editor share persistent state', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'typst-management-'));
  const auth = path.join(root, 'auth');
  const editor = path.join(root, 'editor');
  await mkdir(auth);
  await mkdir(editor);
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  let server;
  let output = '';
  async function start() {
    server = spawn(process.execPath, [path.join(backend, 'dist/server.js')], {
      env: {
        ...process.env,
        PORT: String(port),
        AUTH_DATA_DIR: auth,
        AUTH_DB: path.join(auth, 'auth.db'),
        TYPST_DATA_DIR: editor,
        EDITOR_SKIP_SEED: 'true',
        AUTH_EXPOSE_TOKENS: 'true',
        SMTP_HOST: '',
        SMTP_PASS: '',
        MAIL_TRANSPORT: 'log',
        DEV_LOG_ONLY: 'true',
        LOCAL_ORIGIN: base,
        PUBLIC_URL: base,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (data) => { output += data; });
    server.stderr.on('data', (data) => { output += data; });
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error(`Server exited: ${output}`);
      try {
        if ((await fetch(`${base}/health`)).ok) return;
      } catch {
        await delay(50);
      }
    }
    throw new Error(`Server did not start: ${output}`);
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await exited;
  }
  try {
    await start();
    const setup = await fetch(`${base}/setup`);
    const setupHtml = await setup.text();
    assert.equal(setup.status, 200);
    assert.match(setupHtml, /typst-editor-sidebar-rail/);
    assert.match(setupHtml, /\/api\/setup/);

    const reset = await fetch(`${base}/reset?token=test`);
    assert.equal(reset.status, 200);
    assert.match(await reset.text(), /Choose a new password/);

    const invalidConfirmation = await fetch(`${base}/api/emails/verify?token=invalid`);
    assert.equal(invalidConfirmation.status, 400);
    const confirmationHtml = await invalidConfirmation.text();
    assert.match(confirmationHtml, /typst-editor-sidebar-rail/);
    assert.match(confirmationHtml, /Confirmation link expired/);

    const missing = await fetch(`${base}/missing-page`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /typst-editor-sidebar-rail/);

    const created = await fetch(`${base}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test Admin', email: 'admin@example.invalid', password: 'a-test-password' }),
    });
    assert.equal(created.status, 201);
    const cookies = created.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
    const request = (url, options = {}) => fetch(base + url, {
      ...options,
      headers: { Cookie: cookies, ...options.headers },
    });
    const jsonRequest = (url, method, body) => request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const addedEmail = await jsonRequest('/api/me/emails', 'POST', { address: 'second@example.invalid' });
    assert.equal(addedEmail.status, 201);
    const { verification_token: verificationToken } = await addedEmail.json();
    assert.ok(verificationToken);
    const confirmation = await request(`/api/emails/verify?token=${encodeURIComponent(verificationToken)}`);
    assert.equal(confirmation.status, 200);
    const confirmedHtml = await confirmation.text();
    assert.match(confirmedHtml, /typst-editor-sidebar-rail/);
    assert.match(confirmedHtml, /second@example\.invalid/);
    const admin = await request('/admin');
    assert.equal(admin.status, 200);
    const adminHtml = await admin.text();
    assert.match(adminHtml, /id="app-root"/);
    assert.equal((await fetch(`${base}/api/admin/users`)).status, 401);

    const projectResponse = await jsonRequest('/v1/graphql', 'POST', {
      operationName: 'CreateProjectMutation',
      query: 'mutation CreateProjectMutation { createProject { id name } }',
      variables: { name: 'Before', pinnedVersion: '0.15.1' },
    });
    const project = (await projectResponse.json()).data.createProject;
    assert.ok(project.id);
    const thumbPath = `/v1/projects/${project.id}/thumb/test-thumb`;
    const thumb = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64');
    assert.equal((await request(thumbPath, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: thumb })).status, 200);
    assert.equal((await jsonRequest(`/api/admin/projects/${project.id}`, 'PATCH', { name: 'After' })).status, 200);
    const dashboard = await jsonRequest('/v1/graphql', 'POST', {
      operationName: 'DashboardContent',
      query: 'query DashboardContent { user { projects { id name } } }',
    });
    const dashboardProject = (await dashboard.json()).data.user.projects.find((item) => item.id === project.id);
    assert.equal(dashboardProject.name, 'After');
    assert.equal(dashboardProject.thumbnail.url, thumbPath);
    assert.deepEqual(Buffer.from(await (await request(thumbPath)).arrayBuffer()), thumb);

    const teamResponse = await jsonRequest('/api/admin/teams', 'POST', { name: 'Before team' });
    assert.equal(teamResponse.status, 201);
    const team = await teamResponse.json();
    assert.equal((await jsonRequest(`/api/admin/teams/${team.id}`, 'PATCH', { name: 'After team' })).status, 200);
    assert.equal((await jsonRequest(`/api/admin/teams/${team.id}/projects`, 'POST', { projectId: 'missing' })).status, 404);
    assert.equal((await jsonRequest(`/api/admin/teams/${team.id}/projects`, 'POST', { projectId: project.id })).status, 200);
    assert.equal((await jsonRequest(`/api/admin/teams/${team.id}/quota`, 'PATCH', { custom_storage_mb: 2048 })).status, 200);
    const updatedTeam = (await request('/api/admin/teams').then((r) => r.json())).teams.find((item) => item.id === team.id);
    assert.equal(updatedTeam.name, 'After team');
    assert.equal(updatedTeam.custom_storage_mb, 2048);
    assert.equal(updatedTeam.projectCount, 1);
    assert.equal(updatedTeam.projects[0].id, project.id);

    async function createAccount(name, email) {
      const createdUser = await jsonRequest('/api/admin/users', 'POST', { name, email, password: 'a-test-password' });
      assert.equal(createdUser.status, 201);
      const user = (await createdUser.json()).user;
      const login = await fetch(`${base}/api/signin`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'a-test-password' }),
      });
      assert.equal(login.status, 200);
      return { user, cookies: login.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ') };
    }
    const owner = await createAccount('Team owner', 'owner@example.invalid');
    const member = await createAccount('Team member', 'member@example.invalid');
    const outsider = await createAccount('Outsider', 'outsider@example.invalid');
    async function gql(account, operationName, variables = {}, mutation = true) {
      const response = await fetch(`${base}/v1/graphql`, {
        method: 'POST',
        headers: { Cookie: account.cookies, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationName, variables, query: `${mutation ? 'mutation' : 'query'} ${operationName} { __typename }` }),
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    for (const operation of ['createProject', 'CreateProjectMutation']) {
      assert.ok((await gql({ cookies }, operation, {
        name: 'Duplicate paths',
        files: [{ name: 'main.typ', text: 'one' }, { name: 'main.typ', text: 'two' }],
      })).errors?.length);
    }
    const filesBefore = (await gql({ cookies }, 'ProjectFiles', { id: project.id }, false)).data.project.files;
    const originalMain = filesBefore.find((file) => file.name === 'main.typ');
    assert.ok(originalMain);
    const createFile = (name, body = '') => request(`/v1/files/${project.id}?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body,
    });
    const duplicateResponse = await createFile('main.typ', 'duplicate content');
    assert.equal(duplicateResponse.status, 409);
    assert.match((await duplicateResponse.json()).error.message, /already exists/);
    assert.equal((await createFile('folder//main.typ')).status, 400);
    const createdResponse = await createFile('folder/main.typ');
    assert.equal(createdResponse.status, 200);
    const createdFile = await createdResponse.json();
    assert.equal(createdFile._seed, '');
    assert.notEqual(createdFile.id, originalMain.id);
    const race = await Promise.all([createFile('race.bin', 'one'), createFile('race.bin', 'two')]);
    assert.deepEqual(race.map((response) => response.status).sort(), [200, 409]);
    assert.ok((await gql({ cookies }, 'UpdatesFileMutation', {
      updates: [{ id: createdFile.id, fileName: 'main.typ' }],
    })).errors?.length);
    assert.ok((await gql({ cookies }, 'UpdatesFileMutation', {
      updates: [{ id: createdFile.id, fileName: 'new.typ' }, { id: originalMain.id, fileName: 'new.typ' }],
    })).errors?.length);
    assert.ok((await gql({ cookies }, 'CreateMagicFileMutation', {
      projectId: project.id, name: 'main.typ', magic: { remote: {} },
    })).errors?.length);
    const afterConflicts = (await gql({ cookies }, 'ProjectFiles', { id: project.id }, false)).data.project.files;
    assert.ok(afterConflicts.some((file) => file.id === originalMain.id && file.name === 'main.typ'));
    assert.ok(afterConflicts.some((file) => file.id === createdFile.id && file.name === 'folder/main.typ'));
    assert.equal(afterConflicts.filter((file) => file.name === 'race.bin').length, 1);
    assert.ok((await gql({ cookies }, 'UpdatesFileMutation', {
      updates: [{ id: createdFile.id, fileName: 'folder/renamed.typ' }],
    })).data.updateFiles);
    const otherProject = (await gql(owner, 'CreateProjectMutation', { name: 'Other project' })).data.createProject;
    const otherFile = (await gql(owner, 'ProjectFiles', { id: otherProject.id }, false)).data.project.files[0];
    assert.ok((await gql(outsider, 'DeleteFilesMutation', { ids: [createdFile.id] })).errors?.length);
    assert.ok((await gql({ cookies }, 'DeleteFilesMutation', { ids: [createdFile.id, otherFile.id] })).errors?.length);
    assert.ok((await gql({ cookies }, 'DeleteFilesMutation', { ids: ['missing-file'] })).errors?.length);
    assert.deepEqual((await gql({ cookies }, 'DeleteFilesMutation', { ids: [createdFile.id] })).data.deleteFiles, [createdFile.id]);
    const filesAfter = (await gql({ cookies }, 'ProjectFiles', { id: project.id }, false)).data.project.files;
    assert.ok(filesAfter.some((file) => file.id === originalMain.id));
    assert.ok(!filesAfter.some((file) => file.id === createdFile.id));

    const personalFolder = (await gql({ cookies }, 'createFolder', { name: 'Personal folder' })).data.createFolder;
    await gql({ cookies }, 'EditProject', { projectId: project.id, folder: personalFolder.id });
    const adminDashboard = (await gql({ cookies }, 'DashboardContent', {}, false)).data.user;
    assert.equal(adminDashboard.projects.find((item) => item.id === project.id).folder.id, personalFolder.id);
    assert.equal(adminDashboard.teams.find((item) => item.id === team.id).projects.find((item) => item.id === project.id).folder, null);
    const ownedTeam = (await gql(owner, 'CreateTeamMutation', { name: 'Collaboration' })).data.createTeam;
    assert.ok(ownedTeam.id);
    const noAccess = await gql(outsider, 'TeamMemberQuery', { id: ownedTeam.id }, false);
    assert.equal(noAccess.data.team, null);
    for (const [operation, variables] of [
      ['TeamEditMutation', { id: ownedTeam.id, name: 'Unauthorized' }],
      ['TeamDeleteMutation', { id: ownedTeam.id }],
      ['TeamMemberInviteMutation', { teamId: ownedTeam.id, email: 'outsider@example.invalid', asAdmin: true }],
      ['TeamInvitationAcceptMutation', { teamId: ownedTeam.id }],
      ['CreateProjectMutation', { name: 'Unauthorized', owner: ownedTeam.id }],
    ]) assert.ok((await gql(outsider, operation, variables)).errors?.length, operation);

    const invite = (await gql(owner, 'TeamMemberInviteMutation', {
      teamId: ownedTeam.id, email: 'member@example.invalid', asAdmin: false,
    })).data.inviteTeamMember;
    assert.ok(invite.id);
    assert.equal(invite.deliveryStatus, 'logged');
    assert.equal((await gql(owner, 'TeamResendInvitationMutation', { teamId: ownedTeam.id, email: 'member@example.invalid' })).data.resendTeamInvitation.deliveryStatus, 'logged');
    assert.ok((await gql(outsider, 'TeamRevokeInvitationMutation', { teamId: ownedTeam.id, email: 'member@example.invalid' })).errors?.length);
    const forgedId = Buffer.from(`outsider@example.invalid;${ownedTeam.id};2026-01-01T00:00:00.000Z`).toString('base64');
    assert.equal((await fetch(`${base}/invitation/${encodeURIComponent(forgedId)}`)).status, 404);
    const memberDashboard = await gql(member, 'DashboardContent', {}, false);
    assert.ok(memberDashboard.data.user.teamInvitations.some((item) => item.id === invite.id));
    const invitationPath = `/invitation/${encodeURIComponent(invite.id)}`;
    assert.equal((await fetch(base + invitationPath + '/accept', {
      method: 'POST', headers: { Cookie: outsider.cookies }, redirect: 'manual',
    })).status, 303);
    const accepted = await fetch(base + invitationPath + '/accept', {
      method: 'POST', headers: { Cookie: member.cookies }, redirect: 'manual',
    });
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get('location'), `/team/${ownedTeam.id}`);
    const members = (await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.members;
    assert.ok(members.some((item) => item.user.id === member.user.id && !item.isAdmin));
    const avatarBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64');
    const teamAvatar = (account, method = 'PUT', body = avatarBytes) => fetch(`${base}/v1/avatar/${ownedTeam.id}/`, {
      method, headers: { Cookie: account.cookies, 'Content-Type': 'image/png' }, body: method === 'DELETE' ? undefined : body,
    });
    assert.equal((await teamAvatar(member)).status, 403);
    assert.equal((await teamAvatar(outsider)).status, 403);
    assert.equal((await teamAvatar(owner, 'PUT', Buffer.from('not an image'))).status, 400);
    const uploaded = await teamAvatar(owner);
    assert.equal(uploaded.status, 200);
    const avatarUrl = (await uploaded.json()).url;
    assert.match(avatarUrl, new RegExp(`^/v1/avatar/${ownedTeam.id}/\\?v=`));
    assert.deepEqual(Buffer.from(await (await fetch(base + avatarUrl)).arrayBuffer()), avatarBytes);
    assert.equal((await gql(member, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.avatar, avatarUrl);
    assert.equal((await gql(member, 'DashboardContent', {}, false)).data.user.teams.find((item) => item.id === ownedTeam.id).avatar, avatarUrl);
    assert.equal((await jsonRequest(`/api/admin/users/${member.user.id}`, 'PATCH', { avatar: '/v1/avatar/member/' })).status, 200);
    assert.equal((await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.members.find((item) => item.user.id === member.user.id).user.avatar, '/v1/avatar/member/');
    assert.ok((await gql(member, 'TeamEditMutation', { id: ownedTeam.id, name: 'Unauthorized' })).errors?.length);
    assert.equal((await gql(owner, 'TeamMemberEditMutation', { teamId: ownedTeam.id, userId: member.user.id, isAdmin: true })).data.updateTeamMember.isAdmin, true);
    assert.equal((await gql(member, 'TeamEditMutation', { id: ownedTeam.id, name: 'Renamed' })).data.updateTeam.name, 'Renamed');
    assert.equal((await jsonRequest(`/api/admin/teams/${ownedTeam.id}/quota`, 'PATCH', { custom_max_projects: 1 })).status, 200);
    const teamProject = (await gql(member, 'CreateProjectMutation', {
      name: 'Team project', owner: ownedTeam.id, pinnedVersion: '0.15.1',
    })).data.createProject;
    assert.ok(teamProject.id);
    assert.ok((await gql(member, 'CreateProjectMutation', { name: 'Over quota', owner: ownedTeam.id })).errors?.length);
    assert.ok((await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.projects.some((item) => item.id === teamProject.id));
    const sharedFolder = (await gql(owner, 'createFolder', { name: 'Shared', owner: ownedTeam.id })).data.createFolder;
    const nestedFolder = (await gql(member, 'createFolder', { name: 'Nested', owner: ownedTeam.id, parent: sharedFolder.id })).data.createFolder;
    assert.equal(nestedFolder.parent.id, sharedFolder.id);
    const memberWorkspace = (await gql(member, 'DashboardContent', {}, false)).data.user.teams.find((item) => item.id === ownedTeam.id);
    assert.ok(memberWorkspace.folders.some((folder) => folder.id === sharedFolder.id));
    assert.ok(!((await gql(member, 'DashboardContent', {}, false)).data.user.folders.some((folder) => folder.id === sharedFolder.id)));
    assert.ok((await gql(outsider, 'createFolder', { name: 'Forbidden', owner: ownedTeam.id })).errors?.length);
    assert.ok((await gql(outsider, 'deleteFolder', { id: sharedFolder.id })).errors?.length);
    assert.ok((await gql(outsider, 'updateFolder', { id: sharedFolder.id, name: 'Forbidden', owner: ownedTeam.id })).errors?.length);
    assert.ok((await gql({ cookies }, 'EditProject', { projectId: project.id, folder: sharedFolder.id })).errors?.length);
    assert.ok((await gql(member, 'CreateProjectMutation', { name: 'Invalid folder', owner: ownedTeam.id, folder: personalFolder.id })).errors?.length);
    assert.ok((await gql(owner, 'updateFolder', { id: sharedFolder.id, parent: nestedFolder.id, owner: ownedTeam.id })).errors?.length);
    assert.ok((await gql(member, 'EditProject', { projectId: teamProject.id, folder: sharedFolder.id })).data.updateProject);
    assert.equal((await gql(owner, 'DashboardContent', {}, false)).data.user.teams.find((item) => item.id === ownedTeam.id).projects.find((item) => item.id === teamProject.id).folder.id, sharedFolder.id);
    assert.ok((await gql(owner, 'EditProject', { projectId: teamProject.id, folder: 'not-a-team-folder' })).errors?.length);
    const convert = (account, params) => fetch(`${base}/v1/projects?convert=true&fileName=test.md&${params}`, {
      method: 'POST', headers: { Cookie: account.cookies, 'Content-Type': 'application/octet-stream' }, body: '# Test',
    });
    assert.equal((await convert(outsider, `teamId=${ownedTeam.id}`)).status, 403);
    assert.equal((await convert(member, `teamId=${ownedTeam.id}`)).status, 403);
    assert.equal((await jsonRequest(`/api/admin/teams/${ownedTeam.id}/quota`, 'PATCH', { custom_max_projects: 2 })).status, 200);
    const convertedResponse = await convert(member, `teamId=${ownedTeam.id}&folder=${sharedFolder.id}`);
    assert.equal(convertedResponse.status, 201);
    const converted = await convertedResponse.json();
    assert.equal(converted.owner.id, ownedTeam.id);
    assert.equal(converted.folder.id, sharedFolder.id);
    const usage = (await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.storageUsage;
    assert.ok(usage.available > 0);
    assert.ok(usage.used > 0);
    assert.equal((await convert(member, `teamId=${ownedTeam.id}&folder=invalid`)).status, 403);
    assert.equal((await gql(owner, 'TeamMemberDeleteMutation', { teamId: ownedTeam.id, userId: member.user.id })).data.deleteTeamMember, true);
    assert.equal((await gql(member, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team, null);
    const revokeInvite = (await gql(owner, 'TeamMemberInviteMutation', {
      teamId: ownedTeam.id, email: 'outsider@example.invalid', asAdmin: false,
    })).data.inviteTeamMember;
    assert.equal((await gql(owner, 'TeamRevokeInvitationMutation', { teamId: ownedTeam.id, email: 'outsider@example.invalid' })).data.revokeTeamInvitation, true);
    assert.equal((await fetch(`${base}/invitation/${encodeURIComponent(revokeInvite.id)}`)).status, 404);
    assert.ok((await gql(outsider, 'TeamInvitationAcceptMutation', { teamId: ownedTeam.id })).errors?.length);
    const declineInvite = (await gql(owner, 'TeamMemberInviteMutation', {
      teamId: ownedTeam.id, email: 'outsider@example.invalid', asAdmin: false,
    })).data.inviteTeamMember;
    const declinePath = `/invitation/${encodeURIComponent(declineInvite.id)}`;
    assert.equal((await fetch(base + declinePath + '/decline', { method: 'POST', redirect: 'manual' })).status, 403);
    assert.equal((await fetch(base + declinePath + '/decline', { method: 'POST', headers: { Cookie: outsider.cookies }, redirect: 'manual' })).status, 303);
    assert.equal((await fetch(base + declinePath)).status, 410);
    const secondInvite = (await gql(owner, 'TeamMemberInviteMutation', {
      teamId: ownedTeam.id, email: 'outsider@example.invalid', asAdmin: true,
    })).data.inviteTeamMember;
    assert.ok(secondInvite.id);
    assert.equal((await gql(outsider, 'TeamInvitationAcceptMutation', { teamId: ownedTeam.id })).data.acceptTeamInvitation.id, ownedTeam.id);
    assert.ok((await gql(outsider, 'TeamInvitationAcceptMutation', { teamId: ownedTeam.id })).errors?.length);
    assert.ok((await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.members.some((item) => item.user.id === outsider.user.id && item.isAdmin));

    await stop();
    await start();
    const projectsAfterRestart = await request('/api/admin/projects').then((r) => r.json());
    assert.equal(projectsAfterRestart.projects.find((item) => item.id === project.id).name, 'After');
    const persistedTeam = (await gql(owner, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team;
    assert.equal(persistedTeam.name, 'Renamed');
    assert.equal(persistedTeam.avatar, avatarUrl);
    assert.ok(persistedTeam.projects.some((item) => item.id === teamProject.id));
    const persistedWorkspace = (await gql(owner, 'DashboardContent', {}, false)).data.user.teams.find((item) => item.id === ownedTeam.id);
    assert.ok(persistedWorkspace.folders.some((folder) => folder.id === sharedFolder.id));
    assert.equal(persistedWorkspace.folders.find((folder) => folder.id === nestedFolder.id).parent.id, sharedFolder.id);
    assert.equal((await gql(owner, 'deleteFolder', { id: sharedFolder.id, owner: ownedTeam.id })).data.deleteFolder, true);
    const afterDelete = (await gql(outsider, 'DashboardContent', {}, false)).data.user.teams.find((item) => item.id === ownedTeam.id);
    assert.equal(afterDelete.folders.find((folder) => folder.id === nestedFolder.id).parent, null);
    assert.equal(afterDelete.projects.find((item) => item.id === teamProject.id).folder, null);
    assert.equal((await teamAvatar(owner, 'DELETE')).status, 200);
    assert.equal((await gql(outsider, 'TeamMemberQuery', { id: ownedTeam.id }, false)).data.team.avatar, null);
    assert.equal((await fetch(base + avatarUrl)).status, 404);
    const newAvatar = await teamAvatar(owner);
    assert.equal(newAvatar.status, 200);
    const newAvatarUrl = (await newAvatar.json()).url;
    assert.equal((await gql(owner, 'TeamDeleteMutation', { id: ownedTeam.id })).data.deleteTeam, true);
    assert.equal((await fetch(base + newAvatarUrl)).status, 404);
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
