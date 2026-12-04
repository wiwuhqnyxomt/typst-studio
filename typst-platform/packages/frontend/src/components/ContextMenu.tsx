import type React from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import './Controls.css';

export interface ContextMenuItem {
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface ContextMenuSeparator {
  separator: true;
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSeparator;

export interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuEntry[];
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  // Adjust position to stay completely within viewport
  useLayoutEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    let newLeft = x;
    let newTop = y;

    if (newLeft + rect.width > window.innerWidth - pad) {
      newLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (newTop + rect.height > window.innerHeight - pad) {
      newTop = Math.max(pad, window.innerHeight - rect.height - pad);
    }

    setPos({ left: newLeft, top: newTop });
  }, [x, y]);

  // Close on outside pointer, escape key, or scroll
  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    const handleScroll = () => {
      onClose();
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll, true);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll, true);
    };
  }, [onClose]);

  return ReactDOM.createPortal(
    <div
      ref={menuRef}
      className="typst-menu typst-context-menu"
      role="menu"
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        zIndex: 99999,
        minWidth: 180,
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, idx) => {
        if ('separator' in item && item.separator) {
          // biome-ignore lint/suspicious/noArrayIndexKey: a menu's items are rendered in place and keep no state of their own.
          return <div key={`sep-${idx}`} className="typst-menu-separator" />;
        }
        const actionItem = item as ContextMenuItem;
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: a menu's items are rendered in place and keep no state of their own.
            key={`item-${idx}-${actionItem.label}`}
            type="button"
            role="menuitem"
            className="typst-menuitem typst-ctl-menuitem"
            disabled={actionItem.disabled}
            style={{
              color: actionItem.danger ? 'var(--text-danger, #e5484d)' : undefined,
              opacity: actionItem.disabled ? 0.5 : 1,
              cursor: actionItem.disabled ? 'not-allowed' : 'pointer',
            }}
            onClick={() => {
              if (!actionItem.disabled) {
                onClose();
                actionItem.onClick();
              }
            }}
          >
            {items.some((it) => !('type' in it && it.type === 'divider') && Boolean((it as ContextMenuItem).icon)) && (
              <span
                className="typst-menuitem-tick"
                style={{
                  width: 16,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: actionItem.danger ? 'var(--text-danger, #e5484d)' : 'var(--text-secondary)',
                }}
              >
                {actionItem.icon || null}
              </span>
            )}
            <span className="typst-menuitem-label">{actionItem.label}</span>
            {actionItem.shortcut && (
              <span className="typst-menuitem-key">{actionItem.shortcut}</span>
            )}
          </button>
        );
      })}
    </div>,
    document.body,
  );
};
