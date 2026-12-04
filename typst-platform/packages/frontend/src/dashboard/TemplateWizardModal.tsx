import type React from 'react';
import { useState, useEffect, useMemo } from 'react';
import { X, Search, Sliders, Layers } from 'lucide-react';
import type { PrivatePackage } from '@typst/shared';
import { Button } from '../components/Button.js';
import '../components/Modal.css';
import './TemplateWizardModal.css';
import { TemplateCreator } from './template-creator/TemplateCreator.js';
import { defaultConfig, generateTemplate, type DocConfig } from './template-creator/generator.js';

export interface TemplateItem {
  name: string;
  version: string;
  namespace?: string;
  description?: string;
  authors?: string[];
  license?: string;
  categories?: string[];
  disciplines?: string[];
  template?: {
    path: string;
    entrypoint: string;
    thumbnail?: string;
  };
  featured?: boolean;
  private?: boolean;
}

export interface TemplateWizardModalProps {
  isOpen: boolean;
  initialMode?: 'select' | 'create';
  localPackages?: PrivatePackage[];
  onClose: () => void;
  onCreate: (
    projectName: string,
    template?: { name: string; namespace: string; version: string },
    files?: Array<{ name: string; text: string }>
  ) => Promise<void>;
  initialSearch?: string;
  defaultUserName?: string;
  defaultUserEmail?: string;
}

const CATEGORIES = [
  { id: 'all', label: 'All templates' },
  { id: 'local', label: 'Local / Team' },
  { id: 'paper', label: 'Paper' },
  { id: 'presentation', label: 'Presentation' },
  { id: 'cv', label: 'CV & Resume' },
  { id: 'book', label: 'Book' },
  { id: 'report', label: 'Report' },
  { id: 'starter', label: 'Starter' },
];

