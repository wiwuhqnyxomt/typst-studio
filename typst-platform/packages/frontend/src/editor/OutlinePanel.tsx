import type React from 'react';
import { useMemo, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { SidePanel } from './SidePanel.js';
import '../components/Controls.css';

export interface OutlineItem {
  level: number;
  text: string;
  lineNumber: number;
}

/** One entry of the compiler core's `outline` notification, mapped onto the
 * active file (offset = source range start as a char offset). */
export interface CoreOutlineEntry {
  title: string;
  level: number;
  offset: number;
}

export interface OutlinePanelProps {
  content: string;
  /** Core-driven outline (the bundled app's source). When present it wins
   * over the client-side heading parse — the core also sees `#heading()`. */
  entries?: CoreOutlineEntry[];
  onSelectHeading: (lineNumber: number) => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({
  content,
  entries,
  onSelectHeading,
}) => {
  const [maxLevel, setMaxLevel] = useState(6);

  const headings = useMemo(() => {
    if (entries && entries.length > 0) {
      return entries.map((e) => ({
        level: e.level,
        text: e.title,
        lineNumber:
          e.offset <= 0
            ? 1
            : content.slice(0, Math.min(e.offset, content.length)).split('\n').length,
      }));
    }
    const list: OutlineItem[] = [];
    const lines = content.split('\n');

    lines.forEach((line, idx) => {
      const match = line.match(/^(=+)\s+(.+)$/);
      if (match) {
        list.push({
          level: match[1].length,
          text: match[2].trim(),
          lineNumber: idx + 1,
        });
      }
    });

    return list;
  }, [content, entries]);

  const visibleHeadings = useMemo(() => {
    return headings.filter((h) => h.level <= maxLevel);
  }, [headings, maxLevel]);

  return (
    <SidePanel
      title="Outline"
      ariaLabel="Outline"
      actions={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            height: 22,
            border: '1px solid var(--border-secondary, #c9cbcf)',
            borderRadius: 4,
            overflow: 'hidden',
            background: 'var(--layer-1, #ffffff)',
          }}
        >
          <button
            type="button"
            className="typst-ctl typst-ctl-icon"
            onClick={() => setMaxLevel(6)}
            title="Expand all"
            style={{ width: 22, height: '100%', border: 'none', background: 'transparent' }}
          >
            <Plus size={12} />
          </button>
          <div style={{ width: 1, height: 14, background: 'var(--border-secondary, #c9cbcf)' }} />
          <button
            type="button"
            className="typst-ctl typst-ctl-icon"
            onClick={() => setMaxLevel(1)}
            title="Collapse all"
            style={{ width: 22, height: '100%', border: 'none', background: 'transparent' }}
          >
            <Minus size={12} />
          </button>
        </div>
      }
    >
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px' }}>
        {visibleHeadings.length === 0 ? (
          <div
            style={{
              padding: 12,
              fontSize: 12,
              color: 'var(--text-secondary)',
              textAlign: 'center',
            }}
          >
            No headings found in active file. Use <code>= Title</code> or <code>== Section</code> to
            structure your document.
          </div>
        ) : (
          visibleHeadings.map((h, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: a list replaced wholesale, with no local state in its rows.
              key={i}
              onClick={() => onSelectHeading(h.lineNumber)}
              style={{
                padding: '5px 8px',
                paddingLeft: (h.level - 1) * 14 + 8,
                fontSize: h.level === 1 ? 13 : 12.5,
                fontWeight: h.level === 1 ? 600 : h.level === 2 ? 500 : 400,
                color: 'var(--text-primary)',
                borderRadius: 4,
                cursor: 'pointer',
                marginBottom: 2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                display: 'flex',
                alignItems: 'center',
              }}
              onMouseEnter={(e) =>
                (e.currentTarget.style.background = 'var(--action-secondary-shaded)')
              }
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <span>{h.text}</span>
            </div>
          ))
        )}
      </div>
    </SidePanel>
  );
};
