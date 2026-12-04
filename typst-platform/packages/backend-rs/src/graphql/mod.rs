use crate::auth::{gen_id, resolve_user};
use crate::index::{EntityQuotas, ProjectStub};
use crate::state::AppState;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use bytes::Bytes;
use compact_str::CompactString;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize, Default)]
pub struct GraphqlVars {
    pub id: Option<String>,
    #[serde(rename = "projectId")]
    pub project_id: Option<String>,
    pub name: Option<String>,
}

#[derive(Deserialize)]
pub struct GraphqlRequest {
    #[serde(rename = "operationName")]
    pub operation_name: Option<String>,
    pub query: Option<String>,
    #[serde(default)]
    pub variables: GraphqlVars,
}

#[derive(Serialize)]
struct OwnerRef<'a> {
    #[serde(rename = "__typename")]
    typename: &'static str,
    id: &'a str,
    name: &'a str,
    avatar: Option<&'a str>,
}

#[derive(Serialize)]
struct DashboardProject<'a> {
    #[serde(rename = "__typename")]
    typename: &'static str,
    id: &'a str,
    name: &'a str,
    modified: i64,
    created: i64,
    size: i64,
    folder: Value,
    thumbnail: Value,
    owner: OwnerRef<'a>,
}

#[derive(Serialize)]
struct DashboardTeam<'a> {
    #[serde(rename = "__typename")]
    typename: &'static str,
    id: &'a str,
    name: &'a str,
    #[serde(rename = "isAdmin")]
    is_admin: bool,
}

#[derive(Serialize)]
struct DashboardUser<'a> {
    #[serde(rename = "__typename")]
    typename: &'static str,
    id: &'a str,
    name: &'a str,
    email: &'a str,
    avatar: Option<&'a str>,
    teams: Vec<DashboardTeam<'a>>,
    projects: Vec<DashboardProject<'a>>,
    quotas: &'a EntityQuotas,
}

#[derive(Serialize)]
struct DashboardQuery<'a> {
    #[serde(rename = "__typename")]
    typename: &'static str,
    user: DashboardUser<'a>,
}

#[derive(Serialize)]
struct DashboardEnvelope<'a> {
    data: DashboardQuery<'a>,
}

#[inline]
fn json_bytes_response(bytes: Bytes) -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        bytes,
    )
        .into_response()
}

fn infer_operation_name(query: &str) -> Option<String> {
    let mut tokens = query.split_whitespace();
    while let Some(tok) = tokens.next() {
        if tok == "query" || tok == "mutation" {
            if let Some(next) = tokens.next() {
                let name = next.split(['(', '{']).next().unwrap_or("").trim();
                if !name.is_empty() {
                    return Some(name.to_string());
                }
            }
        }
    }
    None
}

#[inline]
async fn get_stub(state: &AppState, pid: &str) -> Option<Arc<ProjectStub>> {
    if let Some(s) = state.index.projects.get(pid) {
        return Some(s.clone());
    }
    if let Ok(Some(s)) = state.db.get_project_stub(pid).await {
        state.index.insert_stub(s);
        return state.index.projects.get(pid).map(|r| r.clone());
    }
    None
}

#[inline]
async fn get_owner_stubs(state: &AppState, owner_id: &str) -> Vec<Arc<ProjectStub>> {
    if !state.index.is_lazy() && state.index.hydrated.load(std::sync::atomic::Ordering::Acquire) {
        if let Some(list) = state.index.by_owner.get(owner_id) {
            return list.clone();
        }
        return Vec::new();
    }
    state
        .db
        .get_projects_by_owner(owner_id)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(Arc::new)
        .collect()
}

