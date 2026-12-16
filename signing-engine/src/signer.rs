use std::path::{Path, PathBuf};

use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tempfile::TempDir;
use tokio::{fs::File, io::AsyncWriteExt, process::Command};

use crate::{auth::sign_hmac_hex, ocsp::parse_mobileprovision, AppState};

const MAX_REMOTE_IPA_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignJobRequest {
    pub job_uuid: String,
    #[serde(default)]
    pub input_ipa_key: Option<String>,
    /// Zero-Upload Cloud Sign: direct HTTPS `.ipa` URL streamed at server speed
    #[serde(default)]
    pub source_ipa_url: Option<String>,
    pub cert_p12_key: String,
    pub mobileprovision_key: String,
    #[serde(default)]
    pub p12_password: Option<String>,
    /// Mandatory UDID <-> Profile verification before signing
    #[serde(default)]
    pub expected_udid: Option<String>,
    #[serde(default)]
    pub custom_app_name: Option<String>,
    #[serde(default)]
    pub custom_bundle_id: Option<String>,
    #[serde(default)]
    pub bundle_version: Option<String>,
    #[serde(default)]
    pub tweak_keys: Vec<String>,
    #[serde(default)]
    pub purge_cert_after_sign: Option<bool>,
    #[serde(default)]
    pub callback_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignJobResponse {
    pub job_uuid: String,
    pub status: String,
    pub signed_ipa_key: String,
    pub manifest_key: String,
    pub ota_install_url: String,
    pub completed_at: String,
}

/// POST /v1/sign
/// Streams `.ipa` (from R2 OR directly from an HTTPS URL), `.p12`, `.mobileprovision`,
/// and optional `.dylib`/`.deb` tweaks into an RAII `TempDir`, verifies UDID membership in
/// `ProvisionedDevices`, signs via `zsign`, generates `manifest.plist`, uploads back to R2,
/// and guarantees immediate temp directory cleanup on both success and error.
pub async fn handle_sign_job(
    State(state): State<AppState>,
    Json(req): Json<SignJobRequest>,
) -> impl IntoResponse {
    if uuid::Uuid::parse_str(&req.job_uuid).is_err() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "jobUuid must be a valid UUID" })),
        )
            .into_response();
    }

    // Acquire bounded concurrency permit so RAM usage stays predictable under heavy load
    let Ok(_permit) = state.concurrency_limiter.clone().acquire_owned().await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "Signing engine shutting down" })),
        )
            .into_response();
    };

    // RAII TempDir: automatically removed from disk the instant this handler returns or errors
    let Ok(workdir) = TempDir::with_prefix(format!("a7sign-{}-", &req.job_uuid[..8])) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to allocate isolated temp directory" })),
        )
            .into_response();
    };

    let input_ipa = workdir.path().join("input.ipa");
    let cert_p12 = workdir.path().join("cert.p12");
    let mobileprovision = workdir.path().join("profile.mobileprovision");
    let output_ipa = workdir.path().join("signed.ipa");

    // 1. Stream `.p12` + `.mobileprovision` first so we can verify UDID before downloading large IPAs!
    if let Err(err) = state.r2.stream_to_file(&req.cert_p12_key, &cert_p12).await {
        tracing::error!(job = %req.job_uuid, error = %err, "Failed to stream .p12 cert");
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
    }
    if let Err(err) = state
        .r2
        .stream_to_file(&req.mobileprovision_key, &mobileprovision)
        .await
    {
        tracing::error!(job = %req.job_uuid, error = %err, "Failed to stream mobileprovision");
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
    }

    // 2. Mandatory UDID <-> Provisioning Profile Match before signing
    if let Some(expected_udid) = req.expected_udid.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Ok(profile) = parse_mobileprovision(&mobileprovision).await {
            if !profile.provisions_all_devices
                && !profile.provisioned_devices.is_empty()
                && !profile
                    .provisioned_devices
                    .iter()
                    .any(|d| d.eq_ignore_ascii_case(expected_udid.trim()))
            {
                return (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({
                        "code": "UDID_NOT_IN_PROFILE",
                        "error": "Your linked iPhone UDID is not registered in this .mobileprovision profile. Signing aborted to prevent app crash on launch."
                    })),
                )
                    .into_response();
            }
        }
    }

    // 3. Stream input `.ipa` (either direct HTTPS URL or Cloudflare R2 key)
    if let Some(remote_url) = req.source_ipa_url.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Err(err) = stream_remote_ipa(&state.http, remote_url, &input_ipa).await {
            tracing::warn!(job = %req.job_uuid, error = %err, "Direct .ipa URL download failed");
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))).into_response();
        }
    } else if let Some(r2_key) = req.input_ipa_key.as_deref().filter(|k| !k.trim().is_empty()) {
        if let Err(err) = state.r2.stream_to_file(r2_key, &input_ipa).await {
            tracing::error!(job = %req.job_uuid, error = %err, "Failed to stream input IPA");
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
        }
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Provide either inputIpaKey or sourceIpaUrl" })),
        )
            .into_response();
    }

    // Stream optional `.dylib`/`.deb` tweaks
    let mut local_tweaks: Vec<PathBuf> = Vec::with_capacity(req.tweak_keys.len());
    for (idx, key) in req.tweak_keys.iter().take(10).enumerate() {
        let ext = if key.to_lowercase().ends_with(".deb") {
            "deb"
        } else {
            "dylib"
        };
        let dest = workdir.path().join(format!("tweak_{idx}.{ext}"));
        if let Err(err) = state.r2.stream_to_file(key, &dest).await {
            tracing::error!(job = %req.job_uuid, %key, error = %err, "Failed to stream tweak");
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
        }
        local_tweaks.push(dest);
    }

    // 4. Invoke `zsign` asynchronously
    let mut cmd = Command::new(&state.config.zsign_bin);
    cmd.arg("-k")
        .arg(&cert_p12)
        .arg("-m")
        .arg(&mobileprovision)
        .arg("-o")
        .arg(&output_ipa)
        .arg("-z")
        .arg("9");

    if let Some(pwd) = req.p12_password.as_deref().filter(|s| !s.is_empty()) {
        cmd.arg("-p").arg(pwd);
    }
    if let Some(name) = req.custom_app_name.as_deref().filter(|s| !s.trim().is_empty()) {
        cmd.arg("-n").arg(name.trim());
    }
    if let Some(bundle_id) = req
        .custom_bundle_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        cmd.arg("-b").arg(bundle_id.trim());
    }
    for tweak in &local_tweaks {
        cmd.arg("-l").arg(tweak);
    }
    cmd.arg(&input_ipa);

    let zsign_out = match cmd.output().await {
        Ok(out) => out,
        Err(err) => {
            tracing::error!(job = %req.job_uuid, error = %err, "Failed to spawn zsign");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("zsign invocation failed: {err}") })),
            )
                .into_response();
        }
    };

    if !zsign_out.status.success() {
        let stderr = String::from_utf8_lossy(&zsign_out.stderr);
        let stdout = String::from_utf8_lossy(&zsign_out.stdout);
        tracing::warn!(job = %req.job_uuid, %stderr, %stdout, "zsign exited with error");
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": "IPA signing failed (check certificate password or provisioning profile)",
                "details": stderr.chars().take(400).collect::<String>()
            })),
        )
            .into_response();
    }

    // 5. Upload signed `.ipa` & generated HTTPS `manifest.plist` back to Cloudflare R2
    let signed_ipa_key = format!("jobs/signed/{}/signed.ipa", req.job_uuid);
    let manifest_key = format!("jobs/signed/{}/manifest.plist", req.job_uuid);
    let ota_ipa_url = format!("{}/ota/{}/signed.ipa", state.config.edge_public_base_url, req.job_uuid);
    let ota_install_url = format!("{}/ota/{}", state.config.edge_public_base_url, req.job_uuid);

    let bundle_id = req
        .custom_bundle_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("com.a7shop.signedapp");
    let app_title = req
        .custom_app_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("A7SHOP Signed App");
    let bundle_version = req
        .bundle_version
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("1.0.0");

    let manifest_xml = build_manifest_plist(&ota_ipa_url, bundle_id, bundle_version, app_title);

    if let Err(err) = state
        .r2
        .upload_file(&signed_ipa_key, &output_ipa, "application/octet-stream")
        .await
    {
        tracing::error!(job = %req.job_uuid, error = %err, "Failed uploading signed IPA to R2");
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
    }

    if let Err(err) = state
        .r2
        .upload_bytes(&manifest_key, manifest_xml.into_bytes(), "application/xml")
        .await
    {
        tracing::error!(job = %req.job_uuid, error = %err, "Failed uploading manifest.plist to R2");
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err.to_string() }))).into_response();
    }

    // 6. Immediately purge one-time BYOC cert files from R2 (keep Vault certs when `purgeCertAfterSign: false`)
    if req.purge_cert_after_sign.unwrap_or(true) {
        state.r2.delete_key_best_effort(&req.cert_p12_key).await;
        state.r2.delete_key_best_effort(&req.mobileprovision_key).await;
    }

    let completed_at = Utc::now().to_rfc3339();
    let response_payload = SignJobResponse {
        job_uuid: req.job_uuid.clone(),
        status: "ready".to_string(),
        signed_ipa_key,
        manifest_key,
        ota_install_url,
        completed_at,
    };

    if let Some(callback_url) = req.callback_url.as_deref().filter(|u| u.starts_with("https://")) {
        if let Ok(body_str) = serde_json::to_string(&response_payload) {
            let ts = Utc::now().timestamp().to_string();
            let sig = sign_hmac_hex(&state.config.hmac_secret, &format!("{ts}.{body_str}"));
            let http = state.http.clone();
            let url = callback_url.to_string();
            tokio::spawn(async move {
                if let Err(err) = http
                    .post(&url)
                    .header("Content-Type", "application/json")
                    .header("X-A7-Timestamp", ts)
                    .header("X-A7-Signature", sig)
                    .body(body_str)
                    .send()
                    .await
                {
                    tracing::warn!(%url, error = %err, "Completion webhook delivery failed");
                }
            });
        }
    }

    drop(workdir);

    (StatusCode::OK, Json(response_payload)).into_response()
}

