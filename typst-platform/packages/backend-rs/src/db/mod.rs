use crate::config::{Config, DbKind};
use crate::index::{EntityQuotas, ProjectStub, ShardedIndex, UserInfo};
use crate::metrics::Metrics;
use anyhow::Result;
use compact_str::CompactString;
use futures_util::StreamExt;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{PgPool, Row, SqlitePool};
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone)]
pub enum DbPool {
    Sqlite(SqlitePool),
    Postgres(PgPool),
}

#[derive(Clone)]
pub struct Database {
    pub pool: DbPool,
    pub metrics: Arc<Metrics>,
}

const SQLITE_SCHEMA: &str = include_str!("../../migrations/sqlite/001_init.sql");
const POSTGRES_SCHEMA: &str = include_str!("../../migrations/postgres/001_init.sql");

#[inline]
fn compact_summary(s: String) -> Option<Box<str>> {
    if s.is_empty()
        || s == r#"{"access":null,"thumbnail":null,"packages":null,"folder":null}"#
        || s == "{}"
    {
        None
    } else {
        Some(s.into_boxed_str())
    }
}

impl Database {
    pub async fn connect(cfg: &Config, metrics: Arc<Metrics>) -> Result<Self> {
        match &cfg.db {
            DbKind::Sqlite(path) => {
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let opts = SqliteConnectOptions::from_str(&format!(
                    "sqlite://{}?mode=rwc",
                    path.display()
                ))?
                .journal_mode(SqliteJournalMode::Wal)
                .synchronous(SqliteSynchronous::Normal)
                .busy_timeout(Duration::from_secs(5))
                .foreign_keys(true);

                let pool = SqlitePoolOptions::new()
                    .max_connections((cfg.worker_threads as u32 * 2).clamp(8, 24))
                    .connect_with(opts)
                    .await?;

                sqlx::query("PRAGMA mmap_size = 268435456; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;")
                    .execute(&pool)
                    .await?;

                for stmt in SQLITE_SCHEMA.split(';') {
                    let s = stmt.trim();
                    if !s.is_empty() {
                        sqlx::query(s).execute(&pool).await?;
                    }
                }
                let uv: i64 = sqlx::query_scalar("PRAGMA user_version")
                    .fetch_one(&pool)
                    .await
                    .unwrap_or(0);
                if uv < 15 {
                    sqlx::query("PRAGMA user_version = 15").execute(&pool).await?;
                }

                Ok(Self {
                    pool: DbPool::Sqlite(pool),
                    metrics,
                })
            }
            DbKind::Postgres(url) => {
                let opts = PgConnectOptions::from_str(url)?
                    .statement_cache_capacity(256);
                let pool = PgPoolOptions::new()
                    .max_connections(cfg.pg_max_connections)
                    .min_connections(4)
                    .idle_timeout(Duration::from_secs(300))
                    .acquire_timeout(Duration::from_secs(5))
                    .test_before_acquire(false)
                    .after_connect(|conn, _| {
                        Box::pin(async move {
                            sqlx::query("SET application_name = 'typst-backend-rs'; SET statement_timeout = '10s'; SET lock_timeout = '3s';")
                                .execute(&mut *conn)
                                .await?;
                            Ok(())
                        })
                    })
                    .connect_with(opts)
                    .await?;

                for stmt in POSTGRES_SCHEMA.split(';') {
                    let s = stmt.trim();
                    if !s.is_empty() {
                        sqlx::query(s).execute(&pool).await?;
                    }
                }

                Ok(Self {
                    pool: DbPool::Postgres(pool),
                    metrics,
                })
            }
        }
    }

    #[inline]
    fn tick(&self) {
        self.metrics.db_queries_total.inc();
    }

