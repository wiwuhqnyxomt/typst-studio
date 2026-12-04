import type React from 'react';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button.js';
import { Select } from '../components/Select.js';
import { adminApi, errorMessage } from './adminApi.js';
import { QuotaInputs, quotaBody, type AdminUser, type ManagedProject, type Tier } from './AdminDetails.js';

export type ManagementTab = 'teams' | 'invitations' | 'mail' | 'quotas' | 'integrations' | 'audit';
type Team = {
  id: string; name: string; ownerId: string | null; tierId: string; quotaMode: string;
  members: { id: string; name: string; email: string | null; is_admin: boolean }[];
  projects: { id: string; name: string }[];
  custom_storage_mb: number | null; custom_max_file_mb: number | null; custom_max_projects: number | null;
  custom_max_editors: number | null; custom_rate_limit: number | null;
};
type Invitation = { id: string; email: string; type: string; targetName: string; role: string; status: string };
type MailConfig = { host: string; port: number; user: string; from: string; secure: boolean; hasPassword: boolean };
type MailLog = { id: string; recipient: string; subject: string; status: string; error: string | null; link: string | null };
type Provider = { clientId: string; hasSecret: boolean; status: string; error: string | null; host?: string };
type Connection = { id: string; user_name: string; user_email: string; provider: string; username: string };
type AuditEntry = { id: number; action: string; user_id: string | null; ip: string | null; created: number; detail: unknown };
const providers = ['github', 'gitlab', 'zotero', 'mendeley'] as const;
const tierFields = [
  ['total_storage_mb', 'Storage (MB)', 2048], ['max_file_size_mb', 'Max file (MB)', 50],
  ['max_active_projects', 'Max projects (-1 unlimited)', 30], ['max_concurrent_editors', 'Max editors', 10],
  ['rate_limit_rpm', 'Requests/min', 180],
] as const;
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const encoded = (id: string) => encodeURIComponent(id);

