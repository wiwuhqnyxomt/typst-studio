import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db.js';
import { findById, deleteUser, emailAddressOf } from '../users.js';
import { escHtml, renderPageShell, renderCardPage } from '../../common/html.js';
import { railForPage } from '../../rail-template.js';
import {
  eraseProjects,
  getEditorState,
  markProject,
  markProjectGone,
  persistEditorState,
  projectIndex,
} from '../../editor/engine.js';
import { memberKeysFor } from '../../editor/project-shape.js';

export const now = () => Date.now();

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const DATA_DIR = process.env.TYPST_DATA_DIR || path.join(ROOT_DIR, 'data');


export function renderEmailVerificationPage({ verified, address = '' }: { verified: boolean; address?: string }) {
  const heading = verified ? 'Email confirmed' : 'Confirmation link expired';
  const message = verified
    ? `Your email address <strong>${escHtml(address)}</strong> has been successfully confirmed.`
    : 'This confirmation link is invalid or has expired. Request a new confirmation email and try again.';
  const buttonText = verified ? 'Open Typst Editor' : 'Back to sign in';
  const buttonUrl = verified ? '/?USER_EMAIL_CONFIRMED=1' : '/signin';
  const mark = verified ? '✓' : '!';
  const markStyle = verified
    ? 'background:var(--action-upsale-shaded,#e7efdd);color:var(--text-success,#2c6647)'
    : 'background:var(--action-secondary-shaded,#edebe1);color:var(--text-secondary,#6f6a5e)';

  return renderPageShell({
    title: heading,
    bodyClass: 'signin',
    headExtra: `<style>
    .verification-mark { width:44px; height:44px; display:inline-flex; align-items:center; justify-content:center; border-radius:50%; font-size:22px; font-weight:700; ${markStyle}; }
    .verification-card { display:flex; flex-direction:column; gap:16px; width:100%; max-width:440px; }
    .verification-actions { display:flex; align-items:center; gap:12px; margin-top:8px; }
    .verification-actions .button { display:inline-flex; align-items:center; justify-content:center; height:40px; padding:0 20px; font-size:13px; font-weight:500; border-radius:4px; text-decoration:none; }
  </style>`,
    body: `  <div id="app">
    ${railForPage('signin')}
    <div id="sheet">
      <div id="top-bar">
        <a href="${buttonUrl}" class="back">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>${verified ? 'Back to Typst' : 'Back to sign in'}</span>
        </a>
      </div>
      <div id="target">
        <div class="verification-card">
          <div class="verification-mark" aria-hidden="true">${mark}</div>
          <h1 id="verification-title" style="font-size:26px;font-weight:600;margin:0;color:var(--text-primary,#26231c);">${heading}</h1>
          <p style="margin:0;font-size:14px;color:var(--text-secondary,#6f6a5e);line-height:1.5;">${message}</p>
          <div class="verification-actions">
            <a class="button primary" href="${buttonUrl}">${buttonText}</a>
          </div>
        </div>
      </div>
    </div>
  </div>`,
  });
}

export function consentPage(provider: string, state: string, label: string, error?: string | null) {
  return renderCardPage({
    title: `Connect ${label}`,
    headExtra: `<style>.svc{color:var(--action-primary,#2f6b4f);font-weight:700}</style>`,
    body: `<h1>Connect your <span class="svc">${escHtml(label)}</span> account</h1>
<p>This Typst instance will be able to read your ${escHtml(label)} data so your projects can sync.</p>
<form method="post" action="/api/oauth/${escHtml(provider)}/consent">
  <input type="hidden" name="state" value="${escHtml(state)}">
  <button class="typst-card-btn" type="submit">Allow access</button>
</form>
${error ? `<p class="typst-card-err">${escHtml(error)}</p>` : ''}`,
  });
}

