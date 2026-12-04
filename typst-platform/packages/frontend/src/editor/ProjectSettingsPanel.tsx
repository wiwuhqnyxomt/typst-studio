import type React from 'react';
import { useEffect, useState } from 'react';
import { AlignLeft, AlignRight, Info, Link2, Pencil } from 'lucide-react';
import { Button } from '../components/Button.js';
import { Select } from '../components/Select.js';
import { SidePanel } from './SidePanel.js';
import { TypstWasmCompiler } from './TypstWasmCompiler.js';
import './ProjectSettingsPanel.css';

export interface ProjectSettingsPanelProps {
  projectId: string;
  projectName: string;
  onProjectNameChange: (newName: string) => void;
  compilerVersion?: string;
  onCompilerVersionChange?: (version: string) => void;
  files?: Array<{ id: string; name: string }>;
  previewedFileId?: string;
  onPreviewedFileChange?: (fileId: string) => void;
  vcsInfo?: {
    connected: boolean;
    provider?: string;
    url?: string;
    branch?: string;
  };
  onOpenConnectVcs?: () => void;
  onDisconnectVcs?: () => void;
  onDeleteProject?: () => void;
  showToast?: (message: string, isError?: boolean) => void;
  fontSize?: number;
  onFontSizeChange?: (val: number) => void;
  lineNumbers?: string;
  onLineNumbersChange?: (val: string) => void;
  fontFamily?: string;
  onFontFamilyChange?: (val: string) => void;
  vimMode?: boolean;
  onVimModeChange?: (val: boolean) => void;
  writingDirection?: 'ltr' | 'rtl';
  onWritingDirectionChange?: (val: 'ltr' | 'rtl') => void;
  enableSpellcheck?: boolean;
  onSpellcheckChange?: (val: boolean) => void;
  previewMode?: 'paged' | 'html';
  onPreviewModeChange?: (mode: 'paged' | 'html') => void;
  showSearchLineNumbers?: boolean;
  onShowSearchLineNumbersChange?: (val: boolean) => void;
  disableSaveShortcut?: boolean;
  onDisableSaveShortcutChange?: (val: boolean) => void;
  htmlExport?: boolean;
  onHtmlExportChange?: (val: boolean) => void;
  accessibilityExtras?: boolean;
  onAccessibilityExtrasChange?: (val: boolean) => void;
  onOpenDictionary?: () => void;
}

