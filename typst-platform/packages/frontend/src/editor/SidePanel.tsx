import type React from 'react';
import { useCallback, useState, useEffect } from 'react';
import { ColumnHandle, clampColumnWidth, loadColumnWidth, saveColumnWidth } from '../components/ColumnResize.js';
import './SidePanel.css';

export const SHARED_LEFT_PANEL_STORAGE_KEY = 'typst:sidepanel-width';
export const SHARED_LEFT_PANEL_RESIZE_EVENT = 'typst:sidepanel-resize';

/**
 * Unified editor side panel — single template for every panel that mounts
 * in the editor's side slot (files, search, outline, packages, comments,
 * project settings, history). All left-side panels share the exact same width
 * consistently so switching tabs never causes layout jumps.
 */

export interface SidePanelProps {
  title: React.ReactNode;
  /** Small icon shown before the title (e.g. history panels). */
  icon?: React.ReactNode;
  /** Right-aligned header controls (add-file buttons, count badges…). */
  actions?: React.ReactNode;
  /** Slot width in px; defaults to the shared 250px side-slot width. */
  width?: number;
  /** Which edge carries the divider: 'left' (default, slot left of the
   * editor) or 'right' (slot right of it, e.g. the versions panel). */
  side?: 'left' | 'right';
  /** Drag-to-resize the divider edge (default true). */
  resizable?: boolean;
  /** Non-scrolling strip pinned under the body (e.g. version naming). */
  footer?: React.ReactNode;
  ariaLabel?: string;
  className?: string;
  children: React.ReactNode;
}

export const SidePanel: React.FC<SidePanelProps> = ({
  title,
  icon,
  actions,
  width,
  side,
  resizable = true,
  footer,
  ariaLabel,
  className = '',
  children,
}) => {
  const isRight = side === 'right';
  const defaultWidth = width ?? 250;
  const storageKey = isRight
    ? (ariaLabel ? `typst-panel-w:${ariaLabel}` : null)
    : SHARED_LEFT_PANEL_STORAGE_KEY;

  const [w, setW] = useState(() =>
    storageKey ? loadColumnWidth(storageKey, defaultWidth, 180, 480) : defaultWidth,
  );

  // Synchronize left-side panels across all instances and tab switches
  useEffect(() => {
    if (isRight) return;
    const handleResize = (e: Event) => {
      const custom = e as CustomEvent<number>;
      if (typeof custom.detail === 'number' && custom.detail > 0) {
        setW(custom.detail);
      }
    };
    window.addEventListener(SHARED_LEFT_PANEL_RESIZE_EVENT, handleResize);
    return () => window.removeEventListener(SHARED_LEFT_PANEL_RESIZE_EVENT, handleResize);
  }, [isRight]);

  const onDelta = useCallback(
    (dx: number) => {
      setW((prev) => {
        const next = clampColumnWidth(prev + (isRight ? -dx : dx));
        if (!isRight) {
          saveColumnWidth(SHARED_LEFT_PANEL_STORAGE_KEY, next);
          window.dispatchEvent(new CustomEvent(SHARED_LEFT_PANEL_RESIZE_EVENT, { detail: next }));
        }
        return next;
      });
    },
    [isRight],
  );

  const onDragEnd = useCallback(() => {
    if (storageKey) {
      saveColumnWidth(storageKey, w === defaultWidth ? null : w);
    }
  }, [storageKey, w, defaultWidth]);

  const onReset = useCallback(() => {
    setW(defaultWidth);
    if (storageKey) saveColumnWidth(storageKey, null);
    if (!isRight) {
      window.dispatchEvent(new CustomEvent(SHARED_LEFT_PANEL_RESIZE_EVENT, { detail: defaultWidth }));
    }
  }, [storageKey, defaultWidth, isRight]);

  return (
    <aside
      aria-label={ariaLabel}
      className={`typst-sidepanel${isRight ? ' typst-sidepanel--right' : ''}${className ? ` ${className}` : ''}`}
      style={{ width: w, minWidth: w, maxWidth: w }}
    >
      {resizable && (
        <ColumnHandle
          edge={isRight ? 'left' : 'right'}
          onDelta={onDelta}
          onDragEnd={onDragEnd}
          onReset={onReset}
          label={`Resize ${ariaLabel ?? 'panel'} column`}
        />
      )}
      <div className="typst-sidepanel-head">
        {icon}
        <span className="typst-sidepanel-title">{title}</span>
        {actions && <div className="typst-sidepanel-actions">{actions}</div>}
      </div>
      <div className="typst-sidepanel-body">{children}</div>
      {footer && <div className="typst-sidepanel-footer">{footer}</div>}
    </aside>
  );
};
