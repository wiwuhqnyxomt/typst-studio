import type React from 'react';
import { useState, useEffect, useRef } from 'react';
import type { SpellChecker } from './SpellChecker.js';
import { SidePanel } from './SidePanel.js';
import { useMenuClose } from '../components/Menu.js';
import { useTipZone } from '../components/Tip.js';
import './ImprovePanel.css';

/* -------------------------------------------------------------------------- */
/* Typst Vector Icons                                                         */
/* -------------------------------------------------------------------------- */

export const Svg16Sliders: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M2.5 5.5H7.5M9.5 5.5H13.5M2.5 10.5H5.5M7.5 10.5H13.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    <circle cx="8.5" cy="5.5" r="1.5" stroke="currentColor" strokeWidth="1.25" fill="var(--layer-1, #ffffff)" />
    <circle cx="6.5" cy="10.5" r="1.5" stroke="currentColor" strokeWidth="1.25" fill="var(--layer-1, #ffffff)" />
  </svg>
);

export const Svg16ListUnordered: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <rect x="2" y="3" width="2" height="2" rx="1" fill="currentColor" />
    <rect x="2" y="7" width="2" height="2" rx="1" fill="currentColor" />
    <rect x="2" y="11" width="2" height="2" rx="1" fill="currentColor" />
    <path d="M6 4H14M6 8H14M6 12H14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

export const Svg16Comment: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M4.15934 9.95988L4.55037 9.5048L4.53185 9.48889L4.5121 9.47454L4.15934 9.95988ZM4.66075 11.2057L4.12409 10.9374L4.12409 10.9374L4.66075 11.2057ZM3.92117 12.1937L3.47893 11.7882L2.76278 12.5692L3.80098 12.7815L3.92117 12.1937ZM5.80148 12.1668L5.64463 11.5877H5.64463L5.80148 12.1668ZM7.2873 11.0769L7.34372 10.4796L7.0029 10.4474L6.80177 10.7244L7.2873 11.0769ZM12.7846 7.2642C12.7846 8.08221 12.3214 8.87938 11.4587 9.49557C10.5972 10.1109 9.37627 10.5103 8 10.5103V11.7103C9.59754 11.7103 11.0689 11.2487 12.1562 10.472C13.2424 9.69622 13.9846 8.57033 13.9846 7.2642H12.7846ZM8 4.01809C9.37627 4.01809 10.5972 4.41746 11.4587 5.03283C12.3214 5.64902 12.7846 6.44619 12.7846 7.2642H13.9846C13.9846 5.95806 13.2424 4.83217 12.1562 4.05635C11.0689 3.2797 9.59754 2.81809 8 2.81809V4.01809ZM3.21545 7.2642C3.21545 6.44619 3.67862 5.64902 4.54129 5.03283C5.40281 4.41746 6.62373 4.01809 8 4.01809V2.81809C6.40246 2.81809 4.93111 3.2797 3.8438 4.05635C2.75765 4.83217 2.01545 5.95806 2.01545 7.2642H3.21545ZM4.5121 9.47454C3.66805 8.86105 3.21545 8.07305 3.21545 7.2642H2.01545C2.01545 8.55526 2.74087 9.67064 3.80658 10.4452L4.5121 9.47454ZM5.1974 11.474C5.29869 11.2714 5.29614 11.0547 5.28385 10.9196C5.26957 10.7625 5.23013 10.5978 5.17378 10.4397C5.06313 10.1291 4.86124 9.77192 4.55037 9.5048L3.76831 10.415C3.88208 10.5127 3.98328 10.6737 4.04337 10.8424C4.07239 10.9239 4.08522 10.9891 4.08878 11.0283C4.09054 11.0476 4.0892 11.0515 4.09018 11.0424C4.09081 11.0366 4.09535 10.9948 4.12409 10.9374L5.1974 11.474ZM4.36341 12.5992C4.50926 12.4401 4.68493 12.2208 4.83311 12.0225C4.97147 11.8374 5.12488 11.6191 5.1974 11.474L4.12409 10.9374C4.1246 10.9363 4.12329 10.939 4.11928 10.946C4.11542 10.9528 4.11003 10.9619 4.10289 10.9735C4.08849 10.9968 4.06946 11.0262 4.04587 11.061C3.99869 11.1308 3.93863 11.2148 3.87188 11.3041C3.73636 11.4855 3.58732 11.67 3.47893 11.7882L4.36341 12.5992ZM5.64463 11.5877C5.30199 11.6805 4.90586 11.69 4.57417 11.6693C4.41257 11.6592 4.27525 11.6426 4.17956 11.6287C4.13189 11.6218 4.09501 11.6156 4.07115 11.6113C4.05923 11.6092 4.0506 11.6076 4.04553 11.6066C4.043 11.6062 4.04137 11.6058 4.04066 11.6057C4.0403 11.6056 4.04018 11.6056 4.0403 11.6056C4.04036 11.6056 4.04048 11.6057 4.04065 11.6057C4.04074 11.6057 4.04085 11.6057 4.04096 11.6058C4.04102 11.6058 4.04112 11.6058 4.04115 11.6058C4.04126 11.6058 4.04137 11.6058 3.92117 12.1937C3.80098 12.7815 3.8011 12.7815 3.80122 12.7816C3.80126 12.7816 3.80139 12.7816 3.80148 12.7816C3.80166 12.7817 3.80185 12.7817 3.80206 12.7817C3.80249 12.7818 3.80298 12.7819 3.80353 12.782C3.80462 12.7823 3.80597 12.7825 3.80756 12.7828C3.81075 12.7835 3.81492 12.7843 3.82003 12.7853C3.83025 12.7872 3.84427 12.7898 3.8618 12.7929C3.89682 12.7991 3.94599 12.8073 4.00699 12.8162C4.12863 12.8339 4.29913 12.8545 4.49944 12.867C4.89155 12.8914 5.43556 12.8875 5.95833 12.746L5.64463 11.5877ZM6.80177 10.7244C6.57004 11.0436 6.10375 11.4633 5.64463 11.5877L5.95833 12.746C6.77922 12.5236 7.45153 11.872 7.77283 11.4294L6.80177 10.7244ZM8 10.5103C7.7772 10.5103 7.55813 10.4998 7.34372 10.4796L7.23088 11.6743C7.48285 11.6981 7.73958 11.7103 8 11.7103V10.5103Z" fill="currentColor" />
  </svg>
);

