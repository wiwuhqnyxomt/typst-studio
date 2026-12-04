import type React from 'react';
import { Modal } from '../../components/Modal.js';
import { ExportMenu } from '../ExportMenu.js';

export interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectName: string;
  defaultSection?: 'pdf' | 'png' | 'svg' | 'html';
  exporting?: boolean;
  onExportPdf?: (options?: any) => void;
  onExportPng?: (options?: any) => void;
  onExportSvg?: (options?: any) => void;
  onExportHtml?: (options?: any) => void;
  htmlExportEnabled?: boolean;
  onDownloadZip?: () => void;
  onOpenSettings?: () => void;
  previewMode?: 'paged' | 'html';
  onSetPreviewMode?: (mode: 'paged' | 'html') => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  defaultSection = 'pdf',
  onExportPdf,
  onExportPng,
  onExportSvg,
  onExportHtml,
  htmlExportEnabled,
  onDownloadZip,
  onOpenSettings,
  previewMode = 'paged',
  onSetPreviewMode,
}) => {
  if (!isOpen) return null;

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Export & Preview"
      width={450}
    >
      <div style={{ margin: '-16px -20px' }}>
        <ExportMenu
          defaultSection={defaultSection}
          hideTitle={true}
          onExportPdf={onExportPdf}
          onExportPng={onExportPng}
          onExportSvg={onExportSvg}
          onExportHtml={onExportHtml}
          htmlExportEnabled={htmlExportEnabled}
          onDownloadZip={onDownloadZip}
          onOpenSettings={onOpenSettings}
          previewMode={previewMode}
          onSetPreviewMode={onSetPreviewMode}
          onClose={onClose}
        />
      </div>
    </Modal>
  );
};
