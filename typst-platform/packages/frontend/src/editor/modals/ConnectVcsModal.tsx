import type React from 'react';
import { useState, useEffect } from 'react';
import { AlertCircle } from 'lucide-react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Select.js';
import { graphqlRequest } from '../../lib/graphql.js';

export interface ConnectVcsModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  onSuccess?: () => void;
  showToast?: (message: string, isError?: boolean) => void;
}

interface VcsRepository {
  id: string;
  owner: string;
  name: string;
  defaultRef?: string | null;
}
interface VcsConnection {
  id: string;
  backend: string;
  userName: string;
  repositories: VcsRepository[];
}

/**
 * "Connect to a version control system": link this project to a repository of the caller's
 * connected GitHub/GitLab account, so it can be pushed to and pulled from. The repository is
 * chosen from the account's list, not typed by hand.
 */
export const ConnectVcsModal: React.FC<ConnectVcsModalProps> = ({
  isOpen,
  onClose,
  projectId,
  onSuccess,
  showToast,
}) => {
  const [connections, setConnections] = useState<VcsConnection[]>([]);
  const [loading, setLoading] = useState(false);
  const [provider, setProvider] = useState<'github' | 'gitlab'>('github');
  const [selectedRepo, setSelectedRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [subdir, setSubdir] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const openOAuthPopup = (targetProvider: 'github' | 'gitlab') => {
    const w = 600;
    const h = 700;
    const left = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    const popup = window.open(
      `/api/oauth/${targetProvider}/authorize`,
      'typst-oauth',
      `width=${w},height=${h},left=${left},top=${top},popup=yes`,
    );
    if (!popup) {
      window.location.href = `/api/oauth/${targetProvider}/authorize`;
      return;
    }
    const timer = window.setInterval(() => {
      if (popup.closed) {
        window.clearInterval(timer);
        setReloadNonce((n) => n + 1);
      }
    }, 500);
  };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedRepo('');
    setBranch('main');
    setSubdir('');
    setConnecting(false);
    graphqlRequest<{ user: { vcs: VcsConnection[] } }>(
      'UserIntegrationsQuery',
      `query UserIntegrationsQuery { user { vcs { id backend userName repositories { id owner name defaultRef } } } }`,
    )
      .then((res) => {
        if (cancelled) return;
        if (res.errors?.length) throw new Error(res.errors[0].message);
        const list = res.data?.user?.vcs ?? [];
        setConnections(list);
        if (!list.some((c) => c.backend === 'GITHUB') && list.some((c) => c.backend === 'GITLAB')) setProvider('gitlab');
      })
      .catch((err: any) => setError(err.message || 'Could not load your repositories.'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [isOpen, reloadNonce]);

  if (!isOpen) return null;

  const connection = connections.find((c) => c.backend === provider.toUpperCase());
  const repos = connection?.repositories ?? [];

  const handleRepoChange = (repoPath: string) => {
    setSelectedRepo(repoPath);
    const repo = repos.find((r) => `${r.owner}/${r.name}` === repoPath);
    if (repo?.defaultRef) setBranch(repo.defaultRef);
  };

  const handleConnect = async () => {
    if (!selectedRepo) {
      setError('Choose a repository to connect.');
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      const res = await graphqlRequest<{ connectVcs: { id: string } }>(
        'ConnectVcsMutation',
        `mutation ConnectVcsMutation($project: ID!, $config: VcsConfig!) {
          connectVcs(project: $project, config: $config) { id backend branch url }
        }`,
        {
          project: projectId,
          config: {
            vcs: provider.toUpperCase(),
            repository: selectedRepo,
            ref: branch.trim() || 'main',
            subdir: subdir.trim() ? subdir.trim() : null,
          },
        },
      );
      if (res.errors?.length) {
        const msg = res.errors[0]?.message || 'Failed to connect repository.';
        setError(msg);
        showToast?.(msg, true);
      } else {
        showToast?.(`Connected the project to ${selectedRepo}.`);
        onSuccess?.();
        onClose();
      }
    } catch (err: any) {
      const msg = err.message || 'Connection failed';
      setError(msg);
      showToast?.(msg, true);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Connect a VCS"
      width={480}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={connecting}>
            Cancel
          </Button>
          {connection && (
            <Button variant="primary" onClick={handleConnect} loading={connecting} disabled={!selectedRepo}>
              {connecting ? 'Connecting…' : 'Connect'}
            </Button>
          )}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {loading ? (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-secondary)' }}>Loading your repositories…</div>
        ) : connections.length === 0 ? (
          <>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
              No Git account is connected. Connect GitHub or GitLab first, then link a repository to this project.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant="secondary" onClick={() => openOAuthPopup('github')}>
                Connect GitHub
              </Button>
              <Button variant="secondary" onClick={() => openOAuthPopup('gitlab')}>
                Connect GitLab
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Provider tabs, one each — an unconnected service says so, in the reference's words */}
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant={provider === 'github' ? 'primary' : 'secondary'} onClick={() => { setProvider('github'); setSelectedRepo(''); }}>
                GitHub
              </Button>
              <Button variant={provider === 'gitlab' ? 'primary' : 'secondary'} onClick={() => { setProvider('gitlab'); setSelectedRepo(''); }}>
                GitLab
              </Button>
            </div>

            {!connection ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>You are not connected to this service.</p>
                <Button variant="secondary" onClick={() => openOAuthPopup(provider)}>
                  Connect {provider === 'github' ? 'GitHub' : 'GitLab'}
                </Button>
              </div>
            ) : (
            <div>
              <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                Repository
              </label>
              {repos.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                  This account has no repositories to connect.
                </p>
              ) : (
                <Select
                  options={repos.map((r) => ({ value: `${r.owner}/${r.name}`, label: `${r.owner}/${r.name}` }))}
                  value={selectedRepo}
                  onChange={handleRepoChange}
                  placeholder="Choose a repository…"
                  disabled={connecting}
                  style={{ width: '100%' }}
                />
              )}
            </div>
            )}

            {connection && (
            <div className="modal-grid-2">
              <div>
                <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                  Branch
                </label>
                <input
                  type="text"
                  className="typst-input"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                  Subdirectory (optional)
                </label>
                <input
                  type="text"
                  className="typst-input"
                  value={subdir}
                  onChange={(e) => setSubdir(e.target.value)}
                  placeholder="/"
                />
              </div>
            </div>
            )}
          </>
        )}

        {error && (
          <div className="modal-error-banner" role="alert">
            <AlertCircle size={14} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
};