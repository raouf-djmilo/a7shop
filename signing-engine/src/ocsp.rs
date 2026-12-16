//! Real Apple OCSP & Provisioning Profile Deep Inspector (`signing-engine/src/ocsp.rs`)
//!
//! Performs genuine cryptographic inspection:
//! 1. Parses Apple `.p12` (supporting both modern AES-256 and legacy Apple Keychain RC2/3DES via `-legacy`),
//!    verifying password, extracting leaf X.509 cert, CN, OU (Team ID), SHA-1 fingerprint, Expiry, and AIA OCSP URL.
//! 2. Sends a live binary DER OCSP request directly to Apple's AIA responder (`ocsp.apple.com`)
//!    using the matching Apple WWDR intermediate certificate (`G3` / `G4` / `G6`), returning exact
//!    `valid` (Good), `revoked` (+ revocation timestamp & reason), `expired`, or `unknown`.
//! 3. Parses Apple `.mobileprovision` CMS envelope + XML plist to inspect Team Name, Entitlements,
//!    SHA-1 cert-to-profile match (`DeveloperCertificates`), and whether the user's UDID is
//!    present inside `ProvisionedDevices`.

use std::path::Path;

use axum::{body::Bytes, extract::State, http::StatusCode, response::IntoResponse, Json};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::{DateTime, Utc};
use plist::Value as PlistValue;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::{Digest, Sha1};
use tempfile::TempDir;
use tokio::{fs, process::Command};

