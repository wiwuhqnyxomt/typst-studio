import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button.js';
import { Avatar } from '../components/Avatar.js';
import { SettingsRow } from '../components/SettingsRow.js';
import './Teams.css';

export type TeamSummary = { id: string; name: string; avatar?: string | null };
type Invitation = { id: string; teamId: string; teamName: string; asAdmin: boolean };
type Member = { id: string; isAdmin: boolean; email: string | null; user: { id: string; name: string; avatar?: string | null } };
type Team = TeamSummary & {
  members: Member[];
  pendingInvitations: { id: string; email: string; asAdmin: boolean }[];
  storageUsage: { used: number; available: number } | null;
};
type Delivery = { deliveryStatus: string; deliveryError?: string | null };

async function avatarPng(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
    throw new Error('Choose an image smaller than 5 MB.');
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 512 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to prepare the image.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Unable to prepare the image.');
    return blob;
  } finally {
    image.close();
  }
}

function deliveryNotice(delivery: Delivery): string {
  if (delivery.deliveryStatus === 'sent') return 'Invitation email sent.';
  if (delivery.deliveryStatus === 'logged') return 'Email is not configured. Copy the invitation link to share it.';
  return `Invitation saved, but email delivery failed${delivery.deliveryError ? `: ${delivery.deliveryError}` : '.'} Copy the invitation link to share it.`;
}

