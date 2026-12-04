use ahash::RandomState;
use bytes::Bytes;
use compact_str::CompactString;
use dashmap::DashMap;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProjectStub {
    pub id: CompactString,
    pub owner_id: CompactString,
    pub folder_id: Option<CompactString>,
    pub name: CompactString,
    pub created: i64,
    pub modified: i64,
    pub position: i64,
    pub size: i64,
    pub deleted: bool,
    pub summary: Option<Box<str>>,
}

#[derive(Clone, Debug)]
pub struct UserInfo {
    pub id: CompactString,
    pub name: CompactString,
    pub email: CompactString,
    pub avatar: Option<CompactString>,
    pub is_admin: bool,
    pub disabled: bool,
}

#[derive(Clone, Debug)]
pub struct CachedSession {
    pub user: Arc<UserInfo>,
    pub expires_ms: i64,
    pub cached_at: Instant,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EntityQuotas {
    pub tier_id: CompactString,
    pub tier_name: CompactString,
    pub total_storage_mb: i64,
    pub max_file_size_mb: i64,
    pub max_active_projects: i64,
    pub version_retention_days: i64,
    pub max_concurrent_editors: i64,
    pub rate_limit_rpm: i64,
}

impl Default for EntityQuotas {
    fn default() -> Self {
        Self {
            tier_id: CompactString::const_new("free"),
            tier_name: CompactString::const_new("Free"),
            total_storage_mb: 1024,
            max_file_size_mb: 25,
            max_active_projects: 20,
            version_retention_days: -1,
            max_concurrent_editors: 5,
            rate_limit_rpm: 120,
        }
    }
}

#[derive(Clone, Debug)]
pub struct CachedQuota {
    pub quotas: Arc<EntityQuotas>,
    pub cached_at: Instant,
}

#[derive(Clone, Debug)]
pub struct CachedTeams {
    pub teams: Arc<Vec<(CompactString, CompactString, bool)>>,
    pub cached_at: Instant,
}

#[derive(Clone, Debug)]
pub struct CachedBytes {
    pub bytes: Bytes,
    pub cached_at: Instant,
}

/// Sharded, lock-free-style concurrent in-memory index using `ahash` + `DashMap` + `CompactString`.
pub struct ShardedIndex {
    pub lazy: AtomicBool,
    pub hydrated: AtomicBool,
    pub projects: DashMap<CompactString, Arc<ProjectStub>, RandomState>,
    pub by_owner: DashMap<CompactString, Vec<Arc<ProjectStub>>, RandomState>,
    pub sessions: DashMap<[u8; 32], CachedSession, RandomState>,
    pub quotas: DashMap<CompactString, CachedQuota, RandomState>,
    pub teams: DashMap<CompactString, CachedTeams, RandomState>,
    pub docs: DashMap<CompactString, CachedBytes, RandomState>,
    pub dashboards: DashMap<CompactString, CachedBytes, RandomState>,
}

impl ShardedIndex {
    pub fn new(lazy: bool, expected_projects: usize) -> Arc<Self> {
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let shards = (cpus * 4).clamp(32, 64).next_power_of_two();
        let cap = if lazy { 32_768 } else { expected_projects.max(1024) };
        let owner_cap = if lazy { 16_384 } else { (expected_projects / 10).max(1024) };

        Arc::new(Self {
            lazy: AtomicBool::new(lazy),
            hydrated: AtomicBool::new(lazy),
            projects: DashMap::with_capacity_and_hasher_and_shard_amount(
                cap,
                RandomState::new(),
                shards,
            ),
            by_owner: DashMap::with_capacity_and_hasher_and_shard_amount(
                owner_cap,
                RandomState::new(),
                shards,
            ),
            sessions: DashMap::with_capacity_and_hasher_and_shard_amount(
                32_768,
                RandomState::new(),
                shards,
            ),
            quotas: DashMap::with_capacity_and_hasher_and_shard_amount(
                32_768,
                RandomState::new(),
                shards,
            ),
            teams: DashMap::with_capacity_and_hasher_and_shard_amount(
                32_768,
                RandomState::new(),
                shards,
            ),
            docs: DashMap::with_capacity_and_hasher_and_shard_amount(
                16_384,
                RandomState::new(),
                shards,
            ),
            dashboards: DashMap::with_capacity_and_hasher_and_shard_amount(
                32_768,
                RandomState::new(),
                shards,
            ),
        })
    }

    /// Hydrates all cold project stubs in parallel across CPU cores via `rayon`.
    pub fn hydrate_parallel(&self, stubs: Vec<ProjectStub>) {
        stubs.into_par_iter().for_each(|stub| {
            let arc = Arc::new(stub);
            self.projects.insert(arc.id.clone(), arc.clone());
            if !arc.owner_id.is_empty() {
                self.by_owner
                    .entry(arc.owner_id.clone())
                    .or_default()
                    .push(arc);
            }
        });
    }

    pub fn insert_stub(&self, stub: ProjectStub) {
        let arc = Arc::new(stub);
        let id = arc.id.clone();
        let owner = arc.owner_id.clone();
        self.projects.insert(id.clone(), arc.clone());
        if !owner.is_empty() {
            self.dashboards.remove(owner.as_str());
            let mut list = self.by_owner.entry(owner).or_default();
            if let Some(pos) = list.iter().position(|x| x.id == id) {
                list[pos] = arc;
            } else {
                list.push(arc);
            }
        }
    }

    pub fn remove_stub(&self, project_id: &str) {
        self.docs.remove(project_id);
        if let Some((_, stub)) = self.projects.remove(project_id) {
            self.dashboards.remove(stub.owner_id.as_str());
            if let Some(mut list) = self.by_owner.get_mut(&stub.owner_id) {
                list.retain(|x| x.id != project_id);
            }
        }
    }

