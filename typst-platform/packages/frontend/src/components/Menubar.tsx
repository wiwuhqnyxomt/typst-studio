import { Check } from 'lucide-react';
import type React from 'react';
import { useRef, useState } from 'react';
import { useMenuClose } from './Menu.js';
import './Controls.css';

export type MenubarEntry =
  | 'divider'
  | false
  | null
  | undefined
  | {
      label: string;
      onSelect: () => void;
      shortcut?: string;
      selected?: boolean;
    };

export interface MenubarMenu {
  id: string;
  label: string;
  entries: MenubarEntry[];
}

/**
 * The ONE menubar for the app (dashboard, settings, admin and editor):
 * click toggles a menu, hovering another trigger switches while one is
 * open, and outside click / Escape / window blur close it.
 */
export const Menubar: React.FC<{
  menus: MenubarMenu[];
  className?: string;
  ariaLabel?: string;
}> = ({ menus, className = '', ariaLabel }) => {
  const [open, setOpen] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  useMenuClose(open !== null, () => setOpen(null), [navRef]);

  return (
    <nav ref={navRef} className={`editor-menubar ${className}`.trim()} aria-label={ariaLabel}>
      {menus.map((menu) => (
        <div key={menu.id} className="menubar-menu-container">
          <button
            type="button"
            className={`menubar-menu-trigger typst-ctl${open === menu.id ? ' is-active' : ''}`}
            aria-expanded={open === menu.id}
            onClick={() => setOpen(open === menu.id ? null : menu.id)}
            onMouseEnter={() => { if (open) setOpen(menu.id); }}
          >
            {menu.label}
          </button>
          {open === menu.id && (
            <div className="typst-menu menubar-dropdown">
              {menu.entries.map((entry, i) => {
                if (!entry) return null;
                // biome-ignore lint/suspicious/noArrayIndexKey: a menu's entries are rendered in place and keep no state of their own.
                if (entry === 'divider') return <div key={`d${i}`} className="menubar-divider" />;
                return (
                  <button
                    key={entry.label}
                    type="button"
                    className="menubar-item typst-ctl-menuitem"
                    onClick={() => { setOpen(null); entry.onSelect(); }}
                  >
                    <span>{entry.selected && <><Check size={13} aria-hidden="true" />{' '}</>}{entry.label}</span>
                    {entry.shortcut && <span className="menubar-shortcut">{entry.shortcut}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </nav>
  );
};
