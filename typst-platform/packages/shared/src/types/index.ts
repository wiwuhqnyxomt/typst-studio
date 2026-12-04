/**
 * Typst Unified Platform Data Contracts
 * Shared across Backend, Frontend Editor, and Administration Portal.
 */

export type Role = 'admin' | 'canManage' | 'canWrite' | 'canReview' | 'canView';

export interface UserEmail {
  id: string;
  address: string;
  primary: boolean;
  verified: boolean;
  created: number;
}

export interface User {
  id: string;
  name: string;
  emails: UserEmail[];
  primaryEmail: string;
  is_admin: boolean;
  disabled: boolean;
  mfa: boolean;
  avatar_url?: string;
  created: number;
  tier_id?: string;
  quotas?: {
    tierId: string;
    tierName: string;
    isCustom: boolean;
    storageLimitBytes: number;
    projectLimit: number;
    collaboratorLimit: number;
    compileTimeoutSeconds: number;
  };
}

export interface Session {
  id: string;
  user_id: string;
  ip: string;
  user_agent: string;
  created: number;
  last_used: number;
  expires_at: number;
  current?: boolean;
}

export interface ProjectFile {
  id: string;
  name: string;
  path: string;
  size: number;
  modified: number;
  isMultiplayable: boolean;
  version: number | string;
  magicKind?: 'ZOTERO' | 'MENDELEY' | 'REMOTE' | string | null;
  content?: string;
  _seed?: string;
}

export interface Folder {
  id: string;
  name: string;
  parent?: { id: string; name?: string } | null;
  created?: number;
  modified?: number;
}

export interface Project {
  id: string;
  name: string;
  owner_id?: string;
  owner?: {
    id: string;
    name: string;
    avatar_url?: string;
  };
  files_count?: number;
  total_size?: number;
  created: number;
  modified: number;
  pinnedVersion?: string;
  thumbnail?: {
    id: string;
    url: string;
  } | null;
  folder?: { id: string; name?: string } | string | null;
  packages?: string[];
  access?: {
    canView?: boolean;
    canReview?: boolean;
    canWrite?: boolean;
    canManage?: boolean;
  };
  files?: ProjectFile[];
}

export interface EditingTicket {
  ticket: string;
  projectId: string;
  fileId: string;
  userId: string;
  clientId: string;
  expiresAt: number;
}

export interface PrivatePackage {
  id: string;
  name: string;
  version: string;
  owner_id: string;
  owner_name?: string;
  entrypoint: string;
  created: number;
  size: number;
  _projectId?: string;
  _ownerId?: string | null;
  updatedAt?: number;
  template?: {
    path: string;
    entrypoint: string;
    thumbnail?: string;
  } | null;
  description?: string;
  title?: string;
  authors?: string[];
  license?: string;
}

export interface SystemOverview {
  totals: {
    users: number;
    admins: number;
    sessions: number;
    sessions_stale: number;
    projects: number;
    packages: number;
    invitations_pending: number;
    disabled: number;
    unverified_emails: number;
    tokens: number;
  };
  recent_audit: Array<{
    id: string;
    created: number;
    user_id?: string;
    action: string;
    ip?: string;
    detail?: any;
  }>;
}

