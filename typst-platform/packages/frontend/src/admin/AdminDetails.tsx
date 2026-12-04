import type React from 'react';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button.js';
import { Modal } from '../components/Modal.js';
import { Select } from '../components/Select.js';
import { adminApi, errorMessage } from './adminApi.js';

type QuotaFields = {
  custom_storage_mb?: number | null;
  custom_max_file_mb?: number | null;
  custom_max_projects?: number | null;
  custom_max_editors?: number | null;
  custom_rate_limit?: number | null;
};
export interface AdminUser extends QuotaFields {
  id: string;
  name: string;
  tier_id: string;
  avatar?: string | null;
  is_admin: boolean;
  disabled: boolean;
  created: number;
  quotas?: { tierName?: string; totalStorageMb?: number };
  emails: { id: string; address: string; verified: boolean; primary: boolean }[];
}
export interface ManagedProject {
  id: string;
  name: string;
  externalMembers?: { user: { id: string; name: string } | null }[];
  pendingInvitations?: { id: string; email: string }[];
}
export interface Tier {
  id: string;
  name: string;
  total_storage_mb: number;
  max_file_size_mb: number;
  max_active_projects: number;
  max_concurrent_editors: number;
  rate_limit_rpm: number;
}
export const quotaLabels = [
  ['custom_storage_mb', 'Storage (MB)'],
  ['custom_max_file_mb', 'Max file (MB)'],
  ['custom_max_projects', 'Max projects'],
  ['custom_max_editors', 'Max editors'],
  ['custom_rate_limit', 'Requests/min'],
] as const;

export function quotaBody(form: FormData) {
  return Object.fromEntries(quotaLabels.map(([key]) => {
    const value = String(form.get(key) ?? '').trim();
    return [key, value === '' ? null : Number(value)];
  }));
}

export function QuotaInputs({ values, tiers, tierId }: { values: QuotaFields; tiers: Tier[]; tierId: string }) {
  return <>
    <label className="typst-label">Tier<Select className="typst-input" name="tier_id" defaultValue={tierId} options={tiers.map((t) => ({ value: t.id, label: t.name }))} /></label>
    {quotaLabels.map(([key, label]) => <label className="typst-label" key={key}>{label}<input className="typst-input" type="number" name={key} defaultValue={values[key] ?? ''} placeholder="Tier default" /></label>)}
  </>;
}

type Session = { id: string; created?: number; last_seen?: number; ip?: string; user_agent?: string };
type TeamOption = { id: string; name: string };
type Props = {
  detail: { type: 'user' | 'project'; id: string };
  users: AdminUser[];
  projects: ManagedProject[];
  onChanged: () => Promise<void>;
  onClose: () => void;
};