export const Svg16Spellcheck: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M2 13L4.4 11L6.8 13L9.2 11L11.6 13L14 11" stroke="currentColor" strokeWidth="1.2" />
    <circle cx="8" cy="8" r="1" fill="currentColor" />
    <line x1="8.00641" y1="6" x2="8.00641" y2="2" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

export const Svg16Check: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path d="M2.45753 8.20916L6.22876 11.9804L13.7712 4.43792" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Svg16Docs: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fillRule="evenodd" clipRule="evenodd" d="M3.49915 5.14087V10.8592C3.49915 11.9219 4.32801 12.7911 5.37453 12.8554C5.41574 12.8579 5.45729 12.8592 5.49914 12.8592H12.0494V3.14087H5.49915C5.45729 3.14087 5.41574 3.14215 5.37453 3.14469C4.32801 3.20902 3.49915 4.07815 3.49915 5.14087ZM5.49915 11.6092H10.7994V4.39087H5.49915C5.223 4.39087 4.99915 4.72666 4.99915 5.14087V10.8592C4.99915 11.2734 5.223 11.6092 5.49915 11.6092Z" fill="currentColor" />
    <line x1="6" y1="6.375" x2="9" y2="6.375" stroke="currentColor" strokeWidth="1.25" />
    <line x1="6" y1="8.5" x2="7.75195" y2="8.5" stroke="currentColor" />
  </svg>
);

export const Svg16More: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <rect x="7" y="7" width="2" height="2" rx="1" fill="currentColor" />
    <rect x="3" y="7" width="2" height="2" rx="1" fill="currentColor" />
    <rect x="11" y="7" width="2" height="2" rx="1" fill="currentColor" />
  </svg>
);