    pub fn backend_name(&self) -> &'static str {
        match self.pool {
            DbPool::Sqlite(_) => "sqlite",
            DbPool::Postgres(_) => "postgres",
        }
    }

    pub async fn ping(&self) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("SELECT 1").execute(p).await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("SELECT 1").execute(p).await?;
            }
        }
        Ok(())
    }

    pub async fn count_projects(&self) -> Result<u64> {
        self.tick();
        let count: i64 = match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE deleted = 0")
                    .fetch_one(p)
                    .await?
            }
            DbPool::Postgres(p) => {
                let est: i64 = sqlx::query_scalar(
                    "SELECT COALESCE((SELECT reltuples::bigint FROM pg_class WHERE relname = 'projects'), 0)",
                )
                .fetch_one(p)
                .await
                .unwrap_or(0);
                if est >= 10_000 {
                    est
                } else {
                    sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE deleted = 0")
                        .fetch_one(p)
                        .await?
                }
            }
        };
        Ok(count.max(0) as u64)
    }

    pub async fn count_users(&self) -> Result<u64> {
        self.tick();
        let count: i64 = match &self.pool {
            DbPool::Sqlite(p) => sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(p).await?,
            DbPool::Postgres(p) => sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(p).await?,
        };
        Ok(count.max(0) as u64)
    }

    pub async fn stream_project_stubs_into(&self, index: &ShardedIndex) -> Result<usize> {
        self.tick();
        // Sequential scan without a 500k-row SQLite temp B-tree sort; per-owner lists are small and sorted in RAM if needed.
        let sql = "SELECT id, COALESCE(owner_id, '') AS owner_id, folder_id, name, created, modified, position, size, deleted, summary FROM projects WHERE deleted = 0";
        let mut total = 0usize;
        let mut batch = Vec::with_capacity(4096);
        match &self.pool {
            DbPool::Sqlite(p) => {
                let mut rows = sqlx::query(sql).fetch(p);
                while let Some(res) = rows.next().await {
                    let r = res?;
                    batch.push(ProjectStub {
                        id: CompactString::from(r.get::<String, _>("id")),
                        owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                        folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                        name: CompactString::from(r.get::<String, _>("name")),
                        created: r.get("created"),
                        modified: r.get("modified"),
                        position: r.get("position"),
                        size: r.get("size"),
                        deleted: r.get::<i64, _>("deleted") != 0,
                        summary: compact_summary(r.get::<String, _>("summary")),
                    });
                    if batch.len() >= 4096 {
                        total += batch.len();
                        let chunk = std::mem::replace(&mut batch, Vec::with_capacity(4096));
                        index.hydrate_parallel(chunk);
                        tokio::task::yield_now().await;
                    }
                }
            }
            DbPool::Postgres(p) => {
                let mut rows = sqlx::query(sql).fetch(p);
                while let Some(res) = rows.next().await {
                    let r = res?;
                    batch.push(ProjectStub {
                        id: CompactString::from(r.get::<String, _>("id")),
                        owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                        folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                        name: CompactString::from(r.get::<String, _>("name")),
                        created: r.get("created"),
                        modified: r.get("modified"),
                        position: r.get("position"),
                        size: r.get("size"),
                        deleted: r.get::<i32, _>("deleted") != 0,
                        summary: compact_summary(r.get::<String, _>("summary")),
                    });
                    if batch.len() >= 4096 {
                        total += batch.len();
                        let chunk = std::mem::replace(&mut batch, Vec::with_capacity(4096));
                        index.hydrate_parallel(chunk);
                        tokio::task::yield_now().await;
                    }
                }
            }
        }
        if !batch.is_empty() {
            total += batch.len();
            index.hydrate_parallel(batch);
        }
        index
            .hydrated
            .store(true, std::sync::atomic::Ordering::Release);
        Ok(total)
    }

    pub async fn get_project_stub(&self, id: &str) -> Result<Option<ProjectStub>> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                let row = sqlx::query("SELECT id, COALESCE(owner_id, '') AS owner_id, folder_id, name, created, modified, position, size, deleted, summary FROM projects WHERE id = ? AND deleted = 0")
                    .bind(id)
                    .fetch_optional(p)
                    .await?;
                Ok(row.map(|r| ProjectStub {
                    id: CompactString::from(r.get::<String, _>("id")),
                    owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                    folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                    name: CompactString::from(r.get::<String, _>("name")),
                    created: r.get("created"),
                    modified: r.get("modified"),
                    position: r.get("position"),
                    size: r.get("size"),
                    deleted: r.get::<i64, _>("deleted") != 0,
                    summary: compact_summary(r.get::<String, _>("summary")),
                }))
            }
            DbPool::Postgres(p) => {
                let row = sqlx::query("SELECT id, COALESCE(owner_id, '') AS owner_id, folder_id, name, created, modified, position, size, deleted, summary FROM projects WHERE id = $1 AND deleted = 0")
                    .bind(id)
                    .fetch_optional(p)
                    .await?;
                Ok(row.map(|r| ProjectStub {
                    id: CompactString::from(r.get::<String, _>("id")),
                    owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                    folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                    name: CompactString::from(r.get::<String, _>("name")),
                    created: r.get("created"),
                    modified: r.get("modified"),
                    position: r.get("position"),
                    size: r.get("size"),
                    deleted: r.get::<i32, _>("deleted") != 0,
                    summary: compact_summary(r.get::<String, _>("summary")),
                }))
            }
        }
    }

    pub async fn get_projects_by_owner(&self, owner_id: &str) -> Result<Vec<ProjectStub>> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                let rows = sqlx::query("SELECT id, COALESCE(owner_id, '') AS owner_id, folder_id, name, created, modified, position, size, deleted, summary FROM projects WHERE owner_id = ? AND deleted = 0 ORDER BY position ASC, modified DESC")
                    .bind(owner_id)
                    .fetch_all(p)
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ProjectStub {
                        id: CompactString::from(r.get::<String, _>("id")),
                        owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                        folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                        name: CompactString::from(r.get::<String, _>("name")),
                        created: r.get("created"),
                        modified: r.get("modified"),
                        position: r.get("position"),
                        size: r.get("size"),
                        deleted: r.get::<i64, _>("deleted") != 0,
                        summary: compact_summary(r.get::<String, _>("summary")),
                    })
                    .collect())
            }
            DbPool::Postgres(p) => {
                let rows = sqlx::query("SELECT id, COALESCE(owner_id, '') AS owner_id, folder_id, name, created, modified, position, size, deleted, summary FROM projects WHERE owner_id = $1 AND deleted = 0 ORDER BY position ASC, modified DESC")
                    .bind(owner_id)
                    .fetch_all(p)
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ProjectStub {
                        id: CompactString::from(r.get::<String, _>("id")),
                        owner_id: CompactString::from(r.get::<String, _>("owner_id")),
                        folder_id: r.get::<Option<String>, _>("folder_id").map(CompactString::from),
                        name: CompactString::from(r.get::<String, _>("name")),
                        created: r.get("created"),
                        modified: r.get("modified"),
                        position: r.get("position"),
                        size: r.get("size"),
                        deleted: r.get::<i32, _>("deleted") != 0,
                        summary: compact_summary(r.get::<String, _>("summary")),
                    })
                    .collect())
            }
        }
    }

    pub async fn get_project_data(&self, id: &str) -> Result<Option<String>> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                Ok(sqlx::query_scalar("SELECT data FROM projects WHERE id = ? AND deleted = 0")
                    .bind(id)
                    .fetch_optional(p)
                    .await?)
            }
            DbPool::Postgres(p) => {
                Ok(sqlx::query_scalar("SELECT data FROM projects WHERE id = $1 AND deleted = 0")
                    .bind(id)
                    .fetch_optional(p)
                    .await?)
            }
        }
    }

    pub async fn save_project_data(&self, id: &str, name: &str, modified: i64, data: &str) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("UPDATE projects SET name = ?, modified = ?, data = ? WHERE id = ?")
                    .bind(name)
                    .bind(modified)
                    .bind(data)
                    .bind(id)
                    .execute(p)
                    .await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("UPDATE projects SET name = $1, modified = $2, data = $3 WHERE id = $4")
                    .bind(name)
                    .bind(modified)
                    .bind(data)
                    .bind(id)
                    .execute(p)
                    .await?;
            }
        }
        Ok(())
    }

    pub async fn insert_project(&self, stub: &ProjectStub, owner_json: &str, data: &str) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("INSERT INTO projects (id, owner_id, folder_id, name, created, modified, data, position, owner_json, summary, size, deleted) VALUES (?,?,?,?,?,?,?,?,?,?,?,0)")
                    .bind(stub.id.as_str())
                    .bind(stub.owner_id.as_str())
                    .bind(stub.folder_id.as_deref())
                    .bind(stub.name.as_str())
                    .bind(stub.created)
                    .bind(stub.modified)
                    .bind(data)
                    .bind(stub.position)
                    .bind(owner_json)
                    .bind(stub.summary.as_deref().unwrap_or(""))
                    .bind(stub.size)
                    .execute(p)
                    .await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("INSERT INTO projects (id, owner_id, folder_id, name, created, modified, data, position, owner_json, summary, size, deleted) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0)")
                    .bind(stub.id.as_str())
                    .bind(stub.owner_id.as_str())
                    .bind(stub.folder_id.as_deref())
                    .bind(stub.name.as_str())
                    .bind(stub.created)
                    .bind(stub.modified)
                    .bind(data)
                    .bind(stub.position as i32)
                    .bind(owner_json)
                    .bind(stub.summary.as_deref().unwrap_or(""))
                    .bind(stub.size)
                    .execute(p)
                    .await?;
            }
        }
        Ok(())
    }

    pub async fn soft_delete_project(&self, id: &str, now_ms: i64) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("UPDATE projects SET deleted = 1, modified = ? WHERE id = ?")
                    .bind(now_ms)
                    .bind(id)
                    .execute(p)
                    .await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("UPDATE projects SET deleted = 1, modified = $1 WHERE id = $2")
                    .bind(now_ms)
                    .bind(id)
                    .execute(p)
                    .await?;
            }
        }
        Ok(())
    }

    pub async fn resolve_session(&self, token_hash: &str) -> Result<Option<(UserInfo, i64)>> {
        self.tick();
        let now_ms = chrono::Utc::now().timestamp_millis();
        match &self.pool {
            DbPool::Sqlite(p) => {
                let row = sqlx::query(
                    "SELECT s.expires, u.id, u.name, u.avatar, u.is_admin, u.disabled,
                     COALESCE((SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1), '') AS email
                     FROM sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.token_hash = ? AND s.expires > ? AND u.disabled = 0",
                )
                .bind(token_hash)
                .bind(now_ms)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| {
                    (
                        UserInfo {
                            id: CompactString::from(r.get::<String, _>("id")),
                            name: CompactString::from(r.get::<String, _>("name")),
                            email: CompactString::from(r.get::<String, _>("email")),
                            avatar: r.get::<Option<String>, _>("avatar").map(CompactString::from),
                            is_admin: r.get::<i64, _>("is_admin") != 0,
                            disabled: r.get::<i64, _>("disabled") != 0,
                        },
                        r.get::<i64, _>("expires"),
                    )
                }))
            }
            DbPool::Postgres(p) => {
                let row = sqlx::query(
                    "SELECT s.expires, u.id, u.name, u.avatar, u.is_admin, u.disabled,
                     COALESCE((SELECT address FROM emails e WHERE e.user_id = u.id ORDER BY primary_ DESC LIMIT 1), '') AS email
                     FROM sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.token_hash = $1 AND s.expires > $2 AND u.disabled = 0",
                )
                .bind(token_hash)
                .bind(now_ms)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| {
                    (
                        UserInfo {
                            id: CompactString::from(r.get::<String, _>("id")),
                            name: CompactString::from(r.get::<String, _>("name")),
                            email: CompactString::from(r.get::<String, _>("email")),
                            avatar: r.get::<Option<String>, _>("avatar").map(CompactString::from),
                            is_admin: r.get::<i32, _>("is_admin") != 0,
                            disabled: r.get::<i32, _>("disabled") != 0,
                        },
                        r.get::<i64, _>("expires"),
                    )
                }))
            }
        }
    }

    pub async fn create_user_and_session(
        &self,
        user_id: &str,
        name: &str,
        email: &str,
        password_hash: &str,
        password_salt: &str,
        is_admin: bool,
        session_id: &str,
        token_hash: &str,
        now_ms: i64,
        expires_ms: i64,
    ) -> Result<()> {
        self.tick();
        let email_id = format!("em_{}", &user_id[..user_id.len().min(16)]);
        match &self.pool {
            DbPool::Sqlite(p) => {
                let mut tx = p.begin().await?;
                sqlx::query("INSERT INTO users (id, name, password_hash, password_salt, is_admin, created, modified) VALUES (?,?,?,?,?,?,?)")
                    .bind(user_id).bind(name).bind(password_hash).bind(password_salt)
                    .bind(if is_admin { 1 } else { 0 }).bind(now_ms).bind(now_ms)
                    .execute(&mut *tx).await?;
                sqlx::query("INSERT INTO emails (id, user_id, address, verified, primary_, created) VALUES (?,?,?,1,1,?)")
                    .bind(&email_id).bind(user_id).bind(email).bind(now_ms)
                    .execute(&mut *tx).await?;
                sqlx::query("INSERT INTO sessions (id, user_id, token_hash, created, last_seen, expires) VALUES (?,?,?,?,?,?)")
                    .bind(session_id).bind(user_id).bind(token_hash).bind(now_ms).bind(now_ms).bind(expires_ms)
                    .execute(&mut *tx).await?;
                tx.commit().await?;
            }
            DbPool::Postgres(p) => {
                let mut tx = p.begin().await?;
                sqlx::query("INSERT INTO users (id, name, password_hash, password_salt, is_admin, created, modified) VALUES ($1,$2,$3,$4,$5,$6,$7)")
                    .bind(user_id).bind(name).bind(password_hash).bind(password_salt)
                    .bind(if is_admin { 1 } else { 0 }).bind(now_ms).bind(now_ms)
                    .execute(&mut *tx).await?;
                sqlx::query("INSERT INTO emails (id, user_id, address, verified, primary_, created) VALUES ($1,$2,$3,1,1,$4)")
                    .bind(&email_id).bind(user_id).bind(email).bind(now_ms)
                    .execute(&mut *tx).await?;
                sqlx::query("INSERT INTO sessions (id, user_id, token_hash, created, last_seen, expires) VALUES ($1,$2,$3,$4,$5,$6)")
                    .bind(session_id).bind(user_id).bind(token_hash).bind(now_ms).bind(now_ms).bind(expires_ms)
                    .execute(&mut *tx).await?;
                tx.commit().await?;
            }
        }
        Ok(())
    }

    pub async fn find_user_for_login(&self, email: &str) -> Result<Option<(UserInfo, String, String)>> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                let row = sqlx::query(
                    "SELECT u.id, u.name, u.avatar, u.is_admin, u.disabled, u.password_hash, u.password_salt, e.address AS email
                     FROM emails e JOIN users u ON u.id = e.user_id WHERE e.address = ? COLLATE NOCASE LIMIT 1",
                )
                .bind(email)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| {
                    (
                        UserInfo {
                            id: CompactString::from(r.get::<String, _>("id")),
                            name: CompactString::from(r.get::<String, _>("name")),
                            email: CompactString::from(r.get::<String, _>("email")),
                            avatar: r.get::<Option<String>, _>("avatar").map(CompactString::from),
                            is_admin: r.get::<i64, _>("is_admin") != 0,
                            disabled: r.get::<i64, _>("disabled") != 0,
                        },
                        r.get("password_hash"),
                        r.get("password_salt"),
                    )
                }))
            }
            DbPool::Postgres(p) => {
                let row = sqlx::query(
                    "SELECT u.id, u.name, u.avatar, u.is_admin, u.disabled, u.password_hash, u.password_salt, e.address AS email
                     FROM emails e JOIN users u ON u.id = e.user_id WHERE LOWER(e.address) = LOWER($1) LIMIT 1",
                )
                .bind(email)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| {
                    (
                        UserInfo {
                            id: CompactString::from(r.get::<String, _>("id")),
                            name: CompactString::from(r.get::<String, _>("name")),
                            email: CompactString::from(r.get::<String, _>("email")),
                            avatar: r.get::<Option<String>, _>("avatar").map(CompactString::from),
                            is_admin: r.get::<i32, _>("is_admin") != 0,
                            disabled: r.get::<i32, _>("disabled") != 0,
                        },
                        r.get("password_hash"),
                        r.get("password_salt"),
                    )
                }))
            }
        }
    }

    pub async fn insert_session(
        &self,
        session_id: &str,
        user_id: &str,
        token_hash: &str,
        now_ms: i64,
        expires_ms: i64,
    ) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("INSERT INTO sessions (id, user_id, token_hash, created, last_seen, expires) VALUES (?,?,?,?,?,?)")
                    .bind(session_id).bind(user_id).bind(token_hash).bind(now_ms).bind(now_ms).bind(expires_ms)
                    .execute(p).await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("INSERT INTO sessions (id, user_id, token_hash, created, last_seen, expires) VALUES ($1,$2,$3,$4,$5,$6)")
                    .bind(session_id).bind(user_id).bind(token_hash).bind(now_ms).bind(now_ms).bind(expires_ms)
                    .execute(p).await?;
            }
        }
        Ok(())
    }

    pub async fn delete_session(&self, token_hash: &str) -> Result<()> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
                    .bind(token_hash)
                    .execute(p)
                    .await?;
            }
            DbPool::Postgres(p) => {
                sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
                    .bind(token_hash)
                    .execute(p)
                    .await?;
            }
        }
        Ok(())
    }

    pub async fn get_user_teams(&self, user_id: &str) -> Result<Vec<(CompactString, CompactString, bool)>> {
        self.tick();
        match &self.pool {
            DbPool::Sqlite(p) => {
                let rows = sqlx::query(
                    "SELECT t.id, t.name, tm.is_admin FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?",
                )
                .bind(user_id)
                .fetch_all(p)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| (CompactString::from(r.get::<String, _>("id")), CompactString::from(r.get::<String, _>("name")), r.get::<i64, _>("is_admin") != 0))
                    .collect())
            }
            DbPool::Postgres(p) => {
                let rows = sqlx::query(
                    "SELECT t.id, t.name, tm.is_admin FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = $1",
                )
                .bind(user_id)
                .fetch_all(p)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| (CompactString::from(r.get::<String, _>("id")), CompactString::from(r.get::<String, _>("name")), r.get::<i32, _>("is_admin") != 0))
                    .collect())
            }
        }
    }

    pub async fn get_entity_quotas(&self, entity_id: &str) -> Result<EntityQuotas> {
        self.tick();
        let tier_key = format!("tier:{entity_id}");
        match &self.pool {
            DbPool::Sqlite(p) => {
                let row = sqlx::query(
                    "SELECT id, name, total_storage_mb, max_file_size_mb, max_active_projects, version_retention_days, max_concurrent_editors, rate_limit_rpm
                     FROM tiers WHERE id = COALESCE((SELECT value FROM settings WHERE key = ?), 'free')",
                )
                .bind(&tier_key)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| EntityQuotas {
                    tier_id: CompactString::from(r.get::<String, _>("id")),
                    tier_name: CompactString::from(r.get::<String, _>("name")),
                    total_storage_mb: r.get("total_storage_mb"),
                    max_file_size_mb: r.get("max_file_size_mb"),
                    max_active_projects: r.get("max_active_projects"),
                    version_retention_days: r.get("version_retention_days"),
                    max_concurrent_editors: r.get("max_concurrent_editors"),
                    rate_limit_rpm: r.get("rate_limit_rpm"),
                }).unwrap_or_default())
            }
            DbPool::Postgres(p) => {
                let row = sqlx::query(
                    "SELECT id, name, total_storage_mb, max_file_size_mb, max_active_projects, version_retention_days, max_concurrent_editors, rate_limit_rpm
                     FROM tiers WHERE id = COALESCE((SELECT value FROM settings WHERE key = $1), 'free')",
                )
                .bind(&tier_key)
                .fetch_optional(p)
                .await?;
                Ok(row.map(|r| EntityQuotas {
                    tier_id: CompactString::from(r.get::<String, _>("id")),
                    tier_name: CompactString::from(r.get::<String, _>("name")),
                    total_storage_mb: r.get::<i32, _>("total_storage_mb") as i64,
                    max_file_size_mb: r.get::<i32, _>("max_file_size_mb") as i64,
                    max_active_projects: r.get::<i32, _>("max_active_projects") as i64,
                    version_retention_days: r.get::<i32, _>("version_retention_days") as i64,
                    max_concurrent_editors: r.get::<i32, _>("max_concurrent_editors") as i64,
                    rate_limit_rpm: r.get::<i32, _>("rate_limit_rpm") as i64,
                }).unwrap_or_default())
            }
        }
    }
}
