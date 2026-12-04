import type React from 'react';
import { useState, useRef, useEffect } from 'react';
import { UploadCloud, FileText, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '../components/Button.js';
import { Modal } from '../components/Modal.js';
import '../components/Modal.css';

export interface FileConversionModalProps {
  isOpen: boolean;
  folderId?: string | null;
  teamId?: string;
  onClose: () => void;
  onConverted: (projectId: string) => void;
}

const SUPPORTED_EXTENSIONS = ['.docx', '.tex', '.odt', '.md', '.txt', '.zip'];

export const FileConversionModal: React.FC<FileConversionModalProps> = ({
  isOpen,
  folderId,
  teamId,
  onClose,
  onConverted,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [projectName, setProjectName] = useState('');
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setFile(null);
      setProjectName('');
      setError(null);
      setConverting(false);
      setIsDragOver(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSelectedFile = (selected: File) => {
    const ext = '.' + selected.name.split('.').pop()?.toLowerCase();
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      setError(`Unsupported file format (${ext}). Allowed formats: ${SUPPORTED_EXTENSIONS.join(', ')}`);
      return;
    }
    setError(null);
    setFile(selected);
    if (!projectName.trim()) {
      setProjectName(selected.name.replace(/\.[^/.]+$/, ''));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (selected) {
      handleSelectedFile(selected);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      handleSelectedFile(dropped);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !projectName.trim() || converting) return;

    setConverting(true);
    setError(null);

    try {
      const buffer = await file.arrayBuffer();
      let endpoint = `/v1/projects?convert=true&name=${encodeURIComponent(projectName.trim())}&fileName=${encodeURIComponent(file.name)}`;
      if (folderId) {
        endpoint += `&folder=${encodeURIComponent(folderId)}`;
      }
      if (teamId) endpoint += `&teamId=${encodeURIComponent(teamId)}`;

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
        },
        body: buffer,
      });

      if (!response.ok) {
        const errorJson = await response.json().catch(() => ({}));
        throw new Error(
          errorJson.message || `Conversion failed with status ${response.status} (${response.statusText})`
        );
      }

      const result = await response.json();
      if (result?.id) {
        onConverted(result.id);
        onClose();
      } else {
        throw new Error('Conversion endpoint returned unexpected response format');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to convert file to Typst project');
      setConverting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Start from a file"
      width={520}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={converting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="file-conversion-form"
            disabled={!file || !projectName.trim() || converting}
          >
            {converting ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Loader2 size={14} className="spin" /> Converting…
              </span>
            ) : (
              'Convert & create project'
            )}
          </Button>
        </>
      }
    >
      <form id="file-conversion-form" onSubmit={handleSubmit}>
        <p className="modal-body-desc">
          Upload an existing Word (.docx), LaTeX (.tex), OpenDocument (.odt), Markdown (.md), or archive (.zip) file. The native engine parses markup, extracts embedded images, and seeds project files.
        </p>

        {/* Drop Zone */}
        <div
          className={`modal-dropzone ${file ? 'has-file' : ''} ${isDragOver ? 'dragover' : ''}`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          role="button"
          tabIndex={0}
          aria-label="Upload document file"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,.tex,.odt,.md,.txt,.zip"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />

          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10, color: 'var(--action-primary)' }}>
            {file ? <FileText size={36} /> : <UploadCloud size={36} />}
          </div>

          {file ? (
            <div>
              <strong style={{ display: 'block', fontSize: 13, color: 'var(--text-primary)', marginBottom: 2 }}>
                {file.name}
              </strong>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {(file.size / 1024).toFixed(1)} KB &bull; Click or drop another file to replace
              </span>
            </div>
          ) : (
            <div>
              <strong style={{ display: 'block', fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                Choose a document to convert
              </strong>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                Drag and drop here, or browse from computer (.docx, .tex, .odt, .md, .zip)
              </span>
            </div>
          )}
        </div>

        {/* Project Name Field */}
        <div className="modal-field">
          <label htmlFor="conv-proj-name" className="modal-label">
            Project Name
          </label>
          <input
            id="conv-proj-name"
            className="typst-input"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="My Converted Document"
            required
            disabled={converting}
          />
        </div>

        {error && (
          <div className="modal-error-banner">
            <AlertCircle size={14} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}
      </form>
    </Modal>
  );
};