use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcspCheckRequest {
    pub telegram_id: i64,
    #[serde(default)]
    pub expected_udid: Option<String>,
    #[serde(default)]
    pub p12_base64: Option<String>,
    #[serde(default)]
    pub mobileprovision_base64: Option<String>,
    #[serde(default)]
    pub p12_r2_key: Option<String>,
    #[serde(default)]
    pub mobileprovision_r2_key: Option<String>,
    #[serde(default)]
    pub p12_password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcspCheckResponse {
    pub status: String, // "valid" | "revoked" | "expired" | "unknown"
    pub revocation_time: Option<String>,
    pub revocation_reason: Option<String>,
    pub common_name: String,
    pub team_name: Option<String>,
    pub team_id: String,
    pub sha1_fingerprint: String,
    pub password_valid: bool,
    pub cert_matches_profile: Option<bool>,
    pub udid_matched: Option<bool>,
    pub provisions_all_devices: bool,
    pub provisioned_udid_count: usize,
    pub entitlements: Vec<String>,
    pub days_remaining: i64,
    pub expires_at: String,
    pub checked_at: String,
}

#[derive(Debug, Default)]
pub struct ParsedProvisioningProfile {
    pub team_name: Option<String>,
    pub team_id: Option<String>,
    pub expiration_date: Option<DateTime<Utc>>,
    pub cert_sha1s: Vec<String>,
    pub provisioned_devices: Vec<String>,
    pub provisions_all_devices: bool,
    pub entitlements: Vec<String>,
}

/// Extract & parse an Apple `.mobileprovision` CMS file into structured metadata.
pub async fn parse_mobileprovision(path: &Path) -> Result<ParsedProvisioningProfile, String> {
    let raw = fs::read(path)
        .await
        .map_err(|e| format!("Failed to read mobileprovision: {e}"))?;

    // Extract the embedded `<plist ...>...</plist>` XML slice directly from CMS/PKCS#7 bytes
    let raw_latin1: String = raw.iter().map(|&b| b as char).collect();
    let start = raw_latin1
        .find("<?xml")
        .or_else(|| raw_latin1.find("<plist"))
        .ok_or_else(|| "Invalid .mobileprovision: missing embedded plist XML".to_string())?;
    let end_tag = "</plist>";
    let end = raw_latin1
        .find(end_tag)
        .ok_or_else(|| "Invalid .mobileprovision: unterminated plist XML".to_string())?;

    let xml_slice = &raw_latin1[start..end + end_tag.len()];
    let plist_val = PlistValue::from_reader_xml(xml_slice.as_bytes())
        .map_err(|e| format!("Failed to parse mobileprovision plist: {e}"))?;

    let dict = plist_val
        .as_dictionary()
        .ok_or_else(|| "Provisioning profile plist root is not a dictionary".to_string())?;

    let mut out = ParsedProvisioningProfile::default();

    out.team_name = dict
        .get("TeamName")
        .and_then(|v| v.as_string())
        .map(|s| s.to_string());

    out.team_id = dict
        .get("TeamIdentifier")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.as_string())
        .map(|s| s.to_string());

    out.expiration_date = dict
        .get("ExpirationDate")
        .and_then(|v| v.as_date())
        .map(|d| DateTime::<Utc>::from(std::time::SystemTime::from(d)));

    out.provisions_all_devices = dict
        .get("ProvisionsAllDevices")
        .and_then(|v| v.as_boolean())
        .unwrap_or(false);

    if let Some(devices) = dict.get("ProvisionedDevices").and_then(|v| v.as_array()) {
        for dev in devices {
            if let Some(s) = dev.as_string() {
                out.provisioned_devices.push(s.trim().to_string());
            }
        }
    }

    // Compute uppercase hex SHA-1 of every DER certificate in `DeveloperCertificates`
    if let Some(certs) = dict
        .get("DeveloperCertificates")
        .and_then(|v| v.as_array())
    {
        for cert in certs {
            if let Some(der_bytes) = cert.as_data() {
                let mut hasher = Sha1::new();
                hasher.update(der_bytes);
                let digest = hasher.finalize();
                out.cert_sha1s.push(hex::encode_upper(digest));
            }
        }
    }

    // Translate key Apple entitlements into crisp user-facing capabilities
    if let Some(ent) = dict.get("Entitlements").and_then(|v| v.as_dictionary()) {
        if ent.contains_key("aps-environment") {
            out.entitlements.push("Push Notifications".to_string());
        }
        if ent.contains_key("com.apple.security.application-groups") {
            out.entitlements.push("App Groups".to_string());
        }
        if ent.contains_key("com.apple.developer.kernel.increased-memory-limit") {
            out.entitlements.push("Increased Memory".to_string());
        }
        if ent.contains_key("com.apple.developer.icloud-container-identifiers")
            || ent.contains_key("com.apple.developer.icloud-services")
        {
            out.entitlements.push("iCloud".to_string());
        }
        if ent.contains_key("com.apple.developer.applesignin") {
            out.entitlements.push("Sign in with Apple".to_string());
        }
        if ent.contains_key("com.apple.developer.carplay-audio")
            || ent.contains_key("com.apple.developer.carplay-messaging")
        {
            out.entitlements.push("CarPlay".to_string());
        }
        if ent.contains_key("com.apple.developer.associated-domains") {
            out.entitlements.push("Associated Domains".to_string());
        }
    }

    Ok(out)
}