export const TemplateWizardModal: React.FC<TemplateWizardModalProps> = ({
  isOpen,
  initialMode = 'select',
  localPackages,
  onClose,
  onCreate,
  initialSearch = '',
  defaultUserName = 'Author',
  defaultUserEmail = '',
}) => {
  const [mode, setMode] = useState<'select' | 'create'>(initialMode);

  // Gallery state
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [search, setSearch] = useState(initialSearch);
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateItem | null>(null);
  const [projectName, setProjectName] = useState('');
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [displayLimit, setDisplayLimit] = useState(60);
  const [failedThumbnails, setFailedThumbnails] = useState<Record<string, boolean>>({});

  // the custom template's document configuration (template-creator/generator.ts), as typst.app's creator keeps it
  const [docConfig, setDocConfig] = useState<DocConfig>(() => defaultConfig(defaultUserName, defaultUserEmail));

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
    }
  }, [isOpen, initialMode]);

  // Load templates catalog
  useEffect(() => {
    if (!isOpen) return;

    let unmounted = false;
    setLoading(true);

    Promise.all([
      fetch('https://packages.typst.org/preview/index.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      localPackages !== undefined
        ? Promise.resolve(localPackages)
        : fetch('/v1/package/local/index.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
    ]).then(([previewPkgs, localPkgs]) => {
      if (unmounted) return;

      const loaded: TemplateItem[] = [];

      if (Array.isArray(localPkgs)) {
        for (const p of localPkgs as any[]) {
          if (p.template || p.entrypoint || p.name) {
            loaded.push({
              name: p.name,
              version: p.version,
              namespace: 'local',
              description: p.description || 'Private template in your workspace',
              authors: p.authors || [],
              license: p.license,
              categories: p.categories?.length ? p.categories : ['starter'],
              template: p.template,
              private: true,
            });
          }
        }
      }

      if (Array.isArray(previewPkgs)) {
        for (const p of previewPkgs) {
          if (p.template) {
            loaded.push({
              name: p.name,
              version: p.version,
              namespace: 'preview',
              description: p.description,
              authors: p.authors,
              license: p.license,
              categories: p.categories || [],
              disciplines: p.disciplines || [],
              template: p.template,
              featured: Boolean(p.featured),
            });
          }
        }
      }

      setTemplates(loaded);
      if (loaded.length > 0 && !selectedTemplate) {
        const defaultChoice = loaded.find((t) => t.private) || loaded[0];
        setSelectedTemplate(defaultChoice);
        if (mode === 'select' && !projectName) {
          setProjectName(defaultChoice.name);
        }
      }
      setLoading(false);
    });

    return () => {
      unmounted = true;
    };
  }, [isOpen, localPackages]);

  const handleSelectTemplate = (t: TemplateItem) => {
    setSelectedTemplate(t);
    if (!projectName || projectName === selectedTemplate?.name) {
      setProjectName(t.name);
    }
  };

  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      const matchSearch =
        !search ||
        t.name.toLowerCase().includes(search.toLowerCase()) ||
        (t.description?.toLowerCase().includes(search.toLowerCase()));

      if (!matchSearch) return false;
      if (selectedCategory === 'all') return true;
      if (selectedCategory === 'local') return Boolean(t.private || t.namespace === 'local');

      const cats = (t.categories || []).map((c) => c.toLowerCase());
      if (selectedCategory === 'paper') {
        return cats.some((c) => c.includes('paper') || c.includes('academic') || c.includes('thesis'));
      }
      if (selectedCategory === 'presentation') {
        return cats.some((c) => c.includes('presentation') || c.includes('slide'));
      }
      if (selectedCategory === 'cv') {
        return cats.some((c) => c.includes('cv') || c.includes('resume'));
      }
      if (selectedCategory === 'book') {
        return cats.some((c) => c.includes('book'));
      }
      if (selectedCategory === 'report') {
        return cats.some((c) => c.includes('report'));
      }
      return cats.includes(selectedCategory);
    });
  }, [templates, search, selectedCategory]);

  const visibleTemplates = useMemo(() => {
    return filteredTemplates.slice(0, displayLimit);
  }, [filteredTemplates, displayLimit]);

  const handleCreate = async () => {
    const finalName = projectName.trim();
    if (!finalName) return;

    setCreating(true);
    setError(null);

    try {
      if (mode === 'create') {
        // the two files the creator makes of the document configuration
        const { main, styles } = generateTemplate(finalName, docConfig);
        await onCreate(finalName, undefined, [
          { name: 'main.typ', text: main },
          { name: 'template.typ', text: styles },
        ]);
      } else {
        if (!selectedTemplate) return;
        await onCreate(finalName, {
          name: selectedTemplate.name,
          namespace: selectedTemplate.namespace || 'preview',
          version: selectedTemplate.version,
        });
      }
      onClose();
    } catch (e: any) {
      setError(e.message || 'Failed to create project');
      setCreating(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="typst-modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="typst-modal-dialog twiz-dialog" onClick={(e) => e.stopPropagation()}>
        {/* Header with Mode Switcher */}
        <div className="twiz-header">
          <div className="twiz-title-group">
            <h2 className="twiz-title">
              {mode === 'create' ? 'Customize a template' : 'Start from template'}
            </h2>
            <div className="twiz-mode-switch" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'create'}
                className={`twiz-mode-btn ${mode === 'create' ? 'active' : ''}`}
                onClick={() => setMode('create')}
              >
                <Sliders size={13} /> Customize template
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'select'}
                className={`twiz-mode-btn ${mode === 'select' ? 'active' : ''}`}
                onClick={() => setMode('select')}
              >
                <Layers size={13} /> Browse Universe gallery
              </button>
            </div>
          </div>
          <button className="typst-modal-close" onClick={onClose} aria-label="Close" type="button">
            <X size={16} />
          </button>
        </div>

        {/* Modal Content Body */}
        {mode === 'create' ? (
          /* ========================================================================= */
          /* CUSTOM TEMPLATE CREATOR — typst.app's two steps, About and Page layout      */
          /* ========================================================================= */
          <TemplateCreator
            projectName={projectName}
            setProjectName={setProjectName}
            docConfig={docConfig}
            setDocConfig={setDocConfig}
            creating={creating}
            onCreate={() => void handleCreate()}
            onCancel={onClose}
          />
        ) : (
          /* ========================================================================= */
          /* UNIVERSE TEMPLATE GALLERY MODE                                            */
          /* ========================================================================= */
          <div className="twiz-gallery">
            {/* Gallery Store Column */}
            <div className="twiz-store">
              {/* Search & Categories */}
              <div className="twiz-store-controls">
                <div className="twiz-search-wrapper">
                  <Search size={14} className="twiz-search-icon" />
                  <input
                    id="tmpl-search"
                    className="twiz-search-input"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setDisplayLimit(60);
                    }}
                    placeholder="Search templates (e.g. cv, paper, slide)..."
                  />
                </div>

                <div className="twiz-cats-scroll">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat.id}
                      className={`twiz-cat-pill ${selectedCategory === cat.id ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedCategory(cat.id);
                        setDisplayLimit(60);
                      }}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Grid */}
              <div
                className="twiz-grid"
                onScroll={(e) => {
                  const target = e.currentTarget;
                  if (target.scrollTop + target.clientHeight >= target.scrollHeight - 300) {
                    setDisplayLimit((prev) => prev + 60);
                  }
                }}
              >
                {loading ? (
                  <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 48, color: 'var(--text-secondary)' }}>
                    Loading templates catalog...
                  </div>
                ) : visibleTemplates.length === 0 ? (
                  <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 48, color: 'var(--text-secondary)' }}>
                    No templates match &ldquo;{search}&rdquo;.
                  </div>
                ) : (
                  visibleTemplates.map((t) => {
                    const isSelected = selectedTemplate?.name === t.name;
                    return (
                      <div
                        key={`${t.namespace || 'preview'}-${t.name}-${t.version}`}
                        className={`twiz-choice ${isSelected ? 'selected' : ''}`}
                        onClick={() => handleSelectTemplate(t)}
                      >
                        <div className="twiz-choice-thumb">
                          {t.private && (!t.template?.thumbnail || failedThumbnails[`${t.name}-${t.version}`]) ? (
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--action-brand)' }}>
                              <svg width="32" height="32" viewBox="0 0 16 16" fill="currentColor">
                                <path d="M8 1L1 4.5v7L8 15l7-3.5v-7L8 1zm0 1.5l5.2 2.6L8 7.7 2.8 5.1 8 2.5zm-5.5 3.8l5 2.5v5.4l-5-2.5V6.3zm11 5.4l-5 2.5V8.8l5-2.5v5.4z" />
                              </svg>
                              <span style={{ fontSize: 11, fontWeight: 600 }}>Private Package</span>
                            </div>
                          ) : failedThumbnails[`${t.name}-${t.version}`] ? (
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
                              <svg width="32" height="32" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="2" width="10" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5"/><line x1="5" y1="5" x2="11" y2="5" stroke="currentColor" strokeWidth="1.5"/><line x1="5" y1="8" x2="11" y2="8" stroke="currentColor" strokeWidth="1.5"/></svg>
                              <span style={{ fontSize: 10 }}>{t.name}</span>
                            </div>
                          ) : (
                            <img
                              src={
                                t.private
                                  ? `/v1/package/local/thumbnails/${t.name}-${t.version}-small.webp`
                                  : `https://packages.typst.org/preview/thumbnails/${t.name}-${t.version}-small.webp`
                              }
                              crossOrigin={t.private ? undefined : 'anonymous'}
                              alt={t.name}
                              loading="lazy"
                              onError={() => {
                                setFailedThumbnails((prev) => ({ ...prev, [`${t.name}-${t.version}`]: true }));
                              }}
                              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                            />
                          )}
                          {t.featured ? (
                            <span className="twiz-featured-badge">
                              FEATURED
                            </span>
                          ) : null}
                        </div>

                        <div className="twiz-choice-title">
                          {t.name}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Sidebar Details Column */}
            <div className="twiz-side">
              {selectedTemplate ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                      <h3 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>{selectedTemplate.name}</h3>
                      <span style={{ fontSize: 11, background: 'var(--layer-2)', padding: '2px 6px', borderRadius: 4, color: 'var(--text-secondary)' }}>
                        v{selectedTemplate.version}
                      </span>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {selectedTemplate.namespace === 'local' ? 'Private template' : 'Community Universe template'}
                    </span>
                  </div>

                  {selectedTemplate.description ? (
                    <p style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)', margin: 0 }}>
                      {selectedTemplate.description}
                    </p>
                  ) : null}

                  <table className="twiz-meta-table">
                    <tbody>
                      <tr>
                        <td className="twiz-meta-label">Authors:</td>
                        <td className="twiz-meta-val">
                          {(selectedTemplate.authors || []).join(', ') || 'Community contributor'}
                        </td>
                      </tr>
                      {selectedTemplate.license ? (
                        <tr>
                          <td className="twiz-meta-label">License:</td>
                          <td className="twiz-meta-val">{selectedTemplate.license}</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>

                  <div className="twiz-field-group">
                    <label className="twiz-group-label" htmlFor="wizard-proj-name">
                      Project Name
                    </label>
                    <input
                      id="wizard-proj-name"
                      className="twiz-input"
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      placeholder="Enter project name..."
                    />
                  </div>

                  {error ? <div style={{ color: 'var(--text-critical)', fontSize: 12 }}>{error}</div> : null}
                </div>
              ) : (
                <div className="twiz-empty">
                  <svg width="64" height="64" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M2 2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V2zm2-1a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V2a1 1 0 0 0-1-1H4z" />
                  </svg>
                  <p>Select a template from the gallery to view details and start writing.</p>
                </div>
              )}

              <div style={{ paddingTop: 16, borderTop: '1px solid var(--border-modal)' }}>
                <Button
                  variant="primary"
                  onClick={handleCreate}
                  disabled={!selectedTemplate || !projectName.trim() || creating}
                  style={{ width: '100%', justifyContent: 'center' }}
                >
                  {creating ? 'Creating project…' : 'Create project'}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
