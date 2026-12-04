use crate::index::UserInfo;
use crate::state::AppState;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use rand::RngCore;
use scrypt::{scrypt, Params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use subtle::ConstantTimeEq;

#[inline]
pub fn sha256_bytes(input: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hasher.finalize().into()
}

pub fn sha256_hex(input: &str) -> String {
    hex::encode(sha256_bytes(input))
}

pub fn gen_id(prefix: &str) -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let encoded = base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes);
    format!("{prefix}{encoded}")
}

pub fn hash_password(password: &str) -> (String, String) {
    let mut salt_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt_bytes);
    let salt_hex = hex::encode(salt_bytes);
    let params = Params::new(14, 8, 1, 64).expect("valid scrypt params");
    let mut out = [0u8; 64];
    scrypt(password.as_bytes(), salt_hex.as_bytes(), &params, &mut out)
        .expect("scrypt hashing");
    (hex::encode(out), salt_hex)
}

pub fn verify_password(password: &str, hash_hex: &str, salt_hex: &str) -> bool {
    let Ok(expected) = hex::decode(hash_hex) else {
        return false;
    };
    let params = Params::new(14, 8, 1, expected.len()).unwrap_or_else(|_| Params::recommended());
    let mut candidate = vec![0u8; expected.len()];
    if scrypt(
        password.as_bytes(),
        salt_hex.as_bytes(),
        &params,
        &mut candidate,
    )
    .is_err()
    {
        return false;
    }
    bool::from(candidate.ct_eq(&expected))
}

#[inline]
pub fn extract_session_token<'a>(headers: &'a HeaderMap, primary_cookie: &str) -> Option<&'a str> {
    if let Some(cookie_hdr) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_hdr.split(';') {
            let part = part.trim();
            if let Some((k, v)) = part.split_once('=') {
                let k = k.trim();
                if k == primary_cookie || k == "typst-session" || k == "__Http-typst-session" {
                    let val = v.trim();
                    if !val.is_empty() {
                        return Some(val);
                    }
                }
            }
        }
    }
    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(tok) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            let t = tok.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    None
}

#[inline]
pub async fn resolve_user(state: &AppState, headers: &HeaderMap) -> Option<Arc<UserInfo>> {
    let token = extract_session_token(headers, &state.config.cookie_name)?;
    let digest = sha256_bytes(token);
    if let Some(u) = state.index.get_session_cached(&digest) {
        return Some(u);
    }
    let token_hash = hex::encode(digest);
    if let Ok(Some((user, expires_ms))) = state.db.resolve_session(&token_hash).await {
        let arc = Arc::new(user);
        state
            .index
            .put_session_cached(digest, arc.clone(), expires_ms);
        return Some(arc);
    }
    None
}

fn build_set_cookie(state: &AppState, token: &str, max_age_secs: i64) -> String {
    let secure = if state.config.app_origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    format!(
        "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{}",
        state.config.cookie_name, token, max_age_secs, secure
    )
}

#[derive(Deserialize)]
pub struct SetupReq {
    pub name: String,
    pub email: String,
    pub password: String,
}

#[derive(Deserialize)]
pub struct SigninReq {
    pub email: String,
    pub password: String,
}

#[derive(Serialize)]
struct AuthUserJson<'a> {
    id: &'a str,
    name: &'a str,
    email: &'a str,
    avatar: Option<&'a str>,
    #[serde(rename = "isAdmin")]
    is_admin: bool,
}

pub async fn handle_setup(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SetupReq>,
) -> impl IntoResponse {
    if state.db.count_users().await.unwrap_or(1) > 0 {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": { "code": "ALREADY_SETUP", "message": "Setup already completed." } })),
        )
            .into_response();
    }
    let user_id = gen_id("u_");
    let sess_id = gen_id("s_");
    let token = gen_id("tok_");
    let token_hash = sha256_hex(&token);
    let (pw_hash, pw_salt) = tokio::task::spawn_blocking(move || hash_password(&body.password))
        .await
        .unwrap();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let expires_ms = now_ms + 30 * 86_400_000;

    if let Err(e) = state
        .db
        .create_user_and_session(
            &user_id,
            &body.name,
            &body.email,
            &pw_hash,
            &pw_salt,
            true,
            &sess_id,
            &token_hash,
            now_ms,
            expires_ms,
        )
        .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": { "code": "DB_ERROR", "message": e.to_string() } })),
        )
            .into_response();
    }

    let cookie = build_set_cookie(&state, &token, 30 * 86_400);
    (
        StatusCode::CREATED,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({
            "user": AuthUserJson {
                id: &user_id,
                name: &body.name,
                email: &body.email,
                avatar: None,
                is_admin: true,
            }
        })),
    )
        .into_response()
}

