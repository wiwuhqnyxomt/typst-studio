import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Select.js';
import { graphqlRequest } from '../../lib/graphql.js';

export interface InsertBibliographyModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  showToast?: (message: string, isError?: boolean) => void;
  /** The `.bib` file was created; the caller inserts `#bibliography("…")` for it. */
  onInsert: (bibFileName: string) => void;
}

interface Named { id: string; name: string; length?: number }
interface Manager {
  userName: string;
  collections: Named[];
  groups: Named[];
}
interface Integrations {
  zotero?: Manager | null;
  mendeley?: Manager | null;
}

type Provider = 'zotero' | 'mendeley';

const TERMS: Record<Provider, { collection: string; file: string; item: string; service: string; fileName: string }> = {
  zotero: { collection: 'collection', file: 'BibLaTeX', item: 'item', service: 'Zotero', fileName: 'zotero.bib' },
  mendeley: { collection: 'folder', file: 'BibTeX', item: 'document', service: 'Mendeley', fileName: 'mendeley.bib' },
};

/**
 * The reference's LiteratureSyncModal: "Sync literature with Zotero/Mendeley" — pick a group and
 * a collection/folder, name the `.bib` file, and it becomes a synced "magic file" (the server pulls
 * its BibTeX from the library and re-syncs it). When the manager is not connected, the modal is the
 * reference's connect step instead.
 */
