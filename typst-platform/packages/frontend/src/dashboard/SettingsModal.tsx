import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { Button } from '../components/Button.js';
import { Badge } from '../components/Badge.js';
import { ThemePicker } from '../components/ThemePicker.js';
import './SettingsModal.css';

const TABS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'quotas', label: 'Quotas & Tier' },
  { id: 'profile', label: 'Account' },
] as const;

export interface UserQuotas {
  tierName: string;
  totalStorageMb: number;
  maxFileSizeMb: number;
  maxActiveProjects: number;
  versionRetentionDays: number;
  maxConcurrentEditors: number;
  rateLimitRpm: number;
}

function quotaValue(value: number | undefined, unit: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  return value === -1 ? 'Unlimited' : `${value} ${unit}`;
}

export function QuotaDetails({ quotas }: { quotas: UserQuotas | null }) {
  return (
    <div>
      <div className="quick-settings-tier">
        <div>
          <h3>Active Tier</h3>
          <p>Enterprise single-instance VM limits</p>
        </div>
        {quotas?.tierName && <Badge variant="brand">{quotas.tierName}</Badge>}
      </div>
      {!quotas ? <p role="status">Quota information is unavailable.</p> :
      <div className="quick-settings-quotas">
        <div className="quick-settings-quota">
          <span>Total Storage Quota</span>
          <strong>{quotaValue(quotas.totalStorageMb, 'MB')}</strong>
        </div>
        <div className="quick-settings-quota">
          <span>Maximum File Size</span>
          <strong>{quotaValue(quotas.maxFileSizeMb, 'MB')}</strong>
        </div>
        <div className="quick-settings-quota">
          <span>Max Active Projects</span>
          <strong>{quotaValue(quotas.maxActiveProjects, 'documents')}</strong>
        </div>
        <div className="quick-settings-quota">
          <span>Version History Retention</span>
          <strong>{quotaValue(quotas.versionRetentionDays, 'days')}</strong>
        </div>
        <div className="quick-settings-quota">
          <span>Max Concurrent Collaborators</span>
          <strong>{quotaValue(quotas.maxConcurrentEditors, 'editors')}</strong>
        </div>
        <div className="quick-settings-quota">
          <span>API Request Rate Limit</span>
          <strong>{quotaValue(quotas.rateLimitRpm, 'req / min')}</strong>
        </div>
      </div>}
    </div>
  );
}

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    id: string;
    name: string;
    email?: string;
  };
  quotas: UserQuotas | null;
  currentTheme: string;
  onThemeChange: (theme: string) => void;
  onSignOut?: () => void;
}

export const SettingsModal = ({
  isOpen,
  onClose,
  user,
  quotas,
  currentTheme,
  onThemeChange,
  onSignOut,
}: SettingsModalProps) => {
  const [tab, setTab] = useState<'profile' | 'appearance' | 'quotas'>('appearance');

  if (!isOpen) return null;

  return (
    <Modal open={isOpen} title="Settings" onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>Done</Button>}>
      <div className="quick-settings">
        <nav className="quick-settings-nav" aria-label="Settings sections">
          {TABS.map((item) => (
            <button key={item.id} type="button" className="quick-settings-nav-button"
              aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>

        <div className="quick-settings-content">
          {tab === 'appearance' && (
            <div>
              <h3 className="quick-settings-heading">Theme</h3>
              <p className="quick-settings-description">
                Choose how Typst looks on your device.
              </p>
              <ThemePicker theme={currentTheme} onThemeChange={onThemeChange} />
            </div>
          )}

          {tab === 'quotas' && <QuotaDetails quotas={quotas} />}

          {tab === 'profile' && (
            <div>
              <h3 className="quick-settings-heading">Account Details</h3>
              <dl className="quick-settings-account">
                <div>
                  <dt>User ID</dt>
                  <dd><code>{user.id}</code></dd>
                </div>
                <div>
                  <dt>Display Name</dt>
                  <dd><strong>{user.name}</strong></dd>
                </div>
                <div>
                  <dt>Primary Email</dt>
                  <dd>{user.email || '—'}</dd>
                </div>
              </dl>
              {onSignOut && (
                <div className="quick-settings-signout">
                  <Button
                    variant="critical"
                    onClick={() => {
                      onClose();
                      onSignOut();
                    }}
                  >
                    Sign out
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

    </Modal>
  );
};
