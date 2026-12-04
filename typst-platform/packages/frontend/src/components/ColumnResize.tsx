import type React from 'react';
import { useRef } from 'react';
import './ColumnResize.css';

/**
 * ColumnResize — the ONE drag-to-resize primitive for editor columns
 * (side panels, preview pane). Consumers own the width state and its
 * persistence; this component owns the pointer mechanics.
 *
 * `edge` is the column edge the handle sits on: 'right' for a panel left
 * of the editor (drag right ⇒ wider), 'left' for a panel right of it
 * (drag right ⇒ narrower). Double-click resets (consumer decides how).
 */

export const COLUMN_MIN = 180;
export const COLUMN_MAX = 480;

export function clampColumnWidth(w: number, min: number = COLUMN_MIN, max: number = COLUMN_MAX): number {
  return Math.round(Math.min(max, Math.max(min, w)));
}

/** Read a persisted width; falls back to `fallback` when unset/invalid. */
export function loadColumnWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(window.localStorage.getItem(key));
    return Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : fallback;
  } catch {
    return fallback;
  }
}

export function saveColumnWidth(key: string, w: number | null): void {
  try {
    if (w === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(w));
  } catch {
    /* storage unavailable — resizing still works, just not persisted */
  }
}

interface ColumnHandleProps {
  edge: 'left' | 'right';
  /** Drag delta in px since the last move event (signed). */
  onDelta: (dx: number) => void;
  /** Pointer released — persist here. */
  onDragEnd?: () => void;
  /** Double-click — reset here. */
  onReset?: () => void;
  label?: string;
}

export const ColumnHandle: React.FC<ColumnHandleProps> = ({ edge, onDelta, onDragEnd, onReset, label }) => {
  const lastX = useRef(0);
  const dragging = useRef(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    lastX.current = e.clientX;
    dragging.current = true;
    document.body.classList.add('typst-colresizing');
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const dx = e.clientX - lastX.current;
    lastX.current = e.clientX;
    if (dx !== 0) onDelta(dx);
  };
  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.classList.remove('typst-colresizing');
    onDragEnd?.();
  };

  return (
    <div
      className={`typst-colhandle typst-colhandle--${edge}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label ?? 'Resize column'}
      title="Drag to resize — double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={onReset}
    />
  );
};