/// POST /v1/ocsp/check
pub async fn handle_ocsp_check(
    State(state): State<AppState>,
    Json(req): Json<OcspCheckRequest>,
) -> impl IntoResponse {
    tracing::info!(telegram_id = req.telegram_id, "Running real Apple OCSP & Provisioning check");

    let Ok(workdir) = TempDir::with_prefix("a7ocsp-") else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to create inspection workspace" })),
        )
            .into_response();
    };

    let p12_path = workdir.path().join("cert.p12");
    let leaf_pem_path = workdir.path().join("leaf.pem");
    let prov_path = workdir.path().join("profile.mobileprovision");

    // 1. Load `.p12` bytes (either inline base64 or streamed from R2 Vault)
    if let Some(b64) = req.p12_base64.as_deref().filter(|s| !s.is_empty()) {
        let Ok(bytes) = B64.decode(b64) else {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Invalid base64 .p12 payload" })))
                .into_response();
        };
        if let Err(err) = fs::write(&p12_path, bytes).await {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": err.to_string() })))
                .into_response();
        }
    } else if let Some(r2_key) = req.p12_r2_key.as_deref().filter(|s| !s.is_empty()) {
        if let Err(err) = state.r2.stream_to_file(r2_key, &p12_path).await {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
        }
    } else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Missing .p12 certificate" })))
            .into_response();
    }

    // 2. Load optional `.mobileprovision`
    let mut has_prov = false;
    if let Some(b64) = req.mobileprovision_base64.as_deref().filter(|s| !s.is_empty()) {
        if let Ok(bytes) = B64.decode(b64) {
            if fs::write(&prov_path, bytes).await.is_ok() {
                has_prov = true;
            }
        }
    } else if let Some(r2_key) = req.mobileprovision_r2_key.as_deref().filter(|s| !s.is_empty()) {
        if state.r2.stream_to_file(r2_key, &prov_path).await.is_ok() {
            has_prov = true;
        }
    }

    // 3. Extract leaf certificate from `.p12` (tries standard OpenSSL 3 first, then `-legacy` for Apple RC2/3DES)
    if let Err(err) = extract_leaf_pem(&p12_path, &leaf_pem_path, &req.p12_password).await {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": err, "passwordValid": false })),
        )
            .into_response();
    }

    // 4. Inspect X.509 metadata (CN, OU/Team ID, SHA-1, expiry, AIA OCSP URI)
    let x509_meta = match inspect_leaf_x509(&leaf_pem_path).await {
        Ok(meta) => meta,
        Err(err) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": err })),
            )
                .into_response();
        }
    };

    // 5. Perform live binary DER OCSP request to Apple's AIA OCSP responder
    let (mut ocsp_status, revocation_time, revocation_reason) =
        query_apple_ocsp(&leaf_pem_path, &x509_meta.ocsp_uri, &state.config.wwdr_dir).await;

    let now = Utc::now();
    let days_remaining = x509_meta
        .expires_at
        .map(|exp| (exp - now).num_days())
        .unwrap_or(0);

    if let Some(exp) = x509_meta.expires_at {
        if exp < now && ocsp_status != "revoked" {
            ocsp_status = "expired".to_string();
        }
    }

    // 6. Inspect `.mobileprovision` if provided (SHA-1 cert match + UDID match + entitlements)
    let mut team_name = None;
    let mut cert_matches_profile = None;
    let mut udid_matched = None;
    let mut provisions_all_devices = false;
    let mut provisioned_udid_count = 0usize;
    let mut entitlements = Vec::new();
    let mut team_id = x509_meta.team_id.clone();

    if has_prov {
        if let Ok(prov) = parse_mobileprovision(&prov_path).await {
            team_name = prov.team_name;
            if team_id == "UNKNOWN" {
                if let Some(tid) = prov.team_id {
                    team_id = tid;
                }
            }
            provisions_all_devices = prov.provisions_all_devices;
            provisioned_udid_count = prov.provisioned_devices.len();
            entitlements = prov.entitlements;

            cert_matches_profile = Some(
                prov.cert_sha1s
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&x509_meta.sha1_fingerprint)),
            );

            if let Some(expected) = req.expected_udid.as_deref().filter(|u| !u.trim().is_empty()) {
                udid_matched = Some(
                    prov.provisions_all_devices
                        || prov
                            .provisioned_devices
                            .iter()
                            .any(|d| d.eq_ignore_ascii_case(expected.trim())),
                );
            }
        }
    }

    drop(workdir);

    (
        StatusCode::OK,
        Json(OcspCheckResponse {
            status: ocsp_status,
            revocation_time,
            revocation_reason,
            common_name: x509_meta.common_name,
            team_name,
            team_id,
            sha1_fingerprint: x509_meta.sha1_fingerprint,
            password_valid: true,
            cert_matches_profile,
            udid_matched,
            provisions_all_devices,
            provisioned_udid_count,
            entitlements,
            days_remaining,
            expires_at: x509_meta
                .expires_at
                .map(|d| d.to_rfc3339())
                .unwrap_or_else(|| now.to_rfc3339()),
            checked_at: now.to_rfc3339(),
        }),
    )
        .into_response()
}

