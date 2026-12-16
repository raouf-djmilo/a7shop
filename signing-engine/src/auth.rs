use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::json;
use sha2::Sha256;

use crate::AppState;

type HmacSha256 = Hmac<Sha256>;

const MAX_AUTH_BODY_BYTES: usize = 4 * 1024 * 1024; // 4 MiB cap for JSON + base64 cert payloads
const REPLAY_WINDOW_SECS: i64 = 300; // 5-minute replay tolerance

/// Compute lowercase hex HMAC-SHA256 matching `tgcloud/lib/config.js` & `edge-worker/src/lib/crypto.ts`.
pub fn sign_hmac_hex(secret: &str, message: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Constant-time verification of `{timestamp}.{raw_body}` against `X-A7-Signature`.
pub fn verify_hmac_hex(secret: &str, message: &str, provided_hex: &str) -> bool {
    let Ok(provided_bytes) = hex::decode(provided_hex.trim()) else {
        return false;
    };
    let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(message.as_bytes());
    mac.verify_slice(&provided_bytes).is_ok()
}

/// Axum middleware enforcing `X-A7-Timestamp` + `X-A7-Signature` on all `/v1/*` routes.
pub async fn hmac_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let (parts, body) = req.into_parts();

    let Some(ts_header) = parts
        .headers
        .get("X-A7-Timestamp")
        .and_then(|v| v.to_str().ok())
    else {
        return unauthorized("Missing X-A7-Timestamp header");
    };

    let Some(sig_header) = parts
        .headers
        .get("X-A7-Signature")
        .and_then(|v| v.to_str().ok())
    else {
        return unauthorized("Missing X-A7-Signature header");
    };

    let Ok(ts_val) = ts_header.parse::<i64>() else {
        return unauthorized("Invalid X-A7-Timestamp value");
    };

    let now = Utc::now().timestamp();
    if (now - ts_val).abs() > REPLAY_WINDOW_SECS {
        return unauthorized("Timestamp outside 300s replay window");
    }

    let Ok(bytes) = to_bytes(body, MAX_AUTH_BODY_BYTES).await else {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "Control payload exceeds 1 MiB limit" })),
        )
            .into_response();
    };

    let Ok(raw_body) = std::str::from_utf8(&bytes) else {
        return unauthorized("Request body must be valid UTF-8");
    };

    let canonical = format!("{ts_header}.{raw_body}");
    if !verify_hmac_hex(&state.config.hmac_secret, &canonical, sig_header) {
        return unauthorized("Invalid HMAC signature");
    }

    let reconstructed = Request::from_parts(parts, Body::from(bytes));
    next.run(reconstructed).await
}

fn unauthorized(msg: &str) -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({ "error": msg }))).into_response()
}
