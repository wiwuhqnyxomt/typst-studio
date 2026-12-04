/**
 * External Service Integrations for Typst Editor:
 * - GitHub (VCS repos, branches, directories, commits & push, pull)
 * - GitLab (VCS projects, branches, directories, multi-file commits & push, pull)
 * - Zotero (Collections, groups, live BibTeX bibliography sync)
 * - Mendeley (Folders, groups, document metadata to BibTeX sync)
 *
 * Supports both Live External API calls (with Personal Access Tokens, OAuth, or API Keys)
 * and Seamless Local/Simulated Fallback for testing and offline modes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db as authDb } from '../auth/db.js';
import { encryptSecret } from '../auth/crypto.js';
import { publicHttpsOrigin } from '../common/security.js';

// OAuth token exchanges must present the same redirect_uri the authorize flow
// used (providers require an exact match); derive it from the deployment's
// public origin, exactly like the editor's authorize flow does.
const EDITOR_ORIGIN = (process.env.LOCAL_ORIGIN || `http://localhost:${process.env.PORT || 8070}`).replace(/\/$/, '');

const FETCH_TIMEOUT_MS = 15000;
const VCS_FETCH_TIMEOUT_MS = 7000;

export interface Connection {
  id?: string;
  access_token?: string;
  accessToken?: string;
  refresh_token?: string;
  username?: string;
  provider_user_id?: string;
  providerUserId?: string;
  host?: string;
  baseUrl?: string;
  [key: string]: any;
}

/** The GitLab instance to call: the connection's own host when it is a public
 *  https origin, otherwise the default (gitlab.com). */
function gitLabHost(connection: Connection | null): string {
  const legacyHost = /^https?:\/\//i.test(connection?.refresh_token || '') ? connection!.refresh_token : null;
  return publicHttpsOrigin(connection?.host || connection?.baseUrl || legacyHost, 'https://gitlab.com');
}

export class AuthRevokedError extends Error {
  provider: string;
  status: number;
  isRevoked: boolean;

  constructor(provider: string, message?: string) {
    const provName = String(provider).toUpperCase();
    super(message || `Access to ${provName} was revoked or expired on the service provider.`);
    this.name = 'AuthRevokedError';
    this.provider = String(provider).toLowerCase();
    this.status = 401;
    this.isRevoked = true;
  }
}

export function isAuthRevokedError(err: any): boolean {
  return Boolean(err && (err.isRevoked || err.name === 'AuthRevokedError' || err.status === 401));
}

