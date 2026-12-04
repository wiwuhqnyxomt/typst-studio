import { WorkspaceTabs } from './WorkspaceTabs.js';

export const adminSections = [
  { id: 'users', label: 'Users' },
  { id: 'projects', label: 'Projects' },
  { id: 'teams', label: 'Teams' },
  { id: 'invitations', label: 'Invitations' },
  { id: 'packages', label: 'Private Packages' },
  { id: 'fonts', label: 'Fonts' },
  { id: 'mail', label: 'Mail & Outbox' },
  { id: 'quotas', label: 'Tiers & Quotas' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'audit', label: 'Audit Log' },
  { id: 'system', label: 'System Ops & Audit' },
] as const;

export type AdminSection = typeof adminSections[number]['id'];

export function isAdminSection(value: string): value is AdminSection {
  return adminSections.some((section) => section.id === value);
}

export function SettingsPageHeader() {
  return (
    <header className="workspace-page-header">
      <h1 className="workspace-page-title">Settings</h1>
      <p className="workspace-page-subtitle">Manage your account, preferences, and instance settings.</p>
    </header>
  );
}

export function SettingsTabs({ active, counts }: {
  active: 'account' | AdminSection;
  counts?: Partial<Record<AdminSection, number>>;
}) {
  return (
    <WorkspaceTabs label="Personal workspace settings" items={[
      { label: 'Account', href: '/settings', active: active === 'account' },
      ...adminSections.map((section) => ({
        label: counts?.[section.id] === undefined ? section.label : `${section.label} (${counts[section.id]})`,
        href: section.id === 'users' ? '/admin' : `/admin/${section.id}`,
        active: active === section.id,
      })),
    ]} />
  );
}
