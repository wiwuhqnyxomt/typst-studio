import type React from 'react';
import { useState, useEffect } from 'react';
import type { Folder } from '@typst/shared';
import { Avatar } from '../components/Avatar.js';
import { Modal } from '../components/Modal.js';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import { Select } from '../components/Select.js';

export interface CreateFolderModalProps {
  isOpen: boolean;
  folders: Folder[];
  currentFolderId?: string | null;
  onClose: () => void;
  onCreate: (name: string, parentId?: string | null) => Promise<void>;
}

export const CreateFolderModal: React.FC<CreateFolderModalProps> = ({
  isOpen,
  folders,
  currentFolderId,
  onClose,
  onCreate,
}) => {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string | null>(currentFolderId || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setName('');
      setParentId(currentFolderId || null);
      setError(null);
    }
  }, [isOpen, currentFolderId]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!name.trim()) {
      setError('Please enter a folder name.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await onCreate(name.trim(), parentId);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to create folder');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Create New Folder"
      width={420}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => handleSubmit()} disabled={loading || !name.trim()}>
            {loading ? 'Creating...' : 'Create Folder'}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6, color: 'var(--text-primary)' }}>
            Folder Name
          </label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Research Papers, Thesis, Templates"
            autoFocus
            disabled={loading}
          />
        </div>

        <div>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6, color: 'var(--text-primary)' }}>
            Destination
          </label>
          <Select
            value={parentId || ''}
            onChange={(v) => setParentId(v ? v : null)}
            style={{
              width: '100%',
              height: 32,
              padding: '0 8px',
              borderRadius: 4,
              border: '1px solid var(--border-input)',
              background: 'var(--layer-1)',
              color: 'var(--text-primary)',
              fontSize: 12.5,
            }}
            disabled={loading}
            options={[
              { value: '', label: 'Root (All Projects)' },
              ...folders.map((f) => ({ value: f.id, label: `📁 ${f.name}` })),
            ]}
          />
        </div>

        {error && (
          <div style={{ color: 'var(--text-critical)', fontSize: 12 }}>
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
};

export interface RenameFolderModalProps {
  isOpen: boolean;
  folder: { id: string; name?: string | null } | null;
  title?: string;
  placeholder?: string;
  onClose: () => void;
  onRename: (id: string, newName: string) => Promise<void>;
}

export const RenameFolderModal: React.FC<RenameFolderModalProps> = ({
  isOpen,
  folder,
  title = 'Rename Folder',
  placeholder = 'New folder name',
  onClose,
  onRename,
}) => {
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (folder) {
      setName(folder.name || '');
      setError(null);
    }
  }, [folder]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!folder || !name.trim()) return;
    setLoading(true);
    setError(null);
    try {
      await onRename(folder.id, name.trim());
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to rename folder');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      width={400}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => handleSubmit()} disabled={loading || !name.trim() || name === folder?.name}>
            {loading ? 'Saving...' : 'Rename'}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={placeholder}
          autoFocus
          disabled={loading}
        />
        {error && (
          <div style={{ color: 'var(--text-critical)', fontSize: 12 }}>
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
};

export interface MoveItemModalProps {
  isOpen: boolean;
  item: { id: string; name: string; isFolder?: boolean; currentFolderId?: string | null } | null;
  folders: Folder[];
  onClose: () => void;
  onMove: (itemId: string, destinationFolderId: string | null, isFolder?: boolean) => Promise<void>;
}

export const MoveItemModal: React.FC<MoveItemModalProps> = ({
  isOpen,
  item,
  folders,
  onClose,
  onMove,
}) => {
  const [destinationId, setDestinationId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (item) {
      setDestinationId(item.currentFolderId || null);
      setError(null);
    }
  }, [item]);

  const handleMove = async () => {
    if (!item) return;
    setLoading(true);
    setError(null);
    try {
      await onMove(item.id, destinationId, item.isFolder);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  if (!item) return null;

  // Filter out the folder itself and its descendants if moving a folder
  const availableFolders = item.isFolder
    ? folders.filter((f) => f.id !== item.id)
    : folders;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Move "${item.name}"`}
      width={420}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleMove} disabled={loading || destinationId === item.currentFolderId}>
            {loading ? 'Moving...' : 'Move Here'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <div className="modal-error-banner" role="alert" style={{ marginTop: 0 }}>{error}</div>}
        <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: 0 }}>
          Select destination folder for <strong>{item.name}</strong>:
        </p>

        <div
          style={{
            maxHeight: 220,
            overflowY: 'auto',
            border: '1px solid var(--border-secondary)',
            borderRadius: 4,
            background: 'var(--layer-1)',
            padding: 4,
          }}
        >
          <div
            onClick={() => setDestinationId(null)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 4,
              cursor: 'pointer',
              fontSize: 12.5,
              fontWeight: destinationId === null ? 600 : 400,
              background: destinationId === null ? 'var(--action-primary-hover-transparent)' : 'transparent',
              color: destinationId === null ? 'var(--action-primary)' : 'var(--text-primary)',
            }}
          >
            <span>📁</span>
            <span>Root (All Projects)</span>
          </div>

          {availableFolders.map((f) => {
            const isSelected = destinationId === f.id;
            return (
              <div
                key={f.id}
                onClick={() => setDestinationId(f.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 4,
                  cursor: 'pointer',
                  fontSize: 12.5,
                  fontWeight: isSelected ? 600 : 400,
                  background: isSelected ? 'var(--action-primary-hover-transparent)' : 'transparent',
                  color: isSelected ? 'var(--action-primary)' : 'var(--text-primary)',
                }}
              >
                <span>📁</span>
                <span>{f.name}</span>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};

export interface MoveWorkspaceModalProps {
  isOpen: boolean;
  item: { id: string; name: string; currentOwnerId: string | null } | null;
  currentUser: { id: string; name: string; avatarUrl?: string };
  teams: Array<{ id: string; name: string; avatar?: string | null }>;
  onClose: () => void;
  onMove: (projectId: string, ownerId: string | null) => Promise<void>;
}

export const MoveWorkspaceModal: React.FC<MoveWorkspaceModalProps> = ({
  isOpen,
  item,
  currentUser,
  teams,
  onClose,
  onMove,
}) => {
  const [selectedOwnerId, setSelectedOwnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (item) {
      setSelectedOwnerId(item.currentOwnerId);
      setError(null);
    }
  }, [item]);

  if (!item) return null;

  const handleMove = async () => {
    setLoading(true);
    setError(null);
    try {
      await onMove(item.id, selectedOwnerId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const options: Array<{ id: string | null; label: string; subtitle: string; name: string; avatar?: string }> = [
    {
      id: null,
      label: currentUser.name,
      subtitle: 'Personal workspace',
      name: currentUser.name,
      avatar: currentUser.avatarUrl,
    },
    ...teams.map((team) => ({
      id: team.id,
      label: team.name,
      subtitle: 'Team workspace',
      name: team.name,
      avatar: team.avatar ?? undefined,
    })),
  ];

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Move "${item.name}" to Workspace`}
      width={420}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleMove}
            disabled={loading || selectedOwnerId === item.currentOwnerId}
          >
            {loading ? 'Moving...' : 'Move Here'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <div className="modal-error-banner" role="alert" style={{ marginTop: 0 }}>{error}</div>}
        <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: 0 }}>
          Select destination workspace for <strong>{item.name}</strong>:
        </p>

        <div
          style={{
            maxHeight: 240,
            overflowY: 'auto',
            border: '1px solid var(--border-secondary)',
            borderRadius: 4,
            background: 'var(--layer-1)',
            padding: 4,
          }}
        >
          {options.map((opt) => {
            const isSelected = selectedOwnerId === opt.id;
            return (
              <div
                key={opt.id ?? 'personal'}
                onClick={() => setSelectedOwnerId(opt.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 4,
                  cursor: 'pointer',
                  fontSize: 12.5,
                  fontWeight: isSelected ? 600 : 400,
                  background: isSelected ? 'var(--action-primary-hover-transparent)' : 'transparent',
                  color: isSelected ? 'var(--action-primary)' : 'var(--text-primary)',
                }}
              >
                <Avatar name={opt.name} url={opt.avatar} size={24} />
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{opt.label}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 400 }}>{opt.subtitle}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};

export interface DeleteFolderModalProps {
  isOpen: boolean;
  folder: Folder | null;
  onClose: () => void;
  onConfirm: (id: string) => Promise<void>;
}

export const DeleteFolderModal: React.FC<DeleteFolderModalProps> = ({
  isOpen,
  folder,
  onClose,
  onConfirm,
}) => {
  const [loading, setLoading] = useState(false);

  const handleDelete = async () => {
    if (!folder) return;
    setLoading(true);
    try {
      await onConfirm(folder.id);
      onClose();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  if (!folder) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Delete folder "${folder.name}"?`}
      width={400}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="critical" onClick={handleDelete} disabled={loading}>
            {loading ? 'Deleting...' : 'Delete Folder'}
          </Button>
        </>
      }
    >
      <p style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--text-primary)', margin: 0 }}>
        Are you sure you want to delete <strong>{folder.name}</strong>? Any projects inside will be moved back to the root level.
      </p>
    </Modal>
  );
};
