use std::path::PathBuf;
use sysinfo::{MemoryRefreshKind, RefreshKind, System};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DbKind {
    Sqlite(PathBuf),
    Postgres(String),
}

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub app_origin: String,
    pub cookie_name: String,
    pub data_dir: PathBuf,
    pub frontend_dist: PathBuf,
    pub db: DbKind,
    pub redis_url: Option<String>,
    pub worker_threads: usize,
    pub max_in_flight: usize,
    pub max_ws_sessions: usize,
    pub max_ws_per_user: usize,
    pub lazy_projects_override: Option<bool>,
    pub max_loaded_override: Option<usize>,
    pub pg_max_connections: u32,
}

#[derive(Clone, Debug)]
pub struct MemoryPolicy {
    pub lazy_projects: bool,
    pub max_loaded_docs: usize,
    pub total_ram_mb: u64,
}

impl Config {
    pub fn from_env() -> Self {
        let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = std::env::var("PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(8070);
        let data_dir = PathBuf::from(
            std::env::var("TYPST_DATA_DIR").unwrap_or_else(|_| "./data".to_string()),
        );
        let frontend_dist = PathBuf::from(
            std::env::var("FRONTEND_DIST").unwrap_or_else(|_| "../frontend/dist".to_string()),
        );

        let db = match std::env::var("DATABASE_URL") {
            Ok(url) if url.starts_with("postgres://") || url.starts_with("postgresql://") => {
                DbKind::Postgres(url)
            }
            Ok(url) if url.starts_with("sqlite://") => {
                DbKind::Sqlite(PathBuf::from(url.trim_start_matches("sqlite://")))
            }
            _ => {
                let path = std::env::var("AUTH_DB")
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| data_dir.join("auth.db"));
                DbKind::Sqlite(path)
            }
        };

        let app_origin = std::env::var("APP_ORIGIN")
            .unwrap_or_else(|_| format!("http://127.0.0.1:{port}"));
        let cookie_name = std::env::var("AUTH_COOKIE_NAME").unwrap_or_else(|_| {
            if app_origin.starts_with("https://") {
                "__Http-typst-session".to_string()
            } else {
                "typst-session".to_string()
            }
        });
        let redis_url = std::env::var("REDIS_URL").ok().filter(|s| !s.is_empty());

        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2);
        let worker_threads = std::env::var("TOKIO_WORKER_THREADS")
            .or_else(|_| std::env::var("RUST_WORKERS"))
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|&n| n > 0)
            .unwrap_or(cpus);

        let max_in_flight = std::env::var("MAX_IN_FLIGHT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(2048);
        let max_ws_sessions = std::env::var("MAX_WS_SESSIONS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(20_000);
        let max_ws_per_user = std::env::var("MAX_WS_PER_USER")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(32);

        let lazy_projects_override = match std::env::var("EDITOR_LAZY_PROJECTS")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "1" | "true" | "yes" | "on" => Some(true),
            "0" | "false" | "no" | "off" => Some(false),
            _ => None,
        };

        let max_loaded_override = std::env::var("EDITOR_MAX_LOADED")
            .ok()
            .and_then(|v| v.parse().ok());

        let pg_max_connections = std::env::var("PG_MAX_CONNECTIONS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or((worker_threads as u32 * 8).max(16));

        Self {
            host,
            port,
            app_origin,
            cookie_name,
            data_dir,
            frontend_dist,
            db,
            redis_url,
            worker_threads,
            max_in_flight,
            max_ws_sessions,
            max_ws_per_user,
            lazy_projects_override,
            max_loaded_override,
            pg_max_connections,
        }
    }

    /// Chooses eager vs. lazy project indexing and document cache caps from
    /// physical RAM and project count unless explicitly overridden.
    pub fn resolve_memory_policy(&self, project_count: u64) -> MemoryPolicy {
        let sys = System::new_with_specifics(
            RefreshKind::nothing().with_memory(MemoryRefreshKind::everything()),
        );
        let total_ram = sys.total_memory();
        let total_ram_mb = total_ram / (1024 * 1024);

        let lazy_projects = match self.lazy_projects_override {
            Some(v) => v,
            None => {
                // ~384 bytes per DashMap ProjectStub + 256 MiB runtime/doc headroom
                let estimated = project_count.saturating_mul(384).saturating_add(256 * 1024 * 1024);
                estimated > total_ram / 2
            }
        };

        let default_max_loaded = if total_ram_mb >= 8192 {
            65_536
        } else if total_ram_mb >= 4096 {
            32_768
        } else {
            16_384
        };
        let max_loaded_docs = self.max_loaded_override.unwrap_or(default_max_loaded);

        MemoryPolicy {
            lazy_projects,
            max_loaded_docs,
            total_ram_mb,
        }
    }
}
