import { Globe, HelpCircle, Settings } from 'lucide-react';
import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Route, Switch, useLocation } from 'wouter';
import type { Project, User, PrivatePackage, Folder } from '@typst/shared';
import { Avatar } from './components/Avatar.js';
import { Rail, RailGroup, RailButton, RailSpacer, RailLogo } from './components/Rail.js';
import { AppShell } from './components/AppShell.js';
import { WorkspaceTopbar } from './components/WorkspaceTopbar.js';
import { WorkspaceMenubar, type DashboardAction, type DashboardView } from './components/WorkspaceMenubar.js';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher.js';
import { isAdminSection, SettingsPageHeader, SettingsTabs } from './components/SettingsTabs.js';
import type { TeamSummary } from './dashboard/Teams.js';
import type { UserQuotas } from './dashboard/SettingsModal.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import './components/Settings.css';
import './dashboard/AccountSettings.css';
import './admin/Admin.css';

const SettingsModal = React.lazy(() =>
  import('./dashboard/SettingsModal.js').then((m) => ({ default: m.SettingsModal })),
);

const Dashboard = React.lazy(() => import('./dashboard/Dashboard.js').then((m) => ({ default: m.Dashboard })));
const Teams = React.lazy(() => import('./dashboard/Teams.js').then((m) => ({ default: m.Teams })));
const Admin = React.lazy(() => import('./admin/Admin.js').then((m) => ({ default: m.Admin })));
const AccountSettings = React.lazy(() =>
  import('./dashboard/AccountSettings.js').then((m) => ({ default: m.AccountSettings })),
);
const SignIn = React.lazy(() => import('./auth/SignIn.js').then((m) => ({ default: m.SignIn })));
const SignUp = React.lazy(() => import('./auth/SignUp.js').then((m) => ({ default: m.SignUp })));
const ForgotPassword = React.lazy(() => import('./auth/ForgotPassword.js').then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = React.lazy(() => import('./auth/ResetPassword.js').then((m) => ({ default: m.ResetPassword })));
const EditorView = React.lazy(() => import('./editor/EditorView.js').then((m) => ({ default: m.EditorView })));
const AboutModal = React.lazy(() => import('./editor/modals/AboutModal.js').then((m) => ({ default: m.AboutModal })));

type TeamWorkspace = TeamSummary & { projects: Project[]; folders: Folder[] };

export const App: React.FC = () => {
  const [location, setLocation] = useLocation();
  const teamMatch = location.match(/^\/team\/([^/]+)(?:\/|$)/);
  const activeTeamId = teamMatch ? decodeURIComponent(teamMatch[1]) : undefined;
  const teamRoot = activeTeamId ? `/team/${encodeURIComponent(activeTeamId)}` : '/';
  const isAdminLocation = location === '/admin' || location.startsWith('/admin/');
  const [booting, setBooting] = useState(true);
  // The deep link the user originally requested, restored after sign-in.
  const nextPath = () => new URLSearchParams(window.location.search).get('next') || '/';

  // Theme management
  const [theme, setTheme] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('global-settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.theme) return parsed.theme;
      }
    } catch {}
    return 'system';
  });

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const effectiveTheme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
      const root = document.documentElement;
      const prev = root.getAttribute('data-theme');
      if (prev && prev !== effectiveTheme) {
        root.classList.add('theme-switching');
        root.setAttribute('data-theme', effectiveTheme);
        void root.offsetHeight;
        root.classList.remove('theme-switching');
      } else {
        root.setAttribute('data-theme', effectiveTheme);
      }
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute(
          'content',
          effectiveTheme === 'dark'
            ? '#1c1a16'
            : effectiveTheme === 'start23'
              ? '#101014'
              : effectiveTheme === 'ubuntu'
                ? '#2c001e'
                : '#f3f1ea',
        );
    };
    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [theme]);

  const handleThemeChange = (newTheme: string) => {
    setTheme(newTheme);
    try {
      localStorage.setItem('global-settings', JSON.stringify({ theme: newTheme }));
    } catch {}
  };

  // The signed-in user is whoever the backend session says it is — never a
  // hardcoded local default. `null` until /api/session resolves (view 'boot').
  const [currentUser, setCurrentUser] = useState<User | null>(null);

  const [projects, setProjects] = useState<Project[]>(() => {
    try {
      const cached = localStorage.getItem('typst-cached-projects');
      if (cached) return JSON.parse(cached);
    } catch {}
    return [];
  });
  const [folders, setFolders] = useState<Folder[]>(() => {
    try {
      const cached = localStorage.getItem('typst-cached-folders');
      if (cached) return JSON.parse(cached);
    } catch {}
    return [];
  });
  const [quotas, setQuotas] = useState<{ quotas: UserQuotas } | null>(() => {
    try {
      const cached = localStorage.getItem('typst-cached-quotas');
      if (cached) return JSON.parse(cached);
    } catch {}
    return null;
  });
  const [packages, setPackages] = useState<PrivatePackage[]>([]);
  const [packagesLoading, setPackagesLoading] = useState(true);
  const [packagesError, setPackagesError] = useState('');
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [teamWorkspaces, setTeamWorkspaces] = useState<TeamWorkspace[] | null>(null);
  const [dashboardError, setDashboardError] = useState('');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [dashboardView, setDashboardView] = useState<DashboardView>('grid');
  const [dashboardAction, setDashboardAction] = useState<DashboardAction | null>(null);
  const dashboardRequestRef = useRef(0);
  const teamsRequestRef = useRef(0);
  const previousLocationRef = useRef(location);
  const projectReturnPathRef = useRef('/');

  const fetchDashboardData = () => {
    const request = ++dashboardRequestRef.current;
    const teamsRequest = ++teamsRequestRef.current;
    fetch('/v1/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationName: 'DashboardContent',
        query: `
          query DashboardContent {
            user {
              id
              name
              avatar
              email { id address confirmed }
              teams {
                id name avatar
                folders { id name created modified parent { id name } }
                projects { id name created modified owner { id name avatar } access { canWrite canReview canManage } thumbnail { id url } packages folder { id name } }
              }
              folders {
                id
                name
                created
                modified
                parent { id name }
              }
              projects {
                id
                name
                created
                modified
                owner { id name avatar }
                access { canWrite canReview canManage }
                thumbnail { id url }
                packages
                folder { id name }
              }
            }
          }
        `,
      }),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`Dashboard request failed: ${r.status}`);
        return r.json();
      })
      .then((res) => {
        if (request !== dashboardRequestRef.current) return;
        if (res.errors?.length) throw new Error(res.errors[0].message);
        if (res?.data?.user) {
          const u = res.data.user;
          setDashboardError('');
          if (Array.isArray(u.teams)) setTeamWorkspaces(u.teams);
          if (teamsRequest === teamsRequestRef.current && Array.isArray(u.teams)) setTeams(u.teams);
          if (u.projects) {
            setProjects(u.projects);
            try {
              localStorage.setItem('typst-cached-projects', JSON.stringify(u.projects));
            } catch {}
          }
          if (u.folders) {
            setFolders(u.folders);
            try {
              localStorage.setItem('typst-cached-folders', JSON.stringify(u.folders));
            } catch {}
          }
          setCurrentUser((prev) => ({
            id: u.id,
            name: u.name ?? prev?.name ?? 'Account',
            primaryEmail: u.email?.address ?? prev?.primaryEmail ?? '',
            emails: u.email
              ? [
                  {
                    id: u.email.id,
                    address: u.email.address,
                    primary: true,
                    verified: u.email.confirmed,
                    created: prev?.created ?? Date.now(),
                  },
                ]
              : (prev?.emails ?? []),
            is_admin: prev?.is_admin ?? false,
            disabled: false,
            mfa: false,
            avatar_url: typeof u.avatar === 'string' ? u.avatar : u.avatar === null ? undefined : prev?.avatar_url,
            created: prev?.created ?? Date.now(),
          }));
        } else throw new Error('The server returned no dashboard data.');
      })
      .catch((error) => {
        if (request === dashboardRequestRef.current) setDashboardError(error instanceof Error ? error.message : String(error));
        console.error('Failed to refresh dashboard:', error);
      });

    fetch('/api/user/quotas')
      .then((r) => {
        if (!r.ok) throw new Error(`Quota request failed: ${r.status}`);
        return r.json();
      })
      .then((q) => {
        if (request !== dashboardRequestRef.current) return;
        setQuotas(q);
        try {
          localStorage.setItem('typst-cached-quotas', JSON.stringify(q));
        } catch {}
      })
      .catch((error) => console.error('Failed to refresh quotas:', error));

    setPackagesLoading(true);
    fetch('/v1/package/local/index.json')
      .then((r) => {
        if (!r.ok) throw new Error(`Package request failed: ${r.status}`);
        return r.json();
      })
      .then((pkgs) => {
        if (request !== dashboardRequestRef.current) return;
        if (!Array.isArray(pkgs)) throw new Error('Invalid package response.');
        setPackages(pkgs);
        setPackagesError('');
      })
      .catch((error) => {
        if (request === dashboardRequestRef.current) setPackagesError(error instanceof Error ? error.message : String(error));
        console.error('Failed to refresh packages:', error);
      })
      .finally(() => {
        if (request === dashboardRequestRef.current) setPackagesLoading(false);
      });
  };

  useEffect(() => {
    const previous = previousLocationRef.current;
    previousLocationRef.current = location;
    if (
      currentUser &&
      (previous.startsWith('/project/') || previous.startsWith('/preview/') || previous === '/admin' || previous.startsWith('/admin/')) &&
      (location === '/' || location.startsWith('/folder/') || location.startsWith('/team/'))
    ) {
      fetchDashboardData();
    }
  }, [location]);

  useEffect(() => {
    if (currentUser && activeTeamId) fetchDashboardData();
  }, [activeTeamId]);

  // Session bootstrap: the backend owns identity. Anonymous visitors get the
  // sign-in view (the URL is canonicalized to /signin?next=…);
  // signed-in users land on their original deep link.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/session');
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        const u = json?.user;
        if (!u) {
          const setupResponse = await fetch('/api/setup/status');
          if (!setupResponse.ok) throw new Error(`Setup status request failed: ${setupResponse.status}`);
          const setup = await setupResponse.json();
          if (cancelled) return;
          if (setup.needsSetup) {
            window.location.assign('/setup');
            return;
          }
          if (location !== '/signin' && !location.startsWith('/signup')) {
            const next = encodeURIComponent(window.location.pathname + window.location.search);
            setLocation(`/signin?next=${next}`, { replace: true });
          }
          setBooting(false);
          return;
        }
        setCurrentUser({
          id: u.id,
          name: u.name,
          primaryEmail: u.primaryEmail ?? u.emails?.find((e: any) => e.primary)?.address ?? '',
          emails: u.emails ?? [],
          is_admin: Boolean(u.is_admin),
          disabled: Boolean(u.disabled),
          mfa: Boolean(u.mfa_enabled),
          avatar_url: typeof u.avatar === 'string' ? u.avatar : undefined,
          created: u.created ?? Date.now(),
        });
        // Resolve the deep link we booted with; /signin itself goes to `next`.
        if (
          location === '/signin' ||
          location.startsWith('/signin/') ||
          location === '/signup' ||
          location.startsWith('/signup/')
        ) {
          enterAfterSignIn();
        }
        setBooting(false);
        // Cold cookie loads have no localStorage cache: pull dashboard data.
        fetchDashboardData();
      } catch (error) {
        console.error('Failed to check the session or setup status:', error);
        if (!cancelled) {
          setLocation('/signin', { replace: true });
          setBooting(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Navigate to the `?next=` deep link (or the dashboard) after sign-in.
  const enterAfterSignIn = () => {
    const target = nextPath();
    setLocation(target.startsWith('/') ? target : '/', { replace: true });
  };

  const handleOpenProject = (id: string) => {
    projectReturnPathRef.current = window.location.pathname;
    setLocation(`/project/${id}`);
  };

  const handleBackToDashboard = () => setLocation('/');
  const handleTeamsLoaded = useCallback((items: TeamSummary[]) => {
    teamsRequestRef.current++;
    setTeams(items);
  }, []);

  const handleCreateProject = async (
    name: string,
    _templateId?: string,
    templateObj?: { name: string; namespace: string; version: string },
    folderId?: string | null,
    files?: Array<{ name: string; text?: string; data?: string }>,
  ) => {
    const variables: any = {
      name,
      pinnedVersion: '0.15.1',
    };
    if (templateObj) {
      variables.template = templateObj;
    }
    if (folderId) {
      variables.folder = folderId;
    }
    if (activeTeamId) variables.owner = activeTeamId;
    if (files && files.length > 0) {
      variables.files = files;
    }

    const response = await fetch('/v1/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationName: 'CreateProjectMutation',
        query: `
          mutation CreateProjectMutation($name: String!, $pinnedVersion: String, $template: TemplateInput, $folder: ID, $owner: ID, $files: [NewTypstFile!]) {
            createProject(name: $name, pinnedVersion: $pinnedVersion, template: $template, folder: $folder, owner: $owner, files: $files) {
              id
              name
              folder { id name }
            }
          }
        `,
        variables,
      }),
    });

    if (!response.ok) throw new Error(`Project creation failed: ${response.status}`);
    const result = await response.json();
    if (result.errors && result.errors.length > 0) {
      throw new Error(result.errors[0].message);
    }

    const newProject = result.data?.createProject;
    if (newProject?.id) {
      handleOpenProject(newProject.id);
    } else {
      throw new Error('The server returned no project.');
    }
  };

  const teamMutation = async <T,>(operationName: string, query: string, variables: Record<string, unknown>): Promise<T> => {
    const response = await fetch('/v1/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationName, query, variables }),
    });
    if (!response.ok) throw new Error(`Request failed (${response.status}).`);
    const result = await response.json();
    if (result.errors?.length) throw new Error(result.errors[0].message);
    if (!result.data) throw new Error('The server returned no data.');
    fetchDashboardData();
    return result.data as T;
  };

  const handleCreateFolder = async (name: string, parentId?: string | null) => {
    if (activeTeamId) {
      const data = await teamMutation<{ createFolder: Folder | null }>('createFolder',
        'mutation createFolder($name: String!, $parent: ID, $owner: ID) { createFolder(name: $name, parent: $parent, owner: $owner) { id name created modified parent { id name } } }',
        { name, parent: parentId ?? null, owner: activeTeamId });
      if (!data.createFolder) throw new Error('Folder creation failed.');
      return data.createFolder;
    }
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'createFolder',
          query: `
            mutation createFolder($name: String!, $parent: ID) {
              createFolder(name: $name, parent: $parent) {
                id
                name
                created
                modified
                parent { id name }
              }
            }
          `,
          variables: { name, parent: parentId || null },
        }),
      });
      const data = await res.json();
      if (data?.data?.createFolder) {
        const newFolder: Folder = data.data.createFolder;
        setFolders((prev) => {
          const updated = [...prev, newFolder];
          try {
            localStorage.setItem('typst-cached-folders', JSON.stringify(updated));
          } catch {}
          return updated;
        });
        return newFolder;
      }
    } catch (e) {
      console.error('Failed to create folder:', e);
    }
    return null;
  };

  const handleUpdateFolder = async (id: string, name?: string, parentId?: string | null) => {
    if (activeTeamId) {
      const data = await teamMutation<{ updateFolder: Folder | null }>('updateFolder',
        'mutation updateFolder($id: ID!, $name: String, $parent: ID, $owner: ID) { updateFolder(id: $id, name: $name, parent: $parent, owner: $owner) { id name parent { id name } } }',
        { id, name, parent: parentId, owner: activeTeamId });
      if (!data.updateFolder) throw new Error('Folder not found.');
      return;
    }
    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'updateFolder',
          query: `
            mutation updateFolder($id: ID!, $name: String, $parent: ID) {
              updateFolder(id: $id, name: $name, parent: $parent) {
                id
                name
                created
                modified
                parent { id name }
              }
            }
          `,
          variables: { id, name, parent: parentId },
        }),
      });
      const data = await res.json();
      if (data?.data?.updateFolder) {
        const updatedFolder = data.data.updateFolder;
        setFolders((prev) => {
          const updated = prev.map((f) => (f.id === id ? { ...f, ...updatedFolder } : f));
          try {
            localStorage.setItem('typst-cached-folders', JSON.stringify(updated));
          } catch {}
          return updated;
        });
      }
    } catch (e) {
      console.error('Failed to update folder:', e);
    }
  };

  const handleDeleteFolder = async (id: string) => {
    if (activeTeamId) {
      const data = await teamMutation<{ deleteFolder: boolean }>('deleteFolder',
        'mutation deleteFolder($id: ID!, $owner: ID) { deleteFolder(id: $id, owner: $owner) }',
        { id, owner: activeTeamId });
      if (!data.deleteFolder) throw new Error('Folder deletion failed.');
      return;
    }
    try {
      await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'deleteFolder',
          query: `
            mutation deleteFolder($id: ID!) {
              deleteFolder(id: $id)
            }
          `,
          variables: { id },
        }),
      });
      setFolders((prev) => {
        const updated = prev.filter((f) => f.id !== id);
        try {
          localStorage.setItem('typst-cached-folders', JSON.stringify(updated));
        } catch {}
        return updated;
      });
      setProjects((prev) => {
        const updated = prev.map((p) => {
          const fid = typeof p.folder === 'string' ? p.folder : p.folder?.id;
          if (fid === id) return { ...p, folder: null };
          return p;
        });
        try {
          localStorage.setItem('typst-cached-projects', JSON.stringify(updated));
        } catch {}
        return updated;
      });
    } catch (e) {
      console.error('Failed to delete folder:', e);
    }
  };

  const handleMoveProject = async (projectId: string, folderId: string | null) => {
    if (activeTeamId) {
      const project = teamWorkspaces?.find((team) => team.id === activeTeamId)?.projects.find((item) => item.id === projectId);
      if (project?.owner?.id !== activeTeamId) throw new Error('Only team-owned projects can be moved into team folders.');
      await teamMutation('EditProject', 'mutation EditProject($projectId: ID!, $folder: ID) { updateProject(id: $projectId, folder: $folder) { id } }', { projectId, folder: folderId });
      return;
    }
    try {
      await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'EditProject',
          query: `
            mutation EditProject($projectId: ID!, $folder: ID) {
              EditProject(projectId: $projectId, folder: $folder) {
                id
                folder { id }
              }
            }
          `,
          variables: { projectId, folder: folderId },
        }),
      });
      setProjects((prev) => {
        const updated = prev.map((p) => {
          if (p.id === projectId) {
            return { ...p, folder: folderId ? { id: folderId } : null };
          }
          return p;
        });
        try {
          localStorage.setItem('typst-cached-projects', JSON.stringify(updated));
        } catch {}
        return updated;
      });
    } catch (e) {
      console.error('Failed to move project:', e);
    }
  };

  const handleDeleteProject = async (id: string) => {
    if (activeTeamId) {
      try {
        const project = teamWorkspaces?.find((team) => team.id === activeTeamId)?.projects.find((item) => item.id === id);
        if (project?.owner?.id !== activeTeamId) throw new Error('Only team-owned projects can be deleted here.');
        await teamMutation('deleteProject', 'mutation deleteProject($id: ID!) { deleteProject(id: $id) }', { id });
      } catch (error) {
        window.alert(error instanceof Error ? error.message : String(error));
      }
      return;
    }
    try {
      const response = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'deleteProject',
          query: `
            mutation deleteProject($id: ID!) {
              deleteProject(id: $id)
            }
          `,
          variables: { id },
        }),
      });
      const result = await response.json();
      if (!result.errors) {
        setProjects((prev) => prev.filter((p) => p.id !== id));
      }
    } catch (e) {
      console.error('Failed to delete project', e);
    }
  };

  const handleDeletePackage = async (pkg: { name: string; version: string; projectId?: string }) => {
    try {
      const response = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'DeletePackage',
          query: 'mutation DeletePackage($projectId: ID!, $name: String!, $version: String!) { deletePackage(projectId: $projectId, name: $name, version: $version) { name version } }',
          variables: { projectId: pkg.projectId ?? '', name: pkg.name, version: pkg.version },
        }),
      });
      const result = await response.json();
      if (result.errors) throw new Error(result.errors[0]?.message || 'Delete failed.');
      setPackages((prev) => prev.filter((x) => !(x.name === pkg.name && x.version === pkg.version)));
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSignOut = () => {
    window.location.href = '/v1/auth/logout';
  };

  if (booting) {
    // Session check in flight: nothing to render yet.
    return null;
  }

  const isAuthRoute =
    location === '/signin' ||
    location.startsWith('/signin/') ||
    location === '/signup' ||
    location.startsWith('/signup/') ||
    location === '/forgot' ||
    location.startsWith('/forgot/') ||
    location === '/reset' ||
    location.startsWith('/reset/');
  // A share link for viewing opens the preview for whoever holds it — signed in or not. Everything
  // else asks for an account first.
  if (!currentUser && location.startsWith('/preview/')) {
    const id = decodeURIComponent(location.slice('/preview/'.length).split(/[/?#]/)[0] ?? '');
    return (
      <React.Suspense fallback={<div className="typst-boot-splash" />}>
        <EditorView projectId={id} popupOnly onBack={() => window.history.back()} />
      </React.Suspense>
    );
  }
  if (isAuthRoute || !currentUser) {
    return (
      <React.Suspense fallback={<div className="typst-boot-splash" />}>
        {location.startsWith('/signup') ? (
          <SignUp
            onBack={() => setLocation('/signin')}
            onSignedUp={(u) => {
              setCurrentUser((prev) => ({
                id: u.id ?? prev?.id ?? '',
                name: u.name ?? prev?.name ?? 'Account',
                primaryEmail: u.email ?? prev?.primaryEmail ?? '',
                emails: prev?.emails ?? [],
                is_admin: Boolean(u.is_admin),
                disabled: false,
                mfa: false,
                created: prev?.created ?? Date.now(),
              }));
              enterAfterSignIn();
              fetchDashboardData();
            }}
          />
        ) : location.startsWith('/forgot') ? (
          <ForgotPassword onBack={() => setLocation('/signin')} />
        ) : location.startsWith('/reset') ? (
          <ResetPassword onBack={() => setLocation('/signin')} />
        ) : (
        <SignIn
          onForgotPassword={() => {
            setLocation('/forgot');
          }}
          onSignUp={() => {
            setLocation('/signup');
          }}
          onSignIn={async (email, password, code) => {
            const res = await fetch('/api/signin', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(code ? { email, password, code } : { email, password }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
              throw new Error(json?.error?.message || 'Invalid email or password.');
            }
            if (json.mfa_required) {
              const mfaErr = new Error('Enter the verification code from your authenticator app.');
              mfaErr.name = 'MfaRequiredError';
              throw mfaErr;
            }
            setCurrentUser((prev) => ({
              id: json?.user?.id ?? prev?.id ?? '',
              name: json?.user?.name ?? prev?.name ?? 'Account',
              primaryEmail: json?.user?.email ?? email,
              emails: prev?.emails ?? [],
              is_admin: Boolean(json?.user?.is_admin),
              disabled: false,
              mfa: false,
              created: prev?.created ?? Date.now(),
            }));
            enterAfterSignIn();
            fetchDashboardData();
          }}
        />
        )}
      </React.Suspense>
    );
  }

  const rail = (
    /* Left rail: workspace, settings and help — unified rail template */
    <Rail ariaLabel="Dashboard Sidebar">
      <RailGroup>
        <WorkspaceSwitcher user={{ name: currentUser.name, avatarUrl: currentUser.avatar_url }} teams={teams} activeTeamId={activeTeamId}
          active={Boolean(activeTeamId) || location === '/' || location.startsWith('/folder/') || location.startsWith('/settings') || isAdminLocation}
          onNavigate={setLocation} />
        <RailSpacer />
        <RailButton
          icon={<Settings size={20} strokeWidth={1.8} />}
          title={activeTeamId ? 'Team settings' : 'Open settings'}
          active={location.startsWith('/settings') || isAdminLocation || location === `${teamRoot}/settings`}
          onClick={() => setLocation(location.startsWith('/settings') || isAdminLocation || location === `${teamRoot}/settings`
            ? teamRoot
            : activeTeamId ? `${teamRoot}/settings` : '/settings')}
        />
        <RailButton
          icon={<Globe size={20} strokeWidth={1.8} />}
          title="Typst Universe"
          href="https://typst.app/universe"
          target="_blank"
          rel="noreferrer"
        />
        <RailButton
          icon={<HelpCircle size={20} strokeWidth={1.8} />}
          title="Help"
          href="https://typst.app/docs"
          target="_blank"
          rel="noreferrer"
        />
      </RailGroup>
      <RailLogo />
    </Rail>
  );

  const isPopupOnly =
    location.startsWith('/preview/') || new URLSearchParams(window.location.search).get('popup') === 'true';

  const menubar = <WorkspaceMenubar
    view={dashboardView}
    onViewChange={setDashboardView}
    onDashboardAction={(action) => {
      setDashboardAction(action);
      if (activeTeamId && location === `${teamRoot}/settings`) setLocation(teamRoot);
      else if (location.startsWith('/settings') || location.startsWith('/admin') || location === '/teams') handleBackToDashboard();
    }}
    onAbout={() => setIsAboutOpen(true)}
    onSettings={() => setIsSettingsOpen(true)}
    onTeams={() => setLocation('/teams')}
    onSignOut={handleSignOut}
  />;

  return (
    <>
      <ErrorBoundary label="This page" resetKey={location} onBack={() => setLocation('/')}>
      <Switch>
        <Route path="/project/:id">
          {({ id }) => (
            <React.Suspense fallback={<div className="typst-boot-splash" />}>
              <EditorView
                projectId={id}
                popupOnly={isPopupOnly}
                onBack={() => setLocation(projectReturnPathRef.current)}
                currentUser={{ id: currentUser.id, name: currentUser.name, avatar_url: currentUser.avatar_url }}
              />
            </React.Suspense>
          )}
        </Route>
        <Route path="/preview/:id">
          {({ id }) => (
            <React.Suspense fallback={<div className="typst-boot-splash" />}>
              <EditorView
                projectId={id}
                popupOnly={isPopupOnly}
                onBack={() => setLocation(projectReturnPathRef.current)}
                currentUser={{ id: currentUser.id, name: currentUser.name, avatar_url: currentUser.avatar_url }}
              />
            </React.Suspense>
          )}
        </Route>
        <Route path="/settings">
          {() => (
            <AppShell
              aside={rail}
              asideLabel="Dashboard Sidebar"
              onBack={handleBackToDashboard}
              header={
                <WorkspaceTopbar>
                  {menubar}
                  <div className="topbar-right"><Avatar name={currentUser.name} size={28} url={currentUser.avatar_url} /></div>
                </WorkspaceTopbar>
              }
            >
              <React.Suspense
                fallback={
                  <div className="workspace-settings-page">
                    <SettingsPageHeader />
                    {currentUser.is_admin && <SettingsTabs active="account" />}
                    <div className="workspace-settings-loading">Loading settings…</div>
                  </div>
                }
              >
                <AccountSettings
                  isAdmin={currentUser.is_admin}
                  theme={theme}
                  onThemeChange={handleThemeChange}
                  onSignOut={handleSignOut}
                  onNavigateAdmin={() => setLocation('/admin')}
                  onProfile={(u) =>
                    setCurrentUser((prev) => (prev ? { ...prev, name: u.name, avatar_url: u.avatar ?? undefined } : prev))
                  }
                />
              </React.Suspense>
            </AppShell>
          )}
        </Route>
        <Route path="/team/:id/settings">
          {({ id }) => (
            <AppShell aside={rail} asideLabel="Dashboard Sidebar" onBack={() => setLocation(`/team/${encodeURIComponent(id)}`)}
              header={<WorkspaceTopbar>{menubar}<div className="topbar-right"><button type="button" className="topbar-avatar-button" onClick={() => setLocation('/settings')} aria-label="Account settings"><Avatar name={currentUser.name} size={28} url={currentUser.avatar_url} /></button></div></WorkspaceTopbar>}>
              <React.Suspense fallback={<div className="typst-boot-splash" />}>
                <Teams key={`team:${id}`} teamId={id} userId={currentUser.id} onTeamsLoaded={handleTeamsLoaded} onNavigate={setLocation} />
              </React.Suspense>
            </AppShell>
          )}
        </Route>
        <Route path="/teams">
          {() => (
            <AppShell aside={rail} asideLabel="Dashboard Sidebar" onBack={handleBackToDashboard}
              header={<WorkspaceTopbar>{menubar}<div className="topbar-right"><button type="button" className="topbar-avatar-button" onClick={() => setLocation('/settings')} aria-label="Account settings"><Avatar name={currentUser.name} size={28} url={currentUser.avatar_url} /></button></div></WorkspaceTopbar>}>
              <React.Suspense fallback={<div className="typst-boot-splash" />}>
                <Teams key="overview" userId={currentUser.id} onNavigate={setLocation} onTeamsLoaded={handleTeamsLoaded} />
              </React.Suspense>
            </AppShell>
          )}
        </Route>
        <Route path="/admin/:section?">
          {({ section }) => (
            <AppShell
              aside={rail}
              asideLabel="Dashboard Sidebar"
              onBack={handleBackToDashboard}
              header={
                <WorkspaceTopbar>
                  {menubar}
                  <div className="topbar-right">
                    <button type="button" className="topbar-avatar-button" onClick={() => setLocation('/settings')} aria-label="Account settings" title="Account settings">
                      <Avatar name={currentUser.name} size={28} url={currentUser.avatar_url} />
                    </button>
                  </div>
                </WorkspaceTopbar>
              }
            >
              {currentUser.is_admin && (section === undefined || isAdminSection(section)) ? (
                <React.Suspense
                  fallback={
                    <div className="workspace-settings-page">
                      <SettingsPageHeader />
                      <SettingsTabs active={section ?? 'users'} />
                    </div>
                  }
                >
                  <Admin activeTab={section ?? 'users'} onBackToDashboard={handleBackToDashboard} onTeamsChanged={fetchDashboardData} />
                </React.Suspense>
              ) : (
                <div className="workspace-settings-page">
                  <header className="workspace-page-header"><h1 className="workspace-page-title">{currentUser.is_admin ? 'Administration section not found' : 'Administrator access required'}</h1></header>
                </div>
              )}
            </AppShell>
          )}
        </Route>
        <Route>
          {() => {
            const activeTeam = activeTeamId ? teamWorkspaces?.find((team) => team.id === activeTeamId) : undefined;
            const teamIds = new Set((teamWorkspaces ?? []).map((t) => t.id));
            const allTeamProjectIds = new Set((teamWorkspaces ?? []).flatMap((t) => t.projects.map((p) => p.id)));
            const activeTeamProjectIds = new Set((activeTeam?.projects ?? []).map((p) => p.id));
            const scopedPackages = activeTeamId
              ? packages.filter(
                  (pkg) => pkg._ownerId === activeTeamId || (pkg._projectId ? activeTeamProjectIds.has(pkg._projectId) : false),
                )
              : packages.filter(
                  (pkg) => (!pkg._ownerId || !teamIds.has(pkg._ownerId)) && (!pkg._projectId || !allTeamProjectIds.has(pkg._projectId)),
                );
            return activeTeamId && (dashboardError || !teamWorkspaces || !activeTeam) ? (
            <AppShell aside={rail} asideLabel="Dashboard Sidebar" header={<WorkspaceTopbar>{menubar}</WorkspaceTopbar>}>
              <div className="typst-dashboard-sheet dashboardSheet" role={dashboardError ? 'alert' : undefined}>
                {dashboardError ? `Unable to load workspace: ${dashboardError}` : teamWorkspaces ? 'Team not found or you do not have access.' : 'Loading workspace...'}
              </div>
            </AppShell>
          ) : (
            <React.Suspense fallback={<div className="typst-boot-splash" />}>
              <Dashboard
                key={activeTeamId ?? 'personal'}
                teamId={activeTeamId}
                aside={rail}
                projects={activeTeam ? activeTeam.projects : projects}
                folders={activeTeam ? activeTeam.folders : folders}
                packages={scopedPackages}
                packagesLoading={packagesLoading}
                packagesError={packagesError}
                currentUser={{
                  id: currentUser.id,
                  name: currentUser.name,
                  email: currentUser.primaryEmail,
                  avatarUrl: currentUser.avatar_url,
                }}
                menubar={menubar}
                viewMode={dashboardView}
                onViewModeChange={setDashboardView}
                action={dashboardAction}
                onActionHandled={() => setDashboardAction(null)}
                onOpenProject={handleOpenProject}
                onCreateProject={handleCreateProject}
                onDeleteProject={handleDeleteProject}
                onDeletePackage={handleDeletePackage}
                onRenameProject={async (id, name) => {
                  if (activeTeamId) {
                    const project = teamWorkspaces?.find((team) => team.id === activeTeamId)?.projects.find((item) => item.id === id);
                    if (project?.owner?.id !== activeTeamId) throw new Error('Only team-owned projects can be renamed here.');
                  }
                  await teamMutation('EditProject', 'mutation EditProject($projectId: ID!, $name: String!) { updateProject(id: $projectId, name: $name) { id name } }', { projectId: id, name });
                }}
                onCreateFolder={handleCreateFolder}
                onUpdateFolder={handleUpdateFolder}
                onDeleteFolder={handleDeleteFolder}
                onMoveProject={handleMoveProject}
                teams={teams}
                onMoveProjectToOwner={async (projectId, ownerId) => {
                  await teamMutation(
                    'EditProject',
                    'mutation EditProject($projectId: ID!, $owner: ID) { updateProject(id: $projectId, owner: $owner) { id owner { id name avatar __typename } folder { id } } }',
                    { projectId, owner: ownerId },
                  );
                }}
                onNavigateSettings={() => setLocation('/settings')}
              />
            </React.Suspense>
          );
          }}
        </Route>
      </Switch>
      </ErrorBoundary>

      {/* Global Settings Modal */}
      {isAboutOpen && (
        <React.Suspense fallback={null}><AboutModal isOpen onClose={() => setIsAboutOpen(false)} /></React.Suspense>
      )}
      {isSettingsOpen && (
        <React.Suspense fallback={null}>
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            user={{
              id: currentUser.id,
              name: currentUser.name,
              email: currentUser.primaryEmail,
            }}
            quotas={quotas?.quotas ?? null}
            currentTheme={theme}
            onThemeChange={handleThemeChange}
            onSignOut={handleSignOut}
          />
        </React.Suspense>
      )}
    </>
  );
};
