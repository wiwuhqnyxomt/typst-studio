/**
 * Unified nav rail — single server-side template.
 * Strongly-typed TypeScript implementation.
 */
import type fs from 'node:fs';
import { escHtml as esc } from './common/html.js';

const AVATAR_COLORS = [
  '#567d46', '#8a5a2a', '#9a4a7a', '#b0433a',
  '#2f6b4f', '#6d5fa0', '#a07414', '#41708a',
];

export function railInitials(name?: string | null): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const text = parts.length >= 2
    ? parts[0][0] + parts[parts.length - 1][0]
    : (parts[0] || 'U').slice(0, 2);
  return text.toUpperCase();
}

function avatarColor(name?: string | null): string {
  let hash = 0;
  const str = name || '';
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) & 0xffffffff;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export interface RailAttrsOptions {
  id?: string;
  title?: string;
  label?: string;
  role?: string;
  ariaSelected?: string | boolean;
  data?: Record<string, string>;
}

function attrs({ id, title, label, role, ariaSelected, data = {} }: RailAttrsOptions = {}): string {
  let out = '';
  if (id) out += ` id="${esc(id)}"`;
  if (role) out += ` role="${esc(role)}"`;
  if (ariaSelected !== undefined) out += ` aria-selected="${esc(ariaSelected)}"`;
  out += ` aria-label="${esc(label ?? title)}"`;
  if (title) out += ` title="${esc(title)}"`;
  for (const [key, value] of Object.entries(data)) {
    out += ` data-${esc(key)}="${esc(value)}"`;
  }
  return out;
}

export interface RailButtonOptions extends RailAttrsOptions {
  icon: string;
  href?: string;
  active?: boolean;
  target?: string;
  rel?: string;
}

/** A single rail hit area: `<button>` or `<a>` (when `href` is set). */
export function railButton({ icon, title, href, id, active = false, label, role, ariaSelected, data, target, rel }: RailButtonOptions): string {
  const cls = `rail-btn${active ? ' is-selected' : ''}`;
  const a = attrs({ id, title, label, role, ariaSelected, data });
  if (href !== undefined) {
    const t = target ? ` target="${esc(target)}"` : '';
    const r = rel ? ` rel="${esc(rel)}"` : '';
    return `<a class="${cls}"${a} href="${esc(href)}"${t}${r}>${icon}</a>`;
  }
  return `<button type="button" class="${cls}"${a}>${icon}</button>`;
}

export interface RailAvatarButtonOptions {
  name?: string | null;
  href?: string;
  id?: string;
  innerId?: string;
  title?: string;
  active?: boolean;
}

/** The avatar button at the rail's top. */
export function railAvatarButton({ name, href, id, innerId, title, active = false }: RailAvatarButtonOptions): string {
  const display = String(name || 'User');
  const icon = `<div class="rail-avatar"${innerId ? ` id="${esc(innerId)}"` : ''} title="${esc(display)}" style="background:${avatarColor(display)}">${esc(railInitials(display))}</div>`;
  return railButton({ icon, title, href, id, active });
}

export function railDivider(): string {
  return '<div class="rail-divider"></div>';
}

export interface RailLogoOptions {
  href?: string;
  title?: string;
}

export function railLogo({ href = '/', title = 'Typst' }: RailLogoOptions = {}): string {
  const mark = `<span class="rail-logo-mark" role="img" aria-label="Typst"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 6.5h14M12 6.5v11M8.5 17.5h7" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path><circle cx="18" cy="17.5" r="1.5" fill="currentColor"></circle></svg></span>`;
  return `<div class="rail-logo"><a href="${esc(href)}" title="${esc(title)}" aria-label="${esc(title)}">${mark}</a></div>`;
}

export interface RenderRailOptions {
  id?: string;
  className?: string;
  ariaLabel?: string;
  inverted?: boolean;
  top?: string[];
  bottom?: string[];
}

export function renderRail({ id, className = '', ariaLabel = 'Sidebar', inverted = false, top = [], bottom = [] }: RenderRailOptions = {}): string {
  const cls = ['typst-editor-sidebar-rail', inverted ? 'rail-inverted' : '', className]
    .filter(Boolean).join(' ');
  return `<aside${id ? ` id="${esc(id)}"` : ''} class="${cls}" aria-label="${esc(ariaLabel)}">
    <div class="rail-top">${top.join('\n')}</div>
${bottom.length ? `    <div class="rail-bottom">${bottom.join('\n')}</div>\n` : ''}  </aside>`;
}

export interface RenderLogoRailOptions {
  id?: string;
  className?: string;
  href?: string;
  label?: string;
  inverted?: boolean;
}