export function getAdminInvitations() {
  try {
    const pj = getEditorState();

    // Query team memberships from auth.db
    const teamMemberRows = db.prepare(`
      SELECT tm.team_id, LOWER(e.address) AS email
      FROM team_members tm
      JOIN emails e ON e.user_id = tm.user_id
    `).all() as any[];
    const teamMemberSet = new Set(teamMemberRows.map((r) => `${r.team_id}::${r.email}`));

    // Query team names from auth.db
    const dbTeams = db.prepare('SELECT id, name FROM teams').all() as any[];
    const teamNameMap = new Map(dbTeams.map((t) => [t.id, t.name]));

    const allProjects = [...(pj.projects || []), ...(pj.project ? [pj.project] : [])];
    const isProjectMember = (projectId: string, email: string) => {
      const pr = allProjects.find((p) => p.id === projectId);
      if (!pr) return false;
      const eNorm = (email || '').toLowerCase();
      const ownerEmail = emailAddressOf(pr.owner).toLowerCase();
      if (ownerEmail && ownerEmail === eNorm) return true;
      return (pr.externalMembers || []).some((m: any) => {
        const mEmail = emailAddressOf(m.user).toLowerCase();
        return mEmail === eNorm;
      });
    };

    const map = new Map<string, any>();

    // 1. Process pj.invitations (project invitations)
    for (const inv of (pj.invitations || [])) {
      const pr = allProjects.find((p) => p.id === inv.projectId);
      const emailNorm = (inv.email || '').toLowerCase();
      let status = inv.status || 'pending';
      if (status === 'pending' && isProjectMember(inv.projectId, emailNorm)) {
        status = 'accepted';
        inv.status = 'accepted';
      }
      const ownerRow = pr?.owner?.id ? db.prepare('SELECT u.id, u.name, u.avatar, (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email FROM users u WHERE u.id = ?').get(pr.owner.id) as any : null;
      const targetOwner = ownerRow ? {
        id: ownerRow.id,
        name: ownerRow.name,
        email: ownerRow.email,
        avatar: ownerRow.avatar,
      } : (pr?.owner ? {
        id: pr.owner.id,
        name: pr.owner.name,
        email: pr.owner.email ?? null,
        avatar: pr.owner.avatar ?? null,
      } : null);

      const key = `project::${inv.projectId}::${emailNorm}`;
      map.set(key, {
        id: inv.id,
        type: 'project',
        targetId: inv.projectId,
        targetName: pr?.name || 'Project ' + inv.projectId,
        targetOwner,
        email: inv.email,
        role: inv.canWrite ? 'canWrite' : (inv.canReview ? 'canReview' : 'readOnly'),
        invited: inv.invited || inv.created || now(),
        status,
      });
    }

    // 2. Process pr.pendingInvitations
    for (const pr of allProjects) {
      for (const pi of (pr.pendingInvitations || [])) {
        const emailNorm = (pi.email || '').toLowerCase();
        const key = `project::${pr.id}::${emailNorm}`;
        const existing = map.get(key);
        let status = 'pending';
        if (isProjectMember(pr.id, emailNorm)) {
          status = 'accepted';
        }
        if (!existing) {
          const ownerRow = pr?.owner?.id ? db.prepare('SELECT u.id, u.name, u.avatar, (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email FROM users u WHERE u.id = ?').get(pr.owner.id) as any : null;
          const targetOwner = ownerRow ? {
            id: ownerRow.id,
            name: ownerRow.name,
            email: ownerRow.email,
            avatar: ownerRow.avatar,
          } : (pr?.owner ? {
            id: pr.owner.id,
            name: pr.owner.name,
            email: pr.owner.email ?? null,
            avatar: pr.owner.avatar ?? null,
          } : null);

          map.set(key, {
            id: pi.id || Buffer.from(`${emailNorm};${pr.id};${new Date().toISOString()}`).toString('base64'),
            type: 'project',
            targetId: pr.id,
            targetName: pr.name,
            targetOwner,
            email: pi.email,
            role: pi.canWrite ? 'canWrite' : (pi.canReview ? 'canReview' : 'readOnly'),
            invited: pi.invited || now(),
            status,
          });
        }
      }
    }

    // 3. Process pj.teamInvitations
    for (const tinv of (pj.teamInvitations || [])) {
      const emailNorm = (tinv.email || '').toLowerCase();
      let status = tinv.status || 'pending';
      if (status === 'pending' && teamMemberSet.has(`${tinv.teamId}::${emailNorm}`)) {
        status = 'accepted';
        tinv.status = 'accepted';
      }
      const tName = teamNameMap.get(tinv.teamId) || tinv.teamName || 'Team ' + tinv.teamId;
      const teamAdminRow = db.prepare(`
        SELECT u.id, u.name, u.avatar,
          (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email
        FROM team_members tm
        JOIN users u ON u.id = tm.user_id
        WHERE tm.team_id = ? AND tm.is_admin = 1
        ORDER BY tm.created ASC LIMIT 1
      `).get(tinv.teamId) as any;
      const targetOwner = teamAdminRow ? {
        id: teamAdminRow.id,
        name: teamAdminRow.name,
        email: teamAdminRow.email,
        avatar: teamAdminRow.avatar,
      } : null;

      const key = `team::${tinv.teamId}::${emailNorm}`;
      map.set(key, {
        id: tinv.id,
        type: 'team',
        targetId: tinv.teamId,
        targetName: tName,
        targetOwner,
        email: tinv.email,
        role: tinv.asAdmin ? 'admin' : 'member',
        invited: tinv.invited || now(),
        status,
      });
    }

    // 4. Process any teamInvitations on team objects
    const allTeams = [...(pj.teams || []), ...(pj.user?.teams || [])];
    for (const t of allTeams) {
      for (const ti of (t.teamInvitations || [])) {
        const emailNorm = (ti.email || '').toLowerCase();
        const key = `team::${t.id}::${emailNorm}`;
        const existing = map.get(key);
        let status = 'pending';
        if (teamMemberSet.has(`${t.id}::${emailNorm}`)) {
          status = 'accepted';
        }
        if (!existing) {
          const teamAdminRow = db.prepare(`
            SELECT u.id, u.name, u.avatar,
              (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email
            FROM team_members tm
            JOIN users u ON u.id = tm.user_id
            WHERE tm.team_id = ? AND tm.is_admin = 1
            ORDER BY tm.created ASC LIMIT 1
          `).get(t.id) as any;
          const targetOwner = teamAdminRow ? {
            id: teamAdminRow.id,
            name: teamAdminRow.name,
            email: teamAdminRow.email,
            avatar: teamAdminRow.avatar,
          } : null;

          map.set(key, {
            id: ti.id || Buffer.from(`${emailNorm};${t.id};${new Date().toISOString()}`).toString('base64'),
            type: 'team',
            targetId: t.id,
            targetName: teamNameMap.get(t.id) || t.name || 'Team ' + t.id,
            targetOwner,
            email: ti.email,
            role: ti.asAdmin ? 'admin' : 'member',
            invited: ti.invited || now(),
            status,
          });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => (b.invited || 0) - (a.invited || 0));
  } catch (error) {
    console.error('Failed to load administrator invitations:', error);
    throw error;
  }
}

export function purgeAllUserData(userId: string, ip: string | null) {
  const target = findById(userId);
  if (!target) return;

  const emailRows = db.prepare('SELECT address FROM emails WHERE user_id = ?').all(userId) as any[];
  const userEmails = emailRows.map((e) => (e.address || '').toLowerCase());

  const dataDir = DATA_DIR;
    try {
      const pj = getEditorState();
      // The account's projects go, with their files; the sharing records to the account go from
      // everybody else's. The index knows both sets, so only those projects are touched, and
      // each change is marked.
      const owned = projectIndex.ownedBy(userId);
      const gone = new Set<string>(owned.map((p: any) => p.id));
      eraseProjects(owned);

      pj.projects = pj.projects.filter((p: any) => !gone.has(p.id));
      if (pj.project && gone.has(pj.project.id)) {
        pj.project = pj.projects[0] ?? null;
      }
      for (const id of gone) {
        markProjectGone(id);
        try { db.prepare('DELETE FROM project_packages WHERE project_id = ?').run(id); } catch { }
      }
      for (const p of projectIndex.sharedWith(memberKeysFor(userId, userEmails))) {
        if (gone.has(p.id)) continue;
        if (p.externalMembers) {
          p.externalMembers = p.externalMembers.filter((m: any) => m.user?.id !== userId && m.user !== userId);
        }
        if (p.pendingInvitations) {
          p.pendingInvitations = p.pendingInvitations.filter((inv: any) => !userEmails.includes((inv.email || '').toLowerCase()));
        }
        markProject(p);
      }
      const deletedProjectIds = [...gone];

      if (pj.invitations) {
        pj.invitations = pj.invitations.filter((inv: any) => {
          if (inv.inviter?.id === userId || inv.inviter === userId) return false;
          if (userEmails.includes((inv.email || '').toLowerCase())) return false;
          if (deletedProjectIds.includes(inv.project?.id || inv.targetId)) return false;
          return true;
        });
      }
      if (pj.teamInvitations) {
        pj.teamInvitations = pj.teamInvitations.filter((inv: any) => {
          if (inv.inviter?.id === userId || inv.inviter === userId) return false;
          if (userEmails.includes((inv.email || '').toLowerCase())) return false;
          return true;
        });
      }

      if (pj.user?.teams) {
        for (const t of pj.user.teams) {
          if (t.members) {
            t.members = t.members.filter((m: any) => m.user?.id !== userId && m.user !== userId);
          }
          if (t.teamInvitations) {
            t.teamInvitations = t.teamInvitations.filter((inv: any) => !userEmails.includes((inv.email || '').toLowerCase()));
          }
        }
      }

      if (pj.user && (pj.user.id === userId || userEmails.includes((pj.user.email?.address || '').toLowerCase()))) {
        pj.user = null;
      }

      persistEditorState();
    } catch (err) {
      console.error('Error in purgeAllUserData editor state cleanup:', err);
    }

  // Delete user packages on disk
  try {
    const pkgs = db.prepare('SELECT name, version FROM packages WHERE owner_id = ?').all(userId) as any[];
    for (const pkg of pkgs) {
      try { fs.rmSync(path.join(dataDir, 'packages', 'local', `${pkg.name}-${pkg.version}.tar.gz`), { force: true }); } catch { }
      try { fs.rmSync(path.join(dataDir, 'packages', 'thumbs', `${pkg.name}-${pkg.version}.webp`), { force: true }); } catch { }
    }
  } catch { }

  // Delete avatar on disk
  try {
    fs.rmSync(path.join(dataDir, 'avatars', userId), { force: true });
  } catch { }

  deleteUser(userId, ip);
}

export function syncEmailChangeToEditorState(emailAction: string, details: any) {
  try {
    const pj = getEditorState();
    if (!pj.user) return;
    // `state.user` is one user's profile. An email that belongs to somebody else
    // (the admin console edits any account) is not its business.
    const owner = (db.prepare('SELECT user_id FROM emails WHERE id = ?').get(details.id) as any)?.user_id;
    if (owner && pj.user.id !== owner) return;
    pj.user.emails = pj.user.emails || [];
    if (emailAction === 'add') {
      if (!pj.user.emails.some((e: any) => e.address.toLowerCase() === details.address.toLowerCase())) {
        pj.user.emails.push({
          id: details.id,
          address: details.address,
          confirmed: Boolean(details.verified),
          verified: Boolean(details.verified),
          primary: Boolean(details.primary),
          academic: false,
          sso: null,
          __typename: 'Email',
        });
      }
    } else if (emailAction === 'verify') {
      for (const e of pj.user.emails) {
        if (e.id === details.id || e.address.toLowerCase() === details.address.toLowerCase()) {
          e.confirmed = true;
          e.verified = true;
        }
      }
      if (pj.user.email && (pj.user.email.id === details.id || pj.user.email.address.toLowerCase() === details.address.toLowerCase())) {
        pj.user.email.confirmed = true;
        pj.user.email.verified = true;
      }
    } else if (emailAction === 'primary') {
      for (const e of pj.user.emails) {
        e.primary = (e.id === details.id || e.address.toLowerCase() === details.address.toLowerCase());
        if (e.primary) pj.user.email = { ...e };
      }
    } else if (emailAction === 'delete') {
      pj.user.emails = pj.user.emails.filter((e: any) => e.id !== details.id && e.address.toLowerCase() !== details.address.toLowerCase());
      if (details.primary && pj.user.emails.length) {
        let newPrim = details.newPrimaryId ? pj.user.emails.find((e: any) => e.id === details.newPrimaryId) : null;
        if (!newPrim) newPrim = pj.user.emails[0];
        for (const e of pj.user.emails) e.primary = (e === newPrim);
        pj.user.email = { ...newPrim };
      }
    }
    persistEditorState();
  } catch (error) {
    console.error('Error syncing email changes to project state:', error);
    throw error;
  }
}

export function syncTeamsToEditorState() {
  try {
    const pj = getEditorState();

    const allTeams = db.prepare('SELECT * FROM teams ORDER BY created ASC').all() as any[];
    // Whatever the editor owns per team (folders, IdPs, domains, ...) lives on the
    // team objects; a rebuild from the database must carry it over, not reset it.
    const existing = new Map([...(pj.teams ?? []), ...(pj.user?.teams ?? [])].map((t: any) => [t.id, t]));

    const modeledTeams = allTeams.map((t) => {
      const members = (db.prepare(`
        SELECT u.id, u.name, u.avatar, tm.is_admin,
          (SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1) AS email
        FROM team_members tm
        JOIN users u ON u.id = tm.user_id
        WHERE tm.team_id = ?
        ORDER BY tm.is_admin DESC, tm.created ASC
      `).all(t.id) as any[]).map((m) => ({
        id: m.id,
        user: { id: m.id, name: m.name, avatar: m.avatar ?? null, __typename: 'User' },
        isAdmin: Boolean(m.is_admin),
        email: m.email || null,
        __typename: 'TeamMember',
      }));

      const teamProjIds = new Set(
        (db.prepare('SELECT project_id FROM team_projects WHERE team_id = ?').all(t.id) as any[]).map((r) => r.project_id)
      );

      return {
        ...existing.get(t.id),
        id: t.id,
        name: t.name,
        avatar: t.avatar ?? null,
        __typename: 'Team',
        projects: projectIndex.ofTeam(t.id, teamProjIds),
        members: members,
        workspaceAccessError: null,
      };
    });

    pj.teams = modeledTeams;
    if (pj.user) {
      pj.user.teams = modeledTeams.filter((t) => t.members.some((m: any) => m.id === pj.user.id || m.user?.id === pj.user.id));
    }

    persistEditorState();
  } catch (err) {
    console.error('Error syncing teams to the editor state:', err);
    throw err;
  }
}

// Attach globals for backwards-compat if referenced
(globalThis as any).__syncEmailChangeToEditorState = syncEmailChangeToEditorState;
(globalThis as any).__purgeAllUserData = purgeAllUserData;
(globalThis as any).__syncTeamsToEditorState = syncTeamsToEditorState;
