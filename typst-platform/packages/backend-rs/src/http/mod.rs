use crate::auth::{
    handle_me, handle_signin, handle_signout, handle_signup, handle_setup, resolve_user,
};
use crate::graphql::handle_graphql;
use crate::realtime::handle_ws_upgrade;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use serde_json::json;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;
use sysinfo::{ProcessRefreshKind, RefreshKind, System};
use tower_http::compression::{CompressionLayer, Predicate};
use tower_http::services::{ServeDir, ServeFile};
use tower::ServiceBuilder;

#[derive(Clone, Copy)]
struct SkipIfProxied;

impl Predicate for SkipIfProxied {
    fn should_compress<B>(&self, response: &Response<B>) -> bool {
        // When behind Caddy/Nginx, let the proxy handle wire compression on its own threads.
        !response.headers().contains_key("x-proxied-skip-compress")
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    let index_html = state.config.frontend_dist.join("index.html");
    let static_service = ServiceBuilder::new()
        .layer(
            CompressionLayer::new()
                .gzip(true)
                .zstd(true)
                .no_deflate()
                .compress_when(SkipIfProxied),
        )
        .service(ServeDir::new(&state.config.frontend_dist).not_found_service(ServeFile::new(index_html)));

    let api_router = Router::new()
        .route("/health", get(handle_health))
        .route("/metrics", get(handle_metrics))
        .route("/api/setup", post(handle_setup))
        .route("/api/me", get(handle_me))
        .route("/api/auth/signin", post(handle_signin))
        .route("/api/auth/signup", post(handle_signup))
        .route("/api/auth/signout", post(handle_signout))
        .route("/api/auth/session", get(handle_me))
        .route("/api/auth/me", get(handle_me))
        .route("/v1/graphql", post(handle_graphql))
        .route("/v1/projects/{id}/takeout", get(handle_takeout))
        .route("/v1/projects/{id}/files/{*path}", get(handle_get_file).put(handle_put_file))
        .route("/editing/v3", any(handle_ws_upgrade))
        .fallback_service(static_service)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_and_load_middleware,
        ))
        .with_state(state);

    api_router
}

async fn security_and_load_middleware(
    State(state): State<Arc<AppState>>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let metric_path: &'static str = match req.uri().path() {
        "/v1/graphql" => "/v1/graphql",
        "/editing/v3" => "/editing/v3",
        "/health" => "/health",
        "/metrics" => "/metrics",
        p if p.starts_with("/v1/projects/") => "/v1/projects/*",
        _ => "/other",
    };
    let proxied = req.headers().contains_key("x-forwarded-proto");
    let method_str: &'static str = match *req.method() {
        Method::GET => "GET",
        Method::POST => "POST",
        Method::PUT => "PUT",
        Method::DELETE => "DELETE",
        Method::OPTIONS => {
            return Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header("Access-Control-Allow-Origin", &state.config.app_origin)
                .header("Access-Control-Allow-Credentials", "true")
                .header(
                    "Access-Control-Allow-Methods",
                    "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
                )
                .header(
                    "Access-Control-Allow-Headers",
                    "Content-Type,Authorization,Cookie,X-Requested-With",
                )
                .header("Access-Control-Max-Age", "3600")
                .body(Body::empty())
                .unwrap();
        }
        _ => "OTHER",
    };

    // Load shedding (except /health & /metrics)
    let is_probe = metric_path == "/health" || metric_path == "/metrics";
    let prev = state.metrics.http_in_flight.fetch_add(1, Ordering::Relaxed);
    if !is_probe && prev >= state.config.max_in_flight {
        state.metrics.http_in_flight.fetch_sub(1, Ordering::Relaxed);
        state.metrics.http_shed_total.inc();
        return Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .header(header::RETRY_AFTER, "1")
            .body(Body::from("Server busy"))
            .unwrap();
    }

    let start = Instant::now();
    let mut res = next.run(req).await;
    let elapsed = start.elapsed().as_secs_f64();
    state.metrics.http_in_flight.fetch_sub(1, Ordering::Relaxed);

    let status_str: &'static str = match res.status().as_u16() {
        200 => "200",
        201 => "201",
        400 => "400",
        401 => "401",
        403 => "403",
        404 => "404",
        503 => "503",
        _ => "other",
    };
    state
        .metrics
        .http_requests
        .with_label_values(&[method_str, metric_path, status_str])
        .inc();
    state
        .metrics
        .http_duration_seconds
        .with_label_values(&[metric_path])
        .observe(elapsed);

    let hdrs = res.headers_mut();
    if proxied {
        hdrs.insert("x-proxied-skip-compress", HeaderValue::from_static("1"));
    }
    hdrs.insert("Cross-Origin-Opener-Policy", HeaderValue::from_static("same-origin"));
    hdrs.insert(
        "Cross-Origin-Embedder-Policy",
        HeaderValue::from_static("require-corp"),
    );
    hdrs.insert(
        "Cross-Origin-Resource-Policy",
        HeaderValue::from_static("cross-origin"),
    );
    hdrs.insert("X-Frame-Options", HeaderValue::from_static("DENY"));
    res
}

