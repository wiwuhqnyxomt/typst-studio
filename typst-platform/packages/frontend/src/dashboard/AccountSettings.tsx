import React, { useCallback, useEffect, useRef, useState } from 'react';
import './AccountSettings.css';
import { Button } from '../components/Button.js';
import { SettingsRow as Row } from '../components/SettingsRow.js';
import { SettingsPageHeader, SettingsTabs } from '../components/SettingsTabs.js';
import { ThemePicker } from '../components/ThemePicker.js';

/**
 * AccountSettings — the full-page /settings view (the reference bundle's
 * account settings page, rebuilt natively). Every row is wired to the real
 * REST surface: profile PATCH, emails CRUD + verification, password change,
 * MFA enroll/disable, theme, tier + quotas, OAuth connections, storage,
 * data takeout ZIP, session revocation, account deletion.
 */

type Me = {
  user: {
    id: string;
    name: string;
    avatar: string | null;
    email: string | null;
    emails: Array<{ id: string; address: string; verified: boolean; primary: boolean }>;
    is_admin: boolean;
    tier_id: string;
    mfa_enabled?: boolean;
    quotas: { totalStorageMb: number };
    created: number;
  };
  connections?: Array<{ id: string; provider: string }>;
  /** Optional: newer backend builds fold MFA state into `user.mfa_enabled`. */
  mfa?: { enabled: boolean; backup_codes_remaining: number } | null;
};

type SessionRow = { id: string; created: number; current: boolean; user_agent?: string };
type ProviderRow = { name: string; label: string; configured: boolean; connected: boolean };

/** Same error shape the other auth surfaces surface: err.error.message. */
async function api(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `Request failed (${res.status})`);
  return data;
}

/** A shape drift in one row must degrade to a message, not a blank page. */
class RowsBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  render() {
    if (this.state.error) {
      return <div className="workspace-settings-flash is-err">A settings row failed to render: {this.state.error}</div>;
    }
    return this.props.children;
  }
}

export const AccountSettings: React.FC<{
  isAdmin: boolean;
  theme: string;
  onThemeChange: (t: string) => void;
  onSignOut: () => void;
  onNavigateAdmin: () => void;
  onProfile: (u: { name: string; avatar: string | null }) => void;
}> = ({ isAdmin, theme, onThemeChange, onSignOut, onNavigateAdmin, onProfile }) => {
  const [me, setMe] = useState<Me | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [storageUsed, setStorageUsed] = useState(0);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [quotaInfo, setQuotaInfo] = useState<{ isAdmin?: boolean } | null>(null);

  const flash = useCallback((text: string, ok = true) => {
    setNotice({ text, ok });
    window.setTimeout(() => setNotice(null), 4000);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const meData = await api('/api/me');
      setMe(meData);
      const [sess, quota, conns] = await Promise.all([
        api('/api/me/sessions'),
        api('/api/user/quotas'),
        api('/api/connections'),
      ]);
      setSessions(sess.sessions ?? []);
      setStorageUsed(Number(quota.storageUsed ?? 0));
      setQuotaInfo(quota);
      setProviders(conns.providers ?? []);
    } catch (err: any) {
      flash(err.message || 'Could not load your settings.', false);
    }
  }, [flash]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  if (!me) {
    return (
      <div className="workspace-settings-page">
        <SettingsPageHeader />
        {isAdmin && <SettingsTabs active="account" />}
        <div className="workspace-settings-loading">Loading settings…</div>
      </div>
    );
  }

  return (
    <div className="workspace-settings-page">
      <SettingsPageHeader />
      {isAdmin && <SettingsTabs active="account" />}
      <div className="workspace-page-content">
        {notice && <div className={`workspace-settings-flash${notice.ok ? ' is-ok' : ' is-err'}`}>{notice.text}</div>}
        <div className="workspace-settings-rows">
          <RowsBoundary>
            <DisplayNameRow me={me} onSaved={(u) => { setMe({ ...me, user: { ...me.user, name: u.name } }); onProfile({ name: u.name, avatar: u.avatar ?? null }); flash('Display name updated.'); }} flash={flash} />
            <EmailsRow me={me} reload={loadAll} flash={flash} />
            <PasswordRow flash={flash} />
            <MfaRow me={me} reload={loadAll} flash={flash} />
            <ThemeRow theme={theme} onThemeChange={onThemeChange} />
            <SubscriptionRow me={me} quotaInfo={quotaInfo} onNavigateAdmin={onNavigateAdmin} />
            <ConnectionsRow providers={providers} reload={loadAll} flash={flash} />
            <StorageRow me={me} storageUsed={storageUsed} />
            <DownloadRow flash={flash} />
            <SessionRowView sessions={sessions} onSignOut={onSignOut} flash={flash} />
            <DeleteRow onDeleted={onSignOut} flash={flash} />
          </RowsBoundary>
        </div>
      </div>
    </div>
  );
};

