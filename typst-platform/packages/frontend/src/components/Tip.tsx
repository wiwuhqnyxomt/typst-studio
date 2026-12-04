import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './Tip.css';

/**
 * Shared hover tooltip for icon-only actions — replaces native `title`
 * tooltips, which the browser renders with a hard-coded ~1s hover delay
 * (not configurable from CSS/JS) and no styling. The tip is fixed-
 * positioned, so panel `overflow` scroll boxes can't clip it.
 *
 * One hook instance per group of triggers; spread `bind(label)` on each
 * trigger and render `node` once anywhere in the component tree.
 */
export function useTipZone(
  delay = 300,
  kind: 'neutral' | 'spell' | 'error' = 'neutral',
): {
  bind: (
    label: string,
    fx?: {
      onEnter?: (e: React.MouseEvent<HTMLElement>) => void;
      onLeave?: (e: React.MouseEvent<HTMLElement>) => void;
    },
  ) => {
    'aria-label': string;
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => void;
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => void;
    onBlur: () => void;
  };
  node: React.ReactNode;
} {
  const [tip, setTip] = useState<{ label: string; x: number; y: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const hide = useRef(() => {
    window.clearTimeout(timer.current);
    setTip(null);
  }).current;

  const bind = (
    label: string,
    fx?: {
      onEnter?: (e: React.MouseEvent<HTMLElement>) => void;
      onLeave?: (e: React.MouseEvent<HTMLElement>) => void;
    },
  ) => ({
    'aria-label': label,
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      fx?.onEnter?.(e);
      const r = e.currentTarget.getBoundingClientRect();
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        setTip({ label, x: r.left + r.width / 2, y: r.bottom });
      }, delay);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      fx?.onLeave?.(e);
      hide();
    },
    onBlur: hide,
  });

  const node = tip
    ? createPortal(
        <div className={`typst-tip typst-tip-${kind}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.label}
        </div>,
        document.body,
      )
    : null;

  return { bind, node };
}