export function renderLogoRail({ id, className = '', href = '/', label = 'Typst', inverted = false }: RenderLogoRailOptions = {}): string {
  return renderRail({ id, className, ariaLabel: label, inverted, top: [], bottom: [railLogo({ href, title: label })] });
}

const ADMIN_TABS = [
  {
    tab: 'users', label: 'Users', title: 'Users (Accounts & Access)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  },
  {
    tab: 'projects', label: 'Projects', title: 'Projects (Documents & Workspaces)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  },
  {
    tab: 'teams', label: 'Teams', title: 'Teams (Groups & Shared Projects)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>',
  },
  {
    tab: 'invitations', label: 'Invitations', title: 'Invitations (Project & Team Shares)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
  },
  {
    tab: 'packages', label: 'Packages', title: 'Packages (Private Package Registry)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  },
  {
    tab: 'mail', label: 'Outbox & Mail', title: 'Outbox & Mail (SMTP Config & Logs)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  },
  {
    tab: 'audit', label: 'Audit Log', title: 'Audit Log (Admin Activity Records)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><circle cx="12" cy="11" r="2"/></svg>',
  },
  {
    tab: 'system', label: 'System & Ops', title: 'System & Operations (Storage & DB)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  },
  {
    tab: 'quotas', label: 'Quotas & Tiers', title: 'Quotas & Subscription Tiers (Resource Limits)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  },
  {
    tab: 'integrations', label: 'Integrations & OAuth', title: 'Integrations & OAuth (GitHub, GitLab, Zotero, Mendeley)',
    icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  },
];

const DOCS_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 4.3016C3 3.20107 3.37562 1 7.46547 1C11.5553 1 12 3.20107 12 4.3016C12 7.60321 7.46547 6.50267 7.46547 9.25401C7.46547 12.0053 7.46547 11.4551 7.46547 11.4551" stroke="currentColor" stroke-width="1.4"></path><circle cx="7.5" cy="14.5" r="1" fill="currentColor"></circle></svg>';
const EDITOR_JUMP_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
const THEME_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';

export interface RailForPageOptions {
  user?: { name?: string | null; [key: string]: any } | null;
  appOrigin?: string;
}

export function railForPage(page: 'signin' | 'reset' | 'error' | 'admin' | string, { user, appOrigin }: RailForPageOptions = {}): string {
  switch (page) {
    case 'signin':
    case 'setup':
      return renderLogoRail({ id: 'sidebar', href: '/', label: 'Typst home', inverted: true });
    case 'reset':
      return renderLogoRail({ id: 'sidebar', href: '/signin', label: 'Typst', inverted: true });
    case 'error':
      return renderLogoRail({ href: '/', label: 'Typst' });
    case 'admin': {
      const editor = appOrigin || '/';
      const name = user?.name || 'Administrator';
      return renderRail({
        className: 'app-rail',
        ariaLabel: 'Administration Sidebar',
        top: [
          railAvatarButton({ name, href: editor, id: 'railUserButton', innerId: 'railUserAvatar', title: 'Jump to Typst Editor' }),
          railDivider(),
          ...ADMIN_TABS.map((tabDef) => railButton({
            icon: tabDef.icon,
            title: tabDef.title,
            label: tabDef.label,
            role: 'tab',
            ariaSelected: 'false',
            data: { tab: tabDef.tab },
          })),
        ],
        bottom: [
          railButton({ icon: EDITOR_JUMP_ICON, title: 'Open Typst Editor', label: 'Open Typst Editor', href: editor }),
          railButton({ icon: THEME_ICON, title: 'Toggle Theme (Light / Dark)', label: 'Toggle theme', id: 'btnToggleTheme' }),
          railButton({ icon: DOCS_ICON, title: 'Help & Documentation', label: 'Help & Documentation', href: 'https://typst.app/docs', target: '_blank', rel: 'noopener noreferrer' }),
          railLogo({ href: editor, title: 'Typst' }),
        ],
      });
    }
    default:
      throw new Error(`railForPage: unknown page '${page}'`);
  }
}

export function readPageWithRail(file: string, page: string, fileSystem: typeof fs, vars: RailForPageOptions = {}): string {
  let html = fileSystem.readFileSync(file, 'utf8');
  if (html.includes('<!--RAIL-->')) html = html.replace('<!--RAIL-->', railForPage(page, vars));
  if (html.includes('<!--APP_ORIGIN-->')) html = html.replaceAll('<!--APP_ORIGIN-->', String(vars.appOrigin ?? ''));
  return html;
}