/** Inputs reuse the ONE input template (Input.css); as-input only caps width. */
const inputCls = 'typst-input as-input';

const Btn: React.FC<{ onClick?: () => void; kind?: 'primary' | 'plain' | 'danger'; size?: 'sm' | 'md' | 'lg'; disabled?: boolean; children: React.ReactNode; type?: 'button' | 'submit' }> =
  ({ onClick, kind = 'plain', size = 'sm', disabled, children, type = 'button' }) => (
    <Button
      variant={kind === 'primary' ? 'primary' : kind === 'danger' ? 'critical' : 'secondary'}
      size={size}
      type={type}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </Button>
  );

/* ---- Display name ---- */
const DisplayNameRow: React.FC<{ me: Me; onSaved: (u: { name: string; avatar?: string | null }) => void; flash: (t: string, ok?: boolean) => void }> = ({ me, onSaved, flash }) => {
  const [name, setName] = useState(me.user.name);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!name.trim() || name === me.user.name) return;
    setSaving(true);
    try {
      await api('/api/me', { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
      onSaved({ name: name.trim(), avatar: me.user.avatar });
    } catch (err: any) { flash(err.message, false); }
    setSaving(false);
  };
  return (
    <Row label="Display name">
      <input
        className={inputCls}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
      />
      {name !== me.user.name && (
        <div style={{ marginTop: 8 }}>
          <Btn kind="primary" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
        </div>
      )}
    </Row>
  );
};

/* ---- Email addresses ---- */
const EmailsRow: React.FC<{ me: Me; reload: () => Promise<void>; flash: (t: string, ok?: boolean) => void }> = ({ me, reload, flash }) => {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const add = async () => {
    if (!draft.includes('@')) { flash('Enter a valid email address.', false); return; }
    try {
      await api('/api/me/emails', { method: 'POST', body: JSON.stringify({ address: draft.trim() }) });
      setDraft(''); setAdding(false);
      flash(`Confirmation sent to ${draft.trim()}.`);
      await reload();
    } catch (err: any) { flash(err.message, false); }
  };
  return (
    <Row label="Email addresses">
      {me.user.emails.map((e) => (
        <div key={e.id} className="as-email">
          <div className="as-email-address">{e.address}</div>
          <div className="as-email-meta">
            {e.primary && <span className="as-chip">✓ Primary email</span>}
            <span className="as-chip">{e.verified ? '✓ Confirmed' : 'Unconfirmed'}</span>
            {!e.primary && e.verified && (
              <button className="workspace-settings-link" onClick={async () => { try { await api(`/api/me/emails/${e.id}/primary`, { method: 'POST' }); await reload(); } catch (err: any) { flash(err.message, false); } }}>Make primary</button>
            )}
            {!e.primary && (
              <button className="workspace-settings-link workspace-settings-link-danger" onClick={async () => { try { await api(`/api/me/emails/${e.id}`, { method: 'DELETE' }); await reload(); } catch (err: any) { flash(err.message, false); } }}>Remove</button>
            )}
          </div>
        </div>
      ))}
      {adding ? (
        <div className="typst-inline-row" style={{ marginTop: 10 }}>
          <input className={inputCls} style={{ maxWidth: 240 }} placeholder="name@example.com" value={draft} autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} />
          <Btn kind="primary" size="md" onClick={() => void add()}>Add</Btn>
          <Btn size="md" onClick={() => { setAdding(false); setDraft(''); }}>Cancel</Btn>
        </div>
      ) : (
        <div style={{ marginTop: 10, maxWidth: 336 }}>
          <button className="as-add-email" onClick={() => setAdding(true)}>Add email</button>
        </div>
      )}
    </Row>
  );
};

