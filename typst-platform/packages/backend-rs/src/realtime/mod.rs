use crate::auth::{gen_id, resolve_user};
use crate::state::AppState;
use ahash::RandomState;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use bytes::Bytes;
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use parking_lot::RwLock;
use redis::AsyncCommands;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::broadcast;
use yrs::updates::decoder::Decode;
use yrs::{Doc, Transact, Update};

pub mod msg {
    pub const PONG: u8 = 1;
    pub const SUBSCRIBE: u8 = 2;
    pub const UNSUBSCRIBE: u8 = 3;
    pub const TEXT_UPDATE: u8 = 5;
    pub const PRESENCE: u8 = 6;
    pub const CURSOR: u8 = 7;
    pub const LEAVE: u8 = 8;
}

pub struct Dec<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Dec<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn u8(&mut self) -> Option<u8> {
        let b = *self.buf.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    pub fn var_uint(&mut self) -> Option<usize> {
        let mut n = 0usize;
        let mut shift = 0u32;
        loop {
            let b = self.u8()?;
            n |= ((b & 0x7f) as usize) << shift;
            if (b & 0x80) == 0 {
                return Some(n);
            }
            shift += 7;
            if shift > 35 {
                return None;
            }
        }
    }

    pub fn var_bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.var_uint()?;
        let end = self.pos.checked_add(len)?;
        let slice = self.buf.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    pub fn var_str(&mut self) -> Option<&'a str> {
        let bytes = self.var_bytes()?;
        std::str::from_utf8(bytes).ok()
    }
}

pub struct Enc {
    buf: Vec<u8>,
}

impl Enc {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
        }
    }

    pub fn u8(&mut self, b: u8) -> &mut Self {
        self.buf.push(b);
        self
    }

    pub fn var_uint(&mut self, mut n: usize) -> &mut Self {
        loop {
            let mut b = (n & 0x7f) as u8;
            n >>= 7;
            if n > 0 {
                b |= 0x80;
            }
            self.buf.push(b);
            if n == 0 {
                break;
            }
        }
        self
    }

    pub fn var_str(&mut self, s: &str) -> &mut Self {
        self.var_uint(s.len());
        self.buf.extend_from_slice(s.as_bytes());
        self
    }

    pub fn build(self) -> Bytes {
        Bytes::from(self.buf)
    }
}

pub fn build_pong(traceparent: Option<&str>) -> Bytes {
    match traceparent {
        Some(tp) => {
            let mut enc = Enc::with_capacity(4 + tp.len());
            enc.u8(msg::PONG).u8(1).var_str(tp).u8(0);
            enc.build()
        }
        None => Bytes::from_static(&[msg::PONG, 0]),
    }
}

pub struct Room {
    pub tx: broadcast::Sender<(String, Bytes)>,
    pub docs: DashMap<String, Arc<RwLock<DocEntry>>, RandomState>,
    pub peers: AtomicUsize,
}

pub struct DocEntry {
    pub doc: Doc,
    pub last_used: Instant,
}

pub struct RealtimeHub {
    pub node_id: String,
    pub rooms: DashMap<String, Arc<Room>, RandomState>,
    pub user_sessions: DashMap<String, usize, RandomState>,
    pub active_sessions: AtomicUsize,
    pub total_docs: AtomicUsize,
    pub redis_client: Option<redis::Client>,
}

impl RealtimeHub {
    pub fn new(redis_url: Option<&str>) -> Arc<Self> {
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let shards = (cpus * 4).clamp(32, 64).next_power_of_two();
        let redis_client = redis_url.and_then(|u| redis::Client::open(u).ok());
        Arc::new(Self {
            node_id: gen_id("n_"),
            rooms: DashMap::with_capacity_and_hasher_and_shard_amount(
                4096,
                RandomState::new(),
                shards,
            ),
            user_sessions: DashMap::with_capacity_and_hasher_and_shard_amount(
                4096,
                RandomState::new(),
                shards,
            ),
            active_sessions: AtomicUsize::new(0),
            total_docs: AtomicUsize::new(0),
            redis_client,
        })
    }

    pub fn get_or_create_room(&self, project_id: &str) -> Arc<Room> {
        if let Some(r) = self.rooms.get(project_id) {
            return r.clone();
        }
        let room = Arc::new(Room {
            tx: broadcast::channel(128).0,
            docs: DashMap::with_capacity_and_hasher(4, RandomState::new()),
            peers: AtomicUsize::new(0),
        });
        self.rooms
            .entry(project_id.to_string())
            .or_insert_with(|| room.clone())
            .clone()
    }