pub async fn handle_signin(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SigninReq>,
) -> impl IntoResponse {
    let found = state.db.find_user_for_login(&body.email).await.ok().flatten();
    let Some((user, pw_hash, pw_salt)) = found else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": { "code": "INVALID_CREDENTIALS", "message": "Invalid email or password." } })),
        )
            .into_response();
    };
    if user.disabled {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": { "code": "ACCOUNT_DISABLED", "message": "Account disabled." } })),
        )
            .into_response();
    }
    let pw = body.password.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&pw, &pw_hash, &pw_salt))
        .await
        .unwrap_or(false);
    if !ok {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": { "code": "INVALID_CREDENTIALS", "message": "Invalid email or password." } })),
        )
            .into_response();
    }

    let sess_id = gen_id("s_");
    let token = gen_id("tok_");
    let digest = sha256_bytes(&token);
    let token_hash = hex::encode(digest);
    let now_ms = chrono::Utc::now().timestamp_millis();
    let expires_ms = now_ms + 30 * 86_400_000;
    let _ = state
        .db
        .insert_session(&sess_id, &user.id, &token_hash, now_ms, expires_ms)
        .await;
    let arc_user = Arc::new(user.clone());
    state
        .index
        .put_session_cached(digest, arc_user, expires_ms);

    let cookie = build_set_cookie(&state, &token, 30 * 86_400);
    (
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({
            "user": AuthUserJson {
                id: &user.id,
                name: &user.name,
                email: &user.email,
                avatar: user.avatar.as_deref(),
                is_admin: user.is_admin,
            }
        })),
    )
        .into_response()
}

pub async fn handle_signup(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SetupReq>,
) -> impl IntoResponse {
    if body.password.len() < 8 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": { "code": "WEAK_PASSWORD", "message": "Password must be at least 8 characters." } })),
        )
            .into_response();
    }
    let user_id = gen_id("u_");
    let sess_id = gen_id("s_");
    let token = gen_id("tok_");
    let token_hash = sha256_hex(&token);
    let (pw_hash, pw_salt) = tokio::task::spawn_blocking(move || hash_password(&body.password))
        .await
        .unwrap();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let expires_ms = now_ms + 30 * 86_400_000;

    if let Err(e) = state
        .db
        .create_user_and_session(
            &user_id,
            &body.name,
            &body.email,
            &pw_hash,
            &pw_salt,
            false,
            &sess_id,
            &token_hash,
            now_ms,
            expires_ms,
        )
        .await
    {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": { "code": "SIGNUP_FAILED", "message": e.to_string() } })),
        )
            .into_response();
    }

    let cookie = build_set_cookie(&state, &token, 30 * 86_400);
    (
        StatusCode::CREATED,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({
            "user": AuthUserJson {
                id: &user_id,
                name: &body.name,
                email: &body.email,
                avatar: None,
                is_admin: false,
            }
        })),
    )
        .into_response()
}

pub async fn handle_signout(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Some(token) = extract_session_token(&headers, &state.config.cookie_name) {
        let digest = sha256_bytes(token);
        state.index.invalidate_session(&digest);
        let _ = state.db.delete_session(&hex::encode(digest)).await;
    }
    let cookie = build_set_cookie(&state, "", 0);
    (
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({ "ok": true })),
    )
}

pub async fn handle_me(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    match resolve_user(&state, &headers).await {
        Some(user) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "user": AuthUserJson {
                    id: &user.id,
                    name: &user.name,
                    email: &user.email,
                    avatar: user.avatar.as_deref(),
                    is_admin: user.is_admin,
                }
            })),
        )
            .into_response(),
        None => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": { "code": "UNAUTHORIZED", "message": "Not signed in." } })),
        )
            .into_response(),
    }
}
