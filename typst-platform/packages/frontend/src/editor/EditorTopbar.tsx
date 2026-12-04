import type React from 'react';
import { Avatar } from '../components/Avatar.js';
import { Menubar, type MenubarMenu } from '../components/Menubar.js';
import { WorkspaceTopbar } from '../components/WorkspaceTopbar.js';
import type { ActivePanelKind } from './SidebarRail.js';
import type { PeerBadge } from './presence.js';
import '../components/Controls.css';
import './EditorTopbar.css';

export interface EditorTopbarProps {
  documentTitle: string;
  onTitleChange?: (newTitle: string) => void;
  vcsBranch?: string;
  vcsAheadCommits?: number;
  vcsBehindCommits?: number;
  ownerName?: string;
  activeFileName?: string;
  currentUser?: { name: string; avatar_url?: string };
  /** Other people currently connected to this project (rendered as badges). */
  peers?: PeerBadge[];
  onPeerClick?: (peer: PeerBadge) => void;

  // Menubar & Action callbacks
  mode?: 'editor' | 'dashboard';
  onBack?: () => void;
  onNewFile?: () => void;
  onUploadFile?: () => void;
  onRenameActiveFile?: () => void;
  onDeleteActiveFile?: () => void;
  /** The project has a typst.toml: offer Publish instead of Package project. */
  hasManifest?: boolean;
  onPackageProject?: () => void;
  onPublishPackage?: () => void;
  onQuickExportPdf?: () => void;
  onOpenExportModal?: (section?: 'pdf' | 'png' | 'svg') => void;
  onDownloadZip?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onFind?: () => void;
  onReplace?: () => void;
  onFindInProject?: () => void;
  onToggleComment?: () => void;
  onSelectPanel?: (panel: ActivePanelKind) => void;
  /** Start the fullscreen slideshow (Present) or Speaker mode. The bundled
   * app's View menu: Present (⇧⌘⏎, from the beginning), Present from
   * current slide (⇧⌘⌥⏎), Speaker mode, Speaker mode …from current slide. */
  onStartPresentation?: (opts?: { fromCurrent?: boolean; speaker?: boolean }) => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomFit?: () => void;
  onOpenSettings?: () => void;
  onOpenAbout?: () => void;
  onOpenTips?: () => void;
  onRestartCompiler?: () => void;
  onVcsPushClick?: () => void;
  onVcsPullClick?: () => void;
  isPulling?: boolean;
}

