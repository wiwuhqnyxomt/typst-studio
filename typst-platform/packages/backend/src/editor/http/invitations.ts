/**
 * The invitation pages a browser is opened at: `/invitation/:id` says what the invitation is
 * for and who it is to; `/invitation/:id/accept` and `/decline` are its two buttons. Pages of
 * their own — not the app's shell — so they are mounted before the static files.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../../types/context.js';
import { editorUser } from './reply.js';
import { ISOLATION } from '../engine-auth.js';

export interface InvitationRoutesDeps {
  findInvitationRecord: (id: string) => any;
  renderInterstitialHtml: (opts: { title: string; body: string }) => string;
  getUserEmailAddresses: (uid: string) => string[];
  projectById: (id: string) => any;
  userRef: (uid: string) => any;
  touchProject: (project: any) => void;
  invitations: () => any[];
  persistState: () => void;
  /** A Refresh for the sessions that have one of `projects` open (`ids` name what changed). */
  broadcastRefresh: (domain: number, action: number, ids: string[], projects?: string[]) => void;
  getAuthDb: () => any;
  teamInvitations: () => any[];
  getUserDisplay: (uid: string) => { name?: string; email?: string };
  escHtml: (str?: string | null) => string;
}

export function createInvitationRoutes(deps: InvitationRoutesDeps): Hono<AppEnv> {
  const { findInvitationRecord, renderInterstitialHtml, getUserEmailAddresses, projectById, userRef, touchProject, invitations, persistState, broadcastRefresh, getAuthDb, teamInvitations, getUserDisplay, escHtml } = deps;
  const app = new Hono<AppEnv>();

  app.on(['GET', 'POST'], ['/invitation/:id', '/invitation/:id/:action'], async (c, next) => {
    const reqUserId = editorUser(c);
    /** An answer: its status, its headers (the isolation ones included), and its body. */
    const answer = (status: number, headers: Record<string, string | string[]>, body?: string) => c.newResponse(body ?? null, status as any, headers);
  const invMatch = c.req.path.match(/^\/invitation\/([^/]+)(\/(accept|decline))?$/);
  if (invMatch) {
    let invId = invMatch[1];
    try { invId = decodeURIComponent(invMatch[1]); } catch { /* keep raw */ }
    const action = invMatch[3]; // undefined, 'accept', or 'decline'
    const inv = findInvitationRecord(invId);

    if (!inv) {
      return answer(404, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderInterstitialHtml({
        title: 'Invitation Not Found',
        body: `
          <div class="interstitial-icon icon-denied">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="12" y1="8" x2="12" y2="12"></line>
              <line x1="12" y1="16" x2="12.01" y2="16"></line>
            </svg>
          </div>
          <h1 style="font-size:20px;font-weight:600;margin:0 0 8px 0;">Invitation Not Found</h1>
          <p style="margin:0 0 20px 0;font-size:14px;opacity:0.85;line-height:1.5;">
            This invitation link is invalid or has expired. Please ask the sender to resend the invitation.
          </p>
          <a href="/" class="action-btn btn-primary">Return to Typst</a>
        `,
      }));
    }

    // Handle acceptance
    if (action === 'accept' && c.req.method === 'POST') {
      if (!reqUserId) {
        return answer(303, { Location: `/signin?next=${encodeURIComponent('/invitation/' + invId)}`, ...ISOLATION }, );
      }
      const myEmails = getUserEmailAddresses(reqUserId);
      if (!myEmails.includes(inv.email.toLowerCase())) {
        return answer(303, { Location: `/invitation/${encodeURIComponent(invId)}`, ...ISOLATION }, );
      }
      if (inv.status && inv.status !== 'pending') {
        return answer(409, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION }, 'This invitation is no longer pending.');
      }

      if (inv.type === 'project') {
        const pobj = projectById(inv.targetId);
        if (pobj) {
          pobj.externalMembers = pobj.externalMembers || [];
          if (!pobj.externalMembers.some((m: any) => m.user?.id === reqUserId || m.id === reqUserId)) {
            pobj.externalMembers.push({
              id: reqUserId,
              user: userRef(reqUserId),
              canWrite: inv.canWrite,
              canReview: inv.canReview,
              __typename: 'ProjectExternalMember',
            });
          }
          pobj.pendingInvitations = (pobj.pendingInvitations || []).filter((x: any) => (x.email || '').toLowerCase() !== inv.email.toLowerCase());
          touchProject(pobj);
        }
        for (const x of invitations()) {
          if (x.id === inv.id || (x.projectId === inv.targetId && (x.email || '').toLowerCase() === inv.email.toLowerCase())) {
            x.status = 'accepted';
          }
        }
        persistState();
        broadcastRefresh(1, 1, [inv.targetId]);
        return answer(303, { Location: `/project/${inv.targetId}`, ...ISOLATION }, );
      } else {
        // Team invite
        const adb = getAuthDb();
        if (!adb) {
          return answer(503, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION }, 'Unable to access the team database.');
        }
        try {
          adb.prepare(`
            INSERT INTO team_members (team_id, user_id, is_admin, created)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(team_id, user_id) DO NOTHING
          `).run(inv.targetId, reqUserId, inv.asAdmin ? 1 : 0, Date.now());
        } finally {
        }
        for (const x of teamInvitations()) {
          if (x.id === inv.id || (x.teamId === inv.targetId && (x.email || '').toLowerCase() === inv.email.toLowerCase())) {
            x.status = 'accepted';
          }
        }
        persistState();
        return answer(303, { Location: `/team/${inv.targetId}`, ...ISOLATION }, );
      }
    }

    // Handle decline
    if (action === 'decline' && c.req.method === 'POST') {
      if (!reqUserId || !getUserEmailAddresses(reqUserId).includes(inv.email.toLowerCase())) {
        return answer(403, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION }, 'Sign in with the invited account to decline this invitation.');
      }
      if (inv.status && inv.status !== 'pending') {
        return answer(409, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION }, 'This invitation is no longer pending.');
      }
      if (inv.type === 'project') {
        const pobj = projectById(inv.targetId);
        if (pobj) {
          pobj.pendingInvitations = (pobj.pendingInvitations || []).filter((x: any) => (x.email || '').toLowerCase() !== inv.email.toLowerCase());
          touchProject(pobj);
        }
        for (const x of invitations()) {
          if (x.id === inv.id || (x.projectId === inv.targetId && (x.email || '').toLowerCase() === inv.email.toLowerCase())) {
            x.status = 'declined';
          }
        }
      } else {
        for (const x of teamInvitations()) {
          if (x.id === inv.id || (x.teamId === inv.targetId && (x.email || '').toLowerCase() === inv.email.toLowerCase())) {
            x.status = 'declined';
          }
        }
      }
      persistState();
      return answer(303, { Location: '/?notice=invitation_declined', ...ISOLATION }, );
    }

    // If already accepted, redirect to target
    if (inv.status === 'accepted') {
      if (reqUserId) {
        return answer(303, { Location: `/${inv.type}/${inv.targetId}`, ...ISOLATION }, );
      } else {
        return answer(303, { Location: `/signin?next=${encodeURIComponent('/' + inv.type + '/' + inv.targetId)}`, ...ISOLATION }, );
      }
    }
    if (inv.status && inv.status !== 'pending') {
      return answer(410, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderInterstitialHtml({
        title: 'Invitation no longer pending',
        body: '<h1>Invitation no longer pending</h1><p>This invitation has already been declined.</p><a href="/" class="action-btn btn-primary">Return to Typst</a>',
      }));
    }

    // GET /invitation/:id:
    // 1. If not signed in:
    if (!reqUserId) {
      let isRegistered = false;
      const adb = getAuthDb();
      if (adb) {
        try {
          const row = adb.prepare("SELECT 1 FROM emails WHERE address = ? COLLATE NOCASE").get(inv.email);
          if (row) isRegistered = true;
        } catch { }
      }
      const notice = isRegistered
        ? `Please sign in as ${inv.email} to accept your invitation to ${inv.targetName}.`
        : `Create an account with ${inv.email} to accept your invitation to ${inv.targetName}.`;
      const redirectUrl = isRegistered
        ? `/signin?email=${encodeURIComponent(inv.email)}&next=${encodeURIComponent('/invitation/' + invId)}&notice=${encodeURIComponent(notice)}`
        : `/signin?mode=signup&email=${encodeURIComponent(inv.email)}&next=${encodeURIComponent('/invitation/' + invId)}&notice=${encodeURIComponent(notice)}`;
      return answer(303, { Location: redirectUrl, ...ISOLATION }, );
    }

    // 2. Signed in: check if current user matches invited email
    const myEmails = getUserEmailAddresses(reqUserId);
    const currentUser = getUserDisplay(reqUserId);
    const emailMatches = myEmails.includes(inv.email.toLowerCase());

    if (!emailMatches) {
      // ACCOUNT MISMATCH INTERSTITIAL
      return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderInterstitialHtml({
        title: 'Account Mismatch',
        body: `
          <div class="interstitial-icon icon-mismatch">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 9v4m0 4h.01M20.62 17.5a10 10 0 1 1-17.24 0"></path>
            </svg>
          </div>
          <h1 style="font-size:20px;font-weight:600;margin:0 0 8px 0;">Account Mismatch</h1>
          <p style="margin:0;font-size:14px;opacity:0.85;line-height:1.5;">
            This invitation was sent to a different email address than the one you are currently logged in with.
          </p>

          <div class="info-box warning">
            <div style="margin-bottom:8px;">
              <span style="opacity:0.75;font-size:12px;">Currently logged in as:</span><br>
              <strong>${escHtml(currentUser.email || currentUser.name)}</strong>
            </div>
            <div>
              <span style="opacity:0.75;font-size:12px;">Invitation sent to:</span><br>
              <strong>${escHtml(inv.email)}</strong>
            </div>
          </div>

          <div class="info-box neutral">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <span class="badge ${inv.type === 'team' ? 'badge-team' : 'badge-project'}">${escHtml(inv.type)}</span>
              <span style="font-size:12px;opacity:0.8;">Role: <strong>${escHtml(inv.role)}</strong></span>
            </div>
            <div style="font-size:15px;font-weight:600;">${escHtml(inv.targetName)}</div>
          </div>

          <div style="margin-top:24px;">
            <a href="/v1/auth/switch-account?email=${encodeURIComponent(inv.email)}&next=${encodeURIComponent('/invitation/' + invId)}" class="action-btn btn-primary">
              Switch to ${escHtml(inv.email)}
            </a>
            <a href="/" class="action-btn btn-secondary">
              Continue as ${escHtml(currentUser.email || currentUser.name)}
            </a>
          </div>
        `,
      }));
    }

    // 3. User matches invited email: ACCEPT INVITATION SCREEN
    return answer(200, { 'Content-Type': 'text/html; charset=utf-8', ...ISOLATION }, renderInterstitialHtml({
      title: `Join ${inv.targetName}`,
      body: `
        <div class="interstitial-icon icon-invite">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path>
            <circle cx="9" cy="7" r="4"></circle>
            <polyline points="16 11 18 13 22 9"></polyline>
          </svg>
        </div>
        <h1 style="font-size:20px;font-weight:600;margin:0 0 8px 0;">You've Been Invited</h1>
        <p style="margin:0;font-size:14px;opacity:0.85;line-height:1.5;">
          You have been invited to collaborate on Typst.
        </p>

        <div class="info-box neutral">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <span class="badge ${inv.type === 'team' ? 'badge-team' : 'badge-project'}">${escHtml(inv.type)}</span>
            <span style="font-size:12px;opacity:0.8;">Role: <strong>${escHtml(inv.role)}</strong></span>
          </div>
          <div style="font-size:16px;font-weight:600;margin-bottom:4px;">${escHtml(inv.targetName)}</div>
          <div style="font-size:12px;opacity:0.75;">Recipient: <strong>${escHtml(inv.email)}</strong></div>
        </div>

        <div style="margin-top:24px;">
          <form method="POST" action="/invitation/${encodeURIComponent(invId)}/accept" style="margin:0 0 10px 0;">
            <button type="submit" class="action-btn btn-primary">
              Accept Invitation &amp; Open
            </button>
          </form>
          <form method="POST" action="/invitation/${encodeURIComponent(invId)}/decline" style="margin:0;">
            <button type="submit" class="action-btn btn-secondary">
              Decline
            </button>
          </form>
        </div>
      `,
    }));
  }

    // a path of another shape: not this page's to answer
    return next();
  });

  return app;
}