/// POST /v1/certs/verify-and-ingest — Wholesale Certificate Quality Gate
/// Strictly verifies `.p12` password, SHA-1 cert-to-profile match, user UDID membership in
/// `ProvisionedDevices`, and live Apple OCSP `Good` status BEFORE uploading the verified pair
/// to Cloudflare R2 under `jobs/certs/{telegramId}/{certUuid}/`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyAndIngestRequest {
    pub telegram_id: i64,
    pub expected_udid: String,
    #[serde(default)]
    pub p12_base64: Option<String>,
    #[serde(default)]
    pub p12_url: Option<String>,
    #[serde(default)]
    pub mobileprovision_base64: Option<String>,
    #[serde(default)]
    pub mobileprovision_url: Option<String>,
    #[serde(default)]
    pub p12_password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyAndIngestResponse {
    pub verified: bool,
    pub cert_uuid: String,
    pub p12_key: String,
    pub prov_key: String,
    pub team_name: String,
    pub team_id: String,
    pub common_name: String,
    pub sha1_fingerprint: String,
    pub entitlements: Vec<String>,
    pub provisioned_udid_count: usize,
    pub udid_matched: bool,
    pub expires_at: String,
    pub ocsp_status: String,
}

pub async fn handle_verify_and_ingest(
    State(state): State<AppState>,
    Json(req): Json<VerifyAndIngestRequest>,
) -> impl IntoResponse {
    if req.expected_udid.trim().len() < 20 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "verified": false, "error": "Invalid expectedUdid" })),
        )
            .into_response();
    }

    let Ok(workdir) = TempDir::with_prefix("a7gate-") else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "verified": false, "error": "Failed to allocate temp workspace" })),
        )
            .into_response();
    };

    let p12_path = workdir.path().join("cert.p12");
    let leaf_pem_path = workdir.path().join("leaf.pem");
    let prov_path = workdir.path().join("profile.mobileprovision");

    if let Err(err) = load_b64_or_https(
        &state.http,
        req.p12_base64.as_deref(),
        req.p12_url.as_deref(),
        &p12_path,
        "p12",
    )
    .await
    {
        return (StatusCode::BAD_REQUEST, Json(json!({ "verified": false, "error": err })))
            .into_response();
    }

    if let Err(err) = load_b64_or_https(
        &state.http,
        req.mobileprovision_base64.as_deref(),
        req.mobileprovision_url.as_deref(),
        &prov_path,
        "mobileprovision",
    )
    .await
    {
        return (StatusCode::BAD_REQUEST, Json(json!({ "verified": false, "error": err })))
            .into_response();
    }

    // 1. Verify `.p12` password & extract leaf certificate
    if let Err(err) = extract_leaf_pem(&p12_path, &leaf_pem_path, &req.p12_password).await {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "verified": false, "code": "P12_DECRYPT_FAILED", "error": err })),
        )
            .into_response();
    }

    // 2. Parse leaf X.509 metadata
    let x509_meta = match inspect_leaf_x509(&leaf_pem_path).await {
        Ok(m) => m,
        Err(err) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "verified": false, "code": "X509_INVALID", "error": err })),
            )
                .into_response();
        }
    };

    // 3. Parse `.mobileprovision` and enforce SHA-1 cert match + UDID match
    let prov = match parse_mobileprovision(&prov_path).await {
        Ok(p) => p,
        Err(err) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "verified": false, "code": "PROVISIONING_INVALID", "error": err })),
            )
                .into_response();
        }
    };

    let cert_matches_profile = prov
        .cert_sha1s
        .iter()
        .any(|s| s.eq_ignore_ascii_case(&x509_meta.sha1_fingerprint));
    if !cert_matches_profile {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "verified": false,
                "code": "CERT_PROFILE_MISMATCH",
                "error": "Quality Gate rejected: .p12 SHA-1 does not match .mobileprovision DeveloperCertificates"
            })),
        )
            .into_response();
    }

    let udid_matched = prov.provisions_all_devices
        || prov
            .provisioned_devices
            .iter()
            .any(|d| d.eq_ignore_ascii_case(req.expected_udid.trim()));
    if !udid_matched {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "verified": false,
                "code": "UDID_NOT_IN_PROFILE",
                "error": "Quality Gate rejected: user's iPhone UDID is not included in .mobileprovision"
            })),
        )
            .into_response();
    }

    // 4. Enforce live Apple OCSP check === Good & non-expired
    let now = Utc::now();
    if let Some(exp) = x509_meta.expires_at {
        if exp <= now {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "verified": false,
                    "code": "CERT_EXPIRED",
                    "error": "Quality Gate rejected: certificate is already expired"
                })),
            )
                .into_response();
        }
    }

    let (ocsp_status, rev_time, rev_reason) =
        query_apple_ocsp(&leaf_pem_path, &x509_meta.ocsp_uri, &state.config.wwdr_dir).await;
    if ocsp_status != "valid" {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "verified": false,
                "code": "OCSP_NOT_GOOD",
                "ocspStatus": ocsp_status,
                "revocationTime": rev_time,
                "revocationReason": rev_reason,
                "error": format!("Quality Gate rejected: Apple OCSP status is '{}'", ocsp_status)
            })),
        )
            .into_response();
    }

    // 5. Upload verified pair to Cloudflare R2 under `jobs/certs/{telegramId}/{certUuid}/`
    let cert_uuid = uuid::Uuid::new_v4().to_string();
    let p12_key = format!("jobs/certs/{}/{}/cert.p12", req.telegram_id, cert_uuid);
    let prov_key = format!(
        "jobs/certs/{}/{}/profile.mobileprovision",
        req.telegram_id, cert_uuid
    );

    if let Err(err) = state
        .r2
        .upload_file(&p12_key, &p12_path, "application/x-pkcs12")
        .await
    {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "verified": false, "error": err.to_string() })),
        )
            .into_response();
    }

    if let Err(err) = state
        .r2
        .upload_file(&prov_key, &prov_path, "application/octet-stream")
        .await
    {
        state.r2.delete_key_best_effort(&p12_key).await;
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "verified": false, "error": err.to_string() })),
        )
            .into_response();
    }

    let team_id = if x509_meta.team_id != "UNKNOWN" {
        x509_meta.team_id
    } else {
        prov.team_id.unwrap_or_else(|| "APPLE".to_string())
    };
    let team_name = prov
        .team_name
        .unwrap_or_else(|| x509_meta.common_name.clone());
    let expires_at = x509_meta
        .expires_at
        .or(prov.expiration_date)
        .unwrap_or_else(|| now + chrono::Duration::days(365))
        .to_rfc3339();

    drop(workdir);

    (
        StatusCode::OK,
        Json(VerifyAndIngestResponse {
            verified: true,
            cert_uuid,
            p12_key,
            prov_key,
            team_name,
            team_id,
            common_name: x509_meta.common_name,
            sha1_fingerprint: x509_meta.sha1_fingerprint,
            entitlements: prov.entitlements,
            provisioned_udid_count: prov.provisioned_devices.len(),
            udid_matched: true,
            expires_at,
            ocsp_status: "valid".to_string(),
        }),
    )
        .into_response()
}