export const EditorTopbar: React.FC<EditorTopbarProps> = ({
  documentTitle,
  onTitleChange,
  vcsBranch,
  vcsAheadCommits = 0,
  vcsBehindCommits = 0,
  currentUser,
  peers = [],
  onPeerClick,

  mode = 'editor',
  onBack,
  onNewFile,
  onUploadFile,
  onRenameActiveFile,
  onDeleteActiveFile,
  hasManifest = false,
  onPackageProject,
  onPublishPackage,
  onQuickExportPdf,
  onOpenExportModal,
  onDownloadZip,
  onUndo,
  onRedo,
  onFind,
  onReplace,
  onFindInProject,
  onToggleComment,
  onSelectPanel,
  onStartPresentation,
  onZoomIn,
  onZoomOut,
  onZoomFit,
  onOpenSettings,
  onOpenAbout,
  onOpenTips,
  onRestartCompiler,
  onVcsPushClick,
  onVcsPullClick,
  isPulling = false,
}) => {
  const present = (opts?: { fromCurrent?: boolean; speaker?: boolean }) => () => onStartPresentation?.(opts);
  const openUrl = (url: string) => () => { window.open(url, '_blank'); };
  const menus: MenubarMenu[] = [
    { id: 'typst', label: 'Typst', entries: [
      { label: 'About Typst', onSelect: () => onOpenAbout?.() },
      'divider',
      { label: 'Account settings', onSelect: () => onOpenSettings?.() },
      { label: 'Go to dashboard', onSelect: () => onBack?.() },
      'divider',
      { label: 'Sign out', onSelect: () => { window.location.href = '/v1/auth/logout'; } },
    ] },
    { id: 'file', label: 'File', entries: [
      { label: 'New file', shortcut: '⇧⌘N', onSelect: () => onNewFile?.() },
      { label: 'Upload file', shortcut: '⌘O', onSelect: () => onUploadFile?.() },
      { label: 'Rename file', shortcut: 'F2', onSelect: () => onRenameActiveFile?.() },
      onDeleteActiveFile && { label: 'Delete file', onSelect: onDeleteActiveFile },
      hasManifest
        ? { label: 'Publish package', onSelect: () => onPublishPackage?.() }
        : { label: 'Package project', onSelect: () => onPackageProject?.() },
      'divider',
      { label: 'Quick export PDF', shortcut: '⇧⌘S', onSelect: () => onQuickExportPdf?.() },
      { label: 'Export as…', onSelect: () => onOpenExportModal?.('pdf') },
      'divider',
      { label: 'Backup project (Download ZIP)', onSelect: () => onDownloadZip?.() },
    ] },
    { id: 'edit', label: 'Edit', entries: [
      { label: 'Undo', shortcut: '⌘Z', onSelect: () => onUndo?.() },
      { label: 'Redo', shortcut: '⇧⌘Z', onSelect: () => onRedo?.() },
      'divider',
      { label: 'Find', shortcut: '⌘F', onSelect: () => onFind?.() },
      { label: 'Replace', shortcut: '⌥⌘F', onSelect: () => onReplace?.() },
      { label: 'Find in project', shortcut: '⇧⌘F', onSelect: () => onFindInProject?.() },
      { label: 'Toggle line comment', shortcut: '⌘/', onSelect: () => onToggleComment?.() },
    ] },
    { id: 'view', label: 'View', entries: [
      { label: 'File panel', onSelect: () => onSelectPanel?.('files') },
      { label: 'Search panel', onSelect: () => onSelectPanel?.('search') },
      { label: 'Outline panel', onSelect: () => onSelectPanel?.('outline') },
      { label: 'Settings panel', onSelect: () => onSelectPanel?.('settings') },
      'divider',
      { label: 'Present', shortcut: '⇧⌘⏎', onSelect: present() },
      { label: 'Present from current slide', shortcut: '⇧⌘⌥⏎', onSelect: present({ fromCurrent: true }) },
      { label: 'Speaker mode', onSelect: present({ speaker: true }) },
      { label: '…from current slide', onSelect: present({ speaker: true, fromCurrent: true }) },
      'divider',
      { label: 'Zoom in', shortcut: '⌘+', onSelect: () => onZoomIn?.() },
      { label: 'Zoom out', shortcut: '⌘-', onSelect: () => onZoomOut?.() },
      { label: 'Fit to width', onSelect: () => onZoomFit?.() },
    ] },
    { id: 'help', label: 'Help', entries: [
      { label: 'Tutorial', onSelect: openUrl('https://typst.app/docs/tutorial/') },
      { label: 'Reference (Docs)', shortcut: 'F1', onSelect: openUrl('https://typst.app/docs/reference/') },
      { label: 'Forum', onSelect: openUrl('https://forum.typst.app/') },
      'divider',
      { label: 'Tips & Shortcuts', onSelect: () => onOpenTips?.() },
      { label: 'Restart compiler', onSelect: () => onRestartCompiler?.() },
    ] },
  ];

  return (
    <WorkspaceTopbar className="typst-editor-topbar">
      <div className="topbar-left">
        <Menubar menus={menus} />
      </div>

      <div className="topbar-center">
        {mode === 'dashboard' ? (
          <span className="document-title-static">{documentTitle}</span>
        ) : (
          <input
            type="text"
            className="document-title-input"
            value={documentTitle}
            onChange={(e) => onTitleChange?.(e.target.value)}
            title="Click to rename project"
          />
        )}
      </div>

      <div className="topbar-right">
        {mode === 'editor' && (
          <>
            {/* Version Control Pull / Push Buttons */}
            {vcsBranch && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {onVcsPullClick && (
                  <button
                    className="topbar-action-btn"
                    onClick={onVcsPullClick}
                    disabled={isPulling}
                    title={`Pull changes from Git (${vcsBranch})`}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M8 12L3 7h3V1h4v6h3l-5 5z" />
                      <path d="M1 14h14v1.5H1z" />
                    </svg>
                    {isPulling ? (
                      <span className="compile-spinner" />
                    ) : vcsBehindCommits > 0 ? (
                      <span className="topbar-badge">{vcsBehindCommits}</span>
                    ) : null}
                  </button>
                )}

                {onVcsPushClick && (
                  <button
                    className="topbar-action-btn"
                    onClick={onVcsPushClick}
                    title={`Push changes to Git (${vcsBranch})`}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M8 2l5 5h-3v6H6V7H3l5-5z" />
                      <path d="M1 14h14v1.5H1z" />
                    </svg>
                    <span>Push</span>
                    {vcsAheadCommits > 0 && <span className="topbar-badge">{vcsAheadCommits}</span>}
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {/* Collaborator badges (grouped per user, like typst.app) */}
        {mode === 'editor' &&
          peers.map((peer) => (
            <button
              key={peer.uid}
              type="button"
              onClick={() => onPeerClick?.(peer)}
              title={`${peer.name}${peer.sessions > 1 ? ` (${peer.sessions} sessions)` : ''}${peer.activeFile ? ` — editing ${peer.activeFile}` : ''}${peer.presenting ? ' — presenting' : ''} — click to jump to cursor`}
              style={{
                position: 'relative',
                width: 28,
                height: 28,
                padding: 0,
                border: 'none',
                borderRadius: '50%',
                background: peer.color,
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: peer.presenting ? `0 0 0 2px var(--layer-2), 0 0 0 4px ${peer.color}` : 'none',
              }}
            >
              {peer.initials}
              {peer.sessions > 1 && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: -3,
                    right: -3,
                    minWidth: 13,
                    height: 13,
                    padding: '0 3px',
                    borderRadius: 7,
                    background: peer.color,
                    border: '1.5px solid var(--layer-2)',
                    fontSize: 8,
                    fontWeight: 700,
                    lineHeight: '10px',
                    textAlign: 'center',
                    boxSizing: 'border-box',
                  }}
                >
                  {peer.sessions}
                </span>
              )}
            </button>
          ))}

        {/* Avatar */}
        {currentUser && <Avatar name={currentUser.name} size={28} url={currentUser.avatar_url} />}
      </div>
    </WorkspaceTopbar>
  );
};