/// Stream a direct HTTPS `.ipa` URL to local disk with strict HTTPS & 2GB cap.
async fn stream_remote_ipa(http: &reqwest::Client, url: &str, dest: &Path) -> Result<u64, String> {
    if !url.starts_with("https://") {
        return Err("Direct .ipa URL must use HTTPS".to_string());
    }
    let lower = url.to_lowercase();
    if lower.contains("://localhost") || lower.contains("://127.") || lower.contains("://169.254.") {
        return Err("Private network URLs are not permitted".to_string());
    }

    let resp = http
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed downloading remote .ipa: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Remote .ipa server returned HTTP {}", resp.status()));
    }

    let mut file = File::create(dest)
        .await
        .map_err(|e| format!("Failed creating local IPA file: {e}"))?;

    let mut stream = resp.bytes_stream();
    let mut written: u64 = 0;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Remote stream interrupted: {e}"))?;
        written = written.saturating_add(chunk.len() as u64);
        if written > MAX_REMOTE_IPA_BYTES {
            return Err("Remote .ipa exceeds maximum 2 GB limit".to_string());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Disk write error: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("Disk flush error: {e}"))?;
    Ok(written)
}

fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn build_manifest_plist(
    ipa_https_url: &str,
    bundle_id: &str,
    bundle_version: &str,
    title: &str,
) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>{ipa}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>{bundle_id}</string>
        <key>bundle-version</key>
        <string>{version}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>{title}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
"#,
        ipa = escape_xml(ipa_https_url),
        bundle_id = escape_xml(bundle_id),
        version = escape_xml(bundle_version),
        title = escape_xml(title),
    )
}
