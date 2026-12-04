import React, { useState, useEffect } from 'react';
import type { PrivatePackage } from '@typst/shared';
import { Button } from '../components/Button.js';
import { Badge } from '../components/Badge.js';
import { Avatar } from '../components/Avatar.js';
import { Modal } from '../components/Modal.js';
import { Input } from '../components/Input.js';
import { SettingsPageHeader, SettingsTabs, type AdminSection } from '../components/SettingsTabs.js';
import { adminApi, errorMessage } from './adminApi.js';
import type { ManagementTab } from './AdminManagement.js';
import type { AdminUser } from './AdminDetails.js';
// The heavier admin sections load only when their tab is open, so /admin/users
// never pays for the team/invitation/audit tables or the font manager.
const AdminManagement = React.lazy(() => import('./AdminManagement.js').then((m) => ({ default: m.AdminManagement })));
const AdminDetails = React.lazy(() => import('./AdminDetails.js').then((m) => ({ default: m.AdminDetails })));
const AdminFonts = React.lazy(() => import('./AdminFonts.js').then((m) => ({ default: m.AdminFonts })));
import './Admin.css';
import '../components/Controls.css';
import '../dashboard/Dashboard.css';

export interface AdminProject {
  id: string;
  name: string;
  owner: { id: string; name: string; email?: string };
  created: number;
  modified: number;
  files_count: number;
  total_size: number;
}

export interface AdminProps {
  activeTab: AdminSection;
  onBackToDashboard: () => void;
  onTeamsChanged: () => void;
}

