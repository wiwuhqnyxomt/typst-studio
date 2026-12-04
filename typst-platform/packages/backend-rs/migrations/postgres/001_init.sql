-- PostgreSQL multi-node production schema
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  avatar        TEXT,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  mfa_secret    TEXT,
  mfa_enabled   INTEGER NOT NULL DEFAULT 0,
  mfa_backup    TEXT,
  status        TEXT NOT NULL DEFAULT 'active',
  created       BIGINT NOT NULL,
  modified      BIGINT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  disabled      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS emails (
  id       TEXT PRIMARY KEY,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address  TEXT NOT NULL UNIQUE,
  verified INTEGER NOT NULL DEFAULT 0,
  primary_ INTEGER NOT NULL DEFAULT 0,
  created  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS emails_user ON emails(user_id);
CREATE INDEX IF NOT EXISTS emails_addr_lower ON emails(LOWER(address));
CREATE INDEX IF NOT EXISTS emails_primary_user ON emails(user_id, primary_ DESC) INCLUDE (address);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created    BIGINT NOT NULL,
  last_seen  BIGINT NOT NULL,
  expires    BIGINT NOT NULL,
  user_agent TEXT,
  ip         TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_token ON sessions(token_hash) INCLUDE (user_id, expires);

CREATE TABLE IF NOT EXISTS teams (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  avatar      TEXT,
  created     BIGINT NOT NULL,
  modified    BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_admin    INTEGER NOT NULL DEFAULT 0,
  created     BIGINT NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS tm_user ON team_members(user_id);

CREATE TABLE IF NOT EXISTS team_projects (
  team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL,
  created     BIGINT NOT NULL,
  PRIMARY KEY (team_id, project_id)
);
CREATE INDEX IF NOT EXISTS tp_proj ON team_projects(project_id);

CREATE TABLE IF NOT EXISTS tiers (
  id                     TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  total_storage_mb       INTEGER NOT NULL DEFAULT 1024,
  max_file_size_mb       INTEGER NOT NULL DEFAULT 25,
  max_active_projects    INTEGER NOT NULL DEFAULT 20,
  version_retention_days INTEGER NOT NULL DEFAULT -1,
  max_concurrent_editors INTEGER NOT NULL DEFAULT 5,
  rate_limit_rpm         INTEGER NOT NULL DEFAULT 120,
  created                BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT,
  folder_id  TEXT,
  name       TEXT NOT NULL,
  created    BIGINT NOT NULL,
  modified   BIGINT NOT NULL,
  data       TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  owner_json TEXT NOT NULL DEFAULT '',
  summary    TEXT NOT NULL DEFAULT '',
  size       BIGINT NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
CREATE INDEX IF NOT EXISTS projects_owner_active ON projects(owner_id, position ASC, modified DESC) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS projects_active_id ON projects(id) WHERE deleted = 0;

CREATE TABLE IF NOT EXISTS project_keys (
  key        TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_keys_project ON project_keys(project_id);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  key        TEXT NOT NULL,
  PRIMARY KEY (project_id, key)
);
CREATE INDEX IF NOT EXISTS project_members_key ON project_members(key);

CREATE TABLE IF NOT EXISTS versions (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL,
  label        TEXT,
  author_id    TEXT,
  auto         INTEGER NOT NULL DEFAULT 0,
  created      BIGINT NOT NULL,
  snapshots    TEXT NOT NULL,
  files        TEXT NOT NULL,
  comments     TEXT,
  contributors TEXT
);
CREATE INDEX IF NOT EXISTS versions_project ON versions(project_id, created);

CREATE TABLE IF NOT EXISTS packages (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  version    TEXT NOT NULL,
  entrypoint TEXT,
  manifest   TEXT,
  created    BIGINT NOT NULL,
  UNIQUE(owner_id, name, version)
);
CREATE INDEX IF NOT EXISTS packages_owner ON packages(owner_id, name);

CREATE TABLE IF NOT EXISTS project_packages (
  project_id   TEXT NOT NULL,
  package_name TEXT NOT NULL,
  shared       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, package_name)
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_prefs (
  user_id TEXT PRIMARY KEY,
  data    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_prefs (
  team_id TEXT PRIMARY KEY,
  data    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS editor_kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_invitations (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  email      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  data       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_invitations_project ON project_invitations(project_id, status);

CREATE TABLE IF NOT EXISTS team_invitations (
  id      TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  email   TEXT NOT NULL,
  status  TEXT NOT NULL DEFAULT 'pending',
  data    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_invitations_team ON team_invitations(team_id, status);

CREATE TABLE IF NOT EXISTS identity_versions (
  entity  TEXT PRIMARY KEY,
  version BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_clients (
  project_id TEXT NOT NULL,
  client     BIGINT NOT NULL,
  author     TEXT NOT NULL,
  last_seen  BIGINT NOT NULL,
  PRIMARY KEY (project_id, client)
);
