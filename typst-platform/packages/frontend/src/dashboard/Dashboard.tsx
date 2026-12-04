import {
  Check,
  Copy,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Home,
  MoreHorizontal,
  Package,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import React, { useMemo, useRef, useState, useEffect } from 'react';
import type { Project, PrivatePackage, Folder as FolderType } from '@typst/shared';
import { AppShell } from '../components/AppShell.js';
import { WorkspaceTopbar } from '../components/WorkspaceTopbar.js';
import { WorkspaceTabs } from '../components/WorkspaceTabs.js';
import type { DashboardAction, DashboardView } from '../components/WorkspaceMenubar.js';
import { Avatar } from '../components/Avatar.js';
import { Button } from '../components/Button.js';
import { useMenuClose } from '../components/Menu.js';
import { ContextMenu, type ContextMenuEntry } from '../components/ContextMenu.js';
import { CreateProjectModal } from './CreateProjectModal.js';
import { TemplateWizardModal } from './TemplateWizardModal.js';
import { FileConversionModal } from './FileConversionModal.js';
import { GitCloneModal } from './GitCloneModal.js';
import { beginItemDrag } from './dragGhost.js';
import {
  CreateFolderModal,
  RenameFolderModal,
  MoveItemModal,
  MoveWorkspaceModal,
  DeleteFolderModal,
} from './FolderModals.js';
import type { TeamSummary } from './Teams.js';
import './Dashboard.css';

export interface DashboardProps {
  projects: Project[];
  teamId?: string;
  folders?: FolderType[];
  packages?: PrivatePackage[];
  packagesLoading?: boolean;
  packagesError?: string;
  currentUser: {
    id: string;
    name: string;
    email?: string;
    avatarUrl?: string;
  };
  onOpenProject: (projectId: string) => void;
  onCreateProject: (
    name: string,
    templateId?: string,
    templateObj?: any,
    folderId?: string | null,
    files?: Array<{ name: string; text: string }>
  ) => Promise<void>;
  onDeleteProject?: (projectId: string) => void;
  onDeletePackage?: (pkg: { name: string; version: string; projectId?: string }) => void;
  onRenameProject?: (id: string, name: string) => Promise<void>;
  onCreateFolder?: (name: string, parentId?: string | null) => Promise<FolderType | null>;
  onUpdateFolder?: (id: string, name?: string, parentId?: string | null) => Promise<void>;
  onDeleteFolder?: (id: string) => Promise<void>;
  onMoveProject?: (projectId: string, folderId: string | null) => Promise<void>;
  teams?: TeamSummary[];
  onMoveProjectToOwner?: (projectId: string, ownerId: string | null) => Promise<void>;
  menubar: React.ReactNode;
  viewMode: DashboardView;
  onViewModeChange: (mode: DashboardView) => void;
  action: DashboardAction | null;
  onActionHandled: () => void;
  onNavigateSettings: () => void;
  /** The left rail column — rendered into the AppShell aside slot. */
  aside?: React.ReactNode;
}

function formatDate(ts: number | undefined): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 86400000 * 7) return `${Math.floor(diff / 86400000)}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function DashboardViewToggle({ viewMode, onChange }: { viewMode: DashboardView; onChange: (mode: DashboardView) => void }) {
  return <div style={{ display: 'flex', gap: 2 }}>
    <button type="button" className={`dash-toggle icon ${viewMode === 'grid' ? 'toggled' : ''}`}
      onClick={() => onChange('grid')} title="View items as a grid" aria-pressed={viewMode === 'grid'}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
      </svg>
    </button>
    <button type="button" className={`dash-toggle icon ${viewMode === 'table' ? 'toggled' : ''}`}
      onClick={() => onChange('table')} title="View items as a table" aria-pressed={viewMode === 'table'}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2 3.5h12M2 8h12M2 12.5h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </button>
  </div>;
}

function packageThumbnailUrl(pkg: PrivatePackage): string | undefined {
  if (!pkg.template?.thumbnail) return undefined;
  const name = encodeURIComponent(pkg.name);
  const version = encodeURIComponent(pkg.version).replace(/%2B/gi, '+');
  // a name is the owner's to give: say whose release's picture this is, where the entry knows
  const owner = (pkg as { _ownerId?: string | null })._ownerId;
  const query = `${pkg.updatedAt == null ? '' : `?v=${encodeURIComponent(String(pkg.updatedAt))}`}${owner ? `${pkg.updatedAt == null ? '?' : '&'}owner=${encodeURIComponent(owner)}` : ''}`;
  return `/v1/package/local/thumbnails/${name}-${version}.webp${query}`;
}

// Thumbnails already shown this session render instantly on remount (no fade-in).
const loadedThumbnails = new Set<string>();

function PackagePreview({ name, thumbnailUrl }: { name: string; thumbnailUrl?: string }) {
  const [imageResult, setImageResult] = useState<{ url: string; loaded: boolean } | null>(null);
  const imageFailed = Boolean(imageResult && imageResult.url === thumbnailUrl && !imageResult.loaded);
  const imageLoaded = Boolean(thumbnailUrl && loadedThumbnails.has(thumbnailUrl)) || Boolean(imageResult && imageResult.url === thumbnailUrl && imageResult.loaded);
  return <>
    <Package size={48} strokeWidth={1.2} aria-hidden="true" />
    <span className="dash-pkg-preview-name">{name}</span>
    {thumbnailUrl && !imageFailed && <div className={`dash-card-thumb ${imageLoaded ? 'is-loaded' : ''}`}>
      <img key={thumbnailUrl} src={thumbnailUrl} alt={`${name} template`} loading="lazy" decoding="async" draggable={false}
        onLoad={() => { loadedThumbnails.add(thumbnailUrl); setImageResult({ url: thumbnailUrl, loaded: true }); }}
        onError={() => setImageResult({ url: thumbnailUrl, loaded: false })} />
    </div>}
  </>;
}

const PROJECT_GRADIENTS = [
  'linear-gradient(135deg, #1a6148 0%, #4bc37d 100%)', // Typst signature Teal
  'linear-gradient(135deg, #0056b3 0%, #38bdf8 100%)', // Typst Cobalt Blue
  'linear-gradient(135deg, #6b21a8 0%, #c084fc 100%)', // Violet
  'linear-gradient(135deg, #c40d1e 0%, #f76029 100%)', // Coral Crimson
  'linear-gradient(135deg, #d97706 0%, #fbbf24 100%)', // Amber
  'linear-gradient(135deg, #d7278f 0%, #eb90d8 100%)', // Magenta
  'linear-gradient(135deg, #0f766e 0%, #2dd4bf 100%)', // Emerald Turquoise
  'linear-gradient(135deg, #1e3a8a 0%, #60a5fa 100%)', // Navy
];

function getProjectGradient(name: string = '', id: string = ''): string {
  const str = name || id || 'typst';
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % PROJECT_GRADIENTS.length;
  return PROJECT_GRADIENTS[index];
}

const FolderShape: React.FC<{ id?: string }> = ({ id = 'default' }) => {
  const gradId = `folder-grad-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return (
    <svg
      className="dash-folder-shape"
      width="160"
      height="157"
      viewBox="0 0 160 157"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        className="dash-folder-shape-path"
        d="M32.435.5a31.5 31.5 0 0 1 28.696 18.507l.238.538 20.008 46.478A16.5 16.5 0 0 0 96.532 76H159.5v75a5.5 5.5 0 0 1-5.5 5.5H6A5.5 5.5 0 0 1 .5 151V.5h31.935Z"
        fill={`url(#${gradId})`}
      />
      <defs>
        <linearGradient id={gradId} x1="160" y1="208" x2="-14.9256" y2="13.4178" gradientUnits="userSpaceOnUse">
          <stop offset="0" className="dash-folder-grad-start" />
          <stop offset="1" className="dash-folder-grad-end" />
        </linearGradient>
      </defs>
    </svg>
  );
};