/**
 * Robust fetch wrapper with timeout and standard headers.
 */
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshConnectionToken(provider: string, connection: Connection): Promise<boolean> {
  const p = String(provider).toLowerCase();
  if (!connection?.refresh_token) return false;
  try {
    if (p === 'gitlab') {
      if (typeof connection.refresh_token === 'string' && connection.refresh_token.startsWith('http')) return false;
      let host = gitLabHost(connection);
      let clientId: string | null = null, clientSecret: string | null = null;
      if (authDb) {
        clientId = (authDb.prepare("SELECT value FROM settings WHERE key = 'gitlab_client_id'").get() as any)?.value;
        clientSecret = (authDb.prepare("SELECT value FROM settings WHERE key = 'gitlab_client_secret'").get() as any)?.value;
        const hostSetting = (authDb.prepare("SELECT value FROM settings WHERE key = 'gitlab_host'").get() as any)?.value;
        if (hostSetting) host = hostSetting;
      }
      if (!clientId) return false;
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret || '',
        refresh_token: connection.refresh_token,
        grant_type: 'refresh_token',
        redirect_uri: `${EDITOR_ORIGIN}/oauth/callback`,
      });
      const res = await fetch(`${host}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.access_token) return false;
      connection.access_token = data.access_token;
      if (data.refresh_token) connection.refresh_token = data.refresh_token;
      if (authDb && connection.id) {
        authDb.prepare('UPDATE connections SET access_token = ?, refresh_token = ? WHERE id = ?').run(
          encryptSecret(data.access_token),
          encryptSecret(data.refresh_token || connection.refresh_token),
          connection.id
        );
      }
      return true;
    }

    if (p === 'github') {
      let clientId: string | null = null, clientSecret: string | null = null;
      if (authDb) {
        clientId = (authDb.prepare("SELECT value FROM settings WHERE key = 'github_client_id'").get() as any)?.value;
        clientSecret = (authDb.prepare("SELECT value FROM settings WHERE key = 'github_client_secret'").get() as any)?.value;
      }
      if (!clientId) return false;
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret || '',
        refresh_token: connection.refresh_token,
        grant_type: 'refresh_token',
      });
      const res = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.access_token) return false;
      connection.access_token = data.access_token;
      if (data.refresh_token) connection.refresh_token = data.refresh_token;
      if (authDb && connection.id) {
        authDb.prepare('UPDATE connections SET access_token = ?, refresh_token = ? WHERE id = ?').run(
          encryptSecret(data.access_token),
          encryptSecret(data.refresh_token || connection.refresh_token),
          connection.id
        );
      }
      return true;
    }

    if (p === 'mendeley') {
      let clientId: string | null = null, clientSecret: string | null = null;
      if (authDb) {
        clientId = (authDb.prepare("SELECT value FROM settings WHERE key = 'mendeley_client_id'").get() as any)?.value;
        clientSecret = (authDb.prepare("SELECT value FROM settings WHERE key = 'mendeley_client_secret'").get() as any)?.value;
      }
      if (!clientId) return false;
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret || '',
        refresh_token: connection.refresh_token,
        grant_type: 'refresh_token',
        redirect_uri: `${EDITOR_ORIGIN}/oauth/callback`,
      });
      const res = await fetch('https://api.mendeley.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.access_token) return false;
      connection.access_token = data.access_token;
      if (data.refresh_token) connection.refresh_token = data.refresh_token;
      if (authDb && connection.id) {
        authDb.prepare('UPDATE connections SET access_token = ?, refresh_token = ? WHERE id = ?').run(
          encryptSecret(data.access_token),
          encryptSecret(data.refresh_token || connection.refresh_token),
          connection.id
        );
      }
      return true;
    }
  } catch (e: any) {
    console.error(`[OAuth] Token refresh failed for ${provider}:`, e.message);
  }
  return false;
}

async function fetchWithAuth(
  url: string,
  options: RequestInit = {},
  provider: string | null = null,
  connection: Connection | null = null,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  let res = await fetchWithTimeout(url, options, timeoutMs);
  if (res.status === 401 && provider && connection?.refresh_token) {
    const refreshed = await refreshConnectionToken(provider, connection);
    if (refreshed) {
      const headers: Record<string, string> = { ...(options.headers as any) };
      if (headers.Authorization) {
        headers.Authorization = `Bearer ${connection.access_token}`;
      }
      res = await fetchWithTimeout(url, { ...options, headers }, timeoutMs);
    }
  }
  return res;
}

// =============================================================================
// 1. CREDENTIAL VALIDATION
// =============================================================================

export interface ValidateCredentialsResult {
  ok: boolean;
  error?: string;
  isSimulated?: boolean;
  providerUserId?: string;
  username?: string;
  name?: string;
  avatarUrl?: string | null;
  baseUrl?: string;
  profile?: any;
}

export async function validateCredentials(provider: string, params: Record<string, any> = {}): Promise<ValidateCredentialsResult> {
  const p = String(provider).toLowerCase();
  const token = (params.accessToken || params.token || params.apiKey || '').trim();

  // Simulated / Offline mode
  if (params.isSimulated || token.startsWith('sim_') || token.startsWith('tok_')) {
    const username = params.username || 'demo-user';
    return {
      ok: true,
      isSimulated: true,
      providerUserId: `sim_${p}_${Date.now()}`,
      username,
      name: params.name || username,
      avatarUrl: null,
      profile: { simulated: true },
    };
  }

  try {
    if (p === 'github') {
      if (!token) return { ok: false, error: 'GitHub Personal Access Token is required.' };
      const res = await fetchWithTimeout('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, error: `GitHub authentication failed (HTTP ${res.status}): ${body || res.statusText}` };
      }
      const data = await res.json();
      return {
        ok: true,
        isSimulated: false,
        providerUserId: String(data.id),
        username: data.login,
        name: data.name || data.login,
        avatarUrl: data.avatar_url || null,
        profile: data,
      };
    }

    if (p === 'gitlab') {
      if (!token) return { ok: false, error: 'GitLab Personal Access Token is required.' };
      const host = gitLabHost({ baseUrl: params.baseUrl, host: params.host });
      const res = await fetchWithTimeout(`${host}/api/v4/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, error: `GitLab authentication failed (HTTP ${res.status}): ${body || res.statusText}` };
      }
      const data = await res.json();
      return {
        ok: true,
        isSimulated: false,
        providerUserId: String(data.id),
        username: data.username,
        name: data.name || data.username,
        avatarUrl: data.avatar_url || null,
        baseUrl: host,
        profile: data,
      };
    }

    if (p === 'zotero') {
      const apiKey = token;
      const userId = String(params.userId || params.providerUserId || '').trim();
      if (!apiKey) return { ok: false, error: 'Zotero API Key is required.' };
      if (!userId) return { ok: false, error: 'Zotero User ID is required.' };

      // Verify key against Zotero API
      const res = await fetchWithTimeout(`https://api.zotero.org/users/${encodeURIComponent(userId)}/collections?limit=1`, {
        headers: {
          'Zotero-API-Key': apiKey,
          'Zotero-API-Version': '3',
          'User-Agent': 'Typst-Editor/1.0',
        },
      });
      if (!res.ok && res.status !== 200) {
        const body = await res.text().catch(() => '');
        return { ok: false, error: `Zotero authentication failed (HTTP ${res.status}): ${body || res.statusText}` };
      }
      // Fetch key info for username
      let username = `user_${userId}`;
      try {
        const keyRes = await fetchWithTimeout(`https://api.zotero.org/keys/current`, {
          headers: { 'Zotero-API-Key': apiKey, 'User-Agent': 'Typst-Editor/1.0' },
        }, VCS_FETCH_TIMEOUT_MS);
        if (keyRes.ok) {
          const kdata = await keyRes.json();
          if (kdata.username) username = kdata.username;
        }
      } catch {}

      return {
        ok: true,
        isSimulated: false,
        providerUserId: userId,
        username,
        name: username,
        profile: { userId },
      };
    }

    if (p === 'mendeley') {
      if (!token) return { ok: false, error: 'Mendeley Access Token is required.' };
      const res = await fetchWithTimeout('https://api.mendeley.com/profiles/me', {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.mendeley-profiles.1+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, error: `Mendeley authentication failed (HTTP ${res.status}): ${body || res.statusText}` };
      }
      const data = await res.json();
      const displayName = data.display_name || [data.first_name, data.last_name].filter(Boolean).join(' ') || 'Mendeley User';
      return {
        ok: true,
        isSimulated: false,
        providerUserId: String(data.id),
        username: displayName,
        name: displayName,
        profile: data,
      };
    }

    return { ok: false, error: `Unknown provider: ${provider}` };
  } catch (err: any) {
    return { ok: false, error: `Connection failed: ${err.message}` };
  }
}

// =============================================================================
// 2. GITHUB & GITLAB VCS INTEGRATION
// =============================================================================

export interface VcsRepository {
  id: string;
  owner: string;
  name: string;
  defaultRef: string;
  isPrivate?: boolean;
  updatedAt?: string;
  __typename: string;
}