export const Svg16Reply: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fillRule="evenodd" clipRule="evenodd" d="M9.68229 11.7991L9.24035 12.241L10.1242 13.1249L10.5662 12.6829L12.5662 10.6829L13.0081 10.241L12.5662 9.79905L10.5662 7.79905L10.1242 7.35711L9.24035 8.24099L9.68229 8.68294L10.6154 9.61608H6.62508C5.42081 9.61608 4.25008 8.39885 4.25008 6.74108C4.25008 5.08331 5.42081 3.86608 6.62508 3.86608H7.92547H8.55047V2.61608H7.92547H6.62508C4.55662 2.61608 3.00008 4.58067 3.00008 6.74108C3.00008 8.90149 4.55662 10.8661 6.62508 10.8661H10.6153L9.68229 11.7991Z" fill="currentColor" />
  </svg>
);

export const Svg16Trash: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path fillRule="evenodd" clipRule="evenodd" d="M6 2H10V3H13.5V4.2H12.6L11.8 13.5C11.7 14.3 11 15 10.1 15H5.9C5 15 4.3 14.3 4.2 13.5L3.4 4.2H2.5V3H6V2ZM4.6 4.2L5.4 13.4C5.4 13.6 5.6 13.8 5.9 13.8H10.1C10.4 13.8 10.6 13.6 10.6 13.4L11.4 4.2H4.6ZM7 6V12H8V6H7ZM9 6V12H10V6H9Z" fill="currentColor" />
  </svg>
);

export const Svg16Chip: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <path
      d="M7.02505 2.65002C7.02505 2.30485 6.74523 2.02502 6.40005 2.02502C6.05487 2.02502 5.77505 2.30485 5.77505 2.65002L7.02505 2.65002ZM9.02352 13.35C9.02352 13.6952 9.30334 13.975 9.64852 13.975C9.9937 13.975 10.2735 13.6952 10.2735 13.35H9.02352ZM10.2735 2.65002C10.2735 2.30485 9.9937 2.02502 9.64852 2.02502C9.30334 2.02502 9.02352 2.30485 9.02352 2.65002H10.2735ZM5.77505 13.35C5.77505 13.6952 6.05487 13.975 6.40005 13.975C6.74523 13.975 7.02505 13.6952 7.02505 13.35L5.77505 13.35ZM13.35 7.00076C13.6952 7.00076 13.975 6.72094 13.975 6.37576C13.975 6.03058 13.6952 5.75076 13.35 5.75076L13.35 7.00076ZM2.65002 8.99929C2.30485 8.99929 2.02502 9.27911 2.02502 9.62429C2.02502 9.96947 2.30485 10.2493 2.65002 10.2493V8.99929ZM13.35 10.2493C13.6952 10.2493 13.975 9.96947 13.975 9.62429C13.975 9.27911 13.6952 8.99929 13.35 8.99929V10.2493ZM2.65002 5.75076C2.30485 5.75076 2.02502 6.03058 2.02502 6.37576C2.02502 6.72093 2.30485 7.00076 2.65002 7.00076V5.75076ZM4.00002 5.00002H4.62502C4.62502 4.79292 4.79292 4.62502 5.00002 4.62502V4.00002V3.37502C4.10256 3.37502 3.37502 4.10256 3.37502 5.00002H4.00002ZM5.00002 4.00002V4.62502H11V4.00002V3.37502H5.00002V4.00002ZM11 4.00002V4.62502C11.2071 4.62502 11.375 4.79292 11.375 5.00002H12H12.625C12.625 4.10256 11.8975 3.37502 11 3.37502V4.00002ZM12 5.00002H11.375V11.0008H12H12.625C12.625 11.8982 11.8975 12.6258 11 12.6258V12.0008V11.3758H5.00002V12.0008V12.6258C4.10256 12.6258 3.37502 11.8982 3.37502 11.0008H4.00002H4.62502V5.00002H4.00002ZM4.00002 9.62429V8.99929H2.65002V9.62429V10.2493H4.00002V9.62429ZM12 9.62429V10.2493H13.35V9.62429V8.99929H12V9.62429ZM4.00002 6.37576V5.75076H2.65002V6.37576V7.00076H4.00002V6.37576Z"
      fill="currentColor"
    />
  </svg>
);

/* -------------------------------------------------------------------------- */
/* Types & Interfaces                                                         */
/* -------------------------------------------------------------------------- */

