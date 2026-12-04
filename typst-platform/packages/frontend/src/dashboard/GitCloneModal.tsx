import type React from 'react';
import { useState, useEffect } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '../components/Button.js';
import { Modal } from '../components/Modal.js';
import { graphqlRequest } from '../lib/graphql.js';
import '../components/Modal.css';

export interface GitCloneModalProps {
  isOpen: boolean;
  provider: 'github' | 'gitlab';
  folderId?: string | null;
  teamId?: string;
  onClose: () => void;
  onCloned: (projectId: string) => void;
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
 * "Start from GitHub / GitLab": create a project from a repository of the caller's connected account.
 * The repository's files are cloned server-side (`createProject(vcs: …)`), so the project starts as the
 * repository is, and is connected to it for push/pull.
 */
export const GitCloneModal: React.FC<GitCloneModalProps> = ({
  isOpen,
  provider,
  folderId,
  teamId,
  onClose,
  onCloned,
}) => {
  const [connections, setConnections] = useState<VcsConnection[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [projectName, setProjectName] = useState('');
  const [branch, setBranch] = useState('main');
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const backend = provider.toUpperCase();
  const connection = connections.find((c) => c.backend === backend);
  const isGitHub = provider === 'github';

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedRepo('');
    setProjectName('');
    setBranch('main');
    setCloning(false);
    graphqlRequest<{ user: { vcs: VcsConnection[] } }>(
      'UserIntegrationsQuery',
      `query UserIntegrationsQuery { user { vcs { id backend userName repositories { id owner name defaultRef } } } }`,
    )
      .then((res) => {
        if (cancelled) return;
        if (res.errors?.length) throw new Error(res.errors[0].message);
        setConnections(res.data?.user?.vcs ?? []);
      })
      .catch((err: any) => setError(err.message || 'Could not load your repositories.'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [isOpen, reloadNonce]);

  if (!isOpen) return null;

  const repos = connection?.repositories ?? [];

  const handleRepoChange = (repoPath: string) => {
    setSelectedRepo(repoPath);
    const name = repoPath.split('/')[1];
    const repo = repos.find((r) => `${r.owner}/${r.name}` === repoPath);
    if (name) setProjectName(name);
    if (repo?.defaultRef) setBranch(repo.defaultRef);
  };

  const handleClone = async () => {
    if (!selectedRepo || !projectName.trim() || cloning) return;
    setCloning(true);
    setError(null);
    try {
      const res = await graphqlRequest<{ createProject: { id: string; name: string } }>(
        'CreateProjectMutation',
        `mutation CreateProjectMutation($name: String!, $pinnedVersion: String, $folder: ID, $owner: ID, $vcs: VcsCloneConfig) {
          createProject(name: $name, pinnedVersion: $pinnedVersion, folder: $folder, owner: $owner, vcs: $vcs) { id name }
        }`,
        {
          name: projectName.trim(),
          pinnedVersion: '0.15.1',
          folder: folderId || undefined,
          owner: teamId,
          vcs: { vcs: backend, repository: selectedRepo, ref: branch.trim() || 'main', subdir: null },
        },
      );
      if (res.errors?.length) throw new Error(res.errors[0].message);
      const newProj = res.data?.createProject;
      if (newProj?.id) {
        onCloned(newProj.id);
        onClose();
      } else {
        throw new Error('Project creation failed: no project ID returned');
      }
    } catch (err: any) {
      setError(err.message || `Failed to clone from ${isGitHub ? 'GitHub' : 'GitLab'}`);
    } finally {
      setCloning(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title={`Start from ${isGitHub ? 'GitHub' : 'GitLab'}`}
      width={500}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={cloning}>
            Cancel
          </Button>
          {connection && (
            <Button variant="primary" onClick={handleClone} loading={cloning} disabled={!selectedRepo || !projectName.trim()}>
              {cloning ? (
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Loader2 size={14} className="spin" /> Cloning…
                </span>
              ) : (
                'Clone repository'
              )}
            </Button>
          )}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p className="modal-body-desc" style={{ margin: 0 }}>
          Clone a {isGitHub ? 'GitHub' : 'GitLab'} repository to create an editable, synchronized Typst project.
        </p>

        {loading ? (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-secondary)' }}>Loading your repositories…</div>
        ) : !connection ? (
          <>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
              No {isGitHub ? 'GitHub' : 'GitLab'} account is connected. Connect it first to clone a repository.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                const w = window.open(`/api/oauth/${provider}/authorize`, 'typst-oauth', 'width=600,height=700');
                if (!w) {
                  window.location.href = `/api/oauth/${provider}/authorize`;
                  return;
                }
                const timer = window.setInterval(() => {
                  if (w.closed) {
                    window.clearInterval(timer);
                    setReloadNonce((n) => n + 1);
                  }
                }, 400);
              }}
            >
              Connect {isGitHub ? 'GitHub' : 'GitLab'}
            </Button>
          </>
        ) : repos.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
            Your {isGitHub ? 'GitHub' : 'GitLab'} account has no repositories to clone.
          </p>
        ) : (
          <>
            <div className="modal-field">
              <label className="modal-label">Repository</label>
              <select
                className="typst-input"
                value={selectedRepo}
                onChange={(e) => handleRepoChange(e.target.value)}
                disabled={cloning}
                style={{ width: '100%' }}
              >
                <option value="">Choose a repository…</option>
                {repos.map((r) => (
                  <option key={r.id} value={`${r.owner}/${r.name}`}>
                    {r.owner}/{r.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="modal-grid-2">
              <div className="modal-field">
                <label htmlFor="repo-proj-name" className="modal-label">
                  Project Name
                </label>
                <input
                  id="repo-proj-name"
                  className="typst-input"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="My Repository Project"
                  required
                  disabled={cloning}
                />
              </div>
              <div className="modal-field">
                <label htmlFor="repo-branch" className="modal-label">
                  Branch
                </label>
                <input
                  id="repo-branch"
                  className="typst-input"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                  disabled={cloning}
                />
              </div>
            </div>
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