async fn load_b64_or_https(
    http: &reqwest::Client,
    b64: Option<&str>,
    url: Option<&str>,
    dest: &Path,
    label: &str,
) -> Result<(), String> {
    if let Some(encoded) = b64.filter(|s| !s.trim().is_empty()) {
        let bytes = B64
            .decode(encoded.trim())
            .map_err(|_| format!("Invalid base64 {label} payload"))?;
        fs::write(dest, bytes)
            .await
            .map_err(|e| format!("Failed writing {label}: {e}"))?;
        return Ok(());
    }

    if let Some(u) = url.filter(|s| s.starts_with("https://")) {
        let lower = u.to_lowercase();
        if lower.contains("://localhost") || lower.contains("://127.") || lower.contains("://169.254.") {
            return Err(format!("Forbidden private URL for {label}"));
        }
        let resp = http
            .get(u)
            .send()
            .await
            .map_err(|e| format!("Failed downloading {label}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Supplier {label} download returned HTTP {}", resp.status()));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading {label} response: {e}"))?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(format!("{label} exceeds 2 MiB maximum size"));
        }
        fs::write(dest, &bytes)
            .await
            .map_err(|e| format!("Failed saving {label}: {e}"))?;
        return Ok(());
    }

    Err(format!("Missing {label} (provide base64 or HTTPS URL)"))
}