pub async fn handle_graphql(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<GraphqlRequest>,
) -> Response {
    let Some(user) = resolve_user(&state, &headers).await else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "errors": [{ "message": "Authentication required." }] })),
        )
            .into_response();
    };

    let op = req
        .operation_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| req.query.as_deref().and_then(infer_operation_name))
        .unwrap_or_default();

    let vars = &req.variables;

    match op.as_str() {
        "DashboardContent" => {
            if let Some(cached) = state.index.get_dashboard_cached(user.id.as_str()) {
                return json_bytes_response(cached);
            }

            let owned = get_owner_stubs(&state, user.id.as_str()).await;
            let owner_ref = OwnerRef {
                typename: "User",
                id: user.id.as_str(),
                name: user.name.as_str(),
                avatar: user.avatar.as_deref(),
            };
            let projects: Vec<DashboardProject<'_>> = owned
                .iter()
                .map(|p| {
                    let (folder, thumbnail) = match p.summary.as_deref() {
                        Some(raw) if !raw.is_empty() => {
                            let s: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
                            (
                                s.get("folder").cloned().unwrap_or(Value::Null),
                                s.get("thumbnail").cloned().unwrap_or(Value::Null),
                            )
                        }
                        _ => (Value::Null, Value::Null),
                    };
                    DashboardProject {
                        typename: "Project",
                        id: p.id.as_str(),
                        name: p.name.as_str(),
                        modified: p.modified,
                        created: p.created,
                        size: p.size,
                        folder,
                        thumbnail,
                        owner: OwnerRef {
                            typename: owner_ref.typename,
                            id: owner_ref.id,
                            name: owner_ref.name,
                            avatar: owner_ref.avatar,
                        },
                    }
                })
                .collect();

            let teams = if let Some(t) = state.index.get_teams_cached(user.id.as_str()) {
                t
            } else {
                let t = Arc::new(state.db.get_user_teams(user.id.as_str()).await.unwrap_or_default());
                state.index.put_teams_cached(user.id.clone(), t.clone());
                t
            };
            let teams_vec: Vec<DashboardTeam<'_>> = teams
                .iter()
                .map(|(id, name, is_admin)| DashboardTeam {
                    typename: "Team",
                    id: id.as_str(),
                    name: name.as_str(),
                    is_admin: *is_admin,
                })
                .collect();

            let quotas = if let Some(q) = state.index.get_quota_cached(user.id.as_str()) {
                q
            } else {
                let q = Arc::new(state.db.get_entity_quotas(user.id.as_str()).await.unwrap_or_default());
                state.index.put_quota_cached(user.id.clone(), q.clone());
                q
            };

            let envelope = DashboardEnvelope {
                data: DashboardQuery {
                    typename: "Query",
                    user: DashboardUser {
                        typename: "DashboardUser",
                        id: user.id.as_str(),
                        name: user.name.as_str(),
                        email: user.email.as_str(),
                        avatar: user.avatar.as_deref(),
                        teams: teams_vec,
                        projects,
                        quotas: quotas.as_ref(),
                    },
                },
            };
            let bytes = Bytes::from(serde_json::to_vec(&envelope).unwrap_or_default());
            state
                .index
                .put_dashboard_cached(user.id.clone(), bytes.clone());
            json_bytes_response(bytes)
        }
        "ProjectFiles" | "EditProject" => {
            let pid = vars
                .id
                .as_deref()
                .or(vars.project_id.as_deref())
                .unwrap_or("");
            let Some(stub) = get_stub(&state, pid).await else {
                return (
                    StatusCode::OK,
                    Json(json!({ "data": { "project": null }, "errors": [{ "message": "You don't have access to this project." }] })),
                )
                    .into_response();
            };
            if stub.owner_id != user.id {
                return (
                    StatusCode::OK,
                    Json(json!({ "data": { "project": null }, "errors": [{ "message": "You don't have access to this project." }] })),
                )
                    .into_response();
            }
            if let Some(cached) = state.index.get_doc_cached(pid) {
                return json_bytes_response(cached);
            }
            let raw = state
                .db
                .get_project_data(pid)
                .await
                .ok()
                .flatten()
                .unwrap_or_else(|| "{}".to_string());
            let trimmed = raw.trim();
            let mut out = Vec::with_capacity(trimmed.len() + 64);
            out.extend_from_slice(br#"{"data":{"project":"#);
            if let Some(rest) = trimmed.strip_prefix('{') {
                if !trimmed.contains("\"__typename\"") {
                    out.extend_from_slice(br#"{"__typename":"Project""#);
                    if !rest.trim_start().starts_with('}') {
                        out.push(b',');
                    }
                    out.extend_from_slice(rest.as_bytes());
                } else {
                    out.extend_from_slice(trimmed.as_bytes());
                }
            } else {
                out.extend_from_slice(trimmed.as_bytes());
            }
            out.extend_from_slice(b"}}");
            let bytes = Bytes::from(out);
            state
                .index
                .put_doc_cached(CompactString::from(pid), bytes.clone());
            json_bytes_response(bytes)
        }
        "RenameProject" => {
            let pid = vars
                .id
                .as_deref()
                .or(vars.project_id.as_deref())
                .unwrap_or("");
            let new_name = vars.name.as_deref().unwrap_or("").trim();
            if new_name.is_empty() {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": "Project name cannot be empty." }] })),
                )
                    .into_response();
            }
            let Some(stub) = get_stub(&state, pid).await else {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": "You do not have access to this project." }] })),
                )
                    .into_response();
            };
            if stub.owner_id != user.id {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": "You do not have access to this project." }] })),
                )
                    .into_response();
            }
            let now_ms = chrono::Utc::now().timestamp_millis();
            let raw = state
                .db
                .get_project_data(pid)
                .await
                .ok()
                .flatten()
                .unwrap_or_else(|| "{}".to_string());
            let mut doc: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
            if let Some(obj) = doc.as_object_mut() {
                obj.insert("name".to_string(), json!(new_name));
                obj.insert("modified".to_string(), json!(now_ms));
            }
            let updated_json = serde_json::to_string(&doc).unwrap_or_else(|_| raw);
            let _ = state
                .db
                .save_project_data(pid, new_name, now_ms, &updated_json)
                .await;
            state.index.invalidate_doc(pid);
            let mut next_stub = (*stub).clone();
            next_stub.name = CompactString::from(new_name);
            next_stub.modified = now_ms;
            state.index.insert_stub(next_stub);
            (
                StatusCode::OK,
                Json(json!({ "data": { "renameProject": { "__typename": "Project", "id": pid, "name": new_name, "modified": now_ms } } })),
            )
                .into_response()
        }
        "CreateProject" => {
            let name = vars
                .name
                .as_deref()
                .unwrap_or("Untitled")
                .to_string();
            let pid = gen_id("p_");
            let now_ms = chrono::Utc::now().timestamp_millis();
            let owner_json = serde_json::to_string(&json!({ "id": user.id, "name": user.name })).unwrap();
            let summary = serde_json::to_string(&json!({ "access": "private", "folder": null, "thumbnail": null, "packages": [] })).unwrap();
            let data = serde_json::to_string(&json!({
                "id": pid,
                "name": name,
                "created": now_ms,
                "modified": now_ms,
                "owner": { "id": user.id, "name": user.name },
                "files": [{ "id": gen_id("f_"), "name": "main.typ", "type": "typst", "size": 0 }],
                "comments": []
            }))
            .unwrap();
            let stub = ProjectStub {
                id: CompactString::from(pid.as_str()),
                owner_id: user.id.clone(),
                folder_id: None,
                name: CompactString::from(name.as_str()),
                created: now_ms,
                modified: now_ms,
                position: 0,
                size: 0,
                deleted: false,
                summary: Some(summary.into_boxed_str()),
            };
            if let Err(e) = state.db.insert_project(&stub, &owner_json, &data).await {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": e.to_string() }] })),
                )
                    .into_response();
            }
            state.index.insert_stub(stub);
            state.metrics.projects_total.inc();
            (
                StatusCode::OK,
                Json(json!({ "data": { "createProject": { "__typename": "Project", "id": pid, "name": name, "created": now_ms, "modified": now_ms } } })),
            )
                .into_response()
        }
        "DeleteProject" => {
            let pid = vars
                .id
                .as_deref()
                .or(vars.project_id.as_deref())
                .unwrap_or("");
            let Some(stub) = get_stub(&state, pid).await else {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": "You do not have access to this project." }] })),
                )
                    .into_response();
            };
            if stub.owner_id != user.id {
                return (
                    StatusCode::OK,
                    Json(json!({ "errors": [{ "message": "You do not have access to this project." }] })),
                )
                    .into_response();
            }
            let now_ms = chrono::Utc::now().timestamp_millis();
            let _ = state.db.soft_delete_project(pid, now_ms).await;
            state.index.remove_stub(pid);
            state.metrics.projects_total.dec();
            (
                StatusCode::OK,
                Json(json!({ "data": { "deleteProject": true } })),
            )
                .into_response()
        }
        "AccountSettings" => (
            StatusCode::OK,
            Json(json!({
                "data": {
                    "user": {
                        "__typename": "User",
                        "id": user.id,
                        "name": user.name,
                        "email": user.email,
                        "avatar": user.avatar,
                    }
                }
            })),
        )
            .into_response(),
        _ => (
            StatusCode::OK,
            Json(json!({ "errors": [{ "message": format!("Unknown operation: {op}") }] })),
        )
            .into_response(),
    }
}