interface TemplateOption {
  value: string;
  title: string;
  searchTitle: string;
  subtitle: string;
  icon: React.ReactNode;
}

const TEMPLATE_OPTIONS: TemplateOption[] = [
  {
    value: 'template',
    title: 'Start from template',
    searchTitle: 'New from template',
    subtitle: 'Configure a template to get going',
    icon: (
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M7.51276 3.36329L13.5226 6.55953L8.83344 8.26405C8.72694 8.30277 8.60902 8.29449 8.50897 8.24128L2.49915 5.04503L7.18828 3.34051L6.9833 2.77661L7.18828 3.34051C7.29479 3.3018 7.41271 3.31008 7.51276 3.36329Z"
          stroke="currentColor"
          strokeWidth="1.2"
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M4.08515 8.11993L1.15879 9.18368C0.996005 9.24285 0.98028 9.4669 1.1332 9.54823L7.93656 13.1665C8.18669 13.2995 8.4815 13.3202 8.74776 13.2234L14.2816 11.2119C14.4444 11.1527 14.4601 10.9286 14.3072 10.8473L11.3552 9.27736L8.85232 10.1872C8.5195 10.3082 8.15099 10.2823 7.83833 10.116L4.08515 8.11993Z"
          fill="currentColor"
        />
      </svg>
    ),
  },
  {
    value: 'custom-template',
    title: 'Customize a template',
    searchTitle: 'New from custom template',
    subtitle: 'Create your own template and start writing',
    icon: (
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M6.43487 8.88717C5.96249 8.0832 4.8589 5.19249 4.07339 2.81082C3.7221 1.7457 4.68354 1.19053 5.4396 2.01894C7.19764 3.94522 9.25873 6.40119 9.61984 7.01578C9.98893 7.64394 10.14 8.99991 10.1539 10.113C10.163 10.8359 9.48659 11.2743 8.85021 10.9312C7.9488 10.4452 6.90868 9.69356 6.43487 8.88717Z"
          stroke="currentColor"
          strokeWidth="1.2"
        />
        <path
          d="M8.99128 13.3909C8.46675 12.3623 9.19516 11.2054 9.50452 10.4656C10.4232 10.7628 11.6863 10.3801 12.3097 11.4411C12.9332 12.5021 12.9166 13.7485 12.7291 14.6957C9.91588 14.6957 9.59114 14.5673 8.99128 13.3909Z"
          fill="currentColor"
        />
        <path
          d="M10.0555 8.66202L7.58508 10.1135L9.87854 11.0573L10.0555 8.66202Z"
          fill="currentColor"
        />
      </svg>
    ),
  },
  {
    value: 'convert',
    title: 'Start from a file',
    searchTitle: 'New from file',
    subtitle: 'Convert Word, LaTeX, ... to Typst',
    icon: (
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M8.8501 2.68911L4.3501 2.65002V12.65H12.3501V6.18911M8.8501 2.68911L12.3501 6.18911M8.8501 2.68911V6.18911H12.3501"
          stroke="currentColor"
          strokeWidth="1.25"
        />
      </svg>
    ),
  },
  {
    value: 'github',
    title: 'Start from GitHub',
    searchTitle: 'New from GitHub',
    subtitle: 'Clone a GitHub repository',
    icon: (
      <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
        <path fillRule="evenodd" clipRule="evenodd" d="M8 1.5C4.41 1.5 1.5 4.42 1.5 8.02c0 2.89 1.87 5.33 4.47 6.2.33.06.45-.14.45-.31 0-.16-.01-.69-.01-1.25-1.81.39-2.19-.77-2.19-.77-.3-.76-.73-.96-.73-.96-.59-.4.04-.39.04-.39.65.05 1 .67 1 .67.58 1 1.53.71 1.9.54.06-.42.23-.71.42-.87-1.45-.16-2.97-.72-2.97-3.22 0-.71.25-1.29.67-1.75-.07-.17-.29-.83.06-1.73 0 0 .55-.18 1.8.67.52-.15 1.08-.22 1.63-.22.55 0 1.11.07 1.63.22 1.25-.85 1.8-.67 1.8-.67.35.9.13 1.56.06 1.73.42.46.67 1.04.67 1.75 0 2.51-1.53 3.05-2.98 3.21.24.2.45.6.45 1.22 0 .88-.01 1.59-.01 1.81 0 .18.12.38.46.31 2.6-0.87 4.46-3.31 4.46-6.2C14.5 4.42 11.59 1.5 8 1.5z" />
      </svg>
    ),
  },
  {
    value: 'gitlab',
    title: 'Start from GitLab',
    searchTitle: 'New from GitLab',
    subtitle: 'Clone a GitLab repository',
    icon: (
      <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
        <path d="M14.63 6.06l-.9-2.77c-.12-.37-.64-.37-.76 0l-.9 2.77H3.93l-.9-2.77c-.12-.37-.64-.37-.76 0l-.9 2.77a.64.64 0 00.23.72l6.23 4.52a.29.29 0 00.34 0l6.23-4.52a.64.64 0 00.23-.72z" />
      </svg>
    ),
  },
];

