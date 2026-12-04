use crate::config::{Config, MemoryPolicy};
use crate::db::Database;
use crate::index::ShardedIndex;
use crate::metrics::Metrics;
use crate::realtime::RealtimeHub;
use std::sync::Arc;

pub struct AppState {
    pub config: Config,
    pub policy: MemoryPolicy,
    pub db: Database,
    pub index: Arc<ShardedIndex>,
    pub metrics: Arc<Metrics>,
    pub realtime: Arc<RealtimeHub>,
    pub started_at: std::time::Instant,
}
