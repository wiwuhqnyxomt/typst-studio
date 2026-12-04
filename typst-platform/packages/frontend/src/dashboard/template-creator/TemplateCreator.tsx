import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from '../../components/Button.js';
import { bootSharedCompiler } from '../../editor/TypstWasmCompiler.js';
import {
  choices,
  defaultMargins,
  generateTemplate,
  mainName,
  styleName,
  type DocConfig,
} from './generator.js';

export interface TemplateCreatorProps {
  /** The project's name; it is the document's title. */
  projectName: string;
  setProjectName: (name: string) => void;
  docConfig: DocConfig;
  setDocConfig: (config: DocConfig) => void;
  creating: boolean;
  /** Creates the project from the two generated files. */
  onCreate: () => void;
  onCancel: () => void;
}

const set = <K extends keyof DocConfig>(config: DocConfig, setConfig: (c: DocConfig) => void, key: K, value: DocConfig[K]) =>
  setConfig({ ...config, [key]: value });

/** The creator's two steps: what the document is about, and how its pages look. */
export const TemplateCreator: React.FC<TemplateCreatorProps> = ({ projectName, setProjectName, docConfig, setDocConfig, creating, onCreate, onCancel }) => {
  const [step, setStep] = useState(0);
  const [warnEmpty, setWarnEmpty] = useState(false);
  const [previewTab, setPreviewTab] = useState<'preview' | 'main' | 'template'>('preview');
  const [previewZoom, setPreviewZoom] = useState<number | 'fit'>('fit');
  const [renderedPages, setRenderedPages] = useState<Array<{ width: number; height: number; data: Uint8Array }>>([]);
  const [compiling, setCompiling] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewViewportRef = useRef<HTMLDivElement>(null);
  const files = useMemo(() => generateTemplate(projectName, docConfig), [projectName, docConfig]);
  const nameOk = projectName.trim().length > 0;

  // Live Typst WASM preview
  useEffect(() => {
    if (previewTab !== 'preview') return;
    let cancelled = false;
    setCompiling(true);
    setPreviewError(null);
    const timer = window.setTimeout(async () => {
      try {
        const compiler = bootSharedCompiler();
        await compiler.loadProject(
          [
            { name: mainName, content: files.main },
            { name: styleName, content: files.styles },
          ],
          mainName,
        );
        if (cancelled) return;
        const pageMetas = compiler.getPages();
        const dpr = window.devicePixelRatio || 1;
        const containerW = previewViewportRef.current?.clientWidth ? Math.max(180, previewViewportRef.current.clientWidth - 28) : 340;
        const next: Array<{ width: number; height: number; data: Uint8Array }> = [];
        for (let i = 0; i < pageMetas.length; i++) {
          const meta = pageMetas[i];
          const zoom = previewZoom === 'fit' ? Math.max(0.25, Math.min(2, containerW / (meta.width || 595))) : previewZoom;
          const rendered = await compiler.renderPage(i, zoom * dpr);
          if (cancelled) return;
          next.push(rendered);
        }
        setRenderedPages(next);
      } catch (err: any) {
        if (!cancelled) setPreviewError(err?.message || 'Preview compilation failed');
      } finally {
        if (!cancelled) setCompiling(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [files.main, files.styles, previewTab, previewZoom]);

  const radio = <T extends string>(name: string, options: ReadonlyArray<{ value: T; label: string }>, current: T, choose: (value: T) => void) => (
    <div className="twiz-radio-row" role="radiogroup" aria-label={name}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={current === option.value}
          className={`twiz-radio-btn ${current === option.value ? 'active' : ''}`}
          onClick={() => choose(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
  const check = (id: string, label: string, checked: boolean, choose: (value: boolean) => void, disabled = false) => (
    <label className="twiz-check-label" style={disabled ? { opacity: 0.5 } : undefined}>
      <input type="checkbox" id={id} checked={checked} disabled={disabled} onChange={(e) => choose(e.target.checked)} />
      {label}
    </label>
  );
  const numberField = (id: string, label: string, value: number, choose: (value: number) => void, min = 0, max = 99) => (
    <label className="twiz-mini-field" htmlFor={id}>
      <span>{label}</span>
      <input id={id} type="number" className="twiz-mini-input" value={value} min={min} max={max} onChange={(e) => choose(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
    </label>
  );

  return (
    <div className="twiz-customizer">
      {/* Left: the steps */}
      <div className="twiz-controls-col">
        <div className="twiz-step-meter" aria-label={`Step ${step + 1} of 2`}>
          {['About', 'Page layout'].map((title, i) => (
            <span key={title} className={`twiz-step ${i === step ? 'current' : ''} ${i < step ? 'done' : ''}`}>
              {i + 1}. {title}
            </span>
          ))}
        </div>

        {step === 0 && (
          <>
            <div className="twiz-field-group">
              <label className="twiz-group-label" htmlFor="creator-title">
                Title
              </label>
              <input
                id="creator-title"
                className="twiz-text-input"
                value={projectName}
                onChange={(e) => {
                  setProjectName(e.target.value);
                  if (e.target.value.trim()) setWarnEmpty(false);
                }}
                placeholder="Untitled document"
                autoFocus
              />
              {warnEmpty && !nameOk && <span className="twiz-hint twiz-hint-warn">Give the document a title.</span>}
            </div>
            <div className="twiz-field-group">
              <span className="twiz-group-label">Title layout</span>
              {radio(
                'Title layout',
                choices.titleKind,
                docConfig.title.kind ?? 'none',
                (value) => set(docConfig, setDocConfig, 'title', { ...docConfig.title, kind: value === 'none' ? null : value }),
              )}
            </div>
            <div className="twiz-field-row">
              {check('creator-date', 'Show date', docConfig.title.showDate, (v) => set(docConfig, setDocConfig, 'title', { ...docConfig.title, showDate: v }), docConfig.title.kind === null)}
              {check('creator-authors', 'Show authors', docConfig.title.showAuthors, (v) => set(docConfig, setDocConfig, 'title', { ...docConfig.title, showAuthors: v }))}
            </div>

            <div className="twiz-field-group">
              <span className="twiz-group-label">Authors ({docConfig.authors.authors.length})</span>
              {docConfig.authors.authors.map((author, i) => (
                <div key={i} className="twiz-author-card">
                  <input
                    className="twiz-text-input"
                    value={author.name}
                    placeholder="Name"
                    aria-label={`Author ${i + 1} name`}
                    onChange={(e) => set(docConfig, setDocConfig, 'authors', { ...docConfig.authors, authors: docConfig.authors.authors.map((a, j) => (j === i ? { ...a, name: e.target.value } : a)) })}
                  />
                  <input
                    className="twiz-text-input"
                    type="email"
                    value={author.email}
                    placeholder="Email"
                    aria-label={`Author ${i + 1} email`}
                    onChange={(e) => set(docConfig, setDocConfig, 'authors', { ...docConfig.authors, authors: docConfig.authors.authors.map((a, j) => (j === i ? { ...a, email: e.target.value } : a)) })}
                  />
                  <button type="button" className="twiz-icon-btn" title="Remove author" aria-label="Remove author" onClick={() => set(docConfig, setDocConfig, 'authors', { ...docConfig.authors, authors: docConfig.authors.authors.filter((_, j) => j !== i) })}>
                    ×
                  </button>
                </div>
              ))}
              <Button variant="secondary" size="sm" onClick={() => set(docConfig, setDocConfig, 'authors', { ...docConfig.authors, authors: [...docConfig.authors.authors, { name: '', email: '' }] })}>
                + Add author
              </Button>
              <span className="twiz-group-label" style={{ marginTop: 10 }}>
                Show for each author
              </span>
              <div className="twiz-field-row">
                {choices.authorInfos.map((info) => (
                  <React.Fragment key={info.value}>
                    {check(`creator-info-${info.value}`, info.label, docConfig.authors.includedInfos.includes(info.value), (v) =>
                      set(docConfig, setDocConfig, 'authors', {
                        ...docConfig.authors,
                        includedInfos: v ? [...docConfig.authors.includedInfos, info.value] : docConfig.authors.includedInfos.filter((x) => x !== info.value),
                      }),
                    )}
                  </React.Fragment>
                ))}
              </div>
              {docConfig.authors.includedInfos.length > 0 && (
                <div className="twiz-field-group">
                  {docConfig.authors.authors.map((author, i) => (
                    <div key={i} className="twiz-author-card">
                      {docConfig.authors.includedInfos.filter((info) => info !== 'email').map((info) => (
                        <input
                          key={info}
                          className="twiz-text-input"
                          value={author[info] ?? ''}
                          placeholder={choices.authorInfos.find((x) => x.value === info)?.label}
                          aria-label={`${info} of author ${i + 1}`}
                          onChange={(e) =>
                            set(docConfig, setDocConfig, 'authors', {
                              ...docConfig.authors,
                              authors: docConfig.authors.authors.map((a, j) => (j === i ? { ...a, [info]: e.target.value } : a)),
                            })
                          }
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="twiz-field-group">
              <span className="twiz-group-label">Front matter</span>
              {check('creator-abstract', 'Abstract', docConfig.abstract !== null, (v) => set(docConfig, setDocConfig, 'abstract', v ? { singleColumn: false, ownPage: false } : null))}
              {docConfig.abstract && (
                <div className="twiz-field-row twiz-indented">
                  {check('creator-abstract-column', 'Single column', docConfig.abstract.singleColumn, (v) => set(docConfig, setDocConfig, 'abstract', { ...docConfig.abstract!, singleColumn: v }))}
                  {check('creator-abstract-page', 'Own page', docConfig.abstract.ownPage, (v) => set(docConfig, setDocConfig, 'abstract', { ...docConfig.abstract!, ownPage: v }))}
                </div>
              )}
              {check('creator-toc', 'Table of contents', docConfig.toc !== null, (v) => set(docConfig, setDocConfig, 'toc', v ? { maxHeadingLevel: 3 } : null))}
              {docConfig.toc && numberField('creator-toc-depth', 'Deepest heading level', docConfig.toc.maxHeadingLevel, (v) => set(docConfig, setDocConfig, 'toc', { maxHeadingLevel: v }), 1, 6)}
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <div className="twiz-field-row">
              <label className="twiz-mini-field" htmlFor="creator-paper">
                <span>Paper</span>
                <select
                  id="creator-paper"
                  className="twiz-mini-input"
                  value={docConfig.page.paperSize}
                  onChange={(e) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, paperSize: e.target.value as DocConfig['page']['paperSize'] })}
                >
                  {choices.paperSize.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="twiz-group-label" style={{ alignSelf: 'center' }}>
                Columns
              </span>
              {radio('Columns', choices.columns, docConfig.page.columns, (v) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, columns: v }))}
            </div>
            <div className="twiz-field-group">
              {check('creator-margins', 'Custom margins', docConfig.page.margins !== null, (v) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, margins: v ? defaultMargins : null }))}
              {docConfig.page.margins && (
                <div className="twiz-field-row twiz-indented">
                  {(['top', 'bottom', 'left', 'right'] as const).map((side) =>
                    numberField(`creator-margin-${side}`, side, docConfig.page.margins![side].value, (v) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, margins: { ...docConfig.page.margins!, [side]: { ...docConfig.page.margins![side], value: v } } }), 0, 100),
                  )}
                  <span className="twiz-hint">mm</span>
                </div>
              )}
            </div>
            <div className="twiz-field-group">
              {check('creator-page-numbers', 'Page numbers', docConfig.page.pageNumbers !== null, (v) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, pageNumbers: v ? { showTotal: false, alignment: 'center' } : null }))}
              {docConfig.page.pageNumbers && (
                <div className="twiz-field-row twiz-indented">
                  <span className="twiz-hint">Aligned</span>
                  {radio('Page number alignment', choices.pageNumberAlignment, docConfig.page.pageNumbers.alignment, (v) => set(docConfig, setDocConfig, 'page', { ...docConfig.page, pageNumbers: { ...docConfig.page.pageNumbers!, alignment: v } }))}
                </div>
              )}
            </div>
            <div className="twiz-field-group">
              <span className="twiz-group-label">Paragraph spacing</span>
              {radio('Paragraph spacing', choices.spacing, docConfig.paragraph.spacing, (v) => set(docConfig, setDocConfig, 'paragraph', { ...docConfig.paragraph, spacing: v }))}
              <div className="twiz-field-row">
                {check('creator-justify', 'Justify text', docConfig.paragraph.justification, (v) => set(docConfig, setDocConfig, 'paragraph', { ...docConfig.paragraph, justification: v }))}
                {check('creator-hyphenate', 'Hyphenation', docConfig.paragraph.hyphenation, (v) => set(docConfig, setDocConfig, 'paragraph', { ...docConfig.paragraph, hyphenation: v }))}
              </div>
            </div>
            <div className="twiz-field-group">
              <span className="twiz-group-label">Text</span>
              <div className="twiz-field-row">
                <label className="twiz-mini-field" htmlFor="creator-lang">
                  <span>Language</span>
                  <select id="creator-lang" className="twiz-mini-input" value={docConfig.text.language} onChange={(e) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, language: e.target.value })}>
                    {['en', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'ru', 'zh', 'ja', 'ko'].map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </label>
                {radio('Font', choices.font, docConfig.text.font, (v) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, font: v }))}
              </div>
              <div className="twiz-field-row">
                {check('creator-latex', 'LaTeX-like', docConfig.text.latexLike, (v) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, latexLike: v }))}
                {check('creator-sans-headings', 'Sans-serif headings', docConfig.text.sansSerifHeading, (v) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, sansSerifHeading: v }), docConfig.text.font !== 'serif')}
              </div>
              <div className="twiz-field-row">
                <label className="twiz-mini-field" htmlFor="creator-numbering">
                  <span>Heading numbering</span>
                  <select
                    id="creator-numbering"
                    className="twiz-mini-input"
                    value={docConfig.text.headingNumbering ?? 'None'}
                    onChange={(e) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, headingNumbering: e.target.value === 'None' ? null : e.target.value })}
                  >
                    {choices.headingNumbering.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                {check('creator-runin', 'Run-in subheadings from level', docConfig.text.runInSubheadings !== null, (v) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, runInSubheadings: v ? { minLevel: 3 } : null }))}
                {docConfig.text.runInSubheadings && numberField('creator-runin-level', '', docConfig.text.runInSubheadings.minLevel, (v) => set(docConfig, setDocConfig, 'text', { ...docConfig.text, runInSubheadings: { minLevel: v } }), 1, 6)}
              </div>
            </div>
          </>
        )}

        {/* Bottom: the way through */}
        <div className="twiz-footer-actions">
          <Button variant="secondary" onClick={onCancel} disabled={creating} style={{ flex: 1, justifyContent: 'center' }}>
            Cancel
          </Button>
          {step !== 0 && (
            <Button variant="secondary" onClick={() => setStep(0)} disabled={creating} style={{ flex: 1, justifyContent: 'center' }}>
              Back
            </Button>
          )}
          {step === 0 ? (
            <Button
              variant="primary"
              onClick={() => (nameOk ? setStep(1) : setWarnEmpty(true))}
              style={{ flex: 1, justifyContent: 'center' }}
            >
              Next
            </Button>
          ) : (
            <Button variant="primary" onClick={onCreate} disabled={!nameOk || creating} style={{ flex: 2, justifyContent: 'center' }}>
              {creating ? 'Creating project…' : 'Create'}
            </Button>
          )}
        </div>
      </div>

      {/* Right: live Typst preview (default) + generated source tabs */}
      <div className="twiz-preview-col">
        <div className="twiz-preview-tabs" style={{ padding: '14px 18px 0' }}>
          <div className="twiz-tab-group">
            <button type="button" className={`twiz-file-tab ${previewTab === 'preview' ? 'active' : ''}`} onClick={() => setPreviewTab('preview')}>
              Preview
            </button>
            <button type="button" className={`twiz-file-tab ${previewTab === 'main' ? 'active' : ''}`} onClick={() => setPreviewTab('main')}>
              {mainName}
            </button>
            <button type="button" className={`twiz-file-tab ${previewTab === 'template' ? 'active' : ''}`} onClick={() => setPreviewTab('template')}>
              {styleName}
            </button>
          </div>
          {previewTab === 'preview' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="twiz-file-tab"
                title="Zoom out"
                onClick={() => setPreviewZoom((z) => (z === 'fit' ? 0.6 : Math.max(0.3, Math.round((z - 0.15) * 100) / 100)))}
              >
                <Minus size={12} />
              </button>
              <button
                type="button"
                className="twiz-file-tab"
                title="Fit page"
                onClick={() => setPreviewZoom('fit')}
              >
                {previewZoom === 'fit' ? 'Fit' : `${Math.round(previewZoom * 100)}%`}
              </button>
              <button
                type="button"
                className="twiz-file-tab"
                title="Zoom in"
                onClick={() => setPreviewZoom((z) => (z === 'fit' ? 0.9 : Math.min(2, Math.round((z + 0.15) * 100) / 100)))}
              >
                <Plus size={12} />
              </button>
            </div>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Generated starter code</span>
          )}
        </div>
        {previewTab === 'preview' ? (
          <div
            ref={previewViewportRef}
            className="twiz-code-viewport"
            style={{
              margin: '0 18px 18px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
              background: 'var(--layer-2)',
              padding: 14,
            }}
          >
            {previewError ? (
              <div style={{ fontSize: 12, color: 'var(--text-danger, #c62828)' }}>{previewError}</div>
            ) : renderedPages.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: 20 }}>
                {compiling ? 'Rendering preview…' : 'No preview pages'}
              </div>
            ) : (
              renderedPages.map((pg, idx) => (
                <TemplatePreviewCanvas key={idx} page={pg} pageNumber={idx + 1} totalPages={renderedPages.length} />
              ))
            )}
          </div>
        ) : (
          <div className="twiz-code-viewport" style={{ margin: '0 18px 18px' }}>
            <pre style={{ margin: 0, font: 'inherit', whiteSpace: 'pre' }}>{previewTab === 'main' ? files.main : files.styles}</pre>
          </div>
        )}
      </div>
    </div>
  );
};

const TemplatePreviewCanvas: React.FC<{
  page: { width: number; height: number; data: Uint8Array };
  pageNumber: number;
  totalPages: number;
}> = ({ page, pageNumber, totalPages }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !page.width || !page.height) return;
    canvas.width = page.width;
    canvas.height = page.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = new ImageData(new Uint8ClampedArray(page.data), page.width, page.height);
    ctx.putImageData(img, 0, 0);
  }, [page]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: '100%' }}>
      <canvas
        ref={canvasRef}
        style={{
          maxWidth: '100%',
          height: 'auto',
          background: '#fff',
          boxShadow: '0 1px 6px rgba(0,0,0,0.16)',
          borderRadius: 2,
        }}
      />
      <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
        Page {pageNumber} of {totalPages}
      </span>
    </div>
  );
};

export default TemplateCreator;
