import type React from 'react';
import { useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';
import { graphqlRequest } from '../../lib/graphql.js';

/** The reference maps the provider's problems to these words (its Issues table). */
const VCS_FRIENDLY: Record<string, string> = {
  VCS_NO_CHANGES: 'Nothing to push.',
  VCS_OUT_OF_SYNC: 'You need to pull the latest changes before pushing.',
  VCS_NOT_FOUND: 'No version control system is configured for this project.',
  VCS_NO_ACCOUNT: 'Please connect your account in your personal settings first.',
  VCS_DISCONNECTED: 'The person that originally connected this project to a VCS no longer has access to the project.',
  VCS_LOCKED: 'Another operation is in progress. Try again in a few seconds.',
  VCS_REF_NOT_FOUND: 'The reference you want to pull from was not found.',
  VCS_UP_TO_DATE: 'Already up to date.',
  VCS_INVALID_MESSAGE: 'The message describing your change is not valid.',
  VCS_REPOSITORY_NAME_TOO_LONG: 'The repository name is too long.',
  VCS_BRANCH_NAME_TOO_LONG: 'The branch name is too long.',
  VCS_SUBDIRECTORY_PATH_TOO_LONG: 'The path of the selected subdirectory is too long.',
  VCS_SIZE_LIMIT: 'The changes are too large.',
  VCS_FILE_LIMIT_REACHED: 'Cannot pull because this project cannot fit this many files.',
  VCS_NOT_EMPTY: "Neither the directory you selected nor your project are empty. Please choose an empty directory.",
};

export interface VcsPushModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  branch?: string;
  onSuccess?: () => void;
  showToast?: (message: string, isError?: boolean) => void;
}

const LAST_COMMIT_EMAIL = 'typst:last-commit-email';

/**
 * The reference's VcsPushModal: a commit email (the caller's verified addresses, or a custom one)
 * and the commit message — its subject, then a longer body.
 */
export const VcsPushModal: React.FC<VcsPushModalProps> = ({ isOpen, onClose, projectId, branch = 'main', onSuccess, showToast }) => {
  const [emails, setEmails] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [customEmail, setCustomEmail] = useState('');
  const [useCustomEmail, setUseCustomEmail] = useState(false);
  const [message, setMessage] = useState('');
  const [isPushing, setIsPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setMessage('');
    setError(null);
    setIsPushing(false);
    graphqlRequest<{ user: { vcsEmails: string[] } }>('FetchVcsEmails', 'query FetchVcsEmails { user { vcsEmails } }')
      .then((res) => {
        const list = res.data?.user?.vcsEmails ?? [];
        setEmails(list);
        const saved = localStorage.getItem(LAST_COMMIT_EMAIL);
        if (saved && list.includes(saved)) setEmail(saved);
        else if (list.length) setEmail(list[0]);
      })
      .catch(() => {
        /* the commit can still go through; the provider picks the author */
      });
  }, [isOpen]);

  if (!isOpen) return null;

  const commitEmail = useCustomEmail ? customEmail : email;

  const handlePush = async () => {
    if (!message.trim()) {
      setError('Please describe your change.');
      return;
    }
    setIsPushing(true);
    setError(null);
    try {
      const res = await graphqlRequest<{ vcsPush: boolean }>(
        'VcsPushMutation',
        'mutation VcsPushMutation($project: ID!, $message: String!, $email: String) { vcsPush(project: $project, message: $message, email: $email) }',
        { project: projectId, message: message.trim(), email: commitEmail || undefined },
      );
      if (res.errors?.length) {
        const first = res.errors[0] ?? {};
        const code = Array.isArray(first.extensions?.code) ? first.extensions.code[0] : first.extensions?.code;
        const msg = first.message || VCS_FRIENDLY[code as string] || 'Failed to push changes.';
        setError(msg);
        showToast?.(msg, true);
      } else {
        if (commitEmail) localStorage.setItem(LAST_COMMIT_EMAIL, commitEmail);
        showToast?.('Pushed your changes.');
        onSuccess?.();
        onClose();
      }
    } catch (err: any) {
      const msg = err.message || 'Network error';
      setError(msg);
      showToast?.(`Failed to push changes: ${msg}`, true);
    } finally {
      setIsPushing(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Push your changes"
      width={480}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={isPushing}>
            Close
          </Button>
          <Button variant="primary" onClick={handlePush} loading={isPushing} disabled={!message.trim()}>
            {isPushing ? 'Pushing…' : 'Push'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Commit email */}
        <div>
          <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Commit email</label>
          <select
            className="typst-input"
            value={useCustomEmail ? 'custom' : email}
            onChange={(e) => {
              if (e.target.value === 'custom') setUseCustomEmail(true);
              else {
                setUseCustomEmail(false);
                setEmail(e.target.value);
              }
            }}
            style={{ width: '100%' }}
          >
            {emails.map((e) => (
              <option key={e} value={e}>{e}</option>
            ))}
            <option value="custom">Custom email</option>
          </select>
          {useCustomEmail && (
            <input
              type="email"
              className="typst-input"
              value={customEmail}
              onChange={(e) => setCustomEmail(e.target.value)}
              placeholder="you@example.com"
              style={{ width: '100%', marginTop: 6 }}
            />
          )}
        </div>

        {/* Commit message */}
        <div>
          <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Commit message</label>
          <textarea
            aria-label="commit-message"
            className="typst-input"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Description of what changed"
            style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
          />
          <p style={{ margin: '6px 0 0', fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Great messages are generally shorter than 50 characters. Use the box below if you need to write more details.
          </p>
        </div>

        <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
          Branch <code style={{ fontFamily: 'var(--monospace)' }}>{branch}</code>
        </div>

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