function Table({ headings, children }: { headings: string[]; children: React.ReactNode }) {
  return <div className="spreadsheet-card admin-table-wrap"><table className="spreadsheet-table"><thead><tr>{headings.map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
function submit(fn: (form: FormData) => void) {
  return (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); fn(new FormData(event.currentTarget)); };
}
function tierPayload(form: FormData) {
  return { name: value(form, 'name'), ...Object.fromEntries(tierFields.map(([key]) => [key, Number(value(form, key))])) };
}

export function AdminManagement({ tab, users, projects, onChanged }: {
  tab: ManagementTab; users: AdminUser[]; projects: ManagedProject[]; onChanged: () => Promise<void>;
}) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamsHasMore, setTeamsHasMore] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [inviteType, setInviteType] = useState<'project' | 'team'>('project');
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [editingTier, setEditingTier] = useState<string | null>(null);
  const [mail, setMail] = useState<MailConfig | null>(null);
  const [logs, setLogs] = useState<MailLog[]>([]);
  const [oauth, setOauth] = useState<Record<string, Provider>>({});
  const [connections, setConnections] = useState<Connection[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inviteLink, setInviteLink] = useState('');
  const team = teams.find((item) => item.id === teamId);
  const tier = tiers.find((item) => item.id === editingTier);

  async function load() {
    if (tab === 'teams' || tab === 'invitations') {
      const res = await adminApi<{ teams: Team[]; hasMore?: boolean }>('/teams?limit=50&offset=0');
      setTeams(res.teams);
      setTeamsHasMore(Boolean(res.hasMore));
    }
    if (tab === 'teams' || tab === 'quotas') setTiers((await adminApi<{ tiers: Tier[] }>('/tiers')).tiers);
    if (tab === 'invitations') setInvitations((await adminApi<{ invitations: Invitation[] }>('/invitations')).invitations);
    if (tab === 'mail') {
      const [config, outbox] = await Promise.all([adminApi<{ config: MailConfig }>('/mail/config'), adminApi<{ logs: MailLog[] }>('/mail/logs')]);
      setMail(config.config); setLogs(outbox.logs);
    }
    if (tab === 'integrations') {
      const [config, rows] = await Promise.all([adminApi<{ config: Record<string, Provider> }>('/oauth/config'), adminApi<{ connections: Connection[] }>('/connections')]);
      setOauth(config.config); setConnections(rows.connections);
    }
    if (tab === 'audit') setAudit((await adminApi<{ entries: AuditEntry[] }>('/audit?limit=500')).entries);
  }
  useEffect(() => {
    setError(''); setNotice('');
    load().catch((err) => setError(errorMessage(err)));
  }, [tab]);
  async function act(path: string, method: string, body?: unknown, confirmation?: string) {
    if (confirmation && !window.confirm(confirmation)) return;
    setError(''); setNotice('');
    try {
      const result = await adminApi<{ ok?: boolean; invite_url?: string; email_delivered?: boolean; result?: { status?: string; error?: string }; results?: Record<string, { status: string; error?: string }> }>(path, method, body);
      if (result.invite_url) {
        setInviteLink(result.invite_url);
        setNotice(result.email_delivered ? 'Invitation created and email dispatched.' : 'Invitation created; use the link below.');
      } else if (result.result) {
        setNotice(`Mail status: ${result.result.status}${result.result.error ? ` — ${result.result.error}` : ''}`);
      } else if (result.results) {
        setNotice(Object.entries(result.results).map(([name, status]) => `${name}: ${status.status}${status.error ? ` (${status.error})` : ''}`).join('; '));
      } else setNotice('Changes saved.');
      await Promise.all([load(), onChanged()]);
    } catch (err) { setError(errorMessage(err)); }
  }

  return <>
    {error && <p className="admin-message" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {tab === 'teams' && <>
      <section className="admin-section"><h3>Create team</h3>
        <form className="admin-form" onSubmit={submit((f) => void act('/teams', 'POST', { name: value(f, 'name'), ownerId: value(f, 'ownerId') }))}>
          <label className="typst-label">Team name<input className="typst-input" name="name" required /></label>
          <label className="typst-label">Owner<Select className="typst-input" name="ownerId" required defaultValue="" options={[{ value: '', label: 'Select user', disabled: true }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /></label>
          <Button type="submit">Create team</Button>
        </form>
      </section>
      <Table headings={['Team', 'Members', 'Projects', 'Actions']}>
        {teams.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.members.length}</td><td>{item.projects.length}</td><td className="admin-actions">
          <Button onClick={() => setTeamId(item.id)}>Manage</Button>
          <Button variant="critical" onClick={() => void act(`/teams/${encoded(item.id)}`, 'DELETE', undefined, `Delete team ${item.name}?`)}>Delete</Button>
        </td></tr>)}
      </Table>
      {teamsHasMore && (
        <div style={{ padding: '10px 0', textAlign: 'center' }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              const res = await adminApi<{ teams: Team[]; hasMore?: boolean }>(`/teams?limit=50&offset=${teams.length}`);
              setTeams((prev) => [...prev, ...(res.teams ?? [])]);
              setTeamsHasMore(Boolean(res.hasMore));
            }}
          >
            Load more teams
          </Button>
        </div>
      )}
      {team && <section className="admin-section" key={team.id}><h3>Manage {team.name}</h3>
        <form className="admin-form" key={team.name} onSubmit={submit((f) => void act(`/teams/${encoded(team.id)}`, 'PATCH', { name: value(f, 'name') }))}>
          <label className="typst-label">Name<input className="typst-input" name="name" defaultValue={team.name} required /></label><Button type="submit">Rename</Button>
        </form>
        <h3>Members</h3>
        {team.members.map((member) => <div className="admin-actions" key={member.id}>
          <span>{member.name} {member.email} ({member.is_admin ? 'admin' : 'member'})</span>
          <Button onClick={() => void act(`/teams/${encoded(team.id)}/members/${encoded(member.id)}`, 'PATCH', { isAdmin: !member.is_admin })}>{member.is_admin ? 'Demote' : 'Promote'}</Button>
          <Button onClick={() => void act(`/teams/${encoded(team.id)}/members/${encoded(member.id)}`, 'DELETE', undefined, `Remove ${member.name} from ${team.name}?`)}>Remove</Button>
        </div>)}
        <form className="admin-form" onSubmit={submit((f) => void act(`/teams/${encoded(team.id)}/members`, 'POST', { userId: value(f, 'userId'), isAdmin: f.has('isAdmin') }))}>
          <label className="typst-label">Add member<Select className="typst-input" name="userId" required defaultValue="" options={[{ value: '', label: 'Select user', disabled: true }, ...users.filter((u) => !team.members.some((m) => m.id === u.id)).map((u) => ({ value: u.id, label: u.name }))]} /></label>
          <label className="typst-label">Admin<input type="checkbox" name="isAdmin" /></label><Button type="submit">Add</Button>
        </form>
        <h3>Projects</h3>
        {team.projects.map((project) => <div className="admin-actions" key={project.id}><span>{project.name}</span>
          <Button onClick={() => void act(`/teams/${encoded(team.id)}/projects/${encoded(project.id)}`, 'DELETE', undefined, 'Remove this project from the team? Team-owned projects transfer to your account.')}>Remove</Button></div>)}
        <form className="admin-form" onSubmit={submit((f) => void act(`/teams/${encoded(team.id)}/projects`, 'POST', { projectId: value(f, 'projectId') }))}>
          <label className="typst-label">Assign project<Select className="typst-input" name="projectId" required defaultValue="" options={[{ value: '', label: 'Select project', disabled: true }, ...projects.filter((p) => !team.projects.some((t) => t.id === p.id)).map((p) => ({ value: p.id, label: p.name }))]} /></label><Button type="submit">Assign</Button>
        </form>
        <h3>Team quotas</h3>
        {tiers.length > 0 && <form className="admin-form" onSubmit={submit((f) => void act(`/teams/${encoded(team.id)}/quota`, 'PATCH', { owner_id: value(f, 'owner_id'), quota_mode: value(f, 'quota_mode'), tier_id: value(f, 'tier_id'), ...quotaBody(f) }))}>
          <label className="typst-label">Owner<Select className="typst-input" name="owner_id" defaultValue={team.ownerId || ''} options={[{ value: '', label: 'None' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /></label>
          <label className="typst-label">Quota mode<Select className="typst-input" name="quota_mode" defaultValue={team.quotaMode} options={[{ value: 'policy', label: 'Tier policy' }, { value: 'inherit', label: 'Inherit owner' }]} /></label>
          <QuotaInputs values={team} tiers={tiers} tierId={team.tierId} /><Button type="submit">Save quotas</Button>
        </form>}
        <Button onClick={() => setTeamId('')}>Close team</Button>
      </section>}
    </>}
    {tab === 'invitations' && <>
      <section className="admin-section"><h3>Create invitation</h3>
        <form className="admin-form" onSubmit={submit((f) => void act('/invitations', 'POST', { email: value(f, 'email'), type: inviteType, targetId: value(f, 'targetId'), role: value(f, 'role'), sendEmail: f.has('sendEmail') }))}>
          <label className="typst-label">Email<input className="typst-input" name="email" type="email" required /></label>
          <label className="typst-label">Type<Select className="typst-input" value={inviteType} onChange={(v) => setInviteType(v as 'project' | 'team')} options={[{ value: 'project', label: 'Project' }, { value: 'team', label: 'Team' }]} /></label>
          <label className="typst-label">Target<Select className="typst-input" name="targetId" key={inviteType} required defaultValue="" options={[{ value: '', label: 'Select target', disabled: true }, ...(inviteType === 'project' ? projects : teams).map((item) => ({ value: item.id, label: item.name }))]} /></label>
          <label className="typst-label">Role<Select className="typst-input" name="role" key={`role-${inviteType}`} defaultValue={inviteType === 'project' ? 'canWrite' : 'member'} options={inviteType === 'project' ? [{ value: 'canWrite', label: 'Editor' }, { value: 'canReview', label: 'Reviewer' }, { value: 'readOnly', label: 'Viewer' }] : [{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }]} /></label>
          <label className="typst-label">Send email<input type="checkbox" name="sendEmail" defaultChecked /></label><Button type="submit">Invite</Button>
        </form>
        {inviteLink && <p>Invitation link: <a href={inviteLink}>{inviteLink}</a></p>}
      </section>
      <Table headings={['Email', 'Target', 'Role', 'Status', 'Actions']}>
        {invitations.map((item) => <tr key={`${item.type}-${item.id}`}><td>{item.email}</td><td>{item.type}: {item.targetName}</td><td>{item.role}</td><td>{item.status}</td><td><div className="admin-actions">
          <Button onClick={async () => {
            try {
              await navigator.clipboard.writeText(`${window.location.origin}/invitation/${encoded(item.id)}`);
              setNotice('Invitation link copied.');
            } catch (err) { setError(`Could not copy invitation link: ${errorMessage(err)}`); }
          }}>Copy link</Button>
          <Button onClick={() => void act(`/invitations/${encoded(item.id)}/resend`, 'POST')}>Resend</Button>
          {item.status === 'pending' && <Button onClick={() => void act(`/invitations/${encoded(item.id)}/accept`, 'POST', undefined, `Force accept invitation for ${item.email}?`)}>Accept</Button>}
          <Button onClick={() => void act(`/invitations/${encoded(item.id)}`, 'DELETE', undefined, 'Revoke this invitation?')}>Revoke</Button>
        </div></td></tr>)}
      </Table>
    </>}
    {tab === 'quotas' && <>
      <section className="admin-section"><h3>{tier ? `Edit ${tier.name}` : 'Create tier'}</h3>
        <form className="admin-form" key={tier?.id || 'new'} onSubmit={submit((f) => void act(tier ? `/tiers/${encoded(tier.id)}` : '/tiers', tier ? 'PATCH' : 'POST', { ...tierPayload(f), ...(tier ? {} : { id: value(f, 'id') }) }))}>
          {!tier && <label className="typst-label">Tier ID<input className="typst-input" name="id" required /></label>}
          <label className="typst-label">Name<input className="typst-input" name="name" defaultValue={tier?.name} required /></label>
          {tierFields.map(([key, label, defaultValue]) => <label className="typst-label" key={key}>{label}<input className="typst-input" type="number" name={key} required defaultValue={tier?.[key] ?? defaultValue} /></label>)}
          <Button type="submit">{tier ? 'Save tier' : 'Create tier'}</Button>
          {tier && <Button type="button" onClick={() => setEditingTier(null)}>Cancel</Button>}
        </form>
      </section>
      <Table headings={['Tier', 'Storage (MB)', 'File (MB)', 'Projects', 'Editors', 'Requests/min', 'Actions']}>
        {tiers.map((item) => <tr key={item.id}><td>{item.name} ({item.id})</td><td>{item.total_storage_mb}</td><td>{item.max_file_size_mb}</td><td>{item.max_active_projects}</td><td>{item.max_concurrent_editors}</td><td>{item.rate_limit_rpm}</td><td><div className="admin-actions">
          <Button onClick={() => setEditingTier(item.id)}>Edit</Button>
          {!['standard', 'power', 'enterprise', 'team'].includes(item.id) && <Button variant="critical" onClick={() => void act(`/tiers/${encoded(item.id)}`, 'DELETE', undefined, `Delete tier ${item.name} and reassign its users and teams?`)}>Delete</Button>}
        </div></td></tr>)}
      </Table>
    </>}
    {tab === 'mail' && mail && <>
      <section className="admin-section"><h3>Mail configuration</h3>
        <form className="admin-form" onSubmit={submit((f) => void act('/mail/config', 'POST', { host: value(f, 'host'), port: Number(value(f, 'port')), user: value(f, 'user'), pass: value(f, 'pass'), from: value(f, 'from'), secure: f.has('secure') }))}>
          <label className="typst-label">SMTP host<input className="typst-input" name="host" defaultValue={mail.host} /></label><label className="typst-label">Port<input className="typst-input" type="number" name="port" defaultValue={mail.port} required /></label>
          <label className="typst-label">Username<input className="typst-input" name="user" defaultValue={mail.user} /></label><label className="typst-label">Password<input className="typst-input" type="password" name="pass" placeholder={mail.hasPassword ? 'Configured; leave blank to keep' : ''} autoComplete="new-password" /></label>
          <label className="typst-label">From<input className="typst-input" name="from" defaultValue={mail.from} /></label><label className="typst-label">Secure<input name="secure" type="checkbox" defaultChecked={mail.secure} /></label><Button type="submit">Save settings</Button>
        </form>
        <form className="admin-form" onSubmit={submit((f) => void act('/mail/test', 'POST', { to: value(f, 'to') }))}><label className="typst-label">Test recipient<input className="typst-input" type="email" name="to" required /></label><Button type="submit">Send test email</Button></form>
      </section>
      <section className="admin-section"><h3>Outbox</h3><Button onClick={() => void act('/mail/logs', 'DELETE', undefined, 'Clear all mail logs?')}>Clear outbox</Button></section>
      <Table headings={['Recipient', 'Subject', 'Status', 'Actions']}>{logs.map((log) => <tr key={log.id}><td>{log.recipient}</td><td>{log.subject}</td><td>{log.status} {log.error}</td><td><div className="admin-actions">
        <Button onClick={() => void act(`/mail/logs/${encoded(String(log.id))}/resend`, 'POST')}>Resend</Button>{log.link && <a href={log.link}>Open link</a>}
      </div></td></tr>)}</Table>
    </>}
    {tab === 'integrations' && <>
      <section className="admin-section"><h3>OAuth providers</h3><p>Callback URL: {window.location.origin}/oauth/callback</p>
        {Object.keys(oauth).length > 0 && <form className="admin-form" onSubmit={submit((f) => void act('/oauth/config', 'POST', Object.fromEntries(providers.map((provider) => [provider, {
          clientId: value(f, `${provider}_id`), clientSecret: value(f, `${provider}_secret`), ...(provider === 'gitlab' ? { host: value(f, 'gitlab_host') } : {}),
        }]))))}>
          <div className="admin-provider-grid">{providers.map((provider) => <fieldset key={provider}><legend>{provider} — {oauth[provider]?.status || 'loading'}</legend>
            {oauth[provider]?.error && <p className="admin-message">{oauth[provider].error}</p>}
            {provider === 'gitlab' && <label className="typst-label">Host<input className="typst-input" name="gitlab_host" defaultValue={oauth.gitlab?.host || 'https://gitlab.com'} /></label>}
            <label className="typst-label">Client ID<input className="typst-input" name={`${provider}_id`} defaultValue={oauth[provider]?.clientId || ''} /></label>
            <label className="typst-label">Client secret<input className="typst-input" type="password" name={`${provider}_secret`} placeholder={oauth[provider]?.hasSecret ? 'Configured; leave blank to keep' : ''} autoComplete="new-password" /></label>
          </fieldset>)}</div>
          <Button type="submit">Save and verify</Button>
        </form>}
      </section>
      <section className="admin-section"><h3>Connections</h3>
        <Table headings={['User', 'Email', 'Provider', 'Account', 'Actions']}>{connections.map((connection) => <tr key={connection.id}><td>{connection.user_name}</td><td>{connection.user_email}</td><td>{connection.provider}</td><td>{connection.username}</td><td><Button onClick={() => void act(`/connections/${encoded(connection.id)}`, 'DELETE', undefined, 'Disconnect this account?')}>Disconnect</Button></td></tr>)}</Table>
      </section>
    </>}
    {tab === 'audit' && <Table headings={['Date', 'Action', 'User', 'IP', 'Details']}>{audit.map((entry) => <tr key={entry.id}><td>{new Date(entry.created).toLocaleString()}</td><td>{entry.action}</td><td>{entry.user_id || 'System'}</td><td>{entry.ip || '—'}</td><td>{entry.detail ? JSON.stringify(entry.detail) : '—'}</td></tr>)}</Table>}
  </>;
}
