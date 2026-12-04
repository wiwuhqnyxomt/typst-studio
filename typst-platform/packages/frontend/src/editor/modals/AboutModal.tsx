import type React from 'react';
import { Modal } from '../../components/Modal.js';
import { Button } from '../../components/Button.js';
import { TypstWasmCompiler } from '../TypstWasmCompiler.js';

export interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
  compilerVersion?: string;
}

export const AboutModal: React.FC<AboutModalProps> = ({ isOpen, onClose, compilerVersion }) => {
  if (!isOpen) return null;

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="About Typst"
      width={440}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13, color: 'var(--text-secondary)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          <svg width="40" height="40" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="6" fill="var(--action-primary)" />
            <path d="M7 9h18v4H18v12h-4V13H7V9z" fill="#ffffff" />
          </svg>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Typst Platform</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Collaborative Typst writing environment</div>
          </div>
        </div>

        <p style={{ margin: 0 }}>
          Typst is a modern, fast, and intuitive typesetting system designed to give you the formatting power of LaTeX with the simplicity and speed of Markdown.
        </p>

        <div style={{ padding: '8px 12px', background: 'var(--layer-2)', borderRadius: 6, fontSize: 12 }}>
          <div><strong>Compiler:</strong> Typst WebAssembly multi-worker engine</div>
          <div><strong>Default version:</strong> {TypstWasmCompiler.DEFAULT_COMPILER_VERSION}</div>
          {compilerVersion && <div><strong>Project version:</strong> {TypstWasmCompiler.resolveCompilerVersion(compilerVersion)}</div>}
          <div><strong>Available versions:</strong> {TypstWasmCompiler.COMPILER_VERSIONS.join(', ')}</div>
          <div><strong>Collaboration:</strong> Realtime Yjs CRDT over WebSocket</div>
          <div><strong>Git Integration:</strong> GitHub & GitLab bidirectional sync</div>
        </div>

        <div style={{ display: 'flex', gap: 12, marginTop: 4 }}>
          <a
            href="https://typst.app/docs"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--action-brand)', textDecoration: 'none', fontWeight: 500 }}
          >
            Documentation →
          </a>
          <a
            href="https://typst.app/universe"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--action-brand)', textDecoration: 'none', fontWeight: 500 }}
          >
            Universe Packages →
          </a>
        </div>
      </div>
    </Modal>
  );
};
