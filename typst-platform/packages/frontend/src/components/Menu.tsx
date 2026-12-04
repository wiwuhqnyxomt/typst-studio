import { useEffect, type RefObject } from 'react';

/**
 * Close-on-outside-click + Escape for every dropdown menu in the app (the
 * ONE dismissal template — menubar, preview menus, pickers all share it).
 *
 * Call it with the open flag, an onClose callback and the refs of every
 * element that may be clicked to keep the menu open (the trigger button
 * AND the floating panel):
 *
 *   const [open, setOpen] = useState(false);
 *   const btnRef = useRef<HTMLButtonElement>(null);
 *   const menuRef = useRef<HTMLDivElement>(null);
 *   useMenuClose(open, () => setOpen(false), [btnRef, menuRef]);
 *
 * `closeOnScroll` is for PORTAL panels only (position:fixed can detach from
 * their trigger when the page scrolls). Anchored (absolute) panels move
 * with their trigger — closing them on any scroll would kill menus over
 * auto-scrolling surfaces (the preview follows the caret through compiles).
 */
export function useMenuClose(
  open: boolean,
  onClose: () => void,
  refs: Array<RefObject<HTMLElement | null>>,
  options?: { closeOnScroll?: boolean },
): void {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!refs.some((r) => r.current?.contains(target))) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && refs.some((r) => r.current?.contains(target))) return;
      onClose();
    };
    // Clicks inside iframes (preview) never reach this document.
    const onBlur = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    if (options?.closeOnScroll) document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      if (options?.closeOnScroll) document.removeEventListener('scroll', onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);
}