/// POST /v1/profile/sign — Optional CMS/PKCS#7 `.mobileconfig` signer using SSL cert/key
/// so iOS Settings shows green "Verified" badge when installing the UDID profile.
pub async fn handle_sign_mobileconfig(
    State(state): State<AppState>,
    body: Bytes,
) -> impl IntoResponse {
    let (Some(cert_path), Some(key_path)) = (
        state.config.profile_cert_path.as_deref(),
        state.config.profile_key_path.as_deref(),
    ) else {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({ "error": "PROFILE_CERT_PATH / PROFILE_KEY_PATH not configured" })),
        )
            .into_response();
    };

    let Ok(workdir) = TempDir::with_prefix("a7mc-") else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Temp workspace failed").into_response();
    };
    let in_path = workdir.path().join("unsigned.mobileconfig");
    let out_path = workdir.path().join("signed.mobileconfig");

    if fs::write(&in_path, &body).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Write failed").into_response();
    }

    let mut cmd = Command::new("openssl");
    cmd.args(["smime", "-sign", "-nodetach", "-outform", "DER"])
        .arg("-in")
        .arg(&in_path)
        .arg("-out")
        .arg(&out_path)
        .arg("-signer")
        .arg(cert_path)
        .arg("-inkey")
        .arg(key_path);

    if let Some(chain_path) = state.config.profile_chain_path.as_deref() {
        cmd.arg("-certfile").arg(chain_path);
    }

    match cmd.output().await {
        Ok(out) if out.status.success() => match fs::read(&out_path).await {
            Ok(signed_der) => (
                StatusCode::OK,
                [("Content-Type", "application/x-apple-aspen-config")],
                signed_der,
            )
                .into_response(),
            Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Read signed profile failed").into_response(),
        },
        _ => (StatusCode::INTERNAL_SERVER_ERROR, "CMS profile signing failed").into_response(),
    }
}

async fn extract_leaf_pem(p12_path: &Path, out_pem: &Path, password: &str) -> Result<(), String> {
    let pass_arg = format!("pass:{password}");

    for extra_args in [vec![], vec!["-legacy"]] {
        let mut cmd = Command::new("openssl");
        cmd.arg("pkcs12")
            .args(&extra_args)
            .arg("-in")
            .arg(p12_path)
            .arg("-passin")
            .arg(&pass_arg)
            .args(["-clcerts", "-nokeys", "-out"])
            .arg(out_pem);

        if let Ok(out) = cmd.output().await {
            if out.status.success() {
                return Ok(());
            }
        }
    }

    Err("Invalid .p12 file or incorrect certificate password.".to_string())
}