interface AdminAuditLog {
  id: number;
  user_id: string | null;
  action: string;
  ip: string | null;
  created: number;
}
interface AdminOverview {
  totals: { users: number; admins: number; sessions: number; tokens: number };
  recent_audit: AdminAuditLog[];
}
export const Admin: React.FC<AdminProps> = ({ activeTab, onBackToDashboard, onTeamsChanged }) => {
  const [detail, setDetail] = useState<{ type: 'user' | 'project'; id: string } | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [packages, setPackages] = useState<PrivatePackage[]>([]);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);

  // Search filter & pagination
  const [search, setSearch] = useState('');
  const [usersHasMore, setUsersHasMore] = useState(false);
  const [projectsHasMore, setProjectsHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // User creation modal
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserIsAdmin, setNewUserIsAdmin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);

  const loadTabPage = async (tab: string, offset: number, query: string, append: boolean) => {
    const qParam = query.trim() ? `&q=${encodeURIComponent(query.trim())}` : '';
    if (tab === 'users') {
      const res = await adminApi<{ users: AdminUser[]; hasMore?: boolean }>(`/users?limit=50&offset=${offset}${qParam}`);
      setUsers((prev) => (append ? [...prev, ...(res.users ?? [])] : (res.users ?? [])));
      setUsersHasMore(Boolean(res.hasMore));
    } else if (tab === 'projects') {
      const res = await adminApi<{ projects: AdminProject[]; hasMore?: boolean }>(`/projects?limit=50&offset=${offset}${qParam}`);
      setProjects((prev) => (append ? [...prev, ...(res.projects ?? [])] : (res.projects ?? [])));
      setProjectsHasMore(Boolean(res.hasMore));
    } else if (tab === 'packages') {
      const res = await adminApi<{ packages: PrivatePackage[] }>('/packages');
      if (res?.packages) setPackages(res.packages);
    }
  };

  const fetchAdminData = async () => {
    try {
      const [ovRes] = await Promise.all([
        adminApi<AdminOverview>('/overview'),
        loadTabPage(activeTab, 0, search, false),
      ]);
      if (ovRes) {
        setOverview(ovRes);
        if (ovRes.recent_audit) setAuditLogs(ovRes.recent_audit);
      }
    } catch (error) {
      setStatusNotice(`Could not load administration data: ${errorMessage(error)}`);
    }
  };

  useEffect(() => {
    fetchAdminData();
  }, [activeTab, search]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Typst-Preflight': 'true' },
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPassword,
          is_admin: newUserIsAdmin,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to create user');
      setCreateModalOpen(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserIsAdmin(false);
      fetchAdminData();
    } catch (err) {
      setErrorMsg(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAdmin = async (userId: string, currentAdmin: boolean) => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Typst-Preflight': 'true' },
        body: JSON.stringify({ is_admin: !currentAdmin }),
      });
      if (!res.ok) throw new Error((await res.json()).error?.message || 'Could not change administrator access.');
      fetchAdminData();
    } catch (e) {
      setStatusNotice(errorMessage(e));
    }
  };

  const handleToggleDisable = async (userId: string, currentDisabled: boolean) => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Typst-Preflight': 'true' },
        body: JSON.stringify({ disabled: !currentDisabled }),
      });
      if (!res.ok) throw new Error((await res.json()).error?.message || 'Could not change user status.');
      fetchAdminData();
    } catch (e) {
      setStatusNotice(errorMessage(e));
    }
  };

  const handleDeleteUser = (userId: string, userName: string) => {
    setDeleteTarget({ id: userId, name: userName });
  };

  const confirmDeleteUser = async () => {
    if (!deleteTarget) return;
    const { id } = deleteTarget;
    setDeleteTarget(null);
    try {
      const res = await fetch(`/api/admin/users/${id}`, {
        method: 'DELETE',
        headers: { 'X-Typst-Preflight': 'true' },
      });
      if (!res.ok) throw new Error((await res.json()).error?.message || 'Could not delete user.');
      fetchAdminData();
    } catch (e) {
      setStatusNotice(errorMessage(e));
    }
  };

  const handleVacuumDatabase = async () => {
    try {
      const res = await fetch('/api/admin/maintenance/vacuum', {
        method: 'POST',
        headers: { 'X-Typst-Preflight': 'true' },
      });
      if (res.ok) {
        setStatusNotice('SQLite database VACUUM complete. Indices optimized.');
        setTimeout(() => setStatusNotice(null), 5000);
      } else throw new Error((await res.json()).error?.message || 'Could not optimize the database.');
    } catch (e) {
      setStatusNotice(errorMessage(e));
    }
  };

  // Filtering
  const filteredUsers = users.filter(
    (u) =>
      u.name?.toLowerCase().includes(search.toLowerCase()) ||
      u.emails?.some((e) => e.address?.toLowerCase().includes(search.toLowerCase())),
  );

  const filteredProjects = projects.filter(
    (p) =>
      p.name?.toLowerCase().includes(search.toLowerCase()) ||
      p.owner?.name?.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="workspace-settings-page">
      <SettingsPageHeader />
      <SettingsTabs active={activeTab} />
      <main className="workspace-page-content dashboard-content">
          <div className="dashboard-title-row">
            <div className="dashboard-header-actions">
              <Button variant="secondary" onClick={onBackToDashboard}>
                Back to Projects
              </Button>
              {activeTab === 'users' && (
                <Button variant="primary" onClick={() => setCreateModalOpen(true)}>
                  + Create User
                </Button>
              )}
              {activeTab === 'system' && (
                <>
                  <Button variant="secondary" onClick={async () => {
                    try {
                      const result = await adminApi<{ remaining: number }>('/maintenance/prune-sessions', 'POST');
                      setStatusNotice(`Sessions pruned; ${result.remaining} remain.`);
                      await fetchAdminData();
                    } catch (error) { setStatusNotice(errorMessage(error)); }
                  }}>Prune sessions</Button>
                  <Button variant="secondary" onClick={handleVacuumDatabase}>Optimize DB (Vacuum)</Button>
                </>
              )}
            </div>
          </div>

          {/* Search Controls */}
          {(activeTab === 'users' || activeTab === 'projects') && (
            <div className="admin-search">
              <div className="dash-search-box">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <path d="M11.742 10.344a6.5 6.5 0 1 0-1.397 1.398h-.001c.03.04.062.078.098.115l3.85 3.85a1 1 0 0 0 1.415-1.414l-3.85-3.85a1.007 1.007 0 0 0-.115-.1zM12 6.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z" />
                </svg>
                <input
                  type="text"
                  className="dash-search-input"
                  aria-label={`Search ${activeTab}`}
                  placeholder={`Search ${activeTab}…`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>
          )}
          {/* TAB 1: ACCOUNTS SPREADSHEET */}
          {activeTab === 'users' && (
            <div className="spreadsheet-card">
              <table className="spreadsheet-table">
                <thead>
                  <tr>
                    <th style={{ width: 220 }}>User / Display Name</th>
                    <th style={{ width: 220 }}>Primary Email</th>
                    <th style={{ width: 120 }}>Status</th>
                    <th style={{ width: 140 }}>Tier &amp; Quotas</th>
                    <th style={{ width: 110 }}>Created</th>
                    <th style={{ width: 180, textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => {
                    const primaryEmail =
                      u.emails?.find((e) => e.primary)?.address || u.emails?.[0]?.address || 'No email';
                    return (
                      <tr key={u.id} className="spreadsheet-row">
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <Avatar name={u.name} size={28} url={u.avatar ?? undefined} />
                            <div>
                              <strong style={{ color: 'var(--text-primary)' }}>{u.name}</strong>
                              <div
                                style={{ fontSize: 11, fontFamily: 'var(--monospace)', color: 'var(--text-secondary)' }}
                              >
                                {u.id}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span style={{ fontFamily: 'var(--monospace)', fontSize: 12.5 }}>{primaryEmail}</span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            {u.is_admin ? <Badge variant="brand">Admin</Badge> : <Badge variant="default">User</Badge>}
                            {u.disabled ? <Badge variant="danger">Disabled</Badge> : <Badge variant="ok">Active</Badge>}
                          </div>
                        </td>
                        <td>
                          <Badge variant="brand">{u.quotas?.tierName ?? u.tier_id}</Badge>
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {u.quotas?.totalStorageMb ?? '—'} MB limit
                          </div>
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {new Date(u.created).toLocaleDateString()}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                            <Button variant="subtle" size="sm" onClick={() => setDetail({ type: 'user', id: u.id })}>Manage</Button>
                            <Button variant="subtle" size="sm" onClick={() => handleToggleAdmin(u.id, u.is_admin)}>
                              {u.is_admin ? 'Demote' : 'Promote'}
                            </Button>
                            <Button variant="subtle" size="sm" onClick={() => handleToggleDisable(u.id, u.disabled)}>
                              {u.disabled ? 'Enable' : 'Disable'}
                            </Button>
                            <Button variant="critical" size="sm" onClick={() => handleDeleteUser(u.id, u.name)}>
                              Delete
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {usersHasMore && (
                <div style={{ padding: '12px 16px', textAlign: 'center' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={loadingMore}
                    onClick={async () => {
                      setLoadingMore(true);
                      try { await loadTabPage('users', users.length, search, true); } finally { setLoadingMore(false); }
                    }}
                  >
                    {loadingMore ? 'Loading…' : 'Load more users'}
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: PROJECTS SPREADSHEET */}
          {activeTab === 'projects' && (
            <div className="spreadsheet-card">
              <table className="spreadsheet-table">
                <thead>
                  <tr>
                    <th style={{ width: 240 }}>Project Name</th>
                    <th style={{ width: 180 }}>Owner</th>
                    <th style={{ width: 120 }}>Files Count</th>
                    <th style={{ width: 130 }}>Total Size</th>
                    <th style={{ width: 140 }}>Last Modified</th>
                    <th style={{ width: 100, textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProjects.map((p) => (
                    <tr key={p.id} className="spreadsheet-row">
                      <td>
                        <strong style={{ color: 'var(--text-primary)' }}>{p.name}</strong>
                        <div style={{ fontSize: 11, fontFamily: 'var(--monospace)', color: 'var(--text-secondary)' }}>
                          {p.id}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Avatar name={p.owner?.name || 'User'} size={20} />
                          <span>{p.owner?.name || 'User'}</span>
                        </div>
                      </td>
                      <td>
                        {p.files_count} file{p.files_count === 1 ? '' : 's'}
                      </td>
                      <td style={{ fontFamily: 'var(--monospace)' }}>{(p.total_size / 1024).toFixed(1)} KB</td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {new Date(p.modified).toLocaleDateString()}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <Button variant="subtle" size="sm" onClick={() => window.open(`/project/${p.id}`, '_blank')}>
                          Open
                        </Button>
                        <Button variant="subtle" size="sm" onClick={() => setDetail({ type: 'project', id: p.id })}>
                          Manage
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {projectsHasMore && (
                <div style={{ padding: '12px 16px', textAlign: 'center' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={loadingMore}
                    onClick={async () => {
                      setLoadingMore(true);
                      try { await loadTabPage('projects', projects.length, search, true); } finally { setLoadingMore(false); }
                    }}
                  >
                    {loadingMore ? 'Loading…' : 'Load more projects'}
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: PACKAGES SPREADSHEET */}
          {activeTab === 'packages' && (
            <div className="spreadsheet-card">
              <table className="spreadsheet-table">
                <thead>
                  <tr>
                    <th>Package Identifier</th>
                    <th>Latest Version</th>
                    <th>Publisher</th>
                    <th>Entrypoint</th>
                    <th>Published At</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {packages.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-secondary)' }}
                      >
                        No private packages uploaded in this instance yet.
                      </td>
                    </tr>
                  ) : (
                    packages.map((pkg) => (
                      <tr key={pkg.id} className="spreadsheet-row">
                        <td>
                          <strong>@{pkg.name}</strong>
                        </td>
                        <td>
                          <Badge variant="brand">{pkg.version}</Badge>
                        </td>
                        <td>{pkg.owner_name || pkg.owner_id}</td>
                        <td style={{ fontFamily: 'var(--monospace)' }}>{pkg.entrypoint || 'lib.typ'}</td>
                        <td>{new Date(pkg.created).toLocaleDateString()}</td>
                        <td><Button variant="critical" size="sm" onClick={async () => {
                          if (!window.confirm(`Delete package ${pkg.name} ${pkg.version}?`)) return;
                          try { await adminApi(`/packages/${encodeURIComponent(pkg.id)}`, 'DELETE'); await fetchAdminData(); }
                          catch (error) { setStatusNotice(errorMessage(error)); }
                        }}>Delete</Button></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB 3B: FONTS */}
          {activeTab === 'fonts' && (
            <React.Suspense fallback={<div className="typst-boot-splash" />}>
              <AdminFonts search={search} />
            </React.Suspense>
          )}

          {/* TAB 4: SYSTEM METRICS & AUDIT LOGS */}
          {activeTab === 'system' && overview && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
              {/* Metric Cards Grid */}
              <div className="system-metrics-grid">
                <div className="metric-card">
                  <div className="metric-label">Registered Accounts</div>
                  <div className="metric-value">{overview.totals?.users ?? users.length}</div>
                  <div className="metric-sub">
                    <Badge variant="brand">{overview.totals?.admins ?? 0} admins</Badge>
                  </div>
                </div>

                <div className="metric-card">
                  <div className="metric-label">Active Collaborative Projects</div>
                  <div className="metric-value">{projects.length}</div>
                  <div className="metric-sub">Projects on this instance</div>
                </div>

                <div className="metric-card">
                  <div className="metric-label">Concurrent Active Sessions</div>
                  <div className="metric-value">{overview.totals?.sessions ?? 0}</div>
                  <div className="metric-sub">Active sessions</div>
                </div>

                <div className="metric-card">
                  <div className="metric-label">Personal Access Tokens</div>
                  <div className="metric-value">{overview.totals?.tokens || 0}</div>
                  <div className="metric-sub">Bearer authenticated CLI &amp; API keys</div>
                </div>
              </div>

              {/* Audit Logs Spreadsheet */}
              <div>
                <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600 }}>Security Audit Trail</h3>
                <div className="spreadsheet-card">
                  <table className="spreadsheet-table">
                    <thead>
                      <tr>
                        <th style={{ width: 140 }}>Event ID</th>
                        <th style={{ width: 180 }}>Action</th>
                        <th style={{ width: 220 }}>Actor User ID</th>
                        <th style={{ width: 140 }}>Client IP</th>
                        <th>Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.slice(0, 15).map((log) => (
                        <tr key={log.id} className="spreadsheet-row">
                          <td style={{ fontFamily: 'var(--monospace)', fontSize: 11.5 }}>#{log.id}</td>
                          <td>
                            <code style={{ fontSize: 11.5 }}>{log.action}</code>
                          </td>
                          <td style={{ fontFamily: 'var(--monospace)', fontSize: 11.5 }}>
                            {log.user_id || 'System / Anonymous'}
                          </td>
                          <td style={{ fontFamily: 'var(--monospace)', fontSize: 12 }}>{log.ip || '—'}</td>
                          <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {new Date(log.created).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
          {(['teams', 'invitations', 'mail', 'quotas', 'integrations', 'audit'] as string[]).includes(activeTab) && (
            <React.Suspense fallback={<div className="typst-boot-splash" />}>
              <AdminManagement tab={activeTab as ManagementTab} users={users} projects={projects} onChanged={async () => {
                await fetchAdminData();
                if (activeTab === 'teams' || activeTab === 'invitations') onTeamsChanged();
              }} />
            </React.Suspense>
          )}
        </main>

      {detail && (
        <React.Suspense fallback={null}>
          <AdminDetails detail={detail} users={users} projects={projects} onClose={() => setDetail(null)} onChanged={fetchAdminData} />
        </React.Suspense>
      )}

      {/* Modal for User Creation */}
      <Modal open={createModalOpen} onClose={() => setCreateModalOpen(false)} title="Create New Workspace User">
        <form onSubmit={handleCreateUser} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {errorMsg && (
            <div
              style={{
                color: 'var(--action-critical)',
                fontSize: 13,
                padding: '8px 12px',
                background: 'var(--layer-deletion)',
                borderRadius: 6,
              }}
            >
              {errorMsg}
            </div>
          )}
          <Input
            label="Full Name"
            placeholder="e.g. John Doe"
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            required
            autoFocus
          />
          <Input
            label="Email Address"
            type="email"
            placeholder="john@example.com"
            value={newUserEmail}
            onChange={(e) => setNewUserEmail(e.target.value)}
            required
          />
          <Input
            label="Initial Password"
            type="password"
            placeholder="At least 8 characters"
            value={newUserPassword}
            onChange={(e) => setNewUserPassword(e.target.value)}
            required
            minLength={8}
          />
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              fontSize: 13,
              userSelect: 'none',
            }}
          >
            <input type="checkbox" checked={newUserIsAdmin} onChange={(e) => setNewUserIsAdmin(e.target.checked)} />
            <span>Grant Administrator privileges</span>
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <Button variant="secondary" onClick={() => setCreateModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={submitting}>
              Create User
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete User"
        width={420}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="critical" onClick={() => void confirmDeleteUser()}>
              Delete
            </Button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          Are you sure you want to permanently delete user <strong>{deleteTarget?.name}</strong>? This will delete all
          user sessions and data.
        </p>
      </Modal>

      {statusNotice ? (
        <div
          role="status"
          style={{
            position: 'fixed',
            bottom: 20,
            right: 20,
            background: 'var(--layer-2, #26231c)',
            color: 'var(--text-primary, #fff)',
            border: '1px solid var(--border-secondary)',
            borderRadius: 6,
            padding: '10px 16px',
            fontSize: 13,
            zIndex: 1000,
          }}
        >
          {statusNotice}
        </div>
      ) : null}
    </div>
  );
};