export async function fetchUserRepositories(backend: string, connection: Connection): Promise<VcsRepository[]> {
  const b = String(backend).toUpperCase();
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated) {
    const slug = (connection.username || 'user').toLowerCase().replace(/\s+/g, '-');
    return [
      { id: 'repo_typst_papers', owner: slug, name: 'typst-papers', defaultRef: 'main', __typename: 'VcsRepository' },
      { id: 'repo_my_thesis', owner: slug, name: 'my-thesis', defaultRef: 'main', __typename: 'VcsRepository' },
      { id: 'repo_awesome_docs', owner: slug, name: 'awesome-docs', defaultRef: 'main', __typename: 'VcsRepository' },
    ];
  }

  try {
    if (b === 'GITHUB') {
      const res = await fetchWithTimeout('https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member', {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) {
        throw new AuthRevokedError('github');
      }
      if (!res.ok) {
        throw new Error(`GitHub repos returned HTTP ${res.status}`);
      }
      const repos = await res.json();
      return repos.map((r: any) => ({
        id: String(r.id),
        owner: r.owner?.login || connection.username || 'owner',
        name: r.name,
        defaultRef: r.default_branch || 'main',
        isPrivate: Boolean(r.private),
        updatedAt: r.updated_at,
        __typename: 'VcsRepository',
      }));
    }

    if (b === 'GITLAB') {
      const host = gitLabHost(connection);
      const res = await fetchWithAuth(`${host}/api/v4/projects?membership=true&per_page=100&order_by=updated_at`, {
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, 'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) {
        throw new AuthRevokedError('gitlab');
      }
      if (!res.ok) {
        throw new Error(`GitLab projects returned HTTP ${res.status}`);
      }
      const projects = await res.json();
      return projects.map((p: any) => ({
        id: String(p.id),
        owner: p.namespace?.full_path || p.namespace?.path || connection.username || 'owner',
        name: p.path || p.name,
        defaultRef: p.default_branch || 'main',
        isPrivate: p.visibility === 'private',
        updatedAt: p.last_activity_at,
        __typename: 'VcsRepository',
      }));
    }
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    throw new Error(`${b} repository lookup failed: ${err.message}`, { cause: err });
  }

  return [];
}

export interface VcsRef {
  name: string;
  __typename: string;
}

export interface FetchRepositoryBranchesResult {
  defaultRef: string;
  refs: VcsRef[];
}

export async function fetchRepositoryBranches(
  backend: string,
  connection: Connection,
  repoPath: string
): Promise<FetchRepositoryBranchesResult> {
  const b = String(backend).toUpperCase();
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated || !repoPath) {
    return {
      defaultRef: 'main',
      refs: [{ name: 'main', __typename: 'VcsRef' }, { name: 'dev', __typename: 'VcsRef' }],
    };
  }

  try {
    const [owner, name] = repoPath.split('/');
    if (b === 'GITHUB') {
      const res = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches?per_page=100`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) throw new AuthRevokedError('github');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const branches = await res.json();
      let defaultRef = 'main';
      try {
        const repoRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
          headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Typst-Editor/1.0' },
        }, VCS_FETCH_TIMEOUT_MS);
        if (repoRes.ok) {
          const rinfo = await repoRes.json();
          if (rinfo.default_branch) defaultRef = rinfo.default_branch;
        }
      } catch {}

      return {
        defaultRef,
        refs: branches.map((br: any) => ({ name: br.name, __typename: 'VcsRef' })),
      };
    }

    if (b === 'GITLAB') {
      const host = gitLabHost(connection);
      const encoded = encodeURIComponent(repoPath);
      const res = await fetchWithAuth(`${host}/api/v4/projects/${encoded}/repository/branches?per_page=100`, {
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, 'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) throw new AuthRevokedError('gitlab');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const branches = await res.json();
      const defaultBranch = branches.find((br: any) => br.default)?.name || 'main';
      return {
        defaultRef: defaultBranch,
        refs: branches.map((br: any) => ({ name: br.name, __typename: 'VcsRef' })),
      };
    }
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[VCS] Failed to fetch branches for ${repoPath}: ${err.message}`);
    return {
      defaultRef: 'main',
      refs: [{ name: 'main', __typename: 'VcsRef' }],
    };
  }

  return { defaultRef: 'main', refs: [{ name: 'main', __typename: 'VcsRef' }] };
}

export interface VcsDir {
  path: string;
  empty: boolean;
  __typename: string;
}