async function request<T>(operationName: string, query: string, variables?: Record<string, unknown>): Promise<T> {
  const response = await fetch('/v1/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationName, query, variables }),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}).`);
  const result = await response.json();
  if (result.errors?.length) throw new Error(result.errors[0].message);
  if (!result.data) throw new Error('The server returned no data.');
  return result.data as T;
}

export function Teams({ teamId, userId, onNavigate, onTeamsLoaded }: {
  teamId?: string;
  userId: string;
  onNavigate: (path: string) => void;
  onTeamsLoaded: (teams: TeamSummary[]) => void;
}) {
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [invitations, setInvitations] = useState<Invitation[] | null>([]);
  const [team, setTeam] = useState<Team | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadRequestRef = useRef(0);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    const data = await request<{ user: { teams: TeamSummary[]; teamInvitations: Invitation[] | null } }>(
      'DashboardContent', 'query DashboardContent { user { teams { id name avatar } teamInvitations { id teamId teamName asAdmin } } }',
    );
    if (!data.user) throw new Error('Unable to load your teams.');
    const detail = teamId
      ? await request<{ team: Team | null }>('TeamMemberQuery',
        'query TeamMemberQuery($id: ID!) { team(id: $id) { id name avatar storageUsage { used available } members { id isAdmin email user { id name avatar } } pendingInvitations { id email asAdmin } } }', { id: teamId })
      : null;
    if (requestId !== loadRequestRef.current) return;
    setTeams(data.user.teams);
    onTeamsLoaded(data.user.teams);
    setInvitations(data.user.teamInvitations);
    setTeam(detail?.team ?? null);
  }, [teamId, onTeamsLoaded]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    load().catch((err) => { if (active) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; loadRequestRef.current++; };
  }, [load]);

  async function act<T = unknown>(operation: string, query: string, variables: Record<string, unknown>, after?: (data: T) => void, message?: (data: T) => string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await request<T>(operation, query, variables);
      if (after) after(data);
      else {
        await load();
        setNotice(message ? message(data) : 'Changes saved.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const isAdmin = team?.members.some((member) => member.user.id === userId && member.isAdmin) ?? false;
  const path = (id: string) => `/team/${encodeURIComponent(id)}`;
  const storage = team?.storageUsage;
  const storagePercent = storage
    ? storage.available > 0 ? Math.min(100, Math.max(0, storage.used / storage.available * 100)) : storage.used > 0 ? 100 : 0
    : null;

  async function uploadAvatar(file: File) {
    if (!team) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const image = await avatarPng(file);
      const response = await fetch(`/v1/avatar/${encodeURIComponent(team.id)}/`, {
        method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: image,
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error?.message || result.message || `Avatar upload failed (${response.status}).`);
      }
      await load();
      setNotice('Team avatar updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return <div className="workspace-settings-page">
    <header className="workspace-page-header">
      <h1 className="workspace-page-title">{teamId ? `${team?.name ?? 'Team'} settings` : 'Teams'}</h1>
      <p className="workspace-page-subtitle">{teamId ? 'Manage this workspace and its members' : 'Collaborate in shared workspaces'}</p>
    </header>
    <div className="workspace-page-content team-content">
      {error && <p className="workspace-settings-flash is-err" role="alert">{error}</p>}
      {notice && <p className="workspace-settings-flash is-ok" role="status">{notice}</p>}
      {loading ? <p className="workspace-settings-loading">Loading teams...</p> : teamId && !team
        ? <p>Team not found or you do not have access.</p>
        : !teamId ? <>
          <section className="team-section">
            <h2>Your teams</h2>
            {teams.length === 0 && <p className="workspace-settings-blurb">You are not a member of any teams yet.</p>}
            <div>{teams.map((item) => <div className="team-row" key={item.id}>
              <span className="team-person"><Avatar name={item.name} url={item.avatar ?? undefined} size={32} />{item.name}</span><Button onClick={() => onNavigate(path(item.id))}>Open</Button>
            </div>)}</div>
            <form className="team-form" onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
              if (name) void act('CreateTeamMutation', 'mutation CreateTeamMutation($name: String!) { createTeam(name: $name) { id name } }', { name },
                (data: { createTeam: TeamSummary }) => onNavigate(path(data.createTeam.id)));
            }}>
              <label className="typst-label">Team name<input className="typst-input" name="name" required /></label>
              <Button type="submit" variant="primary" disabled={busy}>Create team</Button>
            </form>
          </section>
          <section className="team-section">
            <h2>Invitations</h2>
            {invitations === null ? <p className="workspace-settings-blurb">Confirm your email address to view invitations.</p> :
              invitations.length === 0 ? <p className="workspace-settings-blurb">No pending invitations.</p> :
              invitations.map((inv) => <div className="team-row" key={inv.id}>
                <span>{inv.teamName} ({inv.asAdmin ? 'admin' : 'member'})</span>
                <a className="workspace-settings-link" href={`/invitation/${encodeURIComponent(inv.id)}`}>Review invitation</a>
              </div>)}
          </section>
        </> : team && <div className="workspace-settings-rows">
          <SettingsRow label="Display name">
            {isAdmin ? <form className="team-form team-name-form" key={team.name} onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
              if (name) void act('TeamEditMutation', 'mutation TeamEditMutation($id: ID!, $name: String!) { updateTeam(id: $id, name: $name) { id name } }', { id: team.id, name });
            }}>
              <label className="typst-label"><span className="team-sr-only">Display name</span><input className="typst-input" name="name" defaultValue={team.name} required /></label>
              <Button type="submit" disabled={busy}>Save</Button>
            </form> : team.name}
          </SettingsRow>
          <SettingsRow label="Avatar" contentClassName="team-avatar-edit">
            <Avatar name={team.name} url={team.avatar ?? undefined} size={48} />
            {isAdmin && <>
              <input ref={avatarInputRef} type="file" accept="image/*" className="team-sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void uploadAvatar(file);
              }} />
              <Button disabled={busy} onClick={() => avatarInputRef.current?.click()}>Edit</Button>
            </>}
          </SettingsRow>
          <SettingsRow label="Members">
            <div className="team-members-header"><span>Name</span><span>Role</span><span>Actions</span></div>
            {team.members.map((member) => <div className="team-member" key={member.id}>
              <span className="team-person"><Avatar name={member.user.name} url={member.user.avatar ?? undefined} size={32} /><span>{member.user.name}{member.email && <small>{member.email}</small>}</span></span>
              <span>{member.isAdmin ? 'Administrator' : 'Member'}</span>
              {isAdmin && member.user.id !== userId && <div className="team-actions">
                <Button disabled={busy} onClick={() => void act('TeamMemberEditMutation', 'mutation TeamMemberEditMutation($teamId: ID!, $userId: ID!, $isAdmin: Boolean!) { updateTeamMember(teamId: $teamId, userId: $userId, isAdmin: $isAdmin) { id isAdmin } }', { teamId: team.id, userId: member.user.id, isAdmin: !member.isAdmin })}>{member.isAdmin ? 'Demote' : 'Promote'}</Button>
                <Button disabled={busy} onClick={() => { if (window.confirm(`Remove ${member.user.name} from ${team.name}?`)) void act('TeamMemberDeleteMutation', 'mutation TeamMemberDeleteMutation($teamId: ID!, $userId: ID!) { deleteTeamMember(teamId: $teamId, userId: $userId) }', { teamId: team.id, userId: member.user.id }); }}>Remove</Button>
              </div>}
            </div>)}
            {isAdmin && <form className="team-form" onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void act<{ inviteTeamMember: Delivery }>('TeamMemberInviteMutation', 'mutation TeamMemberInviteMutation($teamId: ID!, $email: String!, $asAdmin: Boolean!) { inviteTeamMember(teamId: $teamId, email: $email, isAdmin: $asAdmin) { id email deliveryStatus deliveryError } }',
                { teamId: team.id, email: String(form.get('email') ?? '').trim(), asAdmin: form.has('asAdmin') }, undefined, (data) => deliveryNotice(data.inviteTeamMember));
            }}>
              <label className="typst-label">Invite by email<input className="typst-input" name="email" type="email" required /></label>
              <label className="team-checkbox"><input type="checkbox" name="asAdmin" /> Admin</label>
              <Button type="submit" disabled={busy}>Invite</Button>
            </form>}
            {isAdmin && team.pendingInvitations.length > 0 && <>
              <h3>Pending invitations</h3>
              {team.pendingInvitations.map((inv) => <div className="team-row" key={inv.id}>
                <span>{inv.email} — {inv.asAdmin ? 'admin' : 'member'}</span>
                <div className="team-actions">
                  <Button onClick={() => {
                    const link = `${window.location.origin}/invitation/${encodeURIComponent(inv.id)}`;
                    if (!navigator.clipboard) {
                      setError(`Clipboard unavailable. Copy this link: ${link}`);
                      return;
                    }
                    navigator.clipboard.writeText(link)
                      .then(() => { setError(''); setNotice('Invitation link copied.'); })
                      .catch((err) => setError(`Could not copy invitation link: ${err instanceof Error ? err.message : String(err)}. Copy this link: ${link}`));
                  }}>Copy link</Button>
                  <Button disabled={busy} onClick={() => void act<{ resendTeamInvitation: Delivery }>('TeamResendInvitationMutation', 'mutation TeamResendInvitationMutation($teamId: ID!, $email: String!) { resendTeamInvitation(teamId: $teamId, email: $email) { id deliveryStatus deliveryError } }', { teamId: team.id, email: inv.email }, undefined, (data) => deliveryNotice(data.resendTeamInvitation))}>Resend</Button>
                  <Button disabled={busy} onClick={() => { if (window.confirm(`Revoke invitation for ${inv.email}?`)) void act('TeamRevokeInvitationMutation', 'mutation TeamRevokeInvitationMutation($teamId: ID!, $email: String!) { revokeTeamInvitation(teamId: $teamId, email: $email) }', { teamId: team.id, email: inv.email }); }}>Revoke</Button>
                </div>
              </div>)}
            </>}
          </SettingsRow>
          <SettingsRow label="Storage">
            {storage && storagePercent !== null ? <>
              <div className="workspace-settings-storage">
                <div className="workspace-settings-storage-bar" role="progressbar" aria-label="Team storage used" aria-valuenow={Math.round(storagePercent)} aria-valuemin={0} aria-valuemax={100}>
                  <div className="workspace-settings-storage-fill" style={{ width: `${storagePercent}%` }} />
                </div>
                <span className="workspace-settings-storage-num">{Math.round(storagePercent)}% {(storage.used / 1024).toFixed(1)} / {(storage.available / 1024).toFixed(0)} MB</span>
              </div>
              <p className="workspace-settings-blurb">{storage.available === 0 ? 'No storage is allocated to this team.' : storagePercent < 5 ? 'Your team is using almost none of its storage.' : storagePercent < 80 ? 'Your team has plenty of storage left.' : 'Your team is close to its storage limit.'}</p>
            </> : <p className="workspace-settings-blurb">Storage information is unavailable.</p>}
          </SettingsRow>
          {isAdmin && <SettingsRow label="Delete team" contentClassName="workspace-settings-stack">
            <p className="workspace-settings-blurb"><strong>Permanently delete this team.</strong> Team-owned projects and their files will be deleted, and members will lose access.</p>
            <Button variant="critical" disabled={busy} onClick={() => {
              if (window.confirm(`Delete ${team.name}? This permanently deletes its team-owned projects.`)) void act('TeamDeleteMutation', 'mutation TeamDeleteMutation($id: ID!) { deleteTeam(id: $id) }', { id: team.id }, () => onNavigate('/teams'));
            }}>Delete team</Button>
          </SettingsRow>}
        </div>}
    </div>
  </div>;
}
