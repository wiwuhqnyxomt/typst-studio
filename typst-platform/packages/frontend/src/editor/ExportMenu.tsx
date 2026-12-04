import type React from 'react';
import { useState, useMemo } from 'react';
import { ChevronDown, ChevronRight, Download, Info, Check } from 'lucide-react';
import { Select } from '../components/Select.js';
import './ExportMenu.css';

export interface ExportMenuProps {
  onExportPdf?: (options?: {
    version?: string;
    standards?: string[];
    tagged?: boolean;
    pretty?: boolean;
    pageRange?: string;
  }) => void;
  onExportPng?: (options?: { ppi?: number; pageRange?: string }) => void;
  onExportSvg?: (options?: { pretty?: boolean; pageRange?: string }) => void;
  onExportHtml?: (options?: { pretty?: boolean }) => void;
  htmlExportEnabled?: boolean;
  onDownloadZip?: () => void;
  onOpenSettings?: () => void;
  previewMode?: 'paged' | 'html';
  onSetPreviewMode?: (mode: 'paged' | 'html') => void;
  onClose?: () => void;
  defaultSection?: 'pdf' | 'png' | 'svg' | 'html';
  hideTitle?: boolean;
}

interface StandardDef {
  key: string;
  label: string;
  version: string;
  check: '<=' | '=';
  flags: number;
  isUa?: boolean;
}

const ARCHIVAL = 1;
const ACCESSIBLE = 16;

export const PDF_VERSIONS: Record<string, { year: number }> = {
  '1.4': { year: 2001 },
  '1.5': { year: 2003 },
  '1.6': { year: 2004 },
  '1.7': { year: 2006 },
  '2.0': { year: 2017 },
};

export const PDF_STANDARDS: Record<string, StandardDef> = {
  'a-1b': { key: 'a-1b', label: 'PDF/A-1b', version: '1.4', check: '<=', flags: 3 },
  'a-1a': { key: 'a-1a', label: 'PDF/A-1a', version: '1.4', check: '<=', flags: 9 },
  'a-2b': { key: 'a-2b', label: 'PDF/A-2b', version: '1.7', check: '<=', flags: 3 },
  'a-2u': { key: 'a-2u', label: 'PDF/A-2u', version: '1.7', check: '<=', flags: 5 },
  'a-2a': { key: 'a-2a', label: 'PDF/A-2a', version: '1.7', check: '<=', flags: 9 },
  'a-3b': { key: 'a-3b', label: 'PDF/A-3b', version: '1.7', check: '<=', flags: 35 },
  'a-3u': { key: 'a-3u', label: 'PDF/A-3u', version: '1.7', check: '<=', flags: 37 },
  'a-3a': { key: 'a-3a', label: 'PDF/A-3a', version: '1.7', check: '<=', flags: 41 },
  'a-4':  { key: 'a-4',  label: 'PDF/A-4',  version: '2.0', check: '=',  flags: ARCHIVAL },
  'a-4f': { key: 'a-4f', label: 'PDF/A-4f', version: '2.0', check: '=',  flags: 33 },
  'a-4e': { key: 'a-4e', label: 'PDF/A-4e', version: '2.0', check: '=',  flags: 33 },
  'ua-1': { key: 'ua-1', label: 'PDF/UA-1', version: '1.7', check: '<=', flags: 48, isUa: true },
};

const PDF_STANDARDS_LIST = Object.values(PDF_STANDARDS);

const STANDARD_PROPERTIES = [
  { label: 'Suitable for long-term archival', any: true },
  { label: 'Basic preservation', any: true },
  { label: 'Preserves Unicode', any: true },
  { label: 'Preserves structure', any: true },
  { label: 'Accessible', any: true },
  { label: 'File attachments', any: false },
];

function compareVersions(v1: string, v2: string): number {
  const [maj1, min1] = v1.split('.').map(Number);
  const [maj2, min2] = v2.split('.').map(Number);
  if (maj1 !== maj2) return maj1 - maj2;
  return min1 - min2;
}

