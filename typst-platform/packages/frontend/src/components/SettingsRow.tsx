import type { ReactNode } from 'react';
import './Settings.css';

export function SettingsRow({ label, children, anchor, contentClassName }: {
  label: string;
  children: ReactNode;
  anchor?: string;
  contentClassName?: string;
}) {
  return (
    <section className="workspace-settings-row" id={anchor}>
      <h2 className="workspace-settings-label">{label}</h2>
      <div className={['workspace-settings-content', contentClassName].filter(Boolean).join(' ')}>{children}</div>
    </section>
  );
}