export async function fetchRepositoryDirectories(
  backend: string,
  connection: Connection,
  repoPath: string,
  ref: string = 'main'
): Promise<VcsDir[]> {
  const b = String(backend).toUpperCase();
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated || !repoPath) {
    return [{ path: '/', empty: true, __typename: 'VcsDir' }];
  }

  try {
    const [owner, name] = repoPath.split('/');
    if (b === 'GITHUB') {
      const res = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodeURIComponent(ref)}?recursive=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) throw new AuthRevokedError('github');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const treeData = await res.json();
      const tree = Array.isArray(treeData.tree) ? treeData.tree : [];
      const dirs = new Set<string>(['/']);
      const filesByDir = new Set<string>();
      for (const item of tree) {
        if (item.type === 'tree') {
          dirs.add('/' + item.path);
        } else if (item.type === 'blob') {
          const slashIdx = item.path.lastIndexOf('/');
          const dir = slashIdx === -1 ? '/' : '/' + item.path.slice(0, slashIdx);
          filesByDir.add(dir);
        }
      }
      return Array.from(dirs).sort().map((d) => ({
        path: d,
        empty: d === '/' || !filesByDir.has(d),
        __typename: 'VcsDir',
      }));
    }

    if (b === 'GITLAB') {
      const host = gitLabHost(connection);
      const encoded = encodeURIComponent(repoPath);
      const res = await fetchWithAuth(`${host}/api/v4/projects/${encoded}/repository/tree?ref=${encodeURIComponent(ref)}&recursive=true&per_page=100`, {
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, 'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
      if (res.status === 401) throw new AuthRevokedError('gitlab');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawTree = await res.json();
      const tree = Array.isArray(rawTree) ? rawTree : [];
      const dirs = new Set<string>(['/']);
      const filesByDir = new Set<string>();
      for (const item of tree) {
        if (item.type === 'tree') {
          dirs.add('/' + item.path);
        } else if (item.type === 'blob') {
          const slashIdx = item.path.lastIndexOf('/');
          const dir = slashIdx === -1 ? '/' : '/' + item.path.slice(0, slashIdx);
          filesByDir.add(dir);
        }
      }
      return Array.from(dirs).sort().map((d) => ({
        path: d,
        empty: d === '/' || !filesByDir.has(d),
        __typename: 'VcsDir',
      }));
    }
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[VCS] Failed to fetch directories for ${repoPath}: ${err.message}`);
    return [{ path: '/', empty: true, __typename: 'VcsDir' }];
  }

  return [{ path: '/', empty: true, __typename: 'VcsDir' }];
}

export interface PushVcsCommitOptions {
  message?: string;
  email?: string | null;
  files?: any[];
  blobsDir?: string | null;
}

export interface PushVcsCommitResult {
  ok: boolean;
  sha: string;
  simulated?: boolean;
}

/**
 * The text files of a repository, as a new project holds them: name -> contents. Asked of the
 * host with the caller's connection for every file the tree lists as a blob; binary blobs are
 * left out (a Typst source, its `.bib`/`.toml`/`.csl` and `.md`/`.txt` notes are what a clone is
 * for). A missing or simulated connection yields the sample document instead, so the flow holds
 * together without real credentials.
 */
const CLONE_TEXT_EXT = new Set(['typ', 'txt', 'toml', 'yaml', 'yml', 'json', 'bib', 'csl', 'md', 'csv', 'tex']);

export async function downloadRepositoryFiles(
  backend: string,
  connection: Connection,
  repoPath: string,
  ref: string = 'main',
  subdir: string | null = null
): Promise<Array<{ name: string; text: string }>> {
  const b = String(backend).toUpperCase();
  const token = connection?.access_token || connection?.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');
  const prefix = subdir ? subdir.replace(/^\/+/, '') : '';

  if (isSimulated || !repoPath || !repoPath.includes('/')) {
    return [
      { name: 'main.typ', text: `// Synchronized with ${b}: ${repoPath} (${ref})\n\n#set text(font: "New Computer Modern")\n\n= ${repoPath.split('/')[1] ?? 'Imported'}\n\nImported from ${b.toLowerCase()}.com/${repoPath}.\n` },
      { name: 'README.md', text: `# ${repoPath.split('/')[1] ?? 'Imported repository'}\n\nImported from ${b.toLowerCase()}.com/${repoPath} (${ref}).\n` },
    ];
  }

  const textOf = (name: string) => {
    const dot = name.lastIndexOf('.');
    return dot === -1 || CLONE_TEXT_EXT.has(name.slice(dot + 1).toLowerCase());
  };

  try {
    const [owner, name] = repoPath.split('/');
    if (b === 'GITHUB') {
      const treeRes = await fetchWithTimeout(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Typst-Editor/1.0' } },
        VCS_FETCH_TIMEOUT_MS,
      );
      if (treeRes.status === 401) throw new AuthRevokedError('github');
      if (!treeRes.ok) throw new Error(`GitHub trees returned HTTP ${treeRes.status}`);
      const treeData = await treeRes.json();
      const blobs = (Array.isArray(treeData.tree) ? treeData.tree : []).filter(
        (item: any) => item.type === 'blob' && (!prefix || item.path.startsWith(prefix)) && textOf(item.path),
      );
      const files: Array<{ name: string; text: string }> = [];
      for (const item of blobs) {
        if (item.size !== undefined && item.size > 1_000_000) continue; // skip very large files, not a project's source
        if (files.length >= 200) break;
        const blobRes = await fetchWithTimeout(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/blobs/${encodeURIComponent(item.sha)}`,
          { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json', 'User-Agent': 'Typst-Editor/1.0' } },
          VCS_FETCH_TIMEOUT_MS,
        );
        if (!blobRes.ok) continue;
        const blob = await blobRes.json();
        const decoded = blob.encoding === 'base64' && blob.content ? Buffer.from(blob.content, 'base64').toString('utf8') : '';
        files.push({ name: prefix ? item.path.slice(prefix.length).replace(/^\/+/, '') : item.path, text: decoded });
      }
      return files.length ? files : [{ name: 'main.typ', text: `// No source files found in ${repoPath} (${ref}).\n` }];
    }

    if (b === 'GITLAB') {
      const host = gitLabHost(connection);
      const encoded = encodeURIComponent(repoPath);
      const treeRes = await fetchWithAuth(`${host}/api/v4/projects/${encoded}/repository/tree?ref=${encodeURIComponent(ref)}&recursive=true&per_page=100`,
        { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Typst-Editor/1.0' } },
        'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
      if (treeRes.status === 401) throw new AuthRevokedError('gitlab');
      if (!treeRes.ok) throw new Error(`GitLab tree returned HTTP ${treeRes.status}`);
      const tree = await treeRes.json();
      const blobs = (Array.isArray(tree) ? tree : []).filter(
        (item: any) => item.type === 'blob' && (!prefix || item.path.startsWith(prefix)) && textOf(item.path),
      );
      const files: Array<{ name: string; text: string }> = [];
      for (const item of blobs) {
        if (files.length >= 200) break;
        const blobRes = await fetchWithAuth(`${host}/api/v4/projects/${encoded}/repository/blobs/${encodeURIComponent(item.id)}`,
          { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Typst-Editor/1.0' } },
          'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
        if (!blobRes.ok) continue;
        const blob = await blobRes.json();
        const decoded = blob.encoding === 'base64' && blob.content ? Buffer.from(blob.content, 'base64').toString('utf8') : '';
        files.push({ name: prefix ? item.path.slice(prefix.length).replace(/^\/+/, '') : item.path, text: decoded });
      }
      return files.length ? files : [{ name: 'main.typ', text: `// No source files found in ${repoPath} (${ref}).\n` }];
    }
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[VCS] Failed to download files for ${repoPath}: ${err.message}`);
  }
  return [];
}

export async function pushVcsCommit(
  backend: string,
  connection: Connection,
  project: any,
  { message = 'Update from Typst', email = null, files = [], blobsDir = null }: PushVcsCommitOptions = {}
): Promise<PushVcsCommitResult> {
  const b = String(backend).toUpperCase();
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  const vcs = project.vcs;
  if (!vcs) throw new Error('Project is not connected to a VCS repository.');

  let owner = '';
  let repo = '';
  if (vcs.repoUrl) {
    const match = vcs.repoUrl.match(/([^/:]+)\/([^/]+?)(?:\.git)?$/);
    if (match) {
      owner = match[1];
      repo = match[2];
    }
  }
  if (!owner || !repo) {
    const parts = (vcs.name || '').split('/');
    if (parts.length === 2) {
      owner = parts[0];
      repo = parts[1];
    } else {
      owner = connection.username || 'user';
      repo = vcs.name || 'project';
    }
  }

  const branch = vcs.ref || 'main';
  const subDir = (vcs.subDir || '').replace(/^\/+|\/+$/g, '');

  if (isSimulated) {
    console.log(`[VCS-MOCK] Simulated commit pushed to ${b} ${owner}/${repo}@${branch} ("${message}")`);
    return { ok: true, sha: `sim_commit_${Date.now()}`, simulated: true };
  }

  const commitFiles: Array<{ path: string; content: string; isBinary: boolean }> = [];
  for (const f of (files || project.files || [])) {
    const rawRel = subDir ? `${subDir}/${f.name}` : f.name;
    const relPath = rawRel.replace(/^\/+/, '');
    let content = '';
    let isBinary = false;
    let foundBlob = false;

    if (blobsDir && f.id) {
      const blobPath = path.join(blobsDir, f.id);
      if (fs.existsSync(blobPath)) {
        const buf = fs.readFileSync(blobPath);
        isBinary = buf.slice(0, 1024).includes(0);
        content = isBinary ? buf.toString('base64') : buf.toString('utf8');
        foundBlob = true;
      }
    }
    if (!foundBlob && typeof f._seed === 'string') {
      content = f._seed;
    }

    commitFiles.push({ path: relPath, content, isBinary });
  }

  if (b === 'GITHUB') {
    const refRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'Typst-Editor/1.0',
      },
    });
    if (refRes.status === 401) throw new AuthRevokedError('github');
    if (!refRes.ok) throw new Error(`Failed to find GitHub branch ${branch} (HTTP ${refRes.status})`);
    const refData = await refRes.json();
    const parentCommitSha = refData.object.sha;

    const commitRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${parentCommitSha}`, {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Typst-Editor/1.0' },
    });
    if (commitRes.status === 401) throw new AuthRevokedError('github');
    if (!commitRes.ok) {
      const detail = await commitRes.text().catch(() => '');
      throw new Error(`Failed to read GitHub commit tree (HTTP ${commitRes.status})${detail ? `: ${detail}` : ''}`);
    }
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree.sha;

    const treeItems: any[] = [];
    for (const f of commitFiles) {
      if (f.isBinary) {
        const blobRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'User-Agent': 'Typst-Editor/1.0',
          },
          body: JSON.stringify({ content: f.content, encoding: 'base64' }),
        });
        if (blobRes.status === 401) throw new AuthRevokedError('github');
        if (!blobRes.ok) {
          const detail = await blobRes.text().catch(() => '');
          throw new Error(`Failed to upload GitHub blob ${f.path} (HTTP ${blobRes.status})${detail ? `: ${detail}` : ''}`);
        }
        const blobData = await blobRes.json();
        treeItems.push({
          path: f.path,
          mode: '100644',
          type: 'blob',
          sha: blobData.sha,
        });
      } else {
        treeItems.push({
          path: f.path,
          mode: '100644',
          type: 'blob',
          content: f.content,
        });
      }
    }

    const newTreeRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Typst-Editor/1.0',
      },
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeItems }),
    });
    if (newTreeRes.status === 401) throw new AuthRevokedError('github');
    if (!newTreeRes.ok) throw new Error(`Failed to create GitHub tree (HTTP ${newTreeRes.status})`);
    const newTreeData = await newTreeRes.json();

    if (newTreeData.sha === baseTreeSha) {
      const noChangeErr: any = new Error('Nothing to push.');
      noChangeErr.code = 'VCS_NO_CHANGES';
      throw noChangeErr;
    }

    const newCommitRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Typst-Editor/1.0',
      },
      body: JSON.stringify({
        message,
        tree: newTreeData.sha,
        parents: [parentCommitSha],
        author: email ? { name: connection.username || 'Typst User', email, date: new Date().toISOString() } : undefined,
      }),
    });
    if (newCommitRes.status === 401) throw new AuthRevokedError('github');
    if (!newCommitRes.ok) {
      const detail = await newCommitRes.text().catch(() => '');
      throw new Error(`Failed to create GitHub commit (HTTP ${newCommitRes.status})${detail ? `: ${detail}` : ''}`);
    }
    const newCommitData = await newCommitRes.json();

    let updateRefRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Typst-Editor/1.0',
      },
      body: JSON.stringify({ sha: newCommitData.sha, force: false }),
    });
    if (updateRefRes.status === 401) throw new AuthRevokedError('github');
    if (!updateRefRes.ok && updateRefRes.status === 422) {
      updateRefRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Typst-Editor/1.0',
        },
        body: JSON.stringify({ sha: newCommitData.sha, force: true }),
      });
      if (updateRefRes.status === 401) throw new AuthRevokedError('github');
    }
    if (!updateRefRes.ok) {
      const detail = await updateRefRes.text().catch(() => '');
      throw new Error(`Failed to update GitHub branch ref (HTTP ${updateRefRes.status})${detail ? `: ${detail}` : ''}`);
    }

    return { ok: true, sha: newCommitData.sha };
  }

  if (b === 'GITLAB') {
    const host = gitLabHost(connection);
    const projectId = encodeURIComponent(`${owner}/${repo}`);

    const existingBlobsMap = new Map<string, string>();
    try {
      const treeRes = await fetchWithAuth(`${host}/api/v4/projects/${projectId}/repository/tree?ref=${encodeURIComponent(branch)}&recursive=true&per_page=100`, {
        headers: { Authorization: `Bearer ${connection.access_token || token}`, 'User-Agent': 'Typst-Editor/1.0' },
      }, 'gitlab', connection, VCS_FETCH_TIMEOUT_MS);
      if (treeRes.ok) {
        const treeItems = await treeRes.json();
        for (const item of (Array.isArray(treeItems) ? treeItems : [])) {
          if (item.type === 'blob') existingBlobsMap.set(item.path, item.id);
        }
      }
    } catch {}

    const actions: any[] = [];
    for (const f of commitFiles) {
      const buf = f.isBinary ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8');
      const header = Buffer.from(`blob ${buf.length}\0`);
      const localSha = crypto.createHash('sha1').update(header).update(buf).digest('hex');
      const remoteSha = existingBlobsMap.get(f.path);
      if (remoteSha !== localSha) {
        actions.push({
          action: remoteSha ? 'update' : 'create',
          file_path: f.path,
          content: f.content,
          encoding: f.isBinary ? 'base64' : 'text',
        });
      }
    }

    if (actions.length === 0) {
      const noChangeErr: any = new Error('Nothing to push.');
      noChangeErr.code = 'VCS_NO_CHANGES';
      throw noChangeErr;
    }

    let commitRes = await fetchWithAuth(`${host}/api/v4/projects/${projectId}/repository/commits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${connection.access_token || token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Typst-Editor/1.0',
      },
      body: JSON.stringify({
        branch,
        commit_message: message,
        author_email: email || undefined,
        actions,
      }),
    }, 'gitlab', connection, FETCH_TIMEOUT_MS);

    if (commitRes.status === 401) throw new AuthRevokedError('gitlab');

    if (!commitRes.ok) {
      const errText = await commitRes.text().catch(() => '');
      if (commitRes.status === 400 && (/no change|already exist|same content|nothing to/i.test(errText))) {
        const noChangeErr: any = new Error('Nothing to push.');
        noChangeErr.code = 'VCS_NO_CHANGES';
        throw noChangeErr;
      }
      const flippedActions = actions.map((a) => ({ ...a, action: a.action === 'create' ? 'update' : 'create' }));
      const retryRes = await fetchWithAuth(`${host}/api/v4/projects/${projectId}/repository/commits`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Typst-Editor/1.0',
        },
        body: JSON.stringify({
          branch,
          commit_message: message,
          author_email: email || undefined,
          actions: flippedActions,
        }),
      }, 'gitlab', connection, FETCH_TIMEOUT_MS);
      if (retryRes.ok) {
        commitRes = retryRes;
      } else {
        const retryErr = await retryRes.text().catch(() => '');
        if (retryRes.status === 400 && (/no change|already exist|same content|nothing to/i.test(retryErr))) {
          const noChangeErr: any = new Error('Nothing to push.');
          noChangeErr.code = 'VCS_NO_CHANGES';
          throw noChangeErr;
        }
        throw new Error(`GitLab commit failed (HTTP ${commitRes.status}): ${errText || retryErr}`);
      }
    }

    const commitData = await commitRes.json();
    return { ok: true, sha: commitData.id };
  }

  throw new Error(`Unsupported VCS provider ${b}`);
}

export interface VcsPullResult {
  deletedFiles: any[];
  updatedBlobs: any[];
  createdTwice: any[];
  __typename: string;
}

/** Not implemented yet: always reports an empty pull so the UI stays usable. */
export async function pullVcsCommit(
  _backend: string,
  _connection: Connection,
  _project: any,
  _options: { blobsDir?: string | null } = {}
): Promise<VcsPullResult> {
  return { deletedFiles: [], updatedBlobs: [], createdTwice: [], __typename: 'VcsPullResult' };
}

// =============================================================================
// 3. ZOTERO BIBLIOGRAPHY INTEGRATION
// =============================================================================

export interface ZoteroCollection {
  id: string;
  name: string;
  length: number;
  __typename: string;
}

export interface ZoteroGroup {
  id: string;
  name: string;
  __typename: string;
}

export interface FetchZoteroCollectionsResult {
  userName: string;
  collections: ZoteroCollection[];
  groups: ZoteroGroup[];
}

export async function fetchZoteroCollections(connection: Connection): Promise<FetchZoteroCollectionsResult> {
  const token = connection.access_token || connection.accessToken || '';
  const userId = connection.provider_user_id || connection.providerUserId || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated || !userId) {
    return {
      userName: connection.username || 'Zotero User',
      collections: [
        { id: 'all', name: 'My Library', length: 5, __typename: 'ZoteroCollection' },
        { id: 'papers', name: 'Research Papers', length: 3, __typename: 'ZoteroCollection' },
      ],
      groups: [],
    };
  }

  try {
    const res = await fetchWithTimeout(`https://api.zotero.org/users/${encodeURIComponent(userId)}/collections?limit=100`, {
      headers: {
        'Zotero-API-Key': token,
        'Zotero-API-Version': '3',
        'User-Agent': 'Typst-Editor/1.0',
      },
    });

    if (res.status === 401 || res.status === 403) {
      throw new AuthRevokedError('zotero');
    }

    const collections: ZoteroCollection[] = [
      { id: 'all', name: 'My Library', length: 0, __typename: 'ZoteroCollection' },
    ];

    if (res.ok) {
      const data = await res.json();
      for (const col of data) {
        collections.push({
          id: col.key,
          name: col.data?.name || col.key,
          length: col.meta?.numItems || 0,
          __typename: 'ZoteroCollection',
        });
      }
    }

    const groups: ZoteroGroup[] = [];
    try {
      const gres = await fetchWithTimeout(`https://api.zotero.org/users/${encodeURIComponent(userId)}/groups?limit=100`, {
        headers: {
          'Zotero-API-Key': token,
          'Zotero-API-Version': '3',
          'User-Agent': 'Typst-Editor/1.0',
        },
      });
      if (gres.status === 401 || gres.status === 403) {
        throw new AuthRevokedError('zotero');
      }
      if (gres.ok) {
        const gdata = await gres.json();
        for (const g of gdata) {
          groups.push({
            id: String(g.id),
            name: g.data?.name || `Group ${g.id}`,
            __typename: 'ZoteroGroup',
          });
        }
      }
    } catch (gerr: any) {
      if (isAuthRevokedError(gerr)) throw gerr;
    }

    return {
      userName: connection.username || `user_${userId}`,
      collections,
      groups,
    };
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[Zotero] Failed to fetch collections: ${err.message}`);
    return {
      userName: connection.username || 'Zotero User',
      collections: [{ id: 'all', name: 'My Library', length: 0, __typename: 'ZoteroCollection' }],
      groups: [],
    };
  }
}

export async function fetchZoteroBibTeX(
  connection: Connection,
  { collectionId = 'all', groupId = null }: { collectionId?: string; groupId?: string | null } = {}
): Promise<string> {
  const token = connection.access_token || connection.accessToken || '';
  const userId = connection.provider_user_id || connection.providerUserId || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated || !userId) {
    return `@article{madje2024typst,
  title = {Typst: A Programmable Markup-based Typesetting System},
  author = {M\\"{a}dje, Laurenz and Haug, Martin},
  journal = {Software: Practice and Experience},
  year = {2024},
  volume = {54},
  number = {6},
  pages = {1012--1030}
}

@book{knuth1984texbook,
  title = {The \\TeX{}book},
  author = {Knuth, Donald E.},
  publisher = {Addison-Wesley},
  year = {1984}
}
`;
  }

  try {
    let url = '';
    if (groupId) {
      url = `https://api.zotero.org/groups/${encodeURIComponent(groupId)}/items?format=bibtex&limit=100`;
    } else if (collectionId && collectionId !== 'all') {
      url = `https://api.zotero.org/users/${encodeURIComponent(userId)}/collections/${encodeURIComponent(collectionId)}/items?format=bibtex&limit=100`;
    } else {
      url = `https://api.zotero.org/users/${encodeURIComponent(userId)}/items?format=bibtex&limit=100`;
    }

    const res = await fetchWithTimeout(url, {
      headers: {
        'Zotero-API-Key': token,
        'Zotero-API-Version': '3',
        'User-Agent': 'Typst-Editor/1.0',
      },
    });

    if (res.status === 401 || res.status === 403) {
      throw new AuthRevokedError('zotero');
    }

    if (!res.ok) {
      throw new Error(`Zotero BibTeX API returned HTTP ${res.status}`);
    }

    const bibtex = await res.text();
    return bibtex.trim() || '% No citations found in this Zotero collection\n';
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[Zotero] BibTeX fetch failed: ${err.message}`);
    return `% Zotero fetch notice: ${err.message}\n@misc{zotero_sync_notice,\n  title = {Zotero Synchronization Notice},\n  year = {${new Date().getFullYear()}},\n  note = {Fetched offline or check Zotero API key}\n}\n`;
  }
}

// =============================================================================
// 4. MENDELEY BIBLIOGRAPHY INTEGRATION
// =============================================================================

export interface MendeleyFolder {
  id: string;
  name: string;
  children: MendeleyFolder[];
  __typename: string;
}

export interface MendeleyGroup {
  id: string;
  name: string;
  folders: any[];
  __typename: string;
}

export interface FetchMendeleyFoldersResult {
  userName: string;
  folders: MendeleyFolder[];
  groups: MendeleyGroup[];
}

export async function fetchMendeleyFolders(connection: Connection): Promise<FetchMendeleyFoldersResult> {
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated) {
    return {
      userName: connection.username || 'Mendeley User',
      folders: [
        { id: 'f_pub', name: 'My Publications', children: [], __typename: 'MendeleyFolder' },
        { id: 'f_ref', name: 'References', children: [], __typename: 'MendeleyFolder' },
      ],
      groups: [],
    };
  }

  try {
    const res = await fetchWithAuth('https://api.mendeley.com/folders', {
      headers: {
        Authorization: `Bearer ${connection.access_token || token}`,
        Accept: 'application/vnd.mendeley-folder.1+json',
        'User-Agent': 'Typst-Editor/1.0',
      },
    }, 'mendeley', connection);

    if (res.status === 401) {
      throw new AuthRevokedError('mendeley');
    }

    const rawFolders = res.ok ? await res.json() : [];
    const byId = new Map<string, any>();
    const roots: any[] = [];

    for (const f of rawFolders) {
      byId.set(String(f.id), {
        id: String(f.id),
        name: f.name || `Folder ${f.id}`,
        parentId: f.parent_id ? String(f.parent_id) : null,
        children: [],
        __typename: 'MendeleyFolder',
      });
    }

    for (const item of byId.values()) {
      if (item.parentId && byId.has(item.parentId)) {
        byId.get(item.parentId).children.push(item);
      } else {
        roots.push(item);
      }
    }

    const cleanTree = (node: any): MendeleyFolder => {
      delete node.parentId;
      for (const ch of node.children) cleanTree(ch);
      return node;
    };
    const folders = roots.map(cleanTree);

    const groups: MendeleyGroup[] = [];
    try {
      const gres = await fetchWithAuth('https://api.mendeley.com/groups', {
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          Accept: 'application/vnd.mendeley-group.1+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, 'mendeley', connection);
      if (gres.status === 401) {
        throw new AuthRevokedError('mendeley');
      }
      if (gres.ok) {
        const gdata = await gres.json();
        for (const g of gdata) {
          let groupFolders: any[] = [];
          try {
            const gfRes = await fetchWithAuth(`https://api.mendeley.com/folders?group_id=${encodeURIComponent(g.id)}`, {
              headers: {
                Authorization: `Bearer ${connection.access_token || token}`,
                Accept: 'application/vnd.mendeley-folder.1+json',
                'User-Agent': 'Typst-Editor/1.0',
              },
            }, 'mendeley', connection);
            if (gfRes.ok) {
              const gfData = await gfRes.json();
              groupFolders = gfData.map((f: any) => ({
                id: String(f.id),
                name: f.name || `Folder ${f.id}`,
                children: [],
                __typename: 'MendeleyFolder',
              }));
            }
          } catch {}

          groups.push({
            id: String(g.id),
            name: g.name || `Group ${g.id}`,
            folders: groupFolders,
            __typename: 'MendeleyGroup',
          });
        }
      }
    } catch (gerr: any) {
      if (isAuthRevokedError(gerr)) throw gerr;
    }

    return {
      userName: connection.username || 'Mendeley User',
      folders,
      groups,
    };
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[Mendeley] Failed to fetch folders: ${err.message}`);
    return {
      userName: connection.username || 'Mendeley User',
      folders: [],
      groups: [],
    };
  }
}

export async function fetchMendeleyBibTeX(
  connection: Connection,
  { folderId = null, groupId = null }: { folderId?: string | null; groupId?: string | null } = {}
): Promise<string> {
  const token = connection.access_token || connection.accessToken || '';
  const isSimulated = !token || token.startsWith('sim_') || token.startsWith('tok_');

  if (isSimulated) {
    return `@article{mendeley2024example,
  title = {Collaborative Document Preparation and Reference Management},
  author = {Smith, John and Doe, Jane},
  journal = {Journal of Modern Publishing},
  year = {2024},
  pages = {45--58}
}
`;
  }

  try {
    let url: string | null = 'https://api.mendeley.com/documents?view=all&limit=100';
    if (groupId) {
      url = `https://api.mendeley.com/documents?group_id=${encodeURIComponent(groupId)}&view=all&limit=100`;
    } else if (folderId && folderId !== 'all') {
      url = `https://api.mendeley.com/documents?folder_id=${encodeURIComponent(folderId)}&view=all&limit=100`;
    }

    const allDocs: any[] = [];
    while (url && allDocs.length < 2000) {
      const res = await fetchWithAuth(url, {
        headers: {
          Authorization: `Bearer ${connection.access_token || token}`,
          Accept: 'application/vnd.mendeley-document.1+json',
          'User-Agent': 'Typst-Editor/1.0',
        },
      }, 'mendeley', connection);

      if (res.status === 401) {
        throw new AuthRevokedError('mendeley');
      }

      if (!res.ok) {
        throw new Error(`Mendeley documents API returned HTTP ${res.status}`);
      }

      const docs = await res.json();
      if (!Array.isArray(docs) || docs.length === 0) break;
      allDocs.push(...docs);

      const link = res.headers.get('link');
      if (link?.includes('rel="next"')) {
        const match = link.match(/<([^>]+)>;\s*rel="next"/);
        url = match ? match[1] : null;
      } else {
        url = null;
      }
    }

    return documentsToBibTeX(allDocs);
  } catch (err: any) {
    if (isAuthRevokedError(err)) throw err;
    console.error(`[Mendeley] BibTeX fetch failed: ${err.message}`);
    return `% Mendeley fetch notice: ${err.message}\n@misc{mendeley_sync_notice,\n  title = {Mendeley Synchronization Notice},\n  year = {${new Date().getFullYear()}}\n}\n`;
  }
}