    pub fn apply_yjs_update(&self, room: &Room, file_id: &str, update_bytes: &[u8]) {
        let entry = if let Some(e) = room.docs.get(file_id) {
            e.clone()
        } else {
            let e = Arc::new(RwLock::new(DocEntry {
                doc: Doc::new(),
                last_used: Instant::now(),
            }));
            self.total_docs.fetch_add(1, Ordering::Relaxed);
            room.docs
                .entry(file_id.to_string())
                .or_insert_with(|| e.clone())
                .clone()
        };

        if let Ok(update) = Update::decode_v1(update_bytes) {
            let mut guard = entry.write();
            guard.last_used = Instant::now();
            let mut txn = guard.doc.transact_mut();
            let _ = txn.apply_update(update);
        }
    }

    pub fn docs_count(&self) -> usize {
        self.total_docs.load(Ordering::Relaxed)
    }

    pub fn evict_idle_docs(&self, max_age: std::time::Duration) -> usize {
        let mut evicted = 0usize;
        for entry in self.rooms.iter() {
            let room = entry.value();
            let before = room.docs.len();
            room.docs.retain(|_, doc| doc.read().last_used.elapsed() <= max_age);
            let removed = before.saturating_sub(room.docs.len());
            if removed > 0 {
                evicted += removed;
                self.total_docs.fetch_sub(removed, Ordering::Relaxed);
            }
        }
        evicted
    }

    /// Starts Redis pub/sub listener if `REDIS_URL` is configured so rooms sync across nodes.
    pub fn spawn_redis_subscriber(self: &Arc<Self>) {
        let Some(client) = self.redis_client.clone() else {
            return;
        };
        let hub = self.clone();
        tokio::spawn(async move {
            loop {
                match client.get_async_pubsub().await {
                    Ok(mut pubsub) => {
                        if pubsub.psubscribe("typst:room:*").await.is_err() {
                            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                            continue;
                        }
                        let mut stream = pubsub.on_message();
                        while let Some(msg) = stream.next().await {
                            let channel: String = msg.get_channel_name().to_string();
                            let Some(project_id) = channel.strip_prefix("typst:room:") else {
                                continue;
                            };
                            let Ok(payload) = msg.get_payload::<Vec<u8>>() else {
                                continue;
                            };
                            // Frame format: [node_id_len: u8][node_id][raw_ws_frame...]
                            if payload.is_empty() {
                                continue;
                            }
                            let nlen = payload[0] as usize;
                            if payload.len() <= 1 + nlen {
                                continue;
                            }
                            let origin = std::str::from_utf8(&payload[1..1 + nlen]).unwrap_or("");
                            if origin == hub.node_id {
                                continue;
                            }
                            if let Some(room) = hub.rooms.get(project_id) {
                                let frame = Bytes::copy_from_slice(&payload[1 + nlen..]);
                                let _ = room.tx.send((origin.to_string(), frame));
                            }
                        }
                    }
                    Err(_) => {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    }
                }
            }
        });
    }

    pub fn publish_redis(&self, project_id: &str, frame: &[u8]) {
        let Some(client) = self.redis_client.clone() else {
            return;
        };
        let channel = format!("typst:room:{project_id}");
        let node_id = self.node_id.clone();
        let mut payload = Vec::with_capacity(1 + node_id.len() + frame.len());
        payload.push(node_id.len() as u8);
        payload.extend_from_slice(node_id.as_bytes());
        payload.extend_from_slice(frame);
        tokio::spawn(async move {
            if let Ok(mut conn) = client.get_multiplexed_async_connection().await {
                let _: Result<(), _> = conn.publish(channel, payload).await;
            }
        });
    }
}

pub async fn handle_ws_upgrade(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let Some(user) = resolve_user(&state, &headers).await else {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    };
    let active = state.realtime.active_sessions.load(Ordering::Relaxed);
    if active >= state.config.max_ws_sessions {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::RETRY_AFTER, "1")],
            "Server busy",
        )
            .into_response();
    }
    let user_cnt = state
        .realtime
        .user_sessions
        .get(user.id.as_str())
        .map(|v| *v)
        .unwrap_or(0);
    if user_cnt >= state.config.max_ws_per_user {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, "1")],
            "Too many sessions",
        )
            .into_response();
    }

    ws.write_buffer_size(8192)
        .max_write_buffer_size(65_536)
        .max_message_size(1 << 20)
        .on_upgrade(move |socket| handle_socket(socket, state, user.id.to_string()))
        .into_response()
}