function satisfiesStandardCheck(version: string, check: '<=' | '=', standardVersion: string): boolean {
  const cmp = compareVersions(version, standardVersion);
  if (check === '<=') return cmp <= 0;
  if (check === '=') return cmp === 0;
  return false;
}

const ALL_PDF_VERSIONS = ['1.4', '1.5', '1.6', '1.7', '2.0'];

function maxSatisfyingVersion(standards: StandardDef[]): string | null {
  for (let i = ALL_PDF_VERSIONS.length - 1; i >= 0; i--) {
    const v = ALL_PDF_VERSIONS[i];
    if (standards.every((s) => satisfiesStandardCheck(v, s.check, s.version))) {
      return v;
    }
  }
  return null;
}

export function isSubStandardSelectable(
  std: StandardDef,
  selectedVersion: string | null,
  hasPages: boolean,
  currentSelectedStandards?: StandardDef[]
): boolean {
  if (selectedVersion && !satisfiesStandardCheck(selectedVersion, std.check, std.version)) {
    return false;
  }
  if ((std.flags & ACCESSIBLE) && !hasPages) {
    return false;
  }
  if (currentSelectedStandards && currentSelectedStandards.length > 0) {
    if ((std.flags & ACCESSIBLE) && currentSelectedStandards.some((s) => (s.flags & ACCESSIBLE) !== 0)) {
      return false;
    }
    if ((std.flags & ARCHIVAL) && currentSelectedStandards.some((s) => (s.flags & ARCHIVAL) !== 0)) {
      return false;
    }
    const combined = [std, ...currentSelectedStandards];
    if (maxSatisfyingVersion(combined) === null) {
      return false;
    }
  }
  return true;
}

