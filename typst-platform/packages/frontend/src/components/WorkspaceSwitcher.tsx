import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Plus } from 'lucide-react';
import { Avatar } from './Avatar.js';
import { useMenuClose } from './Menu.js';
import { RailButton } from './Rail.js';
import type { TeamSummary } from '../dashboard/Teams.js';

export function WorkspaceSwitcher({ user, teams, activeTeamId, active, onNavigate }: {
  user: { name: string; avatarUrl?: string };
  teams: TeamSummary[];
  activeTeamId?: string;
  active: boolean;
  onNavigate: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useMenuClose(open, () => setOpen(false), [triggerRef, menuRef]);

  const selected = teams.find((team) => team.id === activeTeamId);
  const navigate = (path: string) => { setOpen(false); onNavigate(path); };

  return <>
    <div className="workspace-switcher-control" ref={triggerRef}>
      <RailButton
        icon={<span className="workspace-switcher-trigger">
          <Avatar name={selected?.name ?? user.name} url={selected?.avatar ?? (selected ? undefined : user.avatarUrl)} size={32} className="rail-avatar" />
          <span className="workspace-switcher-hint"><ChevronRight size={10} strokeWidth={2.5} /></span>
        </span>}
        title="Switch workspace"
        active={open || active}
        ariaLabel="Switch workspace"
        ariaExpanded={open}
        ariaHasPopup="menu"
        onClick={() => {
          if (!open && triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect();
            const isNarrow = window.matchMedia('(max-width: 700px)').matches;
            const left = isNarrow ? Math.max(4, Math.min(rect.left, window.innerWidth - 264)) : Math.max(4, Math.min(rect.right + 4, window.innerWidth - 264));
            const railBottom = triggerRef.current.closest('.typst-editor-sidebar-rail')?.getBoundingClientRect().bottom ?? rect.bottom;
            const top = isNarrow ? Math.max(rect.bottom, railBottom) + 4 : rect.top;
            setPosition({ left, top });
          }
          setOpen(!open);
        }}
      />
    </div>
    {open && createPortal(
      <div ref={menuRef} className="typst-menu workspace-switcher" role="menu" aria-label="Workspaces"
        style={{ left: position.left, top: position.top, maxHeight: `min(70vh, 500px, calc(100vh - ${position.top + 8}px))` }}>
        <button type="button" role="menuitem" className="typst-ctl-menuitem workspace-switcher-item" onClick={() => navigate('/')}>
          <Avatar name={user.name} url={user.avatarUrl} size={32} />
          <span>{user.name}<small>Personal workspace</small></span>
          {!activeTeamId && <Check size={16} aria-label="Current workspace" />}
        </button>
        <div className="typst-menu-separator" role="separator" />
        {teams.map((team) => <button key={team.id} type="button" role="menuitem" className="typst-ctl-menuitem workspace-switcher-item" onClick={() => navigate(`/team/${encodeURIComponent(team.id)}`)}>
          <Avatar name={team.name} url={team.avatar ?? undefined} size={32} />
          <span>{team.name}<small>Team workspace</small></span>
          {activeTeamId === team.id && <Check size={16} aria-label="Current workspace" />}
        </button>)}
        <button type="button" role="menuitem" className="typst-ctl-menuitem workspace-switcher-item" onClick={() => navigate('/teams')}>
          <span className="workspace-switcher-add"><Plus size={18} /></span>
          <span>Teams and invitations</span>
        </button>
      </div>, document.body)}
  </>;
}