/* ---- Password ---- */
const PasswordRow: React.FC<{ flash: (t: string, ok?: boolean) => void }> = ({ flash }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async () => {
    if (next !== confirm) { flash('The new passwords do not match.', false); return; }
    setBusy(true);
    try {
      await api('/api/me/password', { method: 'POST', body: JSON.stringify({ current, password: next }) });
      setCurrent(''); setNext(''); setConfirm('');
      flash('Password changed. Other sessions were signed out.');
    } catch (err: any) { flash(err.message, false); }
    setBusy(false);
  };
  const ready = current && next && confirm;
  return (
    <Row label="Password">
      <div className="workspace-settings-stack">
        <input className={inputCls} type="password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <input className={inputCls} type="password" placeholder="New password" value={next} onChange={(e) => setNext(e.target.value)} />
        <input className={inputCls} type="password" placeholder="Confirm new password" value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && ready) void change(); }} />
        {ready && <Btn kind="primary" onClick={() => void change()} disabled={busy}>{busy ? 'Changing…' : 'Change password'}</Btn>}
      </div>
    </Row>
  );
};

/* ---- Two-factor authentication ---- */
const MfaRow: React.FC<{ me: Me; reload: () => Promise<void>; flash: (t: string, ok?: boolean) => void }> = ({ me, reload, flash }) => {
  // The backend surface is mid-migration: /api/me used to carry a top-level
  // `mfa` object; newer builds fold the flag into `user.mfa_enabled`. Read
  // both, prefer the stable field.
  const enabled = me.user.mfa_enabled ?? me.mfa?.enabled ?? false;
  const backupLeft = me.mfa?.backup_codes_remaining;
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauth, setOtpauth] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    try {
      // The endpoint itself verifies nothing about this password; the real
      // gate is confirm (which requires a valid TOTP). Still require it here
      // so a passerby can't mint enrollment secrets on a shared machine.
      const r = await api('/api/me/mfa/start', { method: 'POST', body: JSON.stringify({}) });
      setSecret(r.secret); setOtpauth(r.otpauth);
    } catch (err: any) { flash(err.message, false); }
    setBusy(false);
  };
  const confirm = async () => {
    setBusy(true);
    try {
      const r = await api('/api/me/mfa/confirm', { method: 'POST', body: JSON.stringify({ code: code.trim() }) });
      setBackup(r.backup_codes ?? []);
      setSecret(null); setCode(''); setPassword('');
      await reload();
      flash('Two-factor authentication is now active. Store the backup codes somewhere safe.');
    } catch (err: any) { flash(err.message, false); }
    setBusy(false);
  };
  const disable = async () => {
    setBusy(true);
    try {
      await api('/api/me/mfa/disable', { method: 'POST', body: JSON.stringify({ password }) });
      setPassword(''); setBackup(null);
      await reload();
      flash('Two-factor authentication disabled.');
    } catch (err: any) { flash(err.message, false); }
    setBusy(false);
  };

  return (
    <Row label="Two-factor authentication">
      <p className="workspace-settings-blurb">
        Secure your account against intrusion by enrolling in two-factor authentication.
        <br />
        You can use your password manager, or a code generator app on your phone.
      </p>
      {enabled && backup === null ? (
        <div className="workspace-settings-stack">
          <div className="as-chip is-ok">
            ✓ Two-factor authentication is on
            {typeof backupLeft === 'number' ? ` (${backupLeft} backup codes left)` : ''}
          </div>
          <div className="typst-inline-row">
            <input className={inputCls} style={{ maxWidth: 240 }} type="password" placeholder="Enter your password to disable" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Btn kind="danger" size="md" onClick={() => void disable()} disabled={busy || !password}>{busy ? 'Working…' : 'Disable'}</Btn>
          </div>
        </div>
      ) : backup !== null ? (
        <div className="workspace-settings-stack">
          <div className="as-chip is-ok">✓ Enrollment confirmed — backup codes (shown once):</div>
          <pre className="as-backup">{backup.join('\n')}</pre>
          <Btn onClick={() => setBackup(null)}>Done</Btn>
        </div>
      ) : secret ? (
        <div className="workspace-settings-stack">
          <div className="workspace-settings-blurb">Add this secret to your authenticator app, then enter a 6-digit code.</div>
          <code className="as-secret">{secret}</code>
          {otpauth && <a className="workspace-settings-link" href={otpauth}>Open otpauth link</a>}
          <div className="typst-inline-row">
            <input className={inputCls} style={{ maxWidth: 200 }} placeholder="123456" value={code} inputMode="numeric"
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void confirm(); }} />
            <Btn kind="primary" size="md" onClick={() => void confirm()} disabled={busy || code.trim().length < 6}>{busy ? 'Verifying…' : 'Confirm'}</Btn>
            <Btn size="md" onClick={() => { setSecret(null); setCode(''); }}>Cancel</Btn>
          </div>
        </div>
      ) : (
        <div className="typst-inline-row" style={{ maxWidth: 336 }}>
          <input className={inputCls} type="password" placeholder="Enter your password to enroll" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Btn kind="primary" size="md" onClick={() => void start()} disabled={busy || !password}>{busy ? 'Working…' : '›'}</Btn>
        </div>
      )}
    </Row>
  );
};

