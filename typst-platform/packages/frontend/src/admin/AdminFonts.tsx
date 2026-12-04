import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '../components/Badge.js';
import { Button } from '../components/Button.js';
import { adminApi, errorMessage } from './adminApi.js';

export interface AdminFontItem {
  family: string;
  file: string;
  style: number;
  weight: number;
  source: 'builtin' | 'server' | 'bundle';
  size?: number;
  deletable: boolean;
}

const STYLE_LABELS = ['Normal', 'Italic', 'Oblique'];

function formatBytes(bytes?: number) {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AdminFonts: React.FC<{ search?: string }> = ({ search = '' }) => {
  const [fonts, setFonts] = useState<AdminFontItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadedFacesRef = useRef<Set<string>>(new Set());

  const loadPreviewFaces = (items: AdminFontItem[]) => {
    for (const item of items) {
      const key = `${item.family}|${item.style}|${item.weight}|${item.file}`;
      if (loadedFacesRef.current.has(key)) continue;
      loadedFacesRef.current.add(key);
      const encoded = item.file.split('/').map(encodeURIComponent).join('/');
      const face = new FontFace(`typst-admin-${item.file}`, `url("/assets/fonts/${encoded}")`);
      document.fonts.add(face);
      void face.load().catch(() => {});
    }
  };

  const loadFonts = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi<{ fonts: AdminFontItem[] }>('/fonts');
      setFonts(res.fonts);
      loadPreviewFaces(res.fonts);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFonts();
  }, []);

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      for (const file of Array.from(files)) {
        form.append('file', file);
      }
      const res = await fetch('/api/admin/fonts', {
        method: 'POST',
        headers: { 'X-Typst-Preflight': 'true' },
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || data.error || `Upload failed (${res.status})`);
      setFonts(data.fonts);
      loadPreviewFaces(data.fonts);
      setNotice(`Added ${data.added?.length ?? files.length} font file(s).`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRescan = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await adminApi<{ fonts: AdminFontItem[] }>('/fonts/rescan', 'POST');
      setFonts(res.fonts);
      loadPreviewFaces(res.fonts);
      setNotice(`Rescanned fonts (${res.fonts.length} faces indexed).`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (file: string) => {
    if (!window.confirm(`Delete font ${file}?`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await adminApi<{ fonts: AdminFontItem[] }>(`/fonts/${encodeURIComponent(file)}`, 'DELETE');
      setFonts(res.fonts);
      setNotice(`Deleted ${file}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const visible = q
    ? fonts.filter((f) => f.family.toLowerCase().includes(q) || f.file.toLowerCase().includes(q))
    : fonts;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          Manage server-wide Typst fonts (<code>.ttf</code>, <code>.otf</code>, <code>.ttc</code>). Changes update the compiled font index immediately without restarting the server.
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".ttf,.otf,.ttc"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => void handleUpload(e.target.files)}
          />
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleRescan()}>
            Rescan
          </Button>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
            Upload Fonts
          </Button>
        </div>
      </div>

      {error && (
        <div style={{ padding: '8px 12px', borderRadius: 6, background: 'var(--bg-critical-subtle, #fee2e2)', color: 'var(--text-critical, #991b1b)', fontSize: 13 }}>
          {error}
        </div>
      )}
      {notice && (
        <div style={{ padding: '8px 12px', borderRadius: 6, background: 'var(--bg-positive-subtle, #dcfce7)', color: 'var(--text-positive, #166534)', fontSize: 13 }}>
          {notice}
        </div>
      )}

      <div className="spreadsheet-card">
        <table className="spreadsheet-table">
          <thead>
            <tr>
              <th>Family (Preview)</th>
              <th>File</th>
              <th>Style / Weight</th>
              <th>Size</th>
              <th>Source</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-secondary)' }}>
                  Loading fonts…
                </td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-secondary)' }}>
                  No matching fonts found.
                </td>
              </tr>
            ) : (
              visible.map((font) => (
                <tr key={`${font.file}-${font.family}-${font.style}-${font.weight}`} className="spreadsheet-row">
                  <td>
                    <span style={{ fontFamily: `"typst-admin-${font.file}", sans-serif`, fontSize: 15, fontWeight: 500 }}>
                      {font.family}
                    </span>
                  </td>
                  <td style={{ fontFamily: 'var(--monospace)', fontSize: 12 }}>{font.file}</td>
                  <td>{STYLE_LABELS[font.style] ?? 'Normal'} · {font.weight}</td>
                  <td>{formatBytes(font.size)}</td>
                  <td>
                    <Badge variant={font.source === 'server' ? 'brand' : 'default'}>
                      {font.source === 'builtin' ? 'Built-in' : font.source === 'server' ? 'Server' : 'Bundle'}
                    </Badge>
                  </td>
                  <td>
                    {font.deletable ? (
                      <Button variant="critical" size="sm" disabled={busy} onClick={() => void handleDelete(font.file)}>
                        Delete
                      </Button>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>—</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