struct X509LeafMeta {
    common_name: String,
    team_id: String,
    sha1_fingerprint: String,
    expires_at: Option<DateTime<Utc>>,
    ocsp_uri: Option<String>,
}

async fn inspect_leaf_x509(leaf_pem: &Path) -> Result<X509LeafMeta, String> {
    let out = Command::new("openssl")
        .args([
            "x509",
            "-in",
            leaf_pem.to_str().unwrap_or_default(),
            "-noout",
            "-subject",
            "-enddate",
            "-fingerprint",
            "-sha1",
            "-ocsp_uri",
            "-nameopt",
            "RFC2253",
        ])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke openssl x509: {e}"))?;

    if !out.status.success() {
        return Err("Failed to parse X.509 certificate metadata".to_string());
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let mut common_name = "Apple Developer Certificate".to_string();
    let mut team_id = "UNKNOWN".to_string();
    let mut sha1_fingerprint = String::new();
    let mut expires_at = None;
    let mut ocsp_uri = None;

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(subj) = trimmed.strip_prefix("subject=") {
            for part in subj.split(',') {
                let p = part.trim();
                if let Some(cn) = p.strip_prefix("CN=") {
                    common_name = cn.to_string();
                } else if let Some(ou) = p.strip_prefix("OU=") {
                    team_id = ou.to_string();
                }
            }
        } else if let Some(fp) = trimmed
            .strip_prefix("sha1 Fingerprint=")
            .or_else(|| trimmed.strip_prefix("SHA1 Fingerprint="))
        {
            sha1_fingerprint = fp.replace(':', "").to_uppercase();
        } else if let Some(end) = trimmed.strip_prefix("notAfter=") {
            if let Ok(dt) = DateTime::parse_from_str(end.trim(), "%b %e %H:%M:%S %Y %Z") {
                expires_at = Some(dt.with_timezone(&Utc));
            }
        } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            ocsp_uri = Some(trimmed.to_string());
        }
    }

    Ok(X509LeafMeta {
        common_name,
        team_id,
        sha1_fingerprint,
        expires_at,
        ocsp_uri,
    })
}

async fn query_apple_ocsp(
    leaf_pem: &Path,
    ocsp_uri: &Option<String>,
    wwdr_dir: &str,
) -> (String, Option<String>, Option<String>) {
    let Some(uri) = ocsp_uri.as_deref() else {
        return ("unknown".to_string(), None, None);
    };

    // Try Apple WWDR G3, G4, G6 intermediates against Apple's live OCSP responder
    let candidates = ["wwdr-g3.pem", "wwdr-g4.pem", "wwdr-g6.pem", "wwdr-bundle.pem"];
    for file in candidates {
        let issuer_path = Path::new(wwdr_dir).join(file);
        if !issuer_path.exists() {
            continue;
        }

        let out = Command::new("openssl")
            .args(["ocsp", "-issuer"])
            .arg(&issuer_path)
            .arg("-cert")
            .arg(leaf_pem)
            .arg("-url")
            .arg(uri)
            .args(["-noverify", "-timeout", "8", "-resp_text"])
            .output()
            .await;

        let Ok(output) = out else { continue };
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );

        if combined.contains("Cert Status: good") || combined.contains(": good") {
            return ("valid".to_string(), None, None);
        }
        if combined.contains("Cert Status: revoked") || combined.contains(": revoked") {
            let rev_time = combined
                .lines()
                .find(|l| l.contains("Revocation Time:"))
                .map(|l| l.split("Revocation Time:").nth(1).unwrap_or("").trim().to_string());
            let rev_reason = combined
                .lines()
                .find(|l| l.contains("Revocation Reason:"))
                .map(|l| l.split("Revocation Reason:").nth(1).unwrap_or("").trim().to_string());
            return ("revoked".to_string(), rev_time, rev_reason);
        }
    }

    ("unknown".to_string(), None, None)
}