export function AdminDetails({ detail, users, projects, onChanged, onClose }: Props) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [targetType, setTargetType] = useState<'user' | 'team'>('user');
  const user = users.find((item) => item.id === detail.id);
  const project = projects.find((item) => item.id === detail.id);
  const base = `/${detail.type === 'user' ? 'users' : 'projects'}/${encodeURIComponent(detail.id)}`;

  async function loadSessions() {
    setSessions((await adminApi<{ sessions: Session[] }>(`${base}/sessions`)).sessions);
  }
  useEffect(() => {
    const load = detail.type === 'user'
      ? Promise.all([adminApi<{ tiers: Tier[] }>('/tiers').then((r) => setTiers(r.tiers)), loadSessions()])
      : adminApi<{ teams: TeamOption[] }>('/teams').then((r) => setTeams(r.teams));
    load.catch((err) => setError(errorMessage(err)));
  }, [detail.id, detail.type]);

  async function act(path: string, method: string, body?: unknown, confirmMessage?: string) {
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    setError('');
    setNotice('');
    try {
      await adminApi(path, method, body);
      await onChanged();
      if (detail.type === 'user') await loadSessions();
      setNotice('Changes saved.');
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  const submit = (fn: (form: FormData) => void) => (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    fn(new FormData(event.currentTarget));
  };
  const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

  return <Modal open onClose={onClose} title={`Manage ${detail.type}: ${user?.name || project?.name || detail.id}`} width={760}>
    {error && <p className="admin-message" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {user && <>
      <section className="admin-section"><h3>Profile</h3>
        <form className="admin-form" key={user.name} onSubmit={submit((f) => void act(base, 'PATCH', { name: text(f, 'name') }))}>
          <label className="typst-label">Name<input className="typst-input" name="name" required defaultValue={user.name} /></label><Button type="submit">Save</Button>
        </form>
        <form className="admin-form" onSubmit={(event) => {
          event.preventDefault();
          const file = (event.currentTarget.elements.namedItem('avatar') as HTMLInputElement).files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onerror = () => setError('Could not read the avatar image.');
          reader.onload = () => void act(`${base}/avatar`, 'POST', { dataUrl: reader.result });
          reader.readAsDataURL(file);
        }}>
          <label className="typst-label">Avatar<input className="typst-input" name="avatar" type="file" accept="image/png,image/jpeg,image/webp" required /></label>
          <Button type="submit">Upload</Button>
          <Button type="button" onClick={() => void act(`${base}/avatar`, 'DELETE')}>Remove avatar</Button>
        </form>
      </section>
      <section className="admin-section"><h3>Emails</h3>
        {user.emails.map((email) => <div className="admin-actions" key={email.id}>
          <span>{email.address} {email.primary ? '(primary)' : ''} {email.verified ? '(verified)' : '(unverified)'}</span>
          {!email.verified && <><Button onClick={() => void act(`${base}/emails/${encodeURIComponent(email.id)}/verify`, 'POST')}>Verify</Button>
            <Button onClick={() => void act(`${base}/emails/${encodeURIComponent(email.id)}/resend`, 'POST')}>Resend verification</Button></>}
          {!email.primary && <><Button onClick={() => void act(`${base}/emails/${encodeURIComponent(email.id)}/primary`, 'POST')}>Make primary</Button>
            <Button variant="critical" onClick={() => void act(`${base}/emails/${encodeURIComponent(email.id)}`, 'DELETE', undefined, `Remove ${email.address}?`)}>Remove</Button></>}
        </div>)}
        {user.emails.length > 1 && <form className="admin-form" onSubmit={submit((f) => {
          const primary = user.emails.find((email) => email.primary);
          if (primary) void act(`${base}/emails/${encodeURIComponent(primary.id)}?newPrimaryId=${encodeURIComponent(text(f, 'replacement'))}`, 'DELETE', undefined, `Remove primary email ${primary.address}?`);
        })}>
          <label className="typst-label">Replacement primary email<Select className="typst-input" name="replacement" required defaultValue="" options={[{ value: '', label: 'Select email', disabled: true }, ...user.emails.filter((email) => !email.primary).map((email) => ({ value: email.id, label: email.address }))]} /></label>
          <Button type="submit" variant="critical">Remove primary email</Button>
        </form>}
        <form className="admin-form" onSubmit={submit((f) => void act(`${base}/emails`, 'POST', { address: text(f, 'address'), verified: f.has('verified') }))}>
          <label className="typst-label">New email<input className="typst-input" type="email" name="address" required /></label>
          <label className="typst-label"><span>Mark verified</span><input name="verified" type="checkbox" /></label><Button type="submit">Add email</Button>
        </form>
      </section>
      <section className="admin-section"><h3>Tier and quota overrides</h3>
        {tiers.length > 0 && <form className="admin-form" key={`${user.id}-${user.tier_id}`} onSubmit={submit((f) => void act(`${base}/quota`, 'PATCH', { tier_id: text(f, 'tier_id'), ...quotaBody(f) }))}>
          <QuotaInputs values={user} tiers={tiers} tierId={user.tier_id} /><Button type="submit">Save quotas</Button>
        </form>}
      </section>
      <section className="admin-section"><h3>Security and sessions</h3>
        <form className="admin-form" onSubmit={submit((f) => void act(`${base}/reset-password`, 'POST', { password: text(f, 'password') }, 'Reset password and revoke this user’s sessions?'))}>
          <label className="typst-label">New password<input className="typst-input" type="password" name="password" minLength={8} required autoComplete="new-password" /></label><Button type="submit">Reset password</Button>
        </form>
        <div className="admin-actions">
          <Button onClick={() => void act(`${base}/clear-mfa`, 'POST', undefined, 'Clear multi-factor authentication?')}>Clear MFA</Button>
          <Button onClick={() => void act(`${base}/sessions`, 'DELETE', undefined, 'Revoke all sessions for this user?')}>Revoke all sessions</Button>
        </div>
        {sessions.map((session) => <div className="admin-actions" key={session.id}>
          <span>{session.ip || 'Unknown IP'} {session.user_agent || ''}</span>
          <Button onClick={() => void act(`${base}/sessions/${encodeURIComponent(session.id)}`, 'DELETE', undefined, 'Revoke this session?')}>Revoke</Button>
        </div>)}
      </section>
    </>}
    {project && <>
      <section className="admin-section"><h3>Project</h3>
        <form className="admin-form" key={project.name} onSubmit={submit((f) => void act(base, 'PATCH', { name: text(f, 'name') }))}>
          <label className="typst-label">Name<input className="typst-input" name="name" defaultValue={project.name} required /></label><Button type="submit">Rename</Button>
        </form>
        <form className="admin-form" onSubmit={submit((f) => void act(`${base}/transfer`, 'POST', { targetType, targetId: text(f, 'targetId') }, 'Transfer ownership of this project?'))}>
          <label className="typst-label">Owner type<Select className="typst-input" value={targetType} onChange={(v) => setTargetType(v as 'user' | 'team')} options={[{ value: 'user', label: 'User' }, { value: 'team', label: 'Team' }]} /></label>
          <label className="typst-label">New owner<Select className="typst-input" name="targetId" key={targetType} required defaultValue="" options={[{ value: '', label: 'Select owner', disabled: true }, ...(targetType === 'user' ? users : teams).map((item) => ({ value: item.id, label: item.name }))]} /></label>
          <Button type="submit">Transfer ownership</Button>
        </form>
        <Button variant="critical" onClick={async () => {
          if (!window.confirm(`Permanently delete ${project.name}?`)) return;
          try { await adminApi(base, 'DELETE'); await onChanged(); onClose(); } catch (err) { setError(errorMessage(err)); }
        }}>Delete project</Button>
      </section>
      <section className="admin-section"><h3>Project sharing</h3>
        {(project.externalMembers || []).map((member) => member.user && <div className="admin-actions" key={member.user.id}>
          <span>{member.user.name}</span><Button onClick={() => void act(`${base}/members/${encodeURIComponent(member.user!.id)}`, 'DELETE', undefined, `Remove ${member.user!.name} from the project?`)}>Remove</Button>
        </div>)}
        {(project.pendingInvitations || []).map((invitation) => <div className="admin-actions" key={invitation.id}>
          <span>{invitation.email} (pending)</span><Button onClick={() => void act(`${base}/invitations/${encodeURIComponent(invitation.id)}`, 'DELETE', undefined, 'Revoke this invitation?')}>Revoke</Button>
        </div>)}
      </section>
    </>}
  </Modal>;
}