async fn handle_health(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let db_ok = state.db.ping().await.is_ok();
    let pid = sysinfo::get_current_pid().unwrap();
    let mut sys = System::new_with_specifics(
        RefreshKind::nothing().with_processes(ProcessRefreshKind::nothing().with_memory()),
    );
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    let rss = sys.process(pid).map(|p| p.memory()).unwrap_or(0);

    let projects_count = if !state.index.is_lazy()
        && state
            .index
            .hydrated
            .load(std::sync::atomic::Ordering::Acquire)
    {
        state.index.projects.len() as u64
    } else {
        state.db.count_projects().await.unwrap_or(0)
    };
    let docs_in_mem = state.realtime.docs_count();
    state.metrics.projects_total.set(projects_count as i64);
    state.metrics.docs_in_memory.set(docs_in_mem as i64);

    let status = if db_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        status,
        Json(json!({
            "ok": db_ok,
            "runtime": "rust",
            "database": {
                "backend": state.db.backend_name(),
                "status": if db_ok { "ok" } else { "error" }
            },
            "memory": {
                "rss": rss,
                "heapUsed": rss,
                "totalSystemMB": state.policy.total_ram_mb
            },
            "editor": {
                "mode": if state.index.is_lazy() { "lazy" } else { "eager" },
                "projects": projects_count,
                "documentsInMemory": docs_in_mem,
                "maxLoadedDocs": state.policy.max_loaded_docs
            },
            "load": {
                "inFlight": state.metrics.in_flight(),
                "maxInFlight": state.config.max_in_flight,
                "wsSessions": state.realtime.active_sessions.load(Ordering::Relaxed)
            },
            "uptimeSeconds": state.started_at.elapsed().as_secs()
        })),
    )
}

async fn handle_metrics(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        state.metrics.render_prometheus(),
    )
}

async fn handle_get_file(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project_id, file_path)): Path<(String, String)>,
) -> impl IntoResponse {
    let Some(user) = resolve_user(&state, &headers).await else {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    };
    let Some(stub) = state.index.projects.get(project_id.as_str()).map(|r| r.clone()) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    if stub.owner_id != user.id {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    let clean = file_path.trim_start_matches('/');
    if clean.contains("..") {
        return (StatusCode::BAD_REQUEST, "Invalid path").into_response();
    }
    let disk_path = state
        .config
        .data_dir
        .join("files")
        .join(&project_id)
        .join(clean);
    match tokio::fs::read(&disk_path).await {
        Ok(bytes) => (StatusCode::OK, bytes).into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "File not found").into_response(),
    }
}

async fn handle_put_file(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project_id, file_path)): Path<(String, String)>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    let Some(user) = resolve_user(&state, &headers).await else {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    };
    let Some(stub) = state.index.projects.get(project_id.as_str()).map(|r| r.clone()) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    if stub.owner_id != user.id {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    let clean = file_path.trim_start_matches('/');
    if clean.contains("..") {
        return (StatusCode::BAD_REQUEST, "Invalid path").into_response();
    }
    let disk_path = state
        .config
        .data_dir
        .join("files")
        .join(&project_id)
        .join(clean);
    if let Some(parent) = disk_path.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    match tokio::fs::write(&disk_path, &body).await {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn handle_takeout(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let Some(user) = resolve_user(&state, &headers).await else {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    };
    let Some(stub) = state.index.projects.get(project_id.as_str()).map(|r| r.clone()) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    if stub.owner_id != user.id {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    let dir = state.config.data_dir.join("files").join(&project_id);
    let zip_bytes = tokio::task::spawn_blocking(move || {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    if let Ok(ft) = entry.file_type() {
                        if ft.is_file() {
                            if let Ok(data) = std::fs::read(entry.path()) {
                                let name = entry.file_name().to_string_lossy().into_owned();
                                let _ = zw.start_file(name, opts);
                                let _ = zw.write_all(&data);
                            }
                        }
                    }
                }
            }
            let _ = zw.finish();
        }
        buf.into_inner()
    })
    .await
    .unwrap_or_default();

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/zip"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"project.zip\"",
            ),
        ],
        zip_bytes,
    )
        .into_response()
}
