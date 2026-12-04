import type React from 'react';
import './AppShell.css';

/**
 * AppShell — the ONE page scaffold for every top-level view (dashboard,
 * editor, admin, settings).
 *
 * The top-left cell holds the optional back control, aligned with the rail;
 * the header and main content share the second column.
 */

export interface AppShellProps {
  /** Top row above the main content. Omit when a view has none. */
  header?: React.ReactNode;
  onBack?: () => void;
  /** Left rail column content (Rail, SidebarRail). */
  aside?: React.ReactNode;
  asideLabel?: string;
  /** Extra class merged onto the root (view-specific chrome like backgrounds). */
  className?: string;
  children?: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  header,
  onBack,
  aside,
  asideLabel,
  className,
  children,
}) => (
  <div className={`app-shell${header ? ' has-header' : ''}${onBack ? ' has-back' : ''}${className ? ` ${className}` : ''}`}>
    {header && (
      <>
        <div className="app-shell-back">
          {onBack && <button type="button" className="app-shell-back-button" onClick={onBack} aria-label="Back to projects" title="Back to projects">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>}
        </div>
        <header className="app-shell-header">{header}</header>
      </>
    )}
    <aside className="app-shell-aside" aria-label={asideLabel}>
      {aside}
    </aside>
    <main className="app-shell-main">{children}</main>
  </div>
);