export const InsertBibliographyModal: React.FC<InsertBibliographyModalProps> = ({
  isOpen,
  onClose,
  projectId,
  showToast,
  onInsert,
}) => {
  const [integrations, setIntegrations] = useState<Integrations | null>(null);
  const [loading, setLoading] = useState(false);
  const [provider, setProvider] = useState<Provider>('zotero');
  const [groupId, setGroupId] = useState('personal');
  const [collectionId, setCollectionId] = useState('all');
  const [fileName, setFileName] = useState('zotero.bib');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const terms = useMemo(() => TERMS[provider], [provider]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setGroupId('personal');
    setCollectionId('all');
    setCreating(false);
    graphqlRequest<{ user: Integrations }>(
      'UserIntegrationsQuery',
      // the reference's query shape: name + groups + collections (collections carry a length)
      'query UserIntegrationsQuery { user { zotero { userName collections { id name length } groups { id name } } mendeley { userName folders: collections { id name length } groups { id name } } } }',
    )
      .then((res) => {
        if (cancelled) return;
        if (res.errors?.length) throw new Error(res.errors[0].message);
        const u = res.data?.user ?? {};
        setIntegrations({ zotero: u.zotero ?? null, mendeley: u.mendeley ?? null });
        const start: Provider = u.zotero ? 'zotero' : u.mendeley ? 'mendeley' : 'zotero';
        setProvider(start);
        setFileName(TERMS[start].fileName);
      })
      .catch((err: any) => setError(err.message || 'Could not load your reference managers.'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const managers = integrations ?? {};
  const manager = provider === 'zotero' ? managers.zotero : managers.mendeley;
  const collections = manager?.collections ?? [];

  const groupOptions = [{ value: 'personal', label: 'Personal library' }, ...(manager?.groups ?? []).map((g) => ({ value: g.id, label: g.name }))];
  const collectionOptions = [{ value: 'all', label: `All ${terms.collection}s` }, ...collections.map((c) => ({ value: c.id, label: `${c.name}${typeof c.length === 'number' ? ` (${c.length})` : ''}` }))];

  const switchProvider = (p: Provider) => {
    setProvider(p);
    setGroupId('personal');
    setCollectionId('all');
    setFileName(TERMS[p].fileName);
  };

  const connect = () => {
    window.location.href = `/api/oauth/${provider}/authorize`;
  };

  const create = async () => {
    if (fileName.trim() && !fileName.trim().endsWith('.bib')) {
      setError('The bibliography file name must end in .bib.');
      return;
    }
    const magic =
      provider === 'zotero'
        ? { zotero: { group: groupId, collection: collectionId } }
        : { mendeley: { group: groupId, folder: collectionId } };
    setCreating(true);
    setError(null);
    try {
      const res = await graphqlRequest<{ createMagicFile: { id: string; name: string } }>(
        'CreateMagicFileMutation',
        'mutation CreateMagicFileMutation($projectId: ID!, $name: String!, $magic: MagicFileMagic!) {\n          createMagicFile(projectId: $projectId, name: $name, magic: $magic) { id name }\n        }',
        { projectId, name: fileName.trim() || TERMS[provider].fileName, magic },
      );
      if (res.errors?.length) throw new Error(res.errors[0].message);
      showToast?.(`Synced ${fileName.trim() || TERMS[provider].fileName}.`);
      onInsert(res.data?.createMagicFile?.name ?? fileName.trim() ?? TERMS[provider].fileName);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Could not create the bibliography.');
    } finally {
      setCreating(false);
    }
  };

  const description =
    `This creates a new ${terms.file} (.bib) file that automatically syncs with a ${terms.collection} in your ` +
    `${terms.service} account. The file will automatically update when you add, change or remove ${terms.item}s from your ${terms.service} library.`;

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title={`Sync literature with ${terms.service}`}
      width={480}
      footer={
        <CloseCreateButtons
          connected={Boolean(manager)}
          creating={creating}
          onClose={onClose}
          onCreate={create}
          disabled={loading || (Boolean(manager) && !fileName.trim())}
        />
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p className="modal-body-desc" style={{ margin: 0 }}>
          {description}
        </p>

        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'center', padding: 16, color: 'var(--text-secondary)' }}>
            <Loader2 size={16} className="spin" /> We are loading your library
          </div>
        ) : (
          <>
            {/* Manager tabs — always show both Zotero and Mendeley */}
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant={provider === 'zotero' ? 'primary' : 'secondary'} onClick={() => switchProvider('zotero')}>
                Zotero
              </Button>
              <Button variant={provider === 'mendeley' ? 'primary' : 'secondary'} onClick={() => switchProvider('mendeley')}>
                Mendeley
              </Button>
            </div>

            {!manager ? (
              <ConnectStep terms={terms} providers={[Boolean(managers.zotero), Boolean(managers.mendeley)]} onConnect={connect} onClose={onClose} />
            ) : (
              <>
                {/* Group */}
                <Field label="Group">
                  <Select
                    options={groupOptions}
                    value={groupId}
                    onChange={(val) => {
                      setGroupId(val);
                      setCollectionId('all');
                    }}
                    style={{ width: '100%' }}
                  />
                </Field>

                {/* Collection / Folder */}
                <Field label={terms.collection[0].toUpperCase() + terms.collection.slice(1)}>
                  <Select
                    options={collectionOptions}
                    value={collectionId}
                    onChange={setCollectionId}
                    style={{ width: '100%' }}
                  />
                </Field>

                {/* File name */}
                <Field label="File name">
                  <input type="text" className="typst-input" value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder={TERMS[provider].fileName} />
                </Field>
              </>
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

/** A `<label>` + content pair, matching the reference's field layout. */
const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div>
    <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>{label}</label>
    {children}
  </div>
);

/** The reference's connect step: a brief "what this does" and a connect button (an authorize redirect). */
const ConnectStep: React.FC<{ terms: (typeof TERMS)['zotero']; providers: [boolean, boolean]; onConnect: () => void; onClose: () => void }> = ({ terms, onConnect, onClose }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
      Connect your {terms.service} account to sync reference libraries into your projects as automatically-updating <code>.bib</code> files.
    </p>
    <div style={{ display: 'flex', gap: 8 }}>
      <Button variant="primary" onClick={onConnect}>Connect {terms.service}</Button>
      <Button variant="secondary" onClick={onClose}>Close</Button>
    </div>
  </div>
);

/** "Create & sync" / "Close", or just "Close" while not connected. */
const CloseCreateButtons: React.FC<{ connected: boolean; creating: boolean; onClose: () => void; onCreate: () => void; disabled?: boolean }> = ({ connected, creating, onClose, onCreate, disabled }) => (
  <>
    <Button variant="secondary" onClick={onClose} disabled={creating}>
      Close
    </Button>
    {connected && (
      <Button variant="primary" onClick={onCreate} loading={creating} disabled={disabled}>
        {creating ? 'Creating…' : 'Create & sync'}
      </Button>
    )}
  </>
);