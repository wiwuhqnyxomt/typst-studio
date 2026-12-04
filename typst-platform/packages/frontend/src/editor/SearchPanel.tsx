import type React from 'react';
import { useState, useMemo } from 'react';
import type { ProjectFile } from '@typst/shared';
import { Folder } from 'lucide-react';
import { SidePanel } from './SidePanel.js';
import {
  Svg16Capitalization,
  Svg16Whole,
  Svg16Regex,
  Svg16Replace,
  Svg16ReplaceAll,
} from './EditorSearchPanel.js';
import './SearchPanel.css';
import '../components/Controls.css';

export interface SearchPanelProps {
  files: ProjectFile[];
  activeFileId?: string;
  onSelectResult: (file: ProjectFile, lineNumber: number) => void;
  onUpdateFileContent?: (fileId: string, newContent: string) => void;
  showLineNumbers?: boolean;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({
  files,
  activeFileId,
  onSelectResult,
  onUpdateFileContent,
  showLineNumbers = true,
}) => {
  const [query, setQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [inProject, setInProject] = useState(true);

  // Compute matches
  const results = useMemo(() => {
    if (!query) return [];

    let pattern: RegExp;
    try {
      let src = query;
      if (!useRegex) {
        src = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      if (wholeWord) {
        src = `\\b${src}\\b`;
      }
      pattern = new RegExp(src, caseSensitive ? 'g' : 'gi');
    } catch {
      return [];
    }

    const matches: Array<{ file: ProjectFile; line: number; text: string }> = [];

    const targetFiles = inProject
      ? files
      : files.filter((f) => f.id === activeFileId);

    for (const f of targetFiles) {
      if (!f.content) continue;
      const lines = f.content.split('\n');
      lines.forEach((lineText, idx) => {
        pattern.lastIndex = 0;
        if (pattern.test(lineText)) {
          matches.push({
            file: f,
            line: idx + 1,
            text: lineText.trim(),
          });
        }
      });
    }

    return matches;
  }, [files, activeFileId, query, caseSensitive, wholeWord, useRegex, inProject]);

  // Replace single match in active file
  const handleReplace = () => {
    if (!query || !onUpdateFileContent) return;
    const targetFile = files.find((f) => f.id === activeFileId) || files[0];
    if (!targetFile?.content) return;

    try {
      let src = query;
      if (!useRegex) src = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (wholeWord) src = `\\b${src}\\b`;
      const regex = new RegExp(src, caseSensitive ? '' : 'i');
      const newContent = targetFile.content.replace(regex, replaceText);
      if (newContent !== targetFile.content) {
        onUpdateFileContent(targetFile.id, newContent);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Replace all matches
  const handleReplaceAll = () => {
    if (!query || !onUpdateFileContent) return;
    const targetFiles = inProject
      ? files
      : files.filter((f) => f.id === activeFileId);

    try {
      let src = query;
      if (!useRegex) src = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (wholeWord) src = `\\b${src}\\b`;
      const regex = new RegExp(src, caseSensitive ? 'g' : 'gi');

      for (const f of targetFiles) {
        if (!f.content) continue;
        const newContent = f.content.replace(regex, replaceText);
        if (newContent !== f.content) {
          onUpdateFileContent(f.id, newContent);
        }
      }
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <SidePanel title="Search & Replace" ariaLabel="Search & Replace">
      <div className="typst-search-panel">
        <div className="search-inputs-wrap">
          {/* Search Box */}
          <div className="search-input-box">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className="search-input-field"
              autoFocus
            />
            <div className="search-box-actions">
              <button
                type="button"
                className={`search-btn-icon ${caseSensitive ? 'is-active' : ''}`}
                onClick={() => setCaseSensitive(!caseSensitive)}
                title="Match Case (Alt+C)"
              >
                <Svg16Capitalization />
              </button>
              <button
                type="button"
                className={`search-btn-icon ${wholeWord ? 'is-active' : ''}`}
                onClick={() => setWholeWord(!wholeWord)}
                title="Match Whole Word (Alt+W)"
              >
                <Svg16Whole />
              </button>
              <button
                type="button"
                className={`search-btn-icon ${useRegex ? 'is-active' : ''}`}
                onClick={() => setUseRegex(!useRegex)}
                title="Use Regular Expression (Alt+R)"
              >
                <Svg16Regex />
              </button>
              <button
                type="button"
                className={`search-btn-icon ${inProject ? 'is-active' : ''}`}
                onClick={() => setInProject(!inProject)}
                title={inProject ? 'Search in Project' : 'Search in Active File'}
              >
                <Folder size={14} />
              </button>
            </div>
          </div>

          {/* Replace Box */}
          <div className="search-input-box">
            <input
              type="text"
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              placeholder="Replace"
              className="search-input-field"
            />
            <div className="search-box-actions">
              <button
                type="button"
                className="search-btn-icon"
                onClick={handleReplace}
                title="Replace (Cmd+1)"
              >
                <Svg16Replace />
              </button>
              <button
                type="button"
                className="search-btn-icon"
                onClick={handleReplaceAll}
                title="Replace All (Cmd+Alt+Enter)"
              >
                <Svg16ReplaceAll />
              </button>
            </div>
          </div>
        </div>

        {/* Results List */}
        <div className="search-results-list">
          {query.trim() && results.length === 0 && (
            <div style={{ padding: 12, fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center' }}>
              No matches found
            </div>
          )}

          {results.map((res, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: a list replaced wholesale, with no local state in its rows.
              key={i}
              className="search-result-item"
              onClick={() => onSelectResult(res.file, res.line)}
            >
              <div className="search-result-header">
                <span>{res.file.name}</span>
                {showLineNumbers && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>line {res.line}</span>
                )}
              </div>
              <div className="search-result-line">
                {res.text}
              </div>
            </div>
          ))}
        </div>
      </div>
    </SidePanel>
  );
};
