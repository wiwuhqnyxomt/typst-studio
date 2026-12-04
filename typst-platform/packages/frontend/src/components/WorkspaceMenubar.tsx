import type React from 'react';
import { Menubar } from './Menubar.js';

export type DashboardAction = 'project' | 'folder' | 'template';
export type DashboardView = 'grid' | 'table';

export const WorkspaceMenubar: React.FC<{
  view: DashboardView;
  onViewChange: (view: DashboardView) => void;
  onDashboardAction: (action: DashboardAction) => void;
  onAbout: () => void;
  onSettings: () => void;
  onTeams: () => void;
  onSignOut: () => void;
}> = ({ view, onViewChange, onDashboardAction, onAbout, onSettings, onTeams, onSignOut }) => (
  <Menubar
    className="topbar-left workspace-menubar"
    ariaLabel="Workspace menu"
    menus={[
      { id: 'typst', label: 'Typst', entries: [
        { label: 'About Typst', onSelect: onAbout },
        'divider',
        { label: 'Account settings', onSelect: onSettings },
        { label: 'Teams and invitations', onSelect: onTeams },
        { label: 'Sign out', onSelect: onSignOut },
      ] },
      { id: 'project', label: 'Project', entries: [
        { label: 'New project', onSelect: () => onDashboardAction('project') },
        { label: 'New folder', onSelect: () => onDashboardAction('folder') },
        { label: 'Start from template', onSelect: () => onDashboardAction('template') },
      ] },
      { id: 'view', label: 'View', entries: [
        { label: 'Grid view', onSelect: () => onViewChange('grid'), selected: view === 'grid' },
        { label: 'Table view', onSelect: () => onViewChange('table'), selected: view === 'table' },
      ] },
    ]}
  />
);
