mod auth;
mod config;
mod db;
mod graphql;
mod http;
mod index;
mod metrics;
mod realtime;
mod state;

use crate::config::Config;
use crate::db::Database;
use crate::index::ShardedIndex;
use crate::metrics::Metrics;
use crate::realtime::RealtimeHub;
use crate::state::AppState;
use mimalloc::MiMalloc;
use std::net::SocketAddr;
use std::sync::Arc;
use tracing_subscriber::EnvFilter;

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

fn main() -> anyhow::Result<()> {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("typst_backend_rs=info,warn"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let cfg = Config::from_env();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(cfg.worker_threads)
        .enable_all()
        .build()?;

    rt.block_on(async_main(cfg))
}

async fn async_main(cfg: Config) -> anyhow::Result<()> {
    std::fs::create_dir_all(&cfg.data_dir)?;
    let metrics = Arc::new(Metrics::new());
    let db = Database::connect(&cfg, metrics.clone()).await?;
    let project_count = db.count_projects().await.unwrap_or(0);
    let policy = cfg.resolve_memory_policy(project_count);

    let index = ShardedIndex::new(policy.lazy_projects, project_count as usize);
    if !policy.lazy_projects && project_count > 0 {
        let bg_db = db.clone();
        let bg_idx = index.clone();
        tokio::spawn(async move {
            let t0 = std::time::Instant::now();
            if let Ok(n) = bg_db.stream_project_stubs_into(&bg_idx).await {
                tracing::info!(
                    "hydrated {n} projects into sharded DashMap in {} ms",
                    t0.elapsed().as_millis()
                );
            }
        });
    }

    let realtime = RealtimeHub::new(cfg.redis_url.as_deref());
    realtime.spawn_redis_subscriber();

    let state = Arc::new(AppState {
        config: cfg.clone(),
        policy: policy.clone(),
        db,
        index,
        metrics,
        realtime,
        started_at: std::time::Instant::now(),
    });

    spawn_memory_watchdog(state.clone());

    let app = http::build_router(state);
    let addr: SocketAddr = format!("{}:{}", cfg.host, cfg.port).parse()?;
    let domain = if addr.is_ipv4() {
        socket2::Domain::IPV4
    } else {
        socket2::Domain::IPV6
    };
    let sock = socket2::Socket::new(domain, socket2::Type::STREAM, Some(socket2::Protocol::TCP))?;
    sock.set_reuse_address(true)?;
    #[cfg(unix)]
    let _ = sock.set_reuse_port(true);
    sock.set_nodelay(true)?;
    sock.set_nonblocking(true)?;
    sock.bind(&addr.into())?;
    sock.listen(8192)?;
    let listener = tokio::net::TcpListener::from_std(sock.into())?;

    tracing::info!(
        "typst-backend-rs listening on http://{} (workers={}, db={}, mode={}, projects={}, ram={}MB)",
        addr,
        cfg.worker_threads,
        state_db_label(&cfg),
        if policy.lazy_projects { "lazy" } else { "eager" },
        project_count,
        policy.total_ram_mb
    );

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    Ok(())
}

fn spawn_memory_watchdog(state: Arc<AppState>) {
    let budget_bytes: u64 = std::env::var("EDITOR_MAX_RSS_MB")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(|mb| mb * 1024 * 1024)
        .unwrap_or_else(|| (state.policy.total_ram_mb * 1024 * 1024) / 2);

    tokio::spawn(async move {
        let Ok(pid) = sysinfo::get_current_pid() else { return };
        let mut sys = sysinfo::System::new_with_specifics(
            sysinfo::RefreshKind::nothing()
                .with_processes(sysinfo::ProcessRefreshKind::nothing().with_memory()),
        );
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            interval.tick().await;
            sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
            let rss = sys.process(pid).map(|p| p.memory()).unwrap_or(0);
            if budget_bytes == 0 || rss == 0 {
                continue;
            }
            if rss > (budget_bytes * 92) / 100 && !state.index.is_lazy() {
                tracing::warn!(
                    "memory pressure critical (rss={}MB / budget={}MB): demoting project index to lazy mode",
                    rss / (1024 * 1024),
                    budget_bytes / (1024 * 1024)
                );
                state.index.demote_to_lazy();
                state.realtime.evict_idle_docs(std::time::Duration::from_secs(10));
            } else if rss > (budget_bytes * 80) / 100 {
                state.index.trim_caches();
                state.realtime.evict_idle_docs(std::time::Duration::from_secs(60));
            }
        }
    });
}

fn state_db_label(cfg: &Config) -> &'static str {
    match cfg.db {
        crate::config::DbKind::Sqlite(_) => "sqlite",
        crate::config::DbKind::Postgres(_) => "postgres",
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
