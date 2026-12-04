import type React from 'react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';

export interface TipsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TipsModal: React.FC<TipsModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  const shortcuts = [
    { key: 'Mod + S', desc: 'Auto-saved! Typst continuously saves your edits.' },
    { key: 'Shift + Mod + S', desc: 'Quick export document to PDF' },
    { key: 'Mod + /', desc: 'Toggle line comment (//)' },
    { key: 'Shift + Alt + A', desc: 'Toggle block comment (/* ... */)' },
    { key: 'Mod + F', desc: 'Search in project files' },
    { key: 'F2', desc: 'Rename current active file' },
    { key: 'Mod + + / Mod + -', desc: 'Zoom in / out of preview' },
    { key: 'Shift + Mod + Enter', desc: 'Enter fullscreen presentation mode' },
  ];

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Tips & Keyboard Shortcuts"
      width={460}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {shortcuts.map((s, idx) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of tips.
            key={idx}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 8px',
              borderBottom: '1px solid var(--border-secondary)',
              fontSize: 12.5,
            }}
          >
            <span style={{ color: 'var(--text-primary)' }}>{s.desc}</span>
            <kbd
              style={{
                padding: '2px 6px',
                borderRadius: 4,
                background: 'var(--layer-2)',
                border: '1px solid var(--border-secondary)',
                fontFamily: 'var(--monospace)',
                fontSize: 11,
                color: 'var(--text-secondary)',
              }}
            >
              {s.key}
            </kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
};
