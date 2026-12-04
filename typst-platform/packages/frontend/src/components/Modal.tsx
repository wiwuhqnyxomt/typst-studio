import { X } from 'lucide-react';
import type React from 'react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import './Modal.css';

export interface ModalProps {
  open?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number | string;
  className?: string;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  isOpen,
  onClose,
  title,
  children,
  footer,
  width = 480,
  className = '',
}) => {
  const isVisible = open ?? isOpen ?? true;

  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isVisible, onClose]);

  if (!isVisible) return null;

  // Through a portal to the body: an ancestor with layout containment (a size container, a
  // transform) would otherwise be the containing block of the "fixed" overlay, and a scrolling
  // ancestor would clip it — the manifest panel's delete dialog was cut off at the panel's edge.
  return createPortal(
    <div className={`typst-modal-overlay ${className}`} onClick={onClose} role="dialog" aria-modal="true">
      <div
        className="typst-modal-dialog"
        style={{ width, maxWidth: 'calc(100vw - 32px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {title ? (
          <div className="typst-modal-header">
            <h2 className="typst-modal-title">{title}</h2>
            <button className="typst-modal-close" onClick={onClose} aria-label="Close" type="button">
              <X size={16} />
            </button>
          </div>
        ) : null}
        <div className="typst-modal-content">{children}</div>
        {footer ? <div className="typst-modal-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
};