export const ProjectSettingsPanel: React.FC<ProjectSettingsPanelProps> = ({
  projectId,
  projectName,
  onProjectNameChange,
  compilerVersion = TypstWasmCompiler.DEFAULT_COMPILER_VERSION,
  onCompilerVersionChange,
  files = [],
  previewedFileId,
  onPreviewedFileChange,
  vcsInfo,
  onOpenConnectVcs,
  onDisconnectVcs,
  onDeleteProject,
  showToast,
  fontSize: propFontSize,
  onFontSizeChange,
  lineNumbers: propLineNumbers,
  onLineNumbersChange,
  fontFamily: propFontFamily,
  onFontFamilyChange,
  vimMode: propVimMode,
  onVimModeChange,
  writingDirection: propWritingDirection,
  onWritingDirectionChange,
  enableSpellcheck: propEnableSpellcheck,
  onSpellcheckChange,
  previewMode,
  onPreviewModeChange,
  showSearchLineNumbers: propShowSearchLineNumbers,
  onShowSearchLineNumbersChange,
  disableSaveShortcut: propDisableSaveShortcut,
  onDisableSaveShortcutChange,
  htmlExport: propHtmlExport,
  onHtmlExportChange,
  accessibilityExtras: propAccessibilityExtras,
  onAccessibilityExtrasChange,
  onOpenDictionary,
}) => {
  const [name, setName] = useState(projectName);
  const [selectedVer, setSelectedVer] = useState(compilerVersion);
  const [location, setLocation] = useState('User');

  // Previewed file
  const typstFiles = files.filter((f) => f.name.endsWith('.typ'));
  const currentPreviewed =
    previewedFileId || typstFiles.find((f) => f.name === 'main.typ')?.id || typstFiles[0]?.id || '';

  // Experimental features
  const htmlExport = propHtmlExport ?? (previewMode === 'html');
  const accessibilityExtras = propAccessibilityExtras ?? false;

  // Editor settings (persisted in localStorage + wired to live editor)
  const [fontSize, setFontSize] = useState(() => {
    return propFontSize ?? parseInt(localStorage.getItem('typst:editor-font-size') || '14', 10);
  });
  const [lineNumbers, setLineNumbers] = useState(() => {
    return propLineNumbers ?? (localStorage.getItem('typst:line-numbers') || 'normal');
  });
  const [showSearchLineNumbers, setShowSearchLineNumbers] = useState(() => {
    return propShowSearchLineNumbers ?? (localStorage.getItem('typst:show-search-line-numbers') !== 'false');
  });
  const [writingDirection, setWritingDirection] = useState<'ltr' | 'rtl'>(() => {
    return propWritingDirection ?? ((localStorage.getItem('typst:writing-direction') as 'ltr' | 'rtl') || 'ltr');
  });
  const [fontFamily, setFontFamily] = useState(() => {
    return propFontFamily ?? (localStorage.getItem('typst:editor-font-family') || '"Cascadia Mono", monospace');
  });
  const [disableSaveShortcut, setDisableSaveShortcut] = useState(() => {
    return propDisableSaveShortcut ?? (localStorage.getItem('typst:disable-browser-save') !== 'false');
  });
  const [vimMode, setVimMode] = useState(() => {
    return propVimMode ?? (localStorage.getItem('typst:vim-mode') === 'true');
  });

  // Spellcheck
  const [enableSpellcheck, setEnableSpellcheck] = useState(() => {
    return propEnableSpellcheck ?? (localStorage.getItem('typst:enable-spellcheck') !== 'false');
  });

  const COMPILER_VERSIONS = TypstWasmCompiler.COMPILER_VERSIONS;

  useEffect(() => {
    setName(projectName);
  }, [projectName]);

  const handleSaveName = async () => {
    if (!name.trim() || name === projectName) return;
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'EditProject',
          query: `
            mutation EditProject($projectId: ID!, $name: String!) {
              updateProject(projectId: $projectId, name: $name) { id name }
            }
          `,
          variables: { projectId, name: name.trim() },
        }),
      });
      const data = await res.json();
      if (data.errors && data.errors.length > 0) {
        showToast?.('Failed to rename project.', true);
      } else {
        onProjectNameChange(name.trim());
        showToast?.('Project renamed successfully.');
      }
    } catch (err: any) {
      showToast?.(`Error: ${err.message}`, true);
    }
  };

  const handleChangeVersion = async (ver: string) => {
    setSelectedVer(ver);
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'EditProject',
          query: `
            mutation EditProject($projectId: ID!, $pinnedVersion: String!) {
              updateProject(projectId: $projectId, pinnedVersion: $pinnedVersion) { id pinnedVersion }
            }
          `,
          variables: { projectId, pinnedVersion: ver },
        }),
      });
      const data = await res.json();
      if (!data.errors || data.errors.length === 0) {
        onCompilerVersionChange?.(ver);
        showToast?.(`Compiler version changed to ${ver}.`);
      }
    } catch (err: any) {
      showToast?.(`Error: ${err.message}`, true);
    }
  };

  const handleFontSizeChange = (val: number) => {
    setFontSize(val);
    localStorage.setItem('typst:editor-font-size', val.toString());
    onFontSizeChange?.(val);
  };

  const handleLineNumbersChange = (val: string) => {
    setLineNumbers(val);
    localStorage.setItem('typst:line-numbers', val);
    onLineNumbersChange?.(val);
  };

  const handleShowSearchLineNumbersChange = (val: boolean) => {
    setShowSearchLineNumbers(val);
    localStorage.setItem('typst:show-search-line-numbers', val.toString());
    onShowSearchLineNumbersChange?.(val);
  };

  const handleWritingDirectionChange = (val: 'ltr' | 'rtl') => {
    setWritingDirection(val);
    localStorage.setItem('typst:writing-direction', val);
    onWritingDirectionChange?.(val);
  };

  const handleFontFamilyChange = (val: string) => {
    setFontFamily(val);
    localStorage.setItem('typst:editor-font-family', val);
    onFontFamilyChange?.(val);
  };

  const handleDisableSaveShortcutChange = (val: boolean) => {
    setDisableSaveShortcut(val);
    localStorage.setItem('typst:disable-browser-save', val.toString());
    onDisableSaveShortcutChange?.(val);
  };

  const handleVimModeChange = (val: boolean) => {
    setVimMode(val);
    localStorage.setItem('typst:vim-mode', val.toString());
    onVimModeChange?.(val);
  };

  const handleSpellcheckChange = (val: boolean) => {
    setEnableSpellcheck(val);
    localStorage.setItem('typst:enable-spellcheck', val.toString());
    onSpellcheckChange?.(val);
  };

  return (
    <SidePanel title="Settings" ariaLabel="Settings">
      <div className="typst-settings-panel">
        {/* Project settings */}
        <div className="settings-section">
          <h2 className="settings-section-title">Project settings</h2>
          <div className="settings-row">
            <label>Name</label>
            <input
              type="text"
              className="settings-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={handleSaveName}
              onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
            />
          </div>
          <div className="settings-row">
            <label>Location</label>
            <Select
              className="settings-select"
              value={location}
              onChange={setLocation}
              options={[
                { value: 'User', label: 'Personal Account' },
                { value: 'Workspace', label: 'Personal Workspace' },
              ]}
            />
          </div>
          <div className="settings-row">
            <label>Compiler</label>
            <Select
              className="settings-select"
              value={selectedVer}
              onChange={handleChangeVersion}
              options={COMPILER_VERSIONS.map((v) => ({ value: v, label: `Typst ${v}` }))}
            />
          </div>
        </div>

        {/* Export and preview */}
        <div className="settings-section">
          <h2 className="settings-section-title">
            <span>Export and preview</span>
            <span
              className="settings-info-icon"
              title="Select which document file the compiler compiles and shows in preview."
            >
              <Info size={13} />
            </span>
          </h2>
          <div className="settings-row">
            <label>Previewed file</label>
            <Select
              className="settings-select"
              value={currentPreviewed}
              onChange={(v) => onPreviewedFileChange?.(v)}
              options={typstFiles.map((f) => ({ value: f.id, label: f.name }))}
            />
          </div>
        </div>

        {/* Experimental compiler features */}
        <div className="settings-section">
          <h2 className="settings-section-title">
            <span>Experimental compiler features</span>
            <span
              className="settings-info-icon"
              title="Enable experimental compiler capabilities such as HTML export and accessibility features."
            >
              <Info size={13} />
            </span>
          </h2>
          <div className="settings-pills-row">
            <button
              type="button"
              className={`settings-pill ${htmlExport ? 'is-active' : ''}`}
              onClick={() => {
                const next = !htmlExport;
                if (onHtmlExportChange) {
                  onHtmlExportChange(next);
                } else {
                  onPreviewModeChange?.(next ? 'html' : 'paged');
                }
              }}
            >
              HTML export
            </button>
            <button
              type="button"
              className={`settings-pill ${accessibilityExtras ? 'is-active' : ''}`}
              onClick={() => {
                const next = !accessibilityExtras;
                onAccessibilityExtrasChange?.(next);
              }}
            >
              Accessibility extras
            </button>
          </div>
        </div>

        {/* Editor settings */}
        <div className="settings-section">
          <h2 className="settings-section-title">Editor settings</h2>
          <div className="settings-row">
            <label>Font size in the editor</label>
            <input
              type="number"
              min={8}
              max={32}
              className="settings-input"
              value={fontSize}
              onChange={(e) => handleFontSizeChange(parseInt(e.target.value, 10) || 14)}
            />
          </div>
          <div className="settings-row">
            <label>Line numbers</label>
            <Select
              className="settings-select"
              value={lineNumbers}
              onChange={handleLineNumbersChange}
              options={[
                { value: 'normal', label: 'Normal' },
                { value: 'relative', label: 'Relative' },
                { value: 'disabled', label: 'None' },
              ]}
            />
          </div>
          <div className="settings-checkbox-row">
            <span className="settings-checkbox-label">Show line numbers in search results</span>
            <input
              type="checkbox"
              className="settings-checkbox"
              checked={showSearchLineNumbers}
              onChange={(e) => handleShowSearchLineNumbersChange(e.target.checked)}
            />
          </div>
          <div className="settings-row">
            <label>Writing direction</label>
            <div className="settings-segmented-btn">
              <button
                type="button"
                className={`settings-segment ${writingDirection === 'ltr' ? 'is-active' : ''}`}
                onClick={() => handleWritingDirectionChange('ltr')}
                title="Left to right"
              >
                <AlignLeft size={13} />
              </button>
              <button
                type="button"
                className={`settings-segment ${writingDirection === 'rtl' ? 'is-active' : ''}`}
                onClick={() => handleWritingDirectionChange('rtl')}
                title="Right to left"
              >
                <AlignRight size={13} />
              </button>
            </div>
          </div>
          <div>
            <label style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>
              Font family in the editor
            </label>
            <input
              type="text"
              className="settings-input is-full"
              value={fontFamily}
              onChange={(e) => handleFontFamilyChange(e.target.value)}
            />
          </div>
          <div className="settings-checkbox-row">
            <span className="settings-checkbox-label">Disable the browser's ⌘S shortcut</span>
            <input
              type="checkbox"
              className="settings-checkbox"
              checked={disableSaveShortcut}
              onChange={(e) => handleDisableSaveShortcutChange(e.target.checked)}
            />
          </div>
          <div className="settings-checkbox-row">
            <div className="settings-checkbox-label">
              <span>Enable Vim Mode</span>
              <span className="settings-checkbox-desc">Applies keybindings as known from Vim.</span>
            </div>
            <input
              type="checkbox"
              className="settings-checkbox"
              checked={vimMode}
              onChange={(e) => handleVimModeChange(e.target.checked)}
            />
          </div>
        </div>

        {/* Spellcheck */}
        <div className="settings-section">
          <h2 className="settings-section-title">
            <span>Spellcheck</span>
            <span className="settings-info-icon" title="Inline spellcheck for your Typst document.">
              <Info size={13} />
            </span>
          </h2>
          <div className="settings-checkbox-row">
            <span className="settings-checkbox-label">Enable spellchecking</span>
            <input
              type="checkbox"
              className="settings-checkbox"
              checked={enableSpellcheck}
              onChange={(e) => handleSpellcheckChange(e.target.checked)}
            />
          </div>
          <div className="settings-row">
            <label>Personal Dictionary</label>
            <button
              type="button"
              className="settings-dict-btn"
              title="Edit Personal Dictionary"
              onClick={onOpenDictionary}
            >
              <Pencil size={12} />
            </button>
          </div>
        </div>

        {/* Version control */}
        <div className="settings-section">
          <h2 className="settings-section-title">Version control</h2>
          {vcsInfo?.connected ? (
            <div
              style={{
                padding: 10,
                background: 'var(--layer-2)',
                borderRadius: 6,
                border: '1px solid var(--border-secondary)',
                fontSize: 12,
              }}
            >
              <div>
                Connected: <strong>{vcsInfo.provider || 'Git'}</strong>
              </div>
              {vcsInfo.branch && <div>Branch: {vcsInfo.branch}</div>}
              {onDisconnectVcs && (
                <Button
                  variant="critical"
                  size="sm"
                  onClick={onDisconnectVcs}
                  style={{ marginTop: 8 }}
                >
                  Disconnect Git
                </Button>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="settings-vcs-btn"
              onClick={onOpenConnectVcs}
            >
              <Link2 size={13} />
              <span>Connect to a version control system</span>
            </button>
          )}
        </div>

        {/* Danger Zone */}
        {onDeleteProject && (
          <div className="settings-section" style={{ marginTop: 8 }}>
            <Button
              variant="critical"
              size="sm"
              onClick={() => {
                if (confirm(`Are you sure you want to permanently delete "${projectName}"?`)) {
                  onDeleteProject();
                }
              }}
              style={{ width: '100%' }}
            >
              Delete Project
            </Button>
          </div>
        )}
      </div>
    </SidePanel>
  );
};