export const Dashboard: React.FC<DashboardProps> = ({
  projects,
  teamId,
  folders = [],
  packages = [],
  packagesLoading = false,
  packagesError = '',
  currentUser,
  onOpenProject,
  onCreateProject,
  onDeleteProject,
  onDeletePackage,
  onRenameProject,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onMoveProject,
  teams = [],
  onMoveProjectToOwner,
  menubar,
  viewMode,
  onViewModeChange: setViewMode,
  action,
  onActionHandled,
  onNavigateSettings,
  aside,
}) => {
  const [search, setSearch] = useState('');
  const [activeSection, setActiveSection] = useState<'projects' | 'packages'>('projects');
  const [sortBy, setSortBy] = useState<'modified' | 'created' | 'name'>('modified');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortBtnRef = useRef<HTMLButtonElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  useMenuClose(sortMenuOpen, () => setSortMenuOpen(false), [sortBtnRef, sortMenuRef]);
  const SORT_LABELS: Record<typeof sortBy, string> = {
    modified: 'last modified',
    created: 'last created',
    name: 'alphabetical',
  };

  // Folder Explorer state
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(() => {
    const match = window.location.pathname.match(/\/folder\/([\w-]+)$/);
    return match ? match[1] : null;
  });
  const [dragOverBreadcrumb, setDragOverBreadcrumb] = useState<string | null>(null);

  // Right-click context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuEntry[];
  } | null>(null);

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [showTemplateDropdown, setShowTemplateDropdown] = useState(false);
  const [selectedTemplateOption, setSelectedTemplateOption] = useState<string>(() => {
    try {
      return localStorage.getItem('typst:selected-template-option') || 'custom-template';
    } catch {
      return 'custom-template';
    }
  });
  const [templateWizardMode, setTemplateWizardMode] = useState<'select' | 'create'>('create');
  const [showConversionModal, setShowConversionModal] = useState(false);
  const [gitCloneProvider, setGitCloneProvider] = useState<'github' | 'gitlab' | null>(null);

  // Folder modal state
  const [showCreateFolderModal, setShowCreateFolderModal] = useState(false);
  const [targetParentForNewFolder, setTargetParentForNewFolder] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<FolderType | null>(null);
  const [renamingProject, setRenamingProject] = useState<Project | null>(null);
  const [movingItem, setMovingItem] = useState<{
    id: string;
    name: string;
    isFolder?: boolean;
    currentFolderId?: string | null;
  } | null>(null);
  const [movingToWorkspace, setMovingToWorkspace] = useState<{
    id: string;
    name: string;
    currentOwnerId: string | null;
  } | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<FolderType | null>(null);

  useEffect(() => {
    if (!action) return;
    setActiveSection('projects');
    if (action === 'project') setShowCreateModal(true);
    if (action === 'folder') {
      setTargetParentForNewFolder(currentFolderId);
      setShowCreateFolderModal(true);
    }
    if (action === 'template') {
      setTemplateWizardMode('select');
      setShowTemplateModal(true);
    }
    onActionHandled();
  }, [action, currentFolderId, onActionHandled]);

  // Synchronize browser URL on popstate
  useEffect(() => {
    const handlePopState = () => {
      const match = window.location.pathname.match(/\/folder\/([\w-]+)$/);
      setCurrentFolderId(match ? match[1] : null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Dismiss dropdown on Escape key
  useEffect(() => {
    if (!showTemplateDropdown) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowTemplateDropdown(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showTemplateDropdown]);

  const navigateToFolder = (folderId: string | null) => {
    const root = teamId ? `/team/${encodeURIComponent(teamId)}` : '';
    if (folderId) {
      window.history.pushState({}, '', `${root}/folder/${folderId}`);
    } else {
      window.history.pushState({}, '', root || '/');
    }
    setCurrentFolderId(folderId);
  };

  const currentTemplateOption =
    TEMPLATE_OPTIONS.find((o) => o.value === selectedTemplateOption) || TEMPLATE_OPTIONS[0];

  const handleTemplateAction = (optionValue: string) => {
    switch (optionValue) {
      case 'template':
        setTemplateWizardMode('select');
        setShowTemplateModal(true);
        break;
      case 'custom-template':
        setTemplateWizardMode('create');
        setShowTemplateModal(true);
        break;
      case 'convert':
        setShowConversionModal(true);
        break;
      case 'github':
        setGitCloneProvider('github');
        break;
      case 'gitlab':
        setGitCloneProvider('gitlab');
        break;
      default:
        setTemplateWizardMode('select');
        setShowTemplateModal(true);
    }
  };

  // Find current folder object
  const currentFolder = useMemo(() => {
    if (!currentFolderId) return null;
    return folders.find((f) => f.id === currentFolderId) || null;
  }, [currentFolderId, folders]);

  // Compute folder ancestors chain for breadcrumbs
  const folderAncestors = useMemo(() => {
    if (!currentFolder) return [];
    const chain: FolderType[] = [currentFolder];
    let curr = currentFolder;
    const visited = new Set<string>([curr.id]);
    while (curr.parent?.id && !visited.has(curr.parent.id)) {
      visited.add(curr.parent.id);
      const parent = folders.find((f) => f.id === curr.parent!.id);
      if (parent) {
        chain.unshift(parent);
        curr = parent;
      } else {
        break;
      }
    }
    return chain;
  }, [currentFolder, folders]);

  // Folder item counts calculator
  const getFolderItemCounts = (folderId: string) => {
    const childFoldersCount = folders.filter((f) => f.parent?.id === folderId).length;
    const childProjectsCount = projects.filter((p) => {
      const fid = typeof p.folder === 'string' ? p.folder : p.folder?.id;
      return fid === folderId;
    }).length;
    return {
      folders: childFoldersCount,
      projects: childProjectsCount,
      total: childFoldersCount + childProjectsCount,
    };
  };

  const normalizedSearch = search.trim().toLowerCase();

  // Visible folders
  const visibleFolders = useMemo(() => {
    return folders.filter((f) => {
      const parentId = f.parent?.id || null;
      const matchesLocation = currentFolderId === null ? !parentId : parentId === currentFolderId;
      if (normalizedSearch) {
        return f.name.toLowerCase().includes(normalizedSearch);
      }
      return matchesLocation;
    });
  }, [folders, currentFolderId, normalizedSearch]);

  const registryProjectIds = useMemo(() => new Set(packages.map((pkg) => pkg._projectId)), [packages]);
  const isPackageProject = (p: Project) =>
    Boolean((p.packages && p.packages.length > 0) || registryProjectIds.has(p.id));

  // Visible projects (published packages live in the Packages tab, not Projects)
  const visibleProjects = useMemo(() => {
    const list = projects.filter((p) => {
      if (isPackageProject(p)) return false;
      const fid = typeof p.folder === 'string' ? p.folder : p.folder?.id || null;
      if (normalizedSearch) {
        return p.name.toLowerCase().includes(normalizedSearch);
      }
      return currentFolderId === null ? !fid : fid === currentFolderId;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'created') return (b.created || 0) - (a.created || 0);
      return (b.modified || 0) - (a.modified || 0);
    });
  }, [projects, currentFolderId, normalizedSearch, sortBy, registryProjectIds]);

  const [visibleCount, setVisibleCount] = useState(60);
  useEffect(() => {
    setVisibleCount(60);
  }, [currentFolderId, normalizedSearch, sortBy, teamId]);
  const pagedProjects = useMemo(
    () => visibleProjects.slice(0, visibleCount),
    [visibleProjects, visibleCount],
  );
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= visibleProjects.length) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisibleCount((c) => c + 60);
      }
    }, { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [visibleCount, visibleProjects.length]);

  // Filter packages (memoized; App.tsx scopes `packages` per personal/team workspace)
  const filteredPackages = useMemo(() => {
    if (!normalizedSearch) return packages;
    return packages.filter(
      (pkg) =>
        pkg.name.toLowerCase().includes(normalizedSearch) ||
        (pkg.owner_name?.toLowerCase().includes(normalizedSearch))
    );
  }, [packages, normalizedSearch]);
  // A project already represented by a registry package is not listed a second time.
  const projectPackages = projects.filter((p) =>
    p.packages && p.packages.length > 0 && !registryProjectIds.has(p.id) && (!normalizedSearch || p.name.toLowerCase().includes(normalizedSearch)),
  );
  const packageItems = [
    ...filteredPackages.map((pkg) => ({
      key: `registry:${pkg.id || `${pkg.name}:${pkg.version}`}`,
      name: pkg.name,
      version: pkg.version,
      description: pkg.description || 'Private package',
      projectId: pkg._projectId,
      thumbnailUrl: packageThumbnailUrl(pkg),
    })),
    ...projectPackages.map((project) => {
      const templatePackage = [...packages].reverse().find((pkg) => pkg._projectId === project.id && pkg.template?.thumbnail);
      return {
        key: `project:${project.id}`,
        name: project.name,
        version: 'package',
        description: 'Published Typst package',
        projectId: project.id,
        thumbnailUrl: templatePackage ? packageThumbnailUrl(templatePackage) : undefined,
      };
    }),
  ];

  // Drop handlers
  const handleDropItem = (targetFolderId: string | null, itemId: string, isFolder?: boolean) => {
    if (isFolder && targetFolderId === itemId) return;
    const operation = isFolder
      ? onUpdateFolder?.(itemId, undefined, targetFolderId)
      : onMoveProject?.(itemId, targetFolderId);
    operation?.catch((error) => window.alert(error instanceof Error ? error.message : String(error)));
  };

  const handleRenameProject = (p: Project) => {
    setRenamingProject(p);
  };

  const commitRenameProject = async (id: string, newName: string) => {
    if (onRenameProject) {
      await onRenameProject(id, newName);
      return;
    }
    const res = await fetch('/v1/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `mutation RenameProject($id: ID!, $name: String!) { updateProject(id: $id, name: $name) { id name } }`,
        variables: { id, name: newName },
      }),
    });
    if (!res.ok) throw new Error(`Rename failed (${res.status}).`);
  };

  const handleDuplicateProject = async (p: Project) => {
    try {
      await onCreateProject(`${p.name} (Copy)`, undefined, undefined, currentFolderId);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  };

  const handleProjectContextMenu = (e: React.MouseEvent, p: Project) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Open Project',
          icon: <ExternalLink size={14} />,
          onClick: () => onOpenProject(p.id),
        },
        { separator: true },
        {
          label: 'Rename...',
          icon: <Pencil size={14} />,
          onClick: () => handleRenameProject(p),
        },
        {
          label: 'Duplicate Project',
          icon: <Copy size={14} />,
          onClick: () => handleDuplicateProject(p),
        },
        {
          label: 'Move to Folder...',
          icon: <FolderInput size={14} />,
          onClick: () =>
            setMovingItem({
              id: p.id,
              name: p.name,
              isFolder: false,
              currentFolderId:
                typeof p.folder === 'string' ? p.folder : p.folder?.id || null,
            }),
        },
        ...(onMoveProjectToOwner && (teams.length > 0 || teamId)
          ? [
              {
                label: 'Move to Workspace...',
                icon: <Users size={14} />,
                onClick: () =>
                  setMovingToWorkspace({
                    id: p.id,
                    name: p.name,
                    currentOwnerId:
                      teamId && p.owner?.id === teamId
                        ? teamId
                        : p.owner?.id && p.owner.id !== currentUser.id
                          ? p.owner.id
                          : null,
                  }),
              },
            ]
          : []),
        { separator: true },
        {
          label: 'Delete Project',
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => {
            if (confirm(`Delete project "${p.name}"?`) && onDeleteProject) {
              onDeleteProject(p.id);
            }
          },
        },
      ],
    });
  };

  const handleFolderContextMenu = (e: React.MouseEvent, f: FolderType) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Open Folder',
          icon: <FolderOpen size={14} />,
          onClick: () => navigateToFolder(f.id),
        },
        {
          label: 'New Project Inside',
          icon: <FilePlus size={14} />,
          onClick: () => {
            setTargetParentForNewFolder(f.id);
            setTemplateWizardMode('select');
            setShowTemplateModal(true);
          },
        },
        {
          label: 'New Subfolder...',
          icon: <FolderPlus size={14} />,
          onClick: () => {
            setTargetParentForNewFolder(f.id);
            setShowCreateFolderModal(true);
          },
        },
        { separator: true },
        {
          label: 'Rename Folder...',
          icon: <Pencil size={14} />,
          onClick: () => setRenamingFolder(f),
        },
        {
          label: 'Move Folder...',
          icon: <FolderInput size={14} />,
          onClick: () =>
            setMovingItem({
              id: f.id,
              name: f.name,
              isFolder: true,
              currentFolderId: f.parent?.id || null,
            }),
        },
        { separator: true },
        {
          label: 'Delete Folder',
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => setDeletingFolder(f),
        },
      ],
    });
  };

  // A package is backed by its project, so it gets the project's menu.
  const handlePackageContextMenu = (e: React.MouseEvent, pkg: { name: string; version: string; projectId?: string }) => {
    const project = projects.find((p) => p.id === pkg.projectId);
    if (project) return handleProjectContextMenu(e, project);
    // Its project is gone: offer to remove the orphaned registry entry.
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Delete package',
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => {
            if (confirm(`Delete package "${pkg.name}"?`)) onDeletePackage?.(pkg);
          },
        },
      ],
    });
  };

  const handleCanvasContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'New Project...',
          icon: <FilePlus size={14} />,
          onClick: () => setShowCreateModal(true),
        },
        {
          label: 'New from Template...',
          icon: <Sparkles size={14} />,
          onClick: () => {
            setTemplateWizardMode('select');
            setShowTemplateModal(true);
          },
        },
        {
          label: 'New Folder...',
          icon: <FolderPlus size={14} />,
          onClick: () => {
            setTargetParentForNewFolder(currentFolderId);
            setShowCreateFolderModal(true);
          },
        },
        { separator: true },
        {
          label: 'Import Project (Word / Markdown / LaTeX)...',
          icon: <Upload size={14} />,
          onClick: () => setShowConversionModal(true),
        },
      ],
    });
  };

  const header = (
    <WorkspaceTopbar className="dash-infobar">
        {menubar}
        <div className="topbar-right">
        <button type="button" className="topbar-avatar-button" onClick={onNavigateSettings} aria-label="Account settings" title="Account settings">
          <Avatar name={currentUser.name} size={28} url={currentUser.avatarUrl} />
        </button>
        </div>
      </WorkspaceTopbar>
  );

  return (
    <AppShell header={header} aside={aside} asideLabel="Dashboard Sidebar">
      {/* Main sheet */}
      <div className="dash-sheet">
        {/* Body Layout: Sidebar Tree + Main Pane */}
        <div className="dash-body-layout">
          {/* Main Content Pane */}
          <div className="dash-main-pane" onContextMenu={handleCanvasContextMenu}>
            <header className="workspace-page-header dash-page-header">
              <h1 className="workspace-page-title">{activeSection === 'projects' ? 'Projects' : 'Packages'}</h1>
              <div className="dash-search">
                <div className="dash-search-box">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M11.742 10.344a6.5 6.5 0 1 0-1.397 1.398h-.001c.03.04.062.078.098.115l3.85 3.85a1 1 0 0 0 1.415-1.414l-3.85-3.85a1.007 1.007 0 0 0-.115-.1zM12 6.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z" />
                  </svg>
                  <input
                    id="search-input"
                    className="dash-search-input"
                    placeholder={`Search in ${activeSection}`}
                    aria-label={`Search in ${activeSection}`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
              </div>
            </header>

            <WorkspaceTabs label="Workspace content" items={[
              { label: 'Projects', active: activeSection === 'projects', onSelect: () => setActiveSection('projects') },
              { label: 'Packages', active: activeSection === 'packages', onSelect: () => setActiveSection('packages') },
            ]} />

            {/* List & Controls */}
            <div className="workspace-page-content dash-list">
              <main>
                {activeSection === 'projects' ? <>
                <div className="dash-create-actions">
                    <button
                      className="dash-new-btn"
                      onClick={() => setShowCreateModal(true)}
                    >
                      <div className="dash-new-icon">
                        <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor">
                          <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                      </div>
                      <div className="dash-new-label">
                        <strong>Empty project</strong>
                        <span>Start from scratch</span>
                      </div>
                    </button>

                    <button
                      className="dash-new-btn"
                      onClick={() => {
                        setTargetParentForNewFolder(currentFolderId);
                        setShowCreateFolderModal(true);
                      }}
                      title="Create a new folder"
                    >
                      <div className="dash-new-icon">
                        <FolderPlus size={14} />
                      </div>
                      <div className="dash-new-label">
                        <strong>New folder</strong>
                        <span>Organize projects</span>
                      </div>
                    </button>

                    <div style={{ position: 'relative', display: 'inline-block' }}>
                      <button
                        className="dash-new-btn"
                        onClick={() => handleTemplateAction(selectedTemplateOption)}
                        style={{ position: 'relative' }}
                      >
                        <div className="dash-new-icon">{currentTemplateOption.icon}</div>
                        <div className="dash-new-label">
                          <strong>
                            {search.length === 0
                              ? currentTemplateOption.title
                              : `${currentTemplateOption.searchTitle}: “${search}”`}
                          </strong>
                          <span>{currentTemplateOption.subtitle}</span>
                        </div>
                        <div
                          className="dash-new-more"
                          onClick={(e) => {
                            e.stopPropagation();
                            setShowTemplateDropdown(!showTemplateDropdown);
                          }}
                          role="button"
                          aria-label="More options"
                          title="More options to create a project"
                        >
                          <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
                            <path
                              d="M7 3L4 6L1 3"
                              stroke="currentColor"
                              strokeWidth="1.25"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </div>
                      </button>

                      {showTemplateDropdown && (
                        <>
                          <div
                            className="menu-overlay"
                            onClick={() => setShowTemplateDropdown(false)}
                          />
                          <div className="dash-new-menu" role="menu">
                            {TEMPLATE_OPTIONS.map((opt) => (
                              <div
                                key={opt.value}
                                className="menu-item"
                                role="menuitem"
                                onClick={() => {
                                  setSelectedTemplateOption(opt.value);
                                  try {
                                    localStorage.setItem('typst:selected-template-option', opt.value);
                                  } catch {}
                                  setShowTemplateDropdown(false);
                                  handleTemplateAction(opt.value);
                                }}
                              >
                                <div className="dash-new-icon">
                                  {opt.icon}
                                </div>
                                <div className="dash-new-label">
                                  <strong>
                                    {search.length === 0 ? opt.title : `${opt.searchTitle}: “${search}”`}
                                  </strong>
                                  <span>
                                    {opt.subtitle}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                </div>

                <div className="dash-list-header">
                  <div className="dash-path-bar">
                    <div className="dash-breadcrumbs">
                      <div
                        className={`dash-path-item ${currentFolderId === null ? 'is-current' : ''} ${
                          dragOverBreadcrumb === 'root' ? 'is-drag-over' : ''
                        }`}
                        onClick={() => navigateToFolder(null)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          setDragOverBreadcrumb('root');
                        }}
                        onDragLeave={() => setDragOverBreadcrumb(null)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragOverBreadcrumb(null);
                          const projId = e.dataTransfer.getData('application/x-typst-project');
                          const foldId = e.dataTransfer.getData('application/x-typst-folder');
                          if (projId) handleDropItem(null, projId, false);
                          else if (foldId) handleDropItem(null, foldId, true);
                        }}
                        title="Root: All Projects"
                      >
                        <Home size={14} />
                        <span>Dashboard</span>
                      </div>
                      {folderAncestors.map((ancestor, idx) => {
                        const isLast = idx === folderAncestors.length - 1;
                        const isOver = dragOverBreadcrumb === ancestor.id;
                        return (
                          <React.Fragment key={ancestor.id}>
                            <span className="dash-path-separator">/</span>
                            <div
                              className={`dash-path-item ${isLast ? 'is-current' : ''} ${isOver ? 'is-drag-over' : ''}`}
                              onClick={() => !isLast && navigateToFolder(ancestor.id)}
                              onDragOver={(e) => {
                                if (isLast) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'move';
                                setDragOverBreadcrumb(ancestor.id);
                              }}
                              onDragLeave={() => setDragOverBreadcrumb(null)}
                              onDrop={(e) => {
                                if (isLast) return;
                                e.preventDefault();
                                setDragOverBreadcrumb(null);
                                const projId = e.dataTransfer.getData('application/x-typst-project');
                                const foldId = e.dataTransfer.getData('application/x-typst-folder');
                                if (projId) handleDropItem(ancestor.id, projId, false);
                                else if (foldId && foldId !== ancestor.id) handleDropItem(ancestor.id, foldId, true);
                              }}
                              title={`Go to folder ${ancestor.name}`}
                            >
                              <Folder size={14} style={{ color: 'var(--action-brand)' }} />
                              <span>{ancestor.name}</span>
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                  {/* View Controls */}
                  <div className="dash-view-controls">
                    <div className="dash-controls">
                      <DashboardViewToggle viewMode={viewMode} onChange={setViewMode} />

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <label className="dash-sort-label">sort by</label>
                        <div className="typst-menu-anchor">
                          <button
                            ref={sortBtnRef}
                            type="button"
                            className="typst-ctl typst-ctl-boxed"
                            onClick={() => setSortMenuOpen((open) => !open)}
                            title="Sort items"
                            aria-haspopup="menu"
                            aria-expanded={sortMenuOpen}
                            style={{ gap: 6, padding: '0 10px' }}
                          >
                            <span>{SORT_LABELS[sortBy]}</span>
                            <svg
                              width="9"
                              height="9"
                              viewBox="0 0 8 8"
                              aria-hidden="true"
                              style={{ color: 'var(--text-secondary)', flex: 'none' }}
                            >
                              <path
                                d="M1.5 3l2.5 2.5L6.5 3"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          </button>
                          {sortMenuOpen && (
                            <div ref={sortMenuRef} className="typst-menu typst-menu-align-right" role="menu" aria-label="Sort items">
                              {(['modified', 'created', 'name'] as const).map((key) => (
                                <button
                                  key={key}
                                  type="button"
                                  role="menuitem"
                                  className="typst-menuitem typst-ctl-menuitem"
                                  onClick={() => {
                                    setSortMenuOpen(false);
                                    setSortBy(key);
                                  }}
                                >
                                  <span className="typst-menuitem-tick">
                                    {sortBy === key && <Check size={13} />}
                                  </span>
                                  <span className="typst-menuitem-label">{SORT_LABELS[key]}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Empty State */}
                {visibleFolders.length === 0 && visibleProjects.length === 0 ? (
                  <div className="dash-empty-state">
                    <div className="dash-empty-icon">
                      <Folder size={48} strokeWidth={1.2} />
                    </div>
                    <div className="dash-empty-title">
                      {search.trim()
                        ? 'No matching files or folders'
                        : currentFolder
                        ? `Folder "${currentFolder.name}" is empty`
                        : 'No projects yet'}
                    </div>
                    <div className="dash-empty-desc">
                      {search.trim()
                        ? `No items match “${search}”. Try another keyword.`
                        : currentFolder
                        ? 'Create a project or add a subfolder to organize your documents.'
                        : 'Create your first Typst project to start writing!'}
                    </div>
                    <div className="dash-empty-actions">
                      <Button
                        variant="primary"
                        onClick={() => setShowCreateModal(true)}
                      >
                        + Empty project
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setTargetParentForNewFolder(currentFolderId);
                          setShowCreateFolderModal(true);
                        }}
                      >
                        + New folder
                      </Button>
                    </div>
                  </div>
                ) : viewMode === 'grid' ? (
                  <div className="dash-projects dash-grid">
                    {/* Render Folder Cards first */}
                    {visibleFolders.map((f) => (
                      <FolderCard
                        key={f.id}
                        folder={f}
                        itemCount={getFolderItemCounts(f.id)}
                        onOpen={navigateToFolder}
                        onDropItem={handleDropItem}
                        onContextMenu={(e) => handleFolderContextMenu(e, f)}
                      />
                    ))}

                    {/* Render Project Cards */}
                    {pagedProjects.map((p) => (
                      <ProjectCardItem
                        key={p.id}
                        project={p}
                        onOpen={onOpenProject}
                        onContextMenu={(e) => handleProjectContextMenu(e, p)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="dash-projects dash-table-view">
                    <table>
                      <thead>
                        <tr>
                          <th>Document Name</th>
                          <th>Type</th>
                          <th>Last Modified</th>
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleFolders.map((f) => (
                          <FolderRow
                            key={f.id}
                            folder={f}
                            teamId={teamId}
                            itemCount={getFolderItemCounts(f.id)}
                            onOpen={navigateToFolder}
                            onDropItem={handleDropItem}
                            onContextMenu={(e) => handleFolderContextMenu(e, f)}
                          />
                        ))}
                        {pagedProjects.map((p) => (
                          <ProjectRow
                            key={p.id}
                            project={p}
                            currentUser={currentUser}
                            onOpen={onOpenProject}
                            onContextMenu={(e) => handleProjectContextMenu(e, p)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {visibleCount < visibleProjects.length && (
                  <div ref={loadMoreRef} style={{ padding: '16px 0', textAlign: 'center' }}>
                    <button
                      type="button"
                      className="typst-btn typst-btn-secondary"
                      onClick={() => setVisibleCount((c) => c + 60)}
                    >
                      Show more ({visibleProjects.length - visibleCount} remaining)
                    </button>
                  </div>
                )}

                </> : (
                  <>
                    <div className="dash-list-header">
                      <div className="dash-path-bar">
                        <div className="dash-breadcrumbs">
                          <span className="dash-path-item is-current"><Package size={14} /> Packages</span>
                        </div>
                      </div>
                      <div className="dash-view-controls">
                        <DashboardViewToggle viewMode={viewMode} onChange={setViewMode} />
                      </div>
                    </div>
                    {packagesError && <div role="alert">Unable to load local packages: {packagesError}</div>}
                    {packageItems.length > 0 ? viewMode === 'grid' ? (
                      <div className="dash-projects dash-grid">
                        {packageItems.map((pkg) => {
                          const projectId = pkg.projectId;
                          const preview = <PackagePreview name={pkg.name} thumbnailUrl={pkg.thumbnailUrl} />;
                          return <div key={pkg.key} className="dash-card" onContextMenu={(e) => handlePackageContextMenu(e, pkg)}>
                            {projectId ? <a className="dash-card-link dash-pkg-preview" href={`/project/${encodeURIComponent(projectId)}`}
                              onClick={(e) => { e.preventDefault(); onOpenProject(projectId); }}>{preview}</a>
                              : <div className="dash-card-link dash-pkg-preview">{preview}</div>}
                            <div className="dash-card-label dash-pkg-label">
                              <div className="dash-pkg-title"><span className="dash-pkg-name">{pkg.name}</span><span className="dash-pkg-version">{pkg.version}</span></div>
                              <div className="dash-pkg-desc">{pkg.description}</div>
                            </div>
                          </div>;
                        })}
                      </div>
                    ) : (
                      <div className="dash-projects dash-table-view dash-package-table">
                        <table>
                          <thead><tr><th>Package name</th><th>Version</th><th>Description</th></tr></thead>
                          <tbody>{packageItems.map((pkg) => {
                            const projectId = pkg.projectId;
                            return <tr key={pkg.key} onContextMenu={(e) => handlePackageContextMenu(e, pkg)}>
                              <td>{projectId ? <a href={`/project/${encodeURIComponent(projectId)}`}
                                onClick={(e) => { e.preventDefault(); onOpenProject(projectId); }}>{pkg.name}</a> : pkg.name}</td>
                              <td>{pkg.version}</td><td>{pkg.description}</td>
                            </tr>;
                          })}</tbody>
                        </table>
                      </div>
                    ) : !packagesError && <div className="dash-empty-state">
                      <div className="dash-empty-icon"><Package size={48} strokeWidth={1.2} /></div>
                      <div className="dash-empty-title">{packagesLoading ? 'Loading packages…' : search.trim() ? 'No matching packages' : 'No packages yet'}</div>
                      {!packagesLoading && <div className="dash-empty-desc">
                        {search.trim() ? `No packages match “${search}”. Try another keyword.` : 'Published packages will appear here.'}
                      </div>}
                    </div>
                    }
                  </>
                )}
              </main>
            </div>

            {/* Footer */}
            <div className="dash-footer">
              <a href="https://github.com/typst/typst" target="_blank" rel="noreferrer">
                GitHub
              </a>
              <a href="https://typst.app/docs" target="_blank" rel="noreferrer">
                Docs
              </a>
              <a href="https://discord.gg/2uTNGQsqDb" target="_blank" rel="noreferrer">
                Discord
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      <CreateProjectModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreate={(name, templateId) =>
          onCreateProject(name, templateId, undefined, currentFolderId)
        }
      />

      <CreateFolderModal
        isOpen={showCreateFolderModal}
        folders={folders}
        currentFolderId={targetParentForNewFolder ?? currentFolderId}
        onClose={() => setShowCreateFolderModal(false)}
        onCreate={async (name, parentId) => {
          if (onCreateFolder) await onCreateFolder(name, parentId);
        }}
      />

      <RenameFolderModal
        isOpen={renamingFolder !== null}
        folder={renamingFolder}
        onClose={() => setRenamingFolder(null)}
        onRename={async (id, newName) => {
          if (onUpdateFolder) await onUpdateFolder(id, newName);
        }}
      />

      <RenameFolderModal
        isOpen={renamingProject !== null}
        folder={renamingProject}
        title="Rename Project"
        placeholder="New project name"
        onClose={() => setRenamingProject(null)}
        onRename={commitRenameProject}
      />

      <MoveItemModal
        isOpen={movingItem !== null}
        item={movingItem}
        folders={folders}
        onClose={() => setMovingItem(null)}
        onMove={async (itemId, destFolderId, isFolder) => {
          handleDropItem(destFolderId, itemId, isFolder);
        }}
      />

      {onMoveProjectToOwner && (
        <MoveWorkspaceModal
          isOpen={movingToWorkspace !== null}
          item={movingToWorkspace}
          currentUser={currentUser}
          teams={teams}
          onClose={() => setMovingToWorkspace(null)}
          onMove={onMoveProjectToOwner}
        />
      )}

      <DeleteFolderModal
        isOpen={deletingFolder !== null}
        folder={deletingFolder}
        onClose={() => setDeletingFolder(null)}
        onConfirm={async (id) => {
          if (onDeleteFolder) {
            await onDeleteFolder(id);
            if (currentFolderId === id) {
              navigateToFolder(deletingFolder?.parent?.id || null);
            }
          }
        }}
      />

      <TemplateWizardModal
        isOpen={showTemplateModal}
        initialMode={templateWizardMode}
        localPackages={packages}
        onClose={() => setShowTemplateModal(false)}
        onCreate={async (projName, tmpl, files) => {
          await onCreateProject(projName, undefined, tmpl, currentFolderId, files);
        }}
        defaultUserName={currentUser.name}
        defaultUserEmail={currentUser.email}
      />

      <FileConversionModal
        isOpen={showConversionModal}
        teamId={teamId}
        folderId={currentFolderId}
        onClose={() => setShowConversionModal(false)}
        onConverted={(newProjectId) => {
          setShowConversionModal(false);
          onOpenProject(newProjectId);
        }}
      />

      <GitCloneModal
        teamId={teamId}
        isOpen={gitCloneProvider !== null}
        provider={gitCloneProvider || 'github'}
        folderId={currentFolderId}
        onClose={() => setGitCloneProvider(null)}
        onCloned={(newProjectId) => {
          setGitCloneProvider(null);
          onOpenProject(newProjectId);
        }}
      />


      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}
    </AppShell>
  );
};

/* -------------------------------------------------------------------------- */
/* Folder Card (Grid View)                                                    */
/* -------------------------------------------------------------------------- */

interface FolderCardProps {
  folder: FolderType;
  itemCount: { folders: number; projects: number; total: number };
  onOpen: (id: string) => void;
  onDropItem: (targetFolderId: string, itemId: string, isFolder?: boolean) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const FolderCard: React.FC<FolderCardProps> = ({
  folder,
  itemCount,
  onOpen,
  onDropItem,
  onContextMenu,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);

  const countLabel =
    itemCount.total === 0
      ? 'Empty'
      : itemCount.folders > 0 && itemCount.projects > 0
      ? `${itemCount.projects} project${itemCount.projects > 1 ? 's' : ''}, ${itemCount.folders} folder${
          itemCount.folders > 1 ? 's' : ''
        }`
      : itemCount.projects > 0
      ? `${itemCount.projects} project${itemCount.projects > 1 ? 's' : ''}`
      : `${itemCount.folders} folder${itemCount.folders > 1 ? 's' : ''}`;

  return (
    <div
      className={`dash-card dash-folder-card ${isDragOver ? 'is-drag-over' : ''}`}
      draggable
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        beginItemDrag(e);
        e.dataTransfer.setData('application/x-typst-folder', folder.id);
        e.dataTransfer.setData('text/plain', folder.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
        const projId = e.dataTransfer.getData('application/x-typst-project');
        const foldId = e.dataTransfer.getData('application/x-typst-folder');
        if (projId) {
          onDropItem(folder.id, projId, false);
        } else if (foldId && foldId !== folder.id) {
          onDropItem(folder.id, foldId, true);
        }
      }}
    >
      <div
        className="dash-folder-shape-wrapper"
        onClick={() => onOpen(folder.id)}
        title={`Open folder "${folder.name}"`}
      >
        <FolderShape id={folder.id} />
        <div className="dash-folder-inner-icon">
          <Folder size={32} strokeWidth={1.7} />
          {itemCount.total > 0 && (
            <span className="dash-folder-badge">
              {itemCount.total} {itemCount.total === 1 ? 'item' : 'items'}
            </span>
          )}
        </div>
        <span className="dash-folder-fallback-name" aria-hidden="true">
          {folder.name}
        </span>
      </div>
      <div className="dash-card-footer">
        <div className="dash-folder-info" onClick={() => onOpen(folder.id)} style={{ cursor: 'pointer' }}>
          <div className="dash-folder-name" title={folder.name}>
            {folder.name}
          </div>
          <div className="dash-folder-count">{countLabel}</div>
        </div>
        <div style={{ position: 'relative' }}>
          <button
            className="dash-item-menu-btn"
            onClick={onContextMenu}
            title="Folder options"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Folder Row (Table View)                                                    */
/* -------------------------------------------------------------------------- */

interface FolderRowProps {
  folder: FolderType;
  teamId?: string;
  itemCount: { folders: number; projects: number; total: number };
  onOpen: (id: string) => void;
  onDropItem: (targetFolderId: string, itemId: string, isFolder?: boolean) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const FolderRow: React.FC<FolderRowProps> = ({
  folder,
  teamId,
  itemCount,
  onOpen,
  onDropItem,
  onContextMenu,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);

  const countLabel =
    itemCount.total === 0
      ? 'Empty'
      : `${itemCount.projects} project${itemCount.projects > 1 ? 's' : ''}`;

  return (
    <tr
      className={isDragOver ? 'is-drag-over' : ''}
      draggable
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        beginItemDrag(e);
        e.dataTransfer.setData('application/x-typst-folder', folder.id);
        e.dataTransfer.setData('text/plain', folder.id);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
        const projId = e.dataTransfer.getData('application/x-typst-project');
        const foldId = e.dataTransfer.getData('application/x-typst-folder');
        if (projId) onDropItem(folder.id, projId, false);
        else if (foldId && foldId !== folder.id) onDropItem(folder.id, foldId, true);
      }}
    >
      <td>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="dash-table-folder-badge">
            <Folder size={14} strokeWidth={1.8} />
          </div>
          <a
            href={`${teamId ? `/team/${encodeURIComponent(teamId)}` : ''}/folder/${folder.id}`}
            draggable={false}
            onClick={(e) => {
              e.preventDefault();
              onOpen(folder.id);
            }}
            style={{ fontWeight: 600, color: 'var(--text-primary)', textDecoration: 'none' }}
          >
            {folder.name}
          </a>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>({countLabel})</span>
        </div>
      </td>
      <td>Folder</td>
      <td>{formatDate(folder.modified || folder.created)}</td>
      <td style={{ textAlign: 'right', position: 'relative' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Button variant="subtle" size="sm" onClick={() => onOpen(folder.id)}>
            Open
          </Button>
          <button
            className="dash-item-menu-btn"
            onClick={onContextMenu}
            title="Options"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </td>
    </tr>
  );
};

/* -------------------------------------------------------------------------- */
/* Project Card Item (Grid View)                                              */
/* -------------------------------------------------------------------------- */

interface ProjectCardItemProps {
  project: Project;
  onOpen: (id: string) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const ProjectCardItem: React.FC<ProjectCardItemProps> = ({ project, onOpen, onContextMenu }) => {
  const [imageResult, setImageResult] = useState<{ project: Project; url: string; loaded: boolean } | null>(null);
  const thumbnailUrl = project.thumbnail?.url;
  const imageLoaded = Boolean(thumbnailUrl && loadedThumbnails.has(thumbnailUrl)) || Boolean(imageResult && imageResult.url === thumbnailUrl && imageResult.loaded);
  const imageFailed = imageResult?.project === project && imageResult.url === thumbnailUrl && !imageResult.loaded;

  const hasThumb = Boolean(project.thumbnail?.url) && !imageFailed;
  const gradient = useMemo(() => getProjectGradient(project.name, project.id), [project.name, project.id]);

  return (
    <div
      className={`dash-card ${hasThumb && imageLoaded ? 'has-thumb' : 'no-thumb'}`}
      draggable
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        beginItemDrag(e);
        e.dataTransfer.setData('application/x-typst-project', project.id);
        e.dataTransfer.setData('text/plain', project.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <div>
        <a
          className={`dash-card-link ${hasThumb && imageLoaded ? 'with-thumb' : ''}`}
          href={`/project/${project.id}`}
          draggable={false}
          onClick={(e) => {
            e.preventDefault();
            onOpen(project.id);
          }}
          title={project.name}
        >
          {/* Default fallback thumbnail layer: ALWAYS present for every document */}
          <div className="dash-card-fallback-thumb" style={{ background: gradient }}>
            <div className="dash-fallback-sheet">
              <div className="dash-sheet-accent" />
              <div className="dash-sheet-line dash-line-title" />
              <div className="dash-sheet-line dash-line-lg" />
              <div className="dash-sheet-line dash-line-md" />
              <div className="dash-sheet-line dash-line-sm" />
              <div className="dash-sheet-line dash-line-xs" />
            </div>
            <span className="dash-card-fallback-name" aria-hidden="true">
              {project.name}
            </span>
          </div>

          {thumbnailUrl && !imageFailed && (
            <div className={`dash-card-thumb ${imageLoaded ? 'is-loaded' : ''}`}>
              <img
                key={thumbnailUrl}
                src={thumbnailUrl}
                alt={project.name}
                loading="lazy"
                decoding="async"
                draggable={false}
                onLoad={() => { loadedThumbnails.add(thumbnailUrl); setImageResult({ project, url: thumbnailUrl, loaded: true }); }}
                onError={() => setImageResult({ project, url: thumbnailUrl, loaded: false })}
              />
            </div>
          )}
        </a>
      </div>
      <div className="dash-card-footer">
        <div
          className="dash-folder-info"
          onClick={() => onOpen(project.id)}
          style={{ cursor: 'pointer' }}
          title={project.name}
        >
          <div className="dash-folder-name">{project.name}</div>
          <div className="dash-folder-count">Modified {formatDate(project.modified)}</div>
        </div>
        <div style={{ position: 'relative' }}>
          <button
            className="dash-item-menu-btn"
            onClick={onContextMenu}
            title="Project options"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Project Row (Table View)                                                   */
/* -------------------------------------------------------------------------- */

interface ProjectRowProps {
  project: Project;
  currentUser: { name: string };
  onOpen: (id: string) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const ProjectRow: React.FC<ProjectRowProps> = ({ project, currentUser, onOpen, onContextMenu }) => {
  const [failedImage, setFailedImage] = useState<{ project: Project; url: string } | null>(null);
  const thumbnailUrl = project.thumbnail?.url;
  const imageFailed = failedImage?.project === project && failedImage.url === thumbnailUrl;
  const gradient = useMemo(() => getProjectGradient(project.name, project.id), [project.name, project.id]);

  return (
    <tr
      draggable
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        beginItemDrag(e);
        e.dataTransfer.setData('application/x-typst-project', project.id);
        e.dataTransfer.setData('text/plain', project.id);
      }}
    >
      <td>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="dash-table-thumb-badge" style={{ background: gradient }}>
            {thumbnailUrl && !imageFailed ? (
              <img key={thumbnailUrl} src={thumbnailUrl} alt="" className="dash-table-thumb-img" draggable={false} loading="lazy" decoding="async" onError={() => setFailedImage({ project, url: thumbnailUrl })} />
            ) : (
              <FileText size={13} strokeWidth={2} style={{ color: '#ffffff' }} />
            )}
          </div>
          <a
            href={`/project/${project.id}`}
            draggable={false}
            onClick={(e) => {
              e.preventDefault();
              onOpen(project.id);
            }}
            style={{ fontWeight: 600, color: 'var(--text-primary)', textDecoration: 'none' }}
          >
            {project.name}
          </a>
        </div>
      </td>
      <td>{project.owner?.name || currentUser.name}</td>
      <td>{formatDate(project.modified)}</td>
      <td style={{ textAlign: 'right', position: 'relative' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Button variant="subtle" size="sm" onClick={() => onOpen(project.id)}>
            Open
          </Button>
          <button
            className="dash-item-menu-btn"
            onClick={onContextMenu}
            title="Options"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </td>
    </tr>
  );
};