    #[inline]
    pub fn get_session_cached(&self, token_hash: &[u8; 32]) -> Option<Arc<UserInfo>> {
        let entry = self.sessions.get(token_hash)?;
        if entry.cached_at.elapsed() > Duration::from_secs(2) {
            drop(entry);
            self.sessions.remove(token_hash);
            return None;
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        if entry.expires_ms <= now_ms || entry.user.disabled {
            drop(entry);
            self.sessions.remove(token_hash);
            return None;
        }
        Some(entry.user.clone())
    }

    #[inline]
    pub fn is_lazy(&self) -> bool {
        self.lazy.load(Ordering::Relaxed)
    }

    /// Dynamically demotes from eager to lazy mode when memory pressure is critical.
    pub fn demote_to_lazy(&self) {
        if self.lazy.swap(true, Ordering::SeqCst) {
            return;
        }
        self.by_owner.clear();
        self.by_owner.shrink_to_fit();
        self.projects.clear();
        self.projects.shrink_to_fit();
        self.dashboards.clear();
        self.docs.clear();
    }

    /// Trims expired and excess entries from hot caches without a global cache stampede.
    pub fn trim_caches(&self) {
        self.dashboards.retain(|_, v| v.cached_at.elapsed() <= Duration::from_secs(1));
        self.docs.retain(|_, v| v.cached_at.elapsed() <= Duration::from_secs(2));
        self.sessions.retain(|_, v| v.cached_at.elapsed() <= Duration::from_secs(2));
        self.teams.retain(|_, v| v.cached_at.elapsed() <= Duration::from_secs(5));
        self.quotas.retain(|_, v| v.cached_at.elapsed() <= Duration::from_secs(5));
    }

    pub fn put_session_cached(&self, token_hash: [u8; 32], user: Arc<UserInfo>, expires_ms: i64) {
        if self.sessions.len() >= 65_536 {
            if let Some(k) = self.sessions.iter().next().map(|e| *e.key()) {
                self.sessions.remove(&k);
            }
        }
        self.sessions.insert(
            token_hash,
            CachedSession {
                user,
                expires_ms,
                cached_at: Instant::now(),
            },
        );
    }

    pub fn invalidate_session(&self, token_hash: &[u8; 32]) {
        self.sessions.remove(token_hash);
    }

    #[inline]
    pub fn get_quota_cached(&self, entity_id: &str) -> Option<Arc<EntityQuotas>> {
        let entry = self.quotas.get(entity_id)?;
        if entry.cached_at.elapsed() > Duration::from_secs(5) {
            drop(entry);
            self.quotas.remove(entity_id);
            return None;
        }
        Some(entry.quotas.clone())
    }

    pub fn put_quota_cached(&self, entity_id: CompactString, quotas: Arc<EntityQuotas>) {
        if self.quotas.len() >= 32_768 {
            if let Some(k) = self.quotas.iter().next().map(|e| e.key().clone()) {
                self.quotas.remove(&k);
            }
        }
        self.quotas.insert(
            entity_id,
            CachedQuota {
                quotas,
                cached_at: Instant::now(),
            },
        );
    }

    #[inline]
    pub fn get_teams_cached(&self, user_id: &str) -> Option<Arc<Vec<(CompactString, CompactString, bool)>>> {
        let entry = self.teams.get(user_id)?;
        if entry.cached_at.elapsed() > Duration::from_secs(5) {
            drop(entry);
            self.teams.remove(user_id);
            return None;
        }
        Some(entry.teams.clone())
    }

    pub fn put_teams_cached(&self, user_id: CompactString, teams: Arc<Vec<(CompactString, CompactString, bool)>>) {
        if self.teams.len() >= 32_768 {
            if let Some(k) = self.teams.iter().next().map(|e| e.key().clone()) {
                self.teams.remove(&k);
            }
        }
        self.teams.insert(
            user_id,
            CachedTeams {
                teams,
                cached_at: Instant::now(),
            },
        );
    }

    #[inline]
    pub fn get_doc_cached(&self, project_id: &str) -> Option<Bytes> {
        let entry = self.docs.get(project_id)?;
        if entry.cached_at.elapsed() > Duration::from_secs(2) {
            drop(entry);
            self.docs.remove(project_id);
            return None;
        }
        Some(entry.bytes.clone())
    }

    pub fn put_doc_cached(&self, project_id: CompactString, bytes: Bytes) {
        if self.docs.len() >= 16_384 {
            if let Some(k) = self.docs.iter().next().map(|e| e.key().clone()) {
                self.docs.remove(&k);
            }
        }
        self.docs.insert(
            project_id,
            CachedBytes {
                bytes,
                cached_at: Instant::now(),
            },
        );
    }

    pub fn invalidate_doc(&self, project_id: &str) {
        self.docs.remove(project_id);
    }

    #[inline]
    pub fn get_dashboard_cached(&self, user_id: &str) -> Option<Bytes> {
        let entry = self.dashboards.get(user_id)?;
        if entry.cached_at.elapsed() > Duration::from_secs(1) {
            drop(entry);
            self.dashboards.remove(user_id);
            return None;
        }
        Some(entry.bytes.clone())
    }

    pub fn put_dashboard_cached(&self, user_id: CompactString, bytes: Bytes) {
        if self.dashboards.len() >= 32_768 {
            if let Some(k) = self.dashboards.iter().next().map(|e| e.key().clone()) {
                self.dashboards.remove(&k);
            }
        }
        self.dashboards.insert(
            user_id,
            CachedBytes {
                bytes,
                cached_at: Instant::now(),
            },
        );
    }
}