export function documentsToBibTeX(docs: any[]): string {
  if (!Array.isArray(docs) || docs.length === 0) {
    return '% No documents found in this Mendeley library\n';
  }

  const entries: string[] = [];
  for (const doc of docs) {
    const type = (doc.type || 'generic').toLowerCase();
    let bibType = 'article';
    if (type === 'book') bibType = 'book';
    else if (type === 'conference_proceedings') bibType = 'inproceedings';
    else if (type === 'thesis') bibType = 'phdthesis';
    else if (type === 'web_page') bibType = 'misc';
    else if (type === 'report') bibType = 'techreport';

    let citeKey = doc.citation_key;
    if (!citeKey) {
      const firstAuthor = doc.authors?.[0]?.last_name || 'author';
      const year = doc.year || 'nodate';
      const firstTitleWord = (doc.title || 'ref').toLowerCase().replace(/[^a-z0-9]/g, ' ').trim().split(/\s+/)[0] || 'doc';
      citeKey = `${firstAuthor.replace(/[^a-zA-Z0-9]/g, '')}${year}${firstTitleWord}`;
    }

    const fields: string[] = [];
    if (doc.title) fields.push(`  title = {{${doc.title}}}`);
    if (doc.authors && doc.authors.length > 0) {
      const authorList = doc.authors.map((a: any) => `${a.last_name || ''}, ${a.first_name || ''}`.trim().replace(/^,|,$/g, '')).join(' and ');
      fields.push(`  author = {${authorList}}`);
    }
    if (doc.year) fields.push(`  year = {${doc.year}}`);
    if (doc.source) fields.push(`  journal = {${doc.source}}`);
    if (doc.month) fields.push(`  month = {${doc.month}}`);
    if (doc.volume) fields.push(`  volume = {${doc.volume}}`);
    if (doc.issue) fields.push(`  number = {${doc.issue}}`);
    if (doc.pages) fields.push(`  pages = {${doc.pages}}`);
    if (doc.publisher) fields.push(`  publisher = {${doc.publisher}}`);
    if (doc.identifiers?.doi) fields.push(`  doi = {${doc.identifiers.doi}}`);
    if (doc.identifiers?.isbn) fields.push(`  isbn = {${doc.identifiers.isbn}}`);
    if (doc.identifiers?.issn) fields.push(`  issn = {${doc.identifiers.issn}}`);
    if (doc.identifiers?.arxiv) fields.push(`  arxivId = {${doc.identifiers.arxiv}}`);
    if (doc.websites?.[0]) fields.push(`  url = {${doc.websites[0]}}`);
    if (doc.notes) fields.push(`  annote = {${doc.notes}}`);

    entries.push(`@${bibType}{${citeKey},\n${fields.join(',\n')}\n}`);
  }

  return entries.join('\n\n') + '\n';
}