async fn handle_socket(socket: WebSocket, state: Arc<AppState>, user_id: String) {
    let peer_id = gen_id("p_");
    state
        .realtime
        .active_sessions
        .fetch_add(1, Ordering::Relaxed);
    state.metrics.ws_connections_active.inc();
    *state
        .realtime
        .user_sessions
        .entry(user_id.clone())
        .or_insert(0) += 1;

    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut current_room: Option<(String, Arc<Room>, broadcast::Receiver<(String, Bytes)>)> = None;

    loop {
        tokio::select! {
            biased;
            maybe_msg = ws_rx.next() => {
                let Some(Ok(frame)) = maybe_msg else { break };
                let data: Bytes = match frame {
                    Message::Binary(b) => b,
                    Message::Close(_) => break,
                    Message::Ping(p) => {
                        let _ = ws_tx.send(Message::Pong(p)).await;
                        continue;
                    }
                    _ => continue,
                };
                state.metrics.ws_messages_total.inc();

                let mut dec = Dec::new(&data);
                let Some(kind) = dec.u8() else { continue };
                let Some(has_trace) = dec.u8() else { continue };
                let traceparent = if has_trace != 0 {
                    let tp = dec.var_str().map(|s| s.to_string());
                    let _ = dec.var_str();
                    tp
                } else {
                    None
                };

                match kind {
                    msg::SUBSCRIBE => {
                        let Some(token) = dec.var_str() else { continue };
                        let project_id = token.to_string();
                        let allowed = if let Some(stub) = state.index.projects.get(project_id.as_str()) {
                            stub.owner_id == user_id || !stub.deleted
                        } else {
                            state.db.get_project_stub(&project_id).await.ok().flatten().is_some()
                        };
                        if !allowed {
                            break;
                        }
                        if let Some((_, prev_room, _)) = current_room.take() {
                            prev_room.peers.fetch_sub(1, Ordering::Relaxed);
                        }
                        let room = state.realtime.get_or_create_room(&project_id);
                        room.peers.fetch_add(1, Ordering::Relaxed);
                        let rx = room.tx.subscribe();
                        current_room = Some((project_id, room, rx));
                        let pong = build_pong(traceparent.as_deref());
                        if ws_tx.send(Message::Binary(pong)).await.is_err() {
                            break;
                        }
                    }
                    msg::TEXT_UPDATE => {
                        let Some(file_id) = dec.var_str() else { continue };
                        let Some(update_bytes) = dec.var_bytes() else { continue };
                        if let Some((pid, room, _)) = &current_room {
                            state.realtime.apply_yjs_update(room, file_id, update_bytes);
                            if room.peers.load(Ordering::Relaxed) > 1 {
                                let _ = room.tx.send((peer_id.clone(), data.clone()));
                            }
                            if state.realtime.redis_client.is_some() {
                                state.realtime.publish_redis(pid, &data);
                                state.metrics.redis_published_total.inc();
                            }
                            if let Some(tp) = traceparent {
                                let pong = build_pong(Some(&tp));
                                if ws_tx.send(Message::Binary(pong)).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    msg::PRESENCE | msg::CURSOR => {
                        if let Some((pid, room, _)) = &current_room {
                            if room.peers.load(Ordering::Relaxed) > 1 {
                                let _ = room.tx.send((peer_id.clone(), data.clone()));
                            }
                            if state.realtime.redis_client.is_some() {
                                state.realtime.publish_redis(pid, &data);
                                state.metrics.redis_published_total.inc();
                            }
                        }
                    }
                    msg::UNSUBSCRIBE => {
                        if let Some((_, prev_room, _)) = current_room.take() {
                            prev_room.peers.fetch_sub(1, Ordering::Relaxed);
                        }
                    }
                    _ => {
                        if traceparent.is_some() {
                            let pong = build_pong(traceparent.as_deref());
                            let _ = ws_tx.send(Message::Binary(pong)).await;
                        }
                    }
                }
            }
            broadcast_res = async {
                match &mut current_room {
                    Some((_, _, rx)) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                if let Ok((sender_peer, frame)) = broadcast_res {
                    if sender_peer != peer_id {
                        if ws_tx.send(Message::Binary(frame)).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    }

    if let Some((pid, room, _)) = current_room.take() {
        let remaining = room.peers.fetch_sub(1, Ordering::Relaxed).saturating_sub(1);
        let mut enc = Enc::with_capacity(16 + peer_id.len());
        enc.u8(msg::LEAVE).u8(0).var_str(&peer_id);
        let leave = enc.build();
        let _ = room.tx.send((peer_id.clone(), leave));
        if remaining == 0 && room.docs.is_empty() {
            state.realtime.rooms.remove(&pid);
        }
    }

    state
        .realtime
        .active_sessions
        .fetch_sub(1, Ordering::Relaxed);
    state.metrics.ws_connections_active.dec();
    if let Some(mut cnt) = state.realtime.user_sessions.get_mut(&user_id) {
        *cnt = cnt.saturating_sub(1);
        if *cnt == 0 {
            drop(cnt);
            state.realtime.user_sessions.remove(&user_id);
        }
    }
}