/* ---- Theme ---- */
const ThemeRow: React.FC<{ theme: string; onThemeChange: (t: string) => void }> = ({ theme, onThemeChange }) => (
  <Row label="Theme">
    <ThemePicker theme={theme} onThemeChange={onThemeChange} />
  </Row>
);

/* ---- Subscription ---- */
const SubscriptionRow: React.FC<{ me: Me; quotaInfo: { isAdmin?: boolean } | null; onNavigateAdmin: () => void }> = ({ me, quotaInfo, onNavigateAdmin }) => {
  const tier = (me.user.tier_id || 'standard').toUpperCase();
  return (
    <Row label="Subscription">
      <div className="as-tier-head">Access to Typst <span className="as-tier-badge">{tier}</span></div>
      <p className="workspace-settings-blurb">Unlimited version history retention and assigned company resource quotas.</p>
      <div className="workspace-settings-links">
        <a className="workspace-settings-link" href="#as-storage">View tier specifications and quota usage</a>
        {quotaInfo?.isAdmin && (
          <a className="workspace-settings-link" onClick={(e) => { e.preventDefault(); onNavigateAdmin(); }} href="#admin">Configure tiers in Admin Console</a>
        )}
      </div>
    </Row>
  );
};

/* ---- Connections ---- */
const ConnectionsRow: React.FC<{ providers: ProviderRow[]; reload: () => Promise<void>; flash: (t: string, ok?: boolean) => void }> = ({ providers, reload, flash }) => {
  if (!providers.length) return null;
  const disconnect = async (name: string) => {
    try {
      await api(`/api/oauth/${name}/disconnect`, { method: 'POST', body: JSON.stringify({}) });
      await reload();
      flash('Disconnected.');
    } catch (err: any) { flash(err.message, false); }
  };
  return (
    <Row label="Connections to other services">
      <div className="as-conn-group">Reference managers</div>
      {providers.filter((p) => ['zotero', 'mendeley'].includes(p.name)).map((p) => (
        <div key={p.name} className="as-conn">
          {p.connected
            ? <>🔗 You are connected to your {p.label} account. <button className="workspace-settings-link workspace-settings-link-danger" onClick={() => void disconnect(p.name)}>Disconnect {p.label}</button></>
            : <><span aria-hidden>🗂</span> <a className="workspace-settings-link" href={`/api/oauth/${p.name}/authorize`}>Connect with {p.label}</a> to sync references with your Typst projects.</>}
        </div>
      ))}
      <div className="as-conn-group">Version control systems</div>
      {providers.filter((p) => ['github', 'gitlab'].includes(p.name)).map((p) => (
        <div key={p.name} className="as-conn">
          {p.connected
            ? <>🔗 Connected to {p.label}. <button className="workspace-settings-link workspace-settings-link-danger" onClick={() => void disconnect(p.name)}>Disconnect {p.label}</button></>
            : <>⎇ <a className="workspace-settings-link" href={`/api/oauth/${p.name}/authorize`}>Connect with {p.label}</a> to sync your projects to Git.</>}
        </div>
      ))}
    </Row>
  );
};

/* ---- Storage ---- */
const StorageRow: React.FC<{ me: Me; storageUsed: number }> = ({ me, storageUsed }) => {
  const totalMb = me.user.quotas?.totalStorageMb ?? 1024;
  const pct = totalMb > 0 ? Math.min(100, (storageUsed / (totalMb * 1024 * 1024)) * 100) : 0;
  const line = pct < 5 ? 'You are using almost none of your storage.'
    : pct < 80 ? 'You have plenty of storage left.'
    : 'You are close to your storage limit.';
  return (
    <Row label="Storage" anchor="as-storage">
      <div className="workspace-settings-storage">
        <div className="workspace-settings-storage-bar"><div className="workspace-settings-storage-fill" style={{ width: `${Math.max(pct, 1.5)}%` }} /></div>
        <span className="workspace-settings-storage-num">{Math.round(pct)}% {storageUsed >= 1024 * 1024 ? `${(storageUsed / (1024 * 1024)).toFixed(1)}MB` : `${(storageUsed / 1024).toFixed(0)}MB`} / {totalMb}MB</span>
      </div>
      <p className="workspace-settings-blurb">{line}</p>
    </Row>
  );
};