export interface MisspellingItem {
  id: string;
  fileName: string;
  fileId?: string;
  start: number;
  end: number;
  line: number;
  word: string;
}

export interface CompilerDiagnosticItem {
  id: string;
  fileName: string;
  line: number;
  severity: 'error' | 'warning';
  message: string;
  start?: number;
  end?: number;
}

export interface ImproveCommentItem {
  id: string;
  fileId?: string;
  fileName: string;
  authorName: string;
  created: number;
  line: number;
  content: string;
  resolved: boolean;
  replies?: Array<{
    id: string;
    authorName: string;
    created: number;
    content: string;
  }>;
}

// Legacy format compatibility
export interface DiagnosticItem {
  id: string;
  kind: 'error' | 'warning' | 'comment' | 'spell';
  fileName: string;
  line: number;
  message: string;
}

export interface ImprovePanelProps {
  comments?: ImproveCommentItem[];
  misspellings?: MisspellingItem[];
  compilerDiagnostics?: CompilerDiagnosticItem[];
  diagnostics?: DiagnosticItem[]; // fallback legacy
  compileError?: string;
  spellChecker?: SpellChecker | null;
  activeFileName?: string;
  onSelectDiagnostic?: (fileName: string, lineNumber: number, start?: number, end?: number) => void;
  onApplyFix?: (fileName: string, start: number, end: number, replacement: string, word?: string) => void;
  onAddToDictionary?: (word: string) => void;
  onResolveComment?: (id: string) => void;
  onDeleteComment?: (id: string) => void;
  onReplyComment?: (id: string, content: string) => void;
  onJumpToComment?: (item: ImproveCommentItem) => void;
}

function timeAgo(ts: number): string {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/* -------------------------------------------------------------------------- */
/* Compiler Diagnostic Row Component (Matches Typst.app 1:1)                  */
/* -------------------------------------------------------------------------- */

const CompilerDiagnosticRow: React.FC<{
  item: CompilerDiagnosticItem;
  onSelect?: () => void;
}> = ({ item, onSelect }) => {
  return (
    <div
      className={`improve-compiler-item is-${item.severity}`}
      onClick={onSelect}
      role="listitem"
    >
      <div className="improve-compiler-info">
        <p className="improve-compiler-message">
          <span className="improve-compiler-text">{item.message}</span>
          <span className="improve-compiler-line">
            {' '}({item.severity === 'warning' ? 'warning, ' : ''}line {item.line})
          </span>
        </p>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Peer Comment Card Component (Matches Images 2 & 3)                         */
/* -------------------------------------------------------------------------- */

const ImproveCommentCard: React.FC<{
  item: ImproveCommentItem;
  onSelect?: () => void;
  onResolve?: () => void;
  onDelete?: () => void;
  onReply?: (content: string) => void;
}> = ({ item, onSelect, onResolve, onDelete, onReply }) => {
  const [replyText, setReplyText] = useState('');

  const submitReply = () => {
    if (!replyText.trim()) return;
    onReply?.(replyText.trim());
    setReplyText('');
  };

  return (
    <div className="improve-comment-card" onClick={onSelect} role="listitem">
      <div className="improve-comment-top">
        <span className="improve-comment-author">{item.authorName}</span>
        <div className="improve-comment-meta">
          <span>{timeAgo(item.created)}</span>
          <span
            className="improve-comment-line"
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.();
            }}
          >
            Line {item.line}
          </span>
        </div>
      </div>

      <div className="improve-comment-body">{item.content}</div>

      {item.replies && item.replies.length > 0 && (
        <div className="improve-comment-replies">
          {item.replies.map((r) => (
            <div key={r.id} className="improve-comment-reply-item">
              <span className="improve-reply-author">{r.authorName}: </span>
              <span>{r.content}</span>
            </div>
          ))}
        </div>
      )}

      <div className="improve-comment-footer" onClick={(e) => e.stopPropagation()}>
        <div className="improve-comment-reply-wrap">
          <Svg16Reply className="improve-reply-icon" />
          <input
            className="improve-comment-reply-input"
            placeholder="Reply..."
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submitReply();
              }
            }}
          />
        </div>

        <div className="improve-comment-btns">
          <button
            type="button"
            className="improve-action-btn"
            title="Resolve comment"
            aria-label="Resolve"
            onClick={onResolve}
          >
            <Svg16Check />
          </button>
          <button
            type="button"
            className="improve-action-btn"
            title="Delete comment"
            aria-label="Delete"
            onClick={onDelete}
          >
            <Svg16Trash />
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Individual Misspelling / Suggestion Row                                    */
/* -------------------------------------------------------------------------- */

