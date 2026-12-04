import { Info, Plus, Trash2, X } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../components/Button';
import { ContextMenu } from '../components/ContextMenu';
import { Modal } from '../components/Modal';
import { Select } from '../components/Select';
import { TypstWasmCompiler } from './TypstWasmCompiler';
import {
  PACKAGE_CATEGORIES,
  PACKAGE_DISCIPLINES,
  compareVersions,
  listFolders,
  manifestIssues,
  readManifest,
  setManifestField,
  setManifestTemplate,
  setTemplateField,
  validateManifest,
} from './manifest';

const versionList = () => TypstWasmCompiler.COMPILER_VERSIONS.filter((v) => v !== 'dev');

const parseError = (text: string) => !/^\s*\[package\]\s*$/m.test(text);

interface ToolbarProps {
  manifest: string;
  files: string[];
  rich: boolean;
  onToggleRich: () => void;
  onPublish: () => void;
}

export const ManifestToolbar: React.FC<ToolbarProps> = ({ manifest, files, rich, onToggleRich, onPublish }) => {
  const errors = validateManifest(manifest, files, versionList());
  const tip = errors.length === 0 ? 'Publish a new release of this package' : errors.length === 1 ? errors[0] : `${errors[0]}, and more.`;
  return (
    <div className="manifest-toolbar">
      <div className="manifest-toolbar-actions">
        <Button size="sm" variant={rich ? 'primary' : 'secondary'} onClick={() => !rich && onToggleRich()}>
          Manifest editor
        </Button>
        <Button size="sm" variant={rich ? 'secondary' : 'primary'} onClick={() => rich && onToggleRich()}>
          Edit TOML
        </Button>
      </div>
      <span className="manifest-status" />
      <Button size="sm" variant="brand" disabled={errors.length > 0} title={tip} onClick={onPublish}>
        Publish
      </Button>
    </div>
  );
};

interface Release {
  name: string;
  version: string;
  updatedAt?: number;
}

interface FormProps {
  manifest: string;
  projectId: string;
  files: string[];
  folders: string[];
  inTeam?: boolean;
  releaseNonce?: number;
  onChange: (next: string) => void;
  onToggleRich: () => void;
  onCreateFolder: (path: string) => void;
  onCreateFile: (path: string, content: string) => Promise<void> | void;
  onDeleteRelease: (release: { name: string; version: string }) => Promise<void> | void;
}

const Hint: React.FC<{ text: string }> = ({ text }) => (
  <span className="settings-info-icon" title={text}>
    <Info size={13} />
  </span>
);

const Field: React.FC<{ label: string; hint?: string; error?: string; children: React.ReactNode }> = ({ label, hint, error, children }) => (
  <div className="settings-row">
    <label>
      {label}
      {hint && <Hint text={hint} />}
    </label>
    {children}
    {error && <span className="manifest-error">{error}</span>}
  </div>
);

