import type React from 'react';

/**
 * Unified nav rail — single React template.
 *
 * ONE rail design everywhere: editor (SidebarRail), dashboard and any
 * future surface compose these primitives. The server-side counterpart
 * lives in `packages/backend/src/rail-template.ts`; both emit the same
 * markup/classes, styled once by the "Unified nav rail" section of
 * `shared/typst-app.css` (imported globally in main.tsx — no component
 * CSS here, by design).
 *
 * Geometry mirrors typst.app's frozen navbar (`_navbar_f0374_1` in the
 * captured bundle): a 64px rail, 64×64 hit areas with a 42px rounded
 * hover square, theme tokens throughout.
 */

export interface RailProps {
  ariaLabel?: string;
  /** Dark brand band variant (auth pages' wordmark rail). */
  inverted?: boolean;
  id?: string;
  className?: string;
  children: React.ReactNode;
}

export const Rail: React.FC<RailProps> = ({
  ariaLabel = 'Sidebar',
  inverted = false,
  id,
  className = '',
  children,
}) => (
  <aside
    id={id}
    aria-label={ariaLabel}
    className={`typst-editor-sidebar-rail${inverted ? ' rail-inverted' : ''}${className ? ` ${className}` : ''}`}
  >
    {children}
  </aside>
);

export interface RailGroupProps {
  /** Bottom group sits under the scrollable top group. */
  bottom?: boolean;
  children: React.ReactNode;
}

export const RailGroup: React.FC<RailGroupProps> = ({ bottom = false, children }) => (
  <div className={bottom ? 'rail-bottom' : 'rail-top'}>{children}</div>
);

export interface RailButtonProps {
  icon: React.ReactNode;
  badge?: React.ReactNode;
  title: string;
  active?: boolean;
  /** Set for link buttons (`<a>`); omit for `<button>`. */
  href?: string;
  onClick?: () => void;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  ariaHasPopup?: 'menu';
  target?: string;
  rel?: string;
}

export const RailButton: React.FC<RailButtonProps> = ({
  icon,
  badge,
  title,
  active = false,
  href,
  onClick,
  ariaLabel,
  ariaExpanded,
  ariaHasPopup,
  target,
  rel,
}) => {
  const cls = `rail-btn${active ? ' is-selected' : ''}`;
  const label = ariaLabel ?? title;
  if (href !== undefined) {
    return (
      <a className={cls} href={href} title={title} aria-label={label} target={target} rel={rel}>
        {icon}
      </a>
    );
  }
  return (
    <button type="button" className={cls} onClick={onClick} title={title} aria-label={label} aria-expanded={ariaExpanded} aria-haspopup={ariaHasPopup}>
      {icon}
      {badge}
    </button>
  );
};


export const RailSpacer: React.FC = () => <div className="rail-spacer" />;

export interface RailLogoProps {
  /** Omit for a non-clickable logo. */
  href?: string;
  title?: string;
}

export const RailLogo: React.FC<RailLogoProps> = ({ href, title = 'Typst' }) => {
  const mark = (
    <span className="rail-logo-mark" role="img" aria-label="Typst">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 6.5h14M12 6.5v11M8.5 17.5h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="18" cy="17.5" r="1.5" fill="currentColor" />
      </svg>
    </span>
  );
  return (
    <div className="rail-logo">
      {href !== undefined ? <a href={href} title={title} aria-label={title}>{mark}</a> : mark}
    </div>
  );
};