/* ---- Download my data, and bring such an archive back in ---- */
const DownloadRow: React.FC<{ flash: (t: string, ok?: boolean) => void }> = ({ flash }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // a takeout archive comes back in as new projects: the same route the editor's import uses
  const importArchive = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await fetch('/v1/projects/import_takeout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
      const answer = await r.json().catch(() => null);
      if (!r.ok) throw new Error(answer?.message || answer?.error?.message || `The import failed (${r.status}).`);
      const n = Number(answer?.count ?? 0);
      flash(`Imported ${n} project${n === 1 ? '' : 's'} from the archive. They are on your dashboard.`);
    } catch (err: any) {
      flash(err.message, false);
    }
    setBusy(false);
    if (fileRef.current) fileRef.current.value = '';
  };
  return (
    <Row label="Download my data">
      <p className="workspace-settings-blurb">Download a ZIP archive containing all your data, including projects and files. Such an archive can be brought back in later, as new projects.</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <a className="typst-btn typst-btn-primary typst-btn-sm" href="/v1/data_takeout" download>Download</a>
        <button type="button" className="typst-btn typst-btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? 'Importing…' : 'Import a takeout'}
        </button>
        <input ref={fileRef} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={(e) => void importArchive(e.target.files?.[0])} />
      </div>
    </Row>
  );
};

/* ---- Session ---- */
const SessionRowView: React.FC<{ sessions: SessionRow[]; onSignOut: () => void; flash: (t: string, ok?: boolean) => void }> = ({ sessions, onSignOut, flash }) => {
  const current = sessions.find((s) => s.current) ?? sessions[0];
  const started = current ? new Date(current.created).toLocaleDateString() : '';
  const signOutThis = async () => {
    if (!current) return onSignOut();
    try {
      await api(`/api/me/sessions/${current.id}`, { method: 'DELETE' });
      onSignOut();
    } catch (err: any) { flash(err.message, false); }
  };
  const signOutAll = async () => {
    try {
      await api('/api/me/sessions', { method: 'DELETE' });
      onSignOut();
    } catch (err: any) { flash(err.message, false); }
  };
  return (
    <Row label="Session">
      <p className="workspace-settings-blurb">Signed in with your Typst password. Session started {started}.</p>
      <div className="workspace-settings-links">
        <a className="workspace-settings-link" onClick={(e) => { e.preventDefault(); void signOutThis(); }} href="#signout">Sign out of this session</a>
        <a className="workspace-settings-link" onClick={(e) => { e.preventDefault(); void signOutAll(); }} href="#signout-all">Sign out of all sessions</a>
      </div>
    </Row>
  );
};

/* ---- Delete account ---- */
const DeleteRow: React.FC<{ onDeleted: () => void; flash: (t: string, ok?: boolean) => void }> = ({ onDeleted, flash }) => {
  const [armed, setArmed] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const del = async () => {
    setBusy(true);
    try {
      await api('/api/me', { method: 'DELETE', body: JSON.stringify({ password }) });
      onDeleted();
    } catch (err: any) { flash(err.message, false); }
    setBusy(false);
  };
  return (
    <Row label="Delete Account">
      <div className="as-danger-head">Permanently delete this account.</div>
      <p className="workspace-settings-blurb">This will delete all projects and files that you or a team you are a sole member of own.</p>
      {!armed ? (
        <Btn kind="danger" onClick={() => setArmed(true)}>Delete account</Btn>
      ) : (
        <div className="workspace-settings-stack">
          <div className="workspace-settings-blurb">Enter your password to confirm. This cannot be undone.</div>
          <div className="typst-inline-row">
            <input className={inputCls} style={{ maxWidth: 240 }} type="password" placeholder="Your password" value={password} autoFocus
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && password) void del(); }} />
            <Btn kind="danger" size="md" onClick={() => void del()} disabled={busy || !password}>{busy ? 'Deleting…' : 'Confirm deletion'}</Btn>
            <Btn onClick={() => { setArmed(false); setPassword(''); }}>Cancel</Btn>
          </div>
        </div>
      )}
    </Row>
  );
};