const PillList: React.FC<{
  label: string;
  values: string[];
  options: Record<string, string>;
  onChange: (next: string[]) => void;
}> = ({ label, values, options, onChange }) => {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const remaining = Object.keys(options).filter((k) => !values.includes(k));
  return (
    <Field label={label}>
      <div className="settings-pills-row">
        {values.map((v) => (
          <span key={v} className={`manifest-pill${options[v] ? '' : ' is-error'}`} title={options[v] ? undefined : `"${v}" is not a valid value`}>
            {options[v] ?? v}
            <button type="button" aria-label={`Remove ${options[v] ?? v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              <X size={11} />
            </button>
          </span>
        ))}
        {remaining.length > 0 && (
          <button
            type="button"
            className="manifest-pill manifest-pill-add"
            aria-label={`Add ${label.toLowerCase()}`}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <Plus size={12} />
          </button>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={remaining.map((k) => ({
            label: options[k],
            onClick: () => {
              onChange([...values, k]);
              setMenu(null);
            },
          }))}
        />
      )}
    </Field>
  );
};

const categoryLabels = Object.fromEntries(Object.entries(PACKAGE_CATEGORIES).map(([k, v]) => [k, v.label]));
const sortedCategoryLabels = Object.fromEntries(Object.entries(categoryLabels).sort((a, b) => a[1].localeCompare(b[1])));

export const ManifestForm: React.FC<FormProps> = ({
  manifest,
  projectId,
  files,
  folders: explicitFolders,
  inTeam,
  releaseNonce,
  onChange,
  onToggleRich,
  onCreateFolder,
  onCreateFile,
  onDeleteRelease,
}) => {
  const m = useMemo(() => readManifest(manifest), [manifest]);
  const versions = useMemo(versionList, []);
  const issues = manifestIssues(manifest, files, versions);
  const [releases, setReleases] = useState<Release[]>([]);
  const [toDelete, setToDelete] = useState<Release | null>(null);
  const [lastGood, setLastGood] = useState(manifest);

  useEffect(() => {
    if (!parseError(manifest)) setLastGood(manifest);
  }, [manifest]);

  const loadReleases = useCallback(() => {
    fetch('/v1/package/local/index.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((all) => setReleases(Array.isArray(all) ? all.filter((p: any) => p._projectId === projectId) : []))
      .catch(() => setReleases([]));
  }, [projectId]);
  useEffect(() => {
    loadReleases();
  }, [loadReleases, releaseNonce]);

  const typFiles = files.filter((f) => f.endsWith('.typ'));
  const folders = listFolders(files, explicitFolders);
  const tpl = m.template;
  const tplDir = tpl?.path ?? '';
  const tplTypFiles = typFiles.filter((f) => f.startsWith(`${tplDir}/`)).map((f) => f.slice(tplDir.length + 1));
  const images = files.filter((f) => /\.(png|webp)$/i.test(f) && !f.startsWith(`${tplDir}/`));
  const compilerOptions = [...new Set([...versions, ...(m.compiler ? [m.compiler] : [])])].sort((a, b) => compareVersions(b, a));

  if (parseError(manifest)) {
    return (
      <div className="manifest-form">
        <section>
          <h2>Syntax error</h2>
          <p>There is a syntax error in your manifest file. You can edit it manually, or restore the last correct version.</p>
          <div className="manifest-toolbar-actions">
            <Button size="sm" disabled={lastGood === manifest} onClick={() => onChange(lastGood)}>
              Restore the previous version
            </Button>
            <Button size="sm" variant="primary" onClick={onToggleRich}>
              Edit the TOML file
            </Button>
          </div>
        </section>
      </div>
    );
  }

  const choose = (current: string, options: string[], onPick: (v: string) => void, invalid?: boolean) => (
    <Select
      className="settings-select"
      value={current}
      onChange={onPick}
      options={[
        ...(invalid && current ? [{ value: current, label: `${current} — error` }] : []),
        ...options.map((o) => ({ value: o, label: o })),
      ]}
    />
  );

  const toggleTemplate = (checked: boolean) => {
    if (!checked) return onChange(setManifestTemplate(manifest, false));
    const path = folders[0] ?? '';
    const entry = typFiles.find((f) => path && f.startsWith(`${path}/`))?.slice(path.length + 1) ?? '';
    onChange(setManifestTemplate(manifest, true, { path, entrypoint: entry, thumbnail: '' }));
  };

  const pickDir = (path: string) => {
    const entry = typFiles.find((f) => f.startsWith(`${path}/`))?.slice(path.length + 1) ?? '';
    onChange(setTemplateField(setTemplateField(manifest, 'path', path), 'entrypoint', entry));
  };

  const createFolder = () => {
    const name = window.prompt('Enter new folder name:', 'template')?.trim();
    if (!name) return;
    onCreateFolder(name);
    onChange(setTemplateField(setTemplateField(manifest, 'path', name), 'entrypoint', ''));
  };

  const createTemplateFile = () => {
    const path = `${tplDir}/main.typ`;
    onCreateFile(path, `#import "@local/${m.name}:${m.version}"\n\n`);
    onChange(setTemplateField(manifest, 'entrypoint', 'main.typ'));
  };

  return (
    <div className="manifest-form">
      <section>
        <h2>About your package</h2>
        <p>
          Edit the metadata of your package. You will be able to import values and functions from{' '}
          <code>
            @local/{m.name || 'name'}:{m.version || 'version'}
          </code>{' '}
          using the package import syntax in your other projects, once released.
        </p>
        <div className="manifest-name-version">
          <Field label="Package name" hint="Package names can only contain lower case letters, numbers, and hyphens." error={issues.name}>
            <input className="settings-input" value={m.name} onChange={(e) => onChange(setManifestField(manifest, 'name', e.target.value))} />
          </Field>
          <Field label="Version" hint="We recommend semantic versioning" error={issues.version}>
            <input className="settings-input" value={m.version} onChange={(e) => onChange(setManifestField(manifest, 'version', e.target.value))} />
          </Field>
        </div>
        <Field label="Description">
          <textarea
            className="settings-input"
            rows={3}
            placeholder="Briefly describe this package…"
            value={m.description}
            onChange={(e) => onChange(setManifestField(manifest, 'description', e.target.value))}
          />
        </Field>
        <Field label="Entrypoint" hint="All definitions exposed by this file can be imported by projects using this package." error={issues.entrypoint}>
          {choose(m.entrypoint, typFiles, (v) => onChange(setManifestField(manifest, 'entrypoint', v)), !typFiles.includes(m.entrypoint))}
        </Field>
        <PillList label="Categories" values={m.categories} options={sortedCategoryLabels} onChange={(v) => onChange(setManifestField(manifest, 'categories', v))} />
        <PillList label="Disciplines" values={m.disciplines} options={PACKAGE_DISCIPLINES} onChange={(v) => onChange(setManifestField(manifest, 'disciplines', v))} />
        <Field label="Minimum Typst version" error={issues.compiler}>
          <Select
            className="settings-select"
            value={m.compiler || 'all'}
            onChange={(v) => onChange(setManifestField(manifest, 'compiler', v === 'all' ? '' : v))}
            options={[
              ...compilerOptions.map((v) => ({ value: v, label: `Typst ${v}` })),
              { value: 'all', label: 'All versions / Unknown' },
            ]}
          />
        </Field>
        <label className="settings-checkbox-row">
          <input type="checkbox" checked={!!tpl} onChange={(e) => toggleTemplate(e.target.checked)} />
          <span>This package is a template.</span>
        </label>
        {tpl && (
          <>
            <Field label="Template directory" hint="The directory template contains the files that will be copied into a new project started using this template." error={issues.templatePath}>
              {folders.length > 0 ? (
                <Select
                  className="settings-select"
                  value={tplDir}
                  onChange={pickDir}
                  options={[
                    ...(!folders.includes(tplDir) ? [{ value: tplDir, label: `${tplDir || '—'} — error` }] : []),
                    ...folders.map((f) => ({ value: f, label: `${f}/` })),
                  ]}
                />
              ) : (
                <Button size="sm" variant="primary" onClick={createFolder}>
                  Create a folder
                </Button>
              )}
            </Field>
            <Field label="Template entrypoint" hint="This file will be previewed by default in a new project started using this template." error={issues.templateEntrypoint}>
              {tplTypFiles.length > 0 ? (
                choose(tpl.entrypoint, tplTypFiles, (v) => onChange(setTemplateField(manifest, 'entrypoint', v)), !tplTypFiles.includes(tpl.entrypoint))
              ) : (
                <Button size="sm" variant="primary" disabled={!tplDir} onClick={createTemplateFile}>
                  Create a Typst file
                </Button>
              )}
            </Field>
            <Field label="Template thumbnail" hint="PNG and WebP files in your project can be used as thumbnails." error={issues.templateThumbnail}>
              <Select
                className="settings-select"
                value={tpl.thumbnail}
                onChange={(v) => onChange(setTemplateField(manifest, 'thumbnail', v))}
                options={[
                  { value: '', label: 'Use project thumbnail' },
                  ...(tpl.thumbnail && !images.includes(tpl.thumbnail) ? [{ value: tpl.thumbnail, label: `${tpl.thumbnail} — error` }] : []),
                  ...images.map((f) => ({ value: f, label: f })),
                ]}
              />
            </Field>
          </>
        )}
      </section>
      <section>
        <h2>Releases</h2>
        <p>
          Releases of this project can be used in any project <strong>{inTeam ? 'in your team' : 'in your personal workspace'}</strong>. You can release new package versions or delete and replace old versions.
        </p>
        <p>When sharing a project with other users, you will be able to choose which of these packages you give them access to.</p>
        {releases.length === 0 ? (
          <p className="manifest-empty">This package has not been published yet. To use it in other projects, release a new version with the "Publish" button above.</p>
        ) : (
          <table className="manifest-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Version</th>
                <th>Released</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {releases.map((r) => (
                <tr key={`${r.name}-${r.version}`}>
                  <td>{r.name}</td>
                  <td>{r.version}</td>
                  <td>{r.updatedAt ? new Date(r.updatedAt * 1000).toLocaleString() : ''}</td>
                  <td>
                    <button type="button" className="manifest-icon-btn" title="Delete this version" aria-label="Delete this version" onClick={() => setToDelete(r)}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <Modal
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title={toDelete ? `Delete ${toDelete.name}:${toDelete.version}?` : ''}
        footer={
          <>
            <Button onClick={() => setToDelete(null)}>Cancel</Button>
            <Button
              variant="critical"
              onClick={async () => {
                if (toDelete) await onDeleteRelease(toDelete);
                setToDelete(null);
                loadReleases();
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        {toDelete && (
          <p>
            Are you sure you want to permanently delete <code>{toDelete.name}:{toDelete.version}</code>? This may break other projects that depend on this release.
          </p>
        )}
      </Modal>
    </div>
  );
};