const MisspellingRow: React.FC<{
  item: MisspellingItem;
  spellChecker?: SpellChecker | null;
  onSelect?: () => void;
  onApplyFix?: (replacement: string) => void;
  onAddToDictionary?: () => void;
}> = ({ item, spellChecker, onSelect, onApplyFix, onAddToDictionary }) => {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  // icon-only actions get the shared fast tooltip — native `title` lags ~1s.
  // Amber stripe: these tips only exist in the misspelling context.
  const tips = useTipZone(300, 'spell');

  useEffect(() => {
    let active = true;
    if (spellChecker && item.word) {
      spellChecker.suggest(item.word).then((res) => {
        if (active && Array.isArray(res)) {
          setSuggestions(res);
        }
      }).catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [spellChecker, item.word]);

  useMenuClose(menuOpen, () => setMenuOpen(false), [menuRef]);

  const topSuggestion = suggestions.length > 0 ? suggestions[0] : null;

  return (
    <div className="improve-spell-item" onClick={onSelect} role="listitem">
      <div className="improve-spell-info">
        <p className="improve-spell-words">
          <span className="improve-misspelled-word">{item.word}</span>
          {topSuggestion && (
            <>
              {' → '}
              <span className="improve-suggestion-word">{topSuggestion}</span>
            </>
          )}
        </p>
        <p className="improve-spell-line">line {item.line}</p>
      </div>

      <div className="improve-spell-actions" onClick={(e) => e.stopPropagation()}>
        {topSuggestion ? (
          <button
            type="button"
            className="improve-action-btn"
            {...tips.bind(`Accept suggestion "${topSuggestion}"`)}
            onClick={() => onApplyFix?.(topSuggestion)}
          >
            <Svg16Check />
          </button>
        ) : (
          <div className="improve-action-spacer" />
        )}

        <button
          type="button"
          className="improve-action-btn"
          {...tips.bind(`Add "${item.word}" to dictionary`)}
          onClick={onAddToDictionary}
        >
          <Svg16Docs />
        </button>

        {suggestions.length > 1 ? (
          <div className="improve-more-wrap" ref={menuRef}>
            <button
              type="button"
              className={`improve-action-btn ${menuOpen ? 'is-active' : ''}`}
              {...tips.bind('See more suggestions')}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <Svg16More />
            </button>
            {menuOpen && (
              <div className="improve-more-menu">
                <div className="improve-more-header">Suggestions</div>
                {suggestions.map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    className="improve-more-item"
                    onClick={() => {
                      onApplyFix?.(sug);
                      setMenuOpen(false);
                    }}
                  >
                    {sug}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="improve-action-spacer" />
        )}
      </div>
      {tips.node}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Main ImprovePanel Component                                                */
/* -------------------------------------------------------------------------- */

export const ImprovePanel: React.FC<ImprovePanelProps> = ({
  comments = [],
  misspellings = [],
  compilerDiagnostics = [],
  diagnostics = [],
  compileError,
  spellChecker,
  activeFileName = 'main.typ',
  onSelectDiagnostic,
  onApplyFix,
  onAddToDictionary,
  onResolveComment,
  onDeleteComment,
  onReplyComment,
  onJumpToComment,
}) => {
  const [groupByType, setGroupByType] = useState(true);
  const [compilerExpanded, setCompilerExpanded] = useState(true);
  const [commentsExpanded, setCommentsExpanded] = useState(true);
  const [spellExpanded, setSpellExpanded] = useState(true);

  // Parse legacy compiler diagnostics if compilerDiagnostics not provided directly
  const compErrors: CompilerDiagnosticItem[] = [...compilerDiagnostics];
  if (compErrors.length === 0 && compileError) {
    const lines = compileError.split('\n');
    const firstLine = lines[0] || compileError;
    const match = firstLine.match(/([a-zA-Z0-9_.-]+\.typ):(\d+)/);
    compErrors.push({
      id: 'compile-err-1',
      severity: 'error',
      fileName: match ? match[1] : activeFileName,
      line: match ? parseInt(match[2], 10) : 1,
      message: firstLine,
    });
  }
  if (compErrors.length === 0 && diagnostics.length > 0) {
    diagnostics
      .filter((d) => d.kind === 'error' || d.kind === 'warning')
      .forEach((d) => {
        compErrors.push({
          id: d.id,
          fileName: d.fileName,
          line: d.line,
          severity: d.kind === 'error' ? 'error' : 'warning',
          message: d.message,
        });
      });
  }

  // Group comments by file
  const commentsByFile = comments.reduce<Record<string, ImproveCommentItem[]>>((acc, item) => {
    const key = item.fileName || activeFileName;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});

  // Group misspellings by file
  const spellsByFile = misspellings.reduce<Record<string, MisspellingItem[]>>((acc, item) => {
    const key = item.fileName || activeFileName;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});

  // Group compiler diagnostics by file
  const diagsByFile = compErrors.reduce<Record<string, CompilerDiagnosticItem[]>>((acc, item) => {
    const key = item.fileName || activeFileName;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});

  // Collect all unique file names for by-document flat view
  const allFileNames = Array.from(
    new Set([
      ...Object.keys(commentsByFile),
      ...Object.keys(spellsByFile),
      ...Object.keys(diagsByFile),
      activeFileName,
    ]),
  );

  const totalImprovements = comments.length + misspellings.length + compErrors.length;
  const isEmpty = totalImprovements === 0;


  return (
    <SidePanel
      title="Improve"
      ariaLabel="Improve"
      actions={
        <div className="improve-segmented-toggle">
          <button
            type="button"
            className={`improve-toggle-btn ${groupByType ? 'is-active' : ''}`}
            onClick={() => setGroupByType(true)}
            title="Group by category"
            aria-pressed={groupByType}
          >
            <Svg16Sliders />
          </button>
          <div className="improve-toggle-divider" />
          <button
            type="button"
            className={`improve-toggle-btn ${!groupByType ? 'is-active' : ''}`}
            onClick={() => setGroupByType(false)}
            title="By document"
            aria-pressed={!groupByType}
          >
            <Svg16ListUnordered />
          </button>
        </div>
      }
    >
      <div className="typst-improve-panel">
        {isEmpty ? (
          <div className="improve-empty-state">
            <div className="improve-empty-icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
              </svg>
            </div>
            <p>
              A list of improvements will be displayed here. These include peer comments, compiler errors and misspellings.
            </p>
          </div>
        ) : groupByType ? (
          /* ================================================================ */
          /* Grouped by Category View (Image 3)                               */
          /* ================================================================ */
          <div className="improve-grouped-container">
            {/* Typst Compiler Category */}
            <div
              className="improve-group-header-card"
              onClick={() => setCompilerExpanded(!compilerExpanded)}
              role="button"
              tabIndex={0}
            >
              <div className="improve-group-header-title">
                <Svg16Chip />
                <span>Typst</span>
              </div>
              <div className="improve-group-header-desc">
                {compErrors.length === 0
                  ? 'No Typst errors. Good job!'
                  : `${compErrors.filter((e) => e.severity === 'error').length} compiler error${
                      compErrors.filter((e) => e.severity === 'error').length === 1 ? '' : 's'
                    }${
                      compErrors.filter((e) => e.severity === 'warning').length > 0
                        ? `, ${compErrors.filter((e) => e.severity === 'warning').length} warning${
                            compErrors.filter((e) => e.severity === 'warning').length === 1 ? '' : 's'
                          }`
                        : ''
                    }`}
              </div>
            </div>

            {compilerExpanded && compErrors.length > 0 && (
              <div className="improve-group-content">
                {Object.entries(diagsByFile).map(([fName, items]) => (
                  <div key={fName}>
                    <div className="improve-file-header">{fName}</div>
                    {items.map((err) => (
                      <CompilerDiagnosticRow
                        key={err.id}
                        item={err}
                        onSelect={() => onSelectDiagnostic?.(err.fileName, err.line, err.start, err.end)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}

            {/* Peer Comments Category */}
            <div
              className="improve-group-header-card"
              onClick={() => setCommentsExpanded(!commentsExpanded)}
              role="button"
              tabIndex={0}
            >
              <div className="improve-group-header-title">
                <Svg16Comment />
                <span>Comments</span>
              </div>
              <div className="improve-group-header-desc">
                {comments.length === 0
                  ? 'No comments from your peers'
                  : `${comments.length} comment${comments.length === 1 ? '' : 's'} from your peers`}
              </div>
            </div>

            {commentsExpanded && comments.length > 0 && (
              <div className="improve-group-content">
                {Object.entries(commentsByFile).map(([fName, items]) => (
                  <div key={fName}>
                    <div className="improve-file-header">{fName}</div>
                    {items.map((item) => (
                      <ImproveCommentCard
                        key={item.id}
                        item={item}
                        onSelect={() => onJumpToComment?.(item)}
                        onResolve={() => onResolveComment?.(item.id)}
                        onDelete={() => onDeleteComment?.(item.id)}
                        onReply={(content) => onReplyComment?.(item.id, content)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}

            {/* Misspellings Category */}
            <div
              className="improve-group-header-card"
              onClick={() => setSpellExpanded(!spellExpanded)}
              role="button"
              tabIndex={0}
            >
              <div className="improve-group-header-title">
                <Svg16Spellcheck />
                <span>Misspellings</span>
              </div>
              <div className="improve-group-header-desc">
                {misspellings.length === 0
                  ? 'No spelling mistakes found. Great!'
                  : `${misspellings.length} spelling mistake${misspellings.length === 1 ? '' : 's'}`}
              </div>
            </div>

            {spellExpanded && misspellings.length > 0 && (
              <div className="improve-group-content">
                {Object.entries(spellsByFile).map(([fName, items]) => (
                  <div key={fName}>
                    <div className="improve-file-header">{fName}</div>
                    {items.map((item) => (
                      <MisspellingRow
                        key={item.id}
                        item={item}
                        spellChecker={spellChecker}
                        onSelect={() => onSelectDiagnostic?.(item.fileName, item.line, item.start, item.end)}
                        onApplyFix={(replacement) => onApplyFix?.(item.fileName, item.start, item.end, replacement, item.word)}
                        onAddToDictionary={() => onAddToDictionary?.(item.word)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* ================================================================ */
          /* By Document / Flat View (Image 2)                                */
          /* ================================================================ */
          <div className="improve-flat-container">
            {allFileNames.map((fName) => {
              const fileDiags = diagsByFile[fName] || [];
              const fileComments = commentsByFile[fName] || [];
              const fileSpells = spellsByFile[fName] || [];
              if (fileComments.length === 0 && fileSpells.length === 0 && fileDiags.length === 0) {
                return null;
              }
              return (
                <div key={fName}>
                  <div className="improve-file-header">{fName}</div>

                  {/* Compiler diagnostics (priority 1 in typst.app) */}
                  {fileDiags.map((err) => (
                    <CompilerDiagnosticRow
                      key={err.id}
                      item={err}
                      onSelect={() => onSelectDiagnostic?.(err.fileName, err.line, err.start, err.end)}
                    />
                  ))}

                  {/* Peer Comments (priority 2 in typst.app) */}
                  {fileComments.map((item) => (
                    <ImproveCommentCard
                      key={item.id}
                      item={item}
                      onSelect={() => onJumpToComment?.(item)}
                      onResolve={() => onResolveComment?.(item.id)}
                      onDelete={() => onDeleteComment?.(item.id)}
                      onReply={(content) => onReplyComment?.(item.id, content)}
                    />
                  ))}

                  {/* Misspellings (priority 3 in typst.app) */}
                  {fileSpells.map((item) => (
                    <MisspellingRow
                      key={item.id}
                      item={item}
                      spellChecker={spellChecker}
                      onSelect={() => onSelectDiagnostic?.(item.fileName, item.line, item.start, item.end)}
                      onApplyFix={(replacement) => onApplyFix?.(item.fileName, item.start, item.end, replacement)}
                      onAddToDictionary={() => onAddToDictionary?.(item.word)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SidePanel>
  );
};
