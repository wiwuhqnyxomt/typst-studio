import type React from 'react';

/**
 * The ONE file-type icon set — consumed by the FileTree panel, the history
 * files-in-comparison rows, and every file chip elsewhere. Ported verbatim
 * from FileTree's inline markup so a `.typ` file renders the same filled
 * Typst glyph in every surface that lists files. Do NOT add per-feature
 * icon sets next to this — extend the branches here instead.
 */

export interface FiletypeIconProps {
  /** File name — the extension picks the glyph. */
  name: string;
  /** True for binary blobs that aren't images (falls back to the generic doc). */
  binary?: boolean;
  /** Rendered square size; the FileTree rows use 14. */
  size?: number;
  className?: string;
}

const isImagePath = (name: string) => /\.(png|jpg|jpeg|svg|webp|gif)$/i.test(name);

export const FiletypeIcon: React.FC<FiletypeIconProps> = ({ name, binary, size = 14, className }) => {
  const common = { width: size, height: size, className, 'aria-hidden': true as const };
  if (!binary && isImagePath(name)) {
    return (
      <svg {...common} viewBox="0 0 16 16" fill="currentColor">
        <rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="5.5" cy="5.5" r="1.5" fill="currentColor" />
        <path d="M14 11l-3.5-3.5-5 5" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (/\.(typ|typst)$/i.test(name)) {
    return (
      <svg {...common} viewBox="0 0 24 24" fill="var(--action-primary)">
        <rect width="24" height="24" rx="4" fill="var(--action-primary)" />
        <path d="M6 6h12v3l-7 9h7v3H6v-3l7-9H6V6z" fill="#fff" />
      </svg>
    );
  }
  if (/\.(bib|biblatex)$/i.test(name)) {
    return (
      <svg {...common} viewBox="0 0 16 16" fill="currentColor">
        <path d="M3 2h10v12H3z" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M6 5h4M6 8h4M6 11h2" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <svg {...common} viewBox="0 0 16 16" fill="currentColor">
      <path d="M4 2h5.5L13 5.5V14H4z" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
};