export const ExportMenu: React.FC<ExportMenuProps> = ({
  onExportPdf,
  onExportPng,
  onExportSvg,
  onExportHtml,
  htmlExportEnabled,
  onDownloadZip,
  onOpenSettings,
  previewMode = 'paged',
  onSetPreviewMode,
  onClose,
  defaultSection = 'pdf',
  hideTitle = false,
}) => {
  const [openSection, setOpenSection] = useState<'pdf' | 'png' | 'svg' | 'html' | null>(defaultSection);
  const isHtmlActive = htmlExportEnabled ?? (previewMode === 'html');

  // PDF options
  const [pdfPageRange, setPdfPageRange] = useState<'all' | 'current' | 'ranges'>('all');
  const [pdfCustomRange, setPdfCustomRange] = useState('');
  const [pdfVersion, setPdfVersion] = useState('auto');
  const [selectedStandards, setSelectedStandards] = useState<string[]>([]);
  const [taggedPdf, setTaggedPdf] = useState(true);
  const [prettyPdf, setPrettyPdf] = useState(false);

  // PNG options
  const [pngPageRange, setPngPageRange] = useState<'all' | 'current' | 'ranges'>('all');
  const [pngCustomRange, setPngCustomRange] = useState('');
  const [pngPpi, setPngPpi] = useState(144);

  // SVG options
  const [svgPageRange, setSvgPageRange] = useState<'all' | 'current' | 'ranges'>('all');
  const [svgCustomRange, setSvgCustomRange] = useState('');
  const [prettySvg, setPrettySvg] = useState(false);

  // HTML options
  const [prettyHtml, setPrettyHtml] = useState(false);

  const toggleSection = (section: 'pdf' | 'png' | 'svg' | 'html') => {
    setOpenSection((cur) => (cur === section ? null : section));
  };

  const effectiveVersion = pdfVersion === 'auto' ? null : pdfVersion;
  const hasPages = true;

  // Filter selected standards to those valid under effectiveVersion
  const validSelectedStandards = useMemo(() => {
    return selectedStandards.filter((k) => {
      const std = PDF_STANDARDS[k];
      return std && isSubStandardSelectable(std, effectiveVersion, hasPages);
    });
  }, [selectedStandards, effectiveVersion, hasPages]);

  const activeSelectedDefs = useMemo(() => {
    return validSelectedStandards.map((k) => PDF_STANDARDS[k]).filter(Boolean);
  }, [validSelectedStandards]);

  const hasUa = validSelectedStandards.includes('ua-1');

  // Compute active standard flags for the export dialog
  const activeFlags = useMemo(() => {
    if (activeSelectedDefs.length === 0) return 0;
    let flags = 0;
    for (let r = 0; r < STANDARD_PROPERTIES.length; r++) {
      const any = STANDARD_PROPERTIES[r].any;
      const bit = 1 << r;
      const hasBit = (std: StandardDef) => (std.flags & bit) !== 0;
      const match = any
        ? activeSelectedDefs.some(hasBit)
        : activeSelectedDefs.every(hasBit);
      if (match) flags |= bit;
    }
    return flags;
  }, [activeSelectedDefs]);

  // Determine auto PDF version based on maxSatisfyingVersion of selected standards
  const autoPdfVersion = useMemo(() => {
    if (activeSelectedDefs.length > 0) {
      const maxVer = maxSatisfyingVersion(activeSelectedDefs);
      if (maxVer) return maxVer;
    }
    return '1.7';
  }, [activeSelectedDefs]);

  // Limited compatibility warning: ua-1 selected, explicit version set, and version < 1.7
  const hasLimitedUaCompat = useMemo(() => {
    if (!hasUa || !effectiveVersion) return false;
    return compareVersions(effectiveVersion, '1.7') < 0;
  }, [hasUa, effectiveVersion]);

  const toggleStandard = (key: string) => {
    setSelectedStandards((prev) => {
      if (prev.includes(key)) {
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  const handleDownloadPdf = (e: React.MouseEvent) => {
    e.stopPropagation();
    const finalStandards = validSelectedStandards.map((k) => {
      const std = PDF_STANDARDS[k];
      return std ? std.label : k;
    });
    onExportPdf?.({
      version: effectiveVersion ?? undefined,
      standards: finalStandards,
      tagged: hasUa ? true : taggedPdf,
      pretty: prettyPdf,
      pageRange: pdfPageRange === 'ranges' ? pdfCustomRange : pdfPageRange,
    });
    onClose?.();
  };

  const handleDownloadPng = (e: React.MouseEvent) => {
    e.stopPropagation();
    onExportPng?.({
      ppi: pngPpi,
      pageRange: pngPageRange === 'ranges' ? pngCustomRange : pngPageRange,
    });
    onClose?.();
  };

  const handleDownloadSvg = (e: React.MouseEvent) => {
    e.stopPropagation();
    onExportSvg?.({
      pretty: prettySvg,
      pageRange: svgPageRange === 'ranges' ? svgCustomRange : svgPageRange,
    });
    onClose?.();
  };

  const handleDownloadHtml = (e: React.MouseEvent) => {
    e.stopPropagation();
    onExportHtml?.({ pretty: prettyHtml });
    onClose?.();
  };

  const handleDownloadZip = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDownloadZip?.();
    onClose?.();
  };

  return (
    <div className="typst-export-popover" onClick={(e) => e.stopPropagation()}>
      {!hideTitle && (
        <div className="export-popover-header">
          <h2>Export &amp; Preview</h2>
        </div>
      )}

      <div className="export-popover-sections">
        {/* PDF Section */}
        <div className={`export-accordion ${openSection === 'pdf' ? 'is-open' : ''}`}>
          <div
            className="export-accordion-header"
            onClick={() => toggleSection('pdf')}
            role="button"
            tabIndex={0}
          >
            <span className="export-chevron">
              {openSection === 'pdf' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            <h3>PDF</h3>
            <div className="export-header-actions">
              {previewMode === 'paged' ? (
                <span className="export-previewed-tag">Previewed</span>
              ) : (
                <button
                  type="button"
                  className="export-preview-link"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSetPreviewMode?.('paged');
                  }}
                  title="Preview as a paged document"
                >
                  Preview
                </button>
              )}
              <button
                type="button"
                className="export-dl-icon-btn"
                title="Download"
                onClick={handleDownloadPdf}
              >
                <Download size={13} />
              </button>
            </div>
          </div>

          {openSection === 'pdf' && (
            <div className="export-accordion-body">
              <div className="export-grid-row">
                <label htmlFor="export-pdf-page-range">Page range</label>
                <Select
                  id="export-pdf-page-range"
                  value={pdfPageRange}
                  onChange={(v) => setPdfPageRange(v as any)}
                  className="export-select"
                  options={[
                    { value: 'all', label: 'All pages' },
                    { value: 'current', label: 'Current page' },
                    { value: 'ranges', label: 'Custom ranges…' },
                  ]}
                />
              </div>

              {pdfPageRange === 'ranges' && (
                <div className="export-grid-row">
                  <label htmlFor="export-pdf-custom-range">Pages</label>
                  <input
                    id="export-pdf-custom-range"
                    type="text"
                    value={pdfCustomRange}
                    onChange={(e) => setPdfCustomRange(e.target.value)}
                    placeholder="e.g. 1-3, 5"
                    className="export-text-input"
                  />
                </div>
              )}

              <div className="export-grid-row">
                <label className="label-with-info" htmlFor="export-pdf-version" title="Newer versions have more features and are more accessible, older versions are more compatible.">
                  <span>PDF version</span>
                  <span className="export-info-icon"><Info size={12} /></span>
                </label>
                <Select
                  id="export-pdf-version"
                  value={pdfVersion}
                  onChange={(newVer) => {
                    setPdfVersion(newVer);
                    const v = newVer === 'auto' ? null : newVer;
                    setSelectedStandards((prev) =>
                      prev.filter((k) => {
                        const std = PDF_STANDARDS[k];
                        return std && isSubStandardSelectable(std, v, hasPages);
                      })
                    );
                  }}
                  className="export-select"
                  options={[
                    { value: 'auto', label: `Automatic (PDF ${autoPdfVersion})` },
                    { value: '1.4', label: 'PDF 1.4 (2001)' },
                    { value: '1.5', label: 'PDF 1.5 (2003)' },
                    { value: '1.6', label: 'PDF 1.6 (2004)' },
                    { value: '1.7', label: 'PDF 1.7 (2006)' },
                    { value: '2.0', label: 'PDF 2.0 (2017)' },
                  ]}
                />
              </div>

              <div className="export-grid-row-standard">
                <label className="label-with-info" title="Standards help to optimize your document for different uses. Choose PDF/A for archival and PDF/UA for accessibility. More information available in the PDF documentation.">
                  <span>PDF standard</span>
                  <span className="export-info-icon"><Info size={12} /></span>
                </label>
                <div className="export-pills-wrap">
                  {PDF_STANDARDS_LIST.map((std) => {
                    const isSelected = validSelectedStandards.includes(std.key);
                    const disabled = !isSelected && !isSubStandardSelectable(std, effectiveVersion, hasPages, activeSelectedDefs);
                    return (
                      <button
                        key={std.key}
                        type="button"
                        disabled={disabled}
                        className={`export-standard-pill ${isSelected ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}`}
                        onClick={() => {
                          if (disabled) return;
                          toggleStandard(std.key);
                        }}
                        title={disabled ? 'Incompatible with current version or selected standards' : undefined}
                      >
                        {std.isUa && <span style={{ marginRight: 3, fontSize: 10 }}>♿</span>}
                        {std.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeSelectedDefs.length > 0 && (activeFlags !== 0 || hasLimitedUaCompat) && (
                <div className="export-standard-properties">
                  <hr />
                  <ul>
                    {STANDARD_PROPERTIES.filter((_, idx) => (activeFlags & (1 << idx)) !== 0).map((prop) => (
                      <li key={prop.label}>
                        <Check size={12} className="export-prop-check" />
                        <span>{prop.label}</span>
                      </li>
                    ))}
                    {hasLimitedUaCompat && (
                      <li className="export-prop-warning">
                        <Info size={12} className="export-prop-warn-icon" />
                        <span>PDF {effectiveVersion} has limited compatibility with PDF/UA-1</span>
                      </li>
                    )}
                  </ul>
                </div>
              )}

              <div className="export-grid-row-check">
                <label className="label-with-info" htmlFor="export-tagged-pdf" title="Tags allow screen readers and other Assistive Technology to process your PDF. PDFs without tags are inaccessible.">
                  <span>Tagged PDF</span>
                  <span className="export-info-icon"><Info size={12} /></span>
                </label>
                <input
                  id="export-tagged-pdf"
                  type="checkbox"
                  checked={hasUa ? true : taggedPdf}
                  disabled={hasUa}
                  onChange={(e) => setTaggedPdf(e.target.checked)}
                  className="export-checkbox"
                />
              </div>

              <div className="export-grid-row-check">
                <label className="label-with-info" htmlFor="export-pretty-pdf" title="Pretty-printed PDFs consume much more space, but their internal structure is easier to inspect for humans. Primarily useful for developers.">
                  <span>Pretty-print</span>
                  <span className="export-info-icon"><Info size={12} /></span>
                </label>
                <input
                  id="export-pretty-pdf"
                  type="checkbox"
                  checked={prettyPdf}
                  onChange={(e) => setPrettyPdf(e.target.checked)}
                  className="export-checkbox"
                />
              </div>
            </div>
          )}
        </div>

        {/* PNG Section */}
        <div className={`export-accordion ${openSection === 'png' ? 'is-open' : ''}`}>
          <div
            className="export-accordion-header"
            onClick={() => toggleSection('png')}
            role="button"
            tabIndex={0}
          >
            <span className="export-chevron">
              {openSection === 'png' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            <h3>PNG</h3>
            <div className="export-header-actions">
              <button
                type="button"
                className="export-dl-icon-btn"
                title="Download"
                onClick={handleDownloadPng}
              >
                <Download size={13} />
              </button>
            </div>
          </div>

          {openSection === 'png' && (
            <div className="export-accordion-body">
              <div className="export-grid-row">
                <label htmlFor="export-png-page-range">Page range</label>
                <Select
                  id="export-png-page-range"
                  value={pngPageRange}
                  onChange={(v) => setPngPageRange(v as any)}
                  className="export-select"
                  options={[
                    { value: 'all', label: 'All pages' },
                    { value: 'current', label: 'Current page' },
                    { value: 'ranges', label: 'Custom ranges…' },
                  ]}
                />
              </div>

              {pngPageRange === 'ranges' && (
                <div className="export-grid-row">
                  <label htmlFor="export-png-custom-range">Pages</label>
                  <input
                    id="export-png-custom-range"
                    type="text"
                    value={pngCustomRange}
                    onChange={(e) => setPngCustomRange(e.target.value)}
                    placeholder="e.g. 1-3, 5"
                    className="export-text-input"
                  />
                </div>
              )}

              <div className="export-grid-row">
                <label htmlFor="export-png-ppi">Pixels per inch</label>
                <input
                  id="export-png-ppi"
                  type="number"
                  value={pngPpi}
                  min={72}
                  max={1200}
                  step={1}
                  onChange={(e) => setPngPpi(parseInt(e.target.value, 10) || 144)}
                  className="export-number-input"
                />
              </div>
            </div>
          )}
        </div>

        {/* SVG Section */}
        <div className={`export-accordion ${openSection === 'svg' ? 'is-open' : ''}`}>
          <div
            className="export-accordion-header"
            onClick={() => toggleSection('svg')}
            role="button"
            tabIndex={0}
          >
            <span className="export-chevron">
              {openSection === 'svg' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            <h3>SVG</h3>
            <div className="export-header-actions">
              <button
                type="button"
                className="export-dl-icon-btn"
                title="Download"
                onClick={handleDownloadSvg}
              >
                <Download size={13} />
              </button>
            </div>
          </div>

          {openSection === 'svg' && (
            <div className="export-accordion-body">
              <div className="export-grid-row">
                <label htmlFor="export-svg-page-range">Page range</label>
                <Select
                  id="export-svg-page-range"
                  value={svgPageRange}
                  onChange={(v) => setSvgPageRange(v as any)}
                  className="export-select"
                  options={[
                    { value: 'all', label: 'All pages' },
                    { value: 'current', label: 'Current page' },
                    { value: 'ranges', label: 'Custom ranges…' },
                  ]}
                />
              </div>

              {svgPageRange === 'ranges' && (
                <div className="export-grid-row">
                  <label htmlFor="export-svg-custom-range">Pages</label>
                  <input
                    id="export-svg-custom-range"
                    type="text"
                    value={svgCustomRange}
                    onChange={(e) => setSvgCustomRange(e.target.value)}
                    placeholder="e.g. 1-3, 5"
                    className="export-text-input"
                  />
                </div>
              )}

              <div className="export-grid-row-check">
                <label className="label-with-info" htmlFor="export-pretty-svg" title="Pretty-printed SVGs consume more space, but are easier to inspect for humans.">
                  <span>Pretty-print</span>
                  <span className="export-info-icon"><Info size={12} /></span>
                </label>
                <input
                  id="export-pretty-svg"
                  type="checkbox"
                  checked={prettySvg}
                  onChange={(e) => setPrettySvg(e.target.checked)}
                  className="export-checkbox"
                />
              </div>
            </div>
          )}
        </div>

        {/* HTML Section */}
        {isHtmlActive ? (
          <div className={`export-accordion ${openSection === 'html' ? 'is-open' : ''}`}>
            <div
              className="export-accordion-header"
              onClick={() => toggleSection('html')}
              role="button"
              tabIndex={0}
            >
              <span className="export-chevron">
                {openSection === 'html' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
              <h3>HTML</h3>
              <div className="export-header-actions">
                {previewMode === 'html' ? (
                  <span className="export-previewed-tag">Previewed</span>
                ) : (
                  <button
                    type="button"
                    className="export-preview-link"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSetPreviewMode?.('html');
                    }}
                    title="Preview as HTML"
                  >
                    Preview
                  </button>
                )}
                <button
                  type="button"
                  className="export-dl-icon-btn"
                  title="Download"
                  onClick={handleDownloadHtml}
                >
                  <Download size={13} />
                </button>
              </div>
            </div>

            {openSection === 'html' && (
              <div className="export-accordion-body">
                <div className="export-grid-row-check">
                  <label className="label-with-info" htmlFor="export-pretty-html" title="Pretty-printed HTML consumes more space, but is easier to read for humans.">
                    <span>Pretty-print</span>
                    <span className="export-info-icon"><Info size={12} /></span>
                  </label>
                  <input
                    id="export-pretty-html"
                    type="checkbox"
                    checked={prettyHtml}
                    onChange={(e) => setPrettyHtml(e.target.checked)}
                    className="export-checkbox"
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="export-accordion export-accordion-disabled">
            <div className="export-accordion-header is-disabled">
              <span className="export-chevron" />
              <h3 style={{ color: 'var(--text-disabled, #8e909a)' }}>HTML</h3>
              <div className="export-header-actions" style={{ color: 'var(--text-disabled, #8e909a)', fontSize: 12 }}>
                Enable it in{' '}
                <button
                  type="button"
                  className="export-settings-link"
                  onClick={() => {
                    onClose?.();
                    onOpenSettings?.();
                  }}
                >
                  the project settings
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Project Archive Section */}
        <div className="export-accordion">
          <div
            className="export-accordion-header"
            onClick={handleDownloadZip}
            role="button"
            tabIndex={0}
            title="Download full project archive as ZIP"
          >
            <span className="export-chevron" />
            <h3>Project archive</h3>
            <div className="export-header-actions">
              <button
                type="button"
                className="export-dl-icon-btn"
                title="Download"
                onClick={handleDownloadZip}
              >
                <Download size={13} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
