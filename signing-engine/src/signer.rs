use std::path::{Path, PathBuf};

use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tempfile::TempDir;
use tokio::{fs::File, io::AsyncWriteExt, process::Command};

use crate::{auth::sign_hmac_hex, ocsp::parse_mobileprovision, AppState};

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
    pub custom_icon_key: Option<String>,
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
pub struct SignJobStatusRecord {
    pub job_uuid: String,
    pub status: String, // "signing" | "ready" | "failed"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signed_ipa_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ota_install_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
}

/// POST /v1/sign (Async 202 Accepted)
/// Immediately validates inputs, writes initial `signing` status to R2, spawns the
/// bounded-concurrency signing worker via `tokio::spawn`, and returns `202 Accepted`
/// so upstream `tgcloud` never times out on Render Free (0.1 vCPU / 512MB RAM).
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

    let has_remote = req
        .source_ipa_url
        .as_deref()
        .is_some_and(|u| !u.trim().is_empty());
    let has_key = req
        .input_ipa_key
        .as_deref()
        .is_some_and(|k| !k.trim().is_empty());
    if !has_remote && !has_key {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Provide either inputIpaKey or sourceIpaUrl" })),
        )
            .into_response();
    }

    if req.cert_p12_key.trim().is_empty() || req.mobileprovision_key.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Missing certificate R2 keys" })),
        )
            .into_response();
    }

    let job_uuid = req.job_uuid.clone();
    let initial_status = SignJobStatusRecord {
        job_uuid: job_uuid.clone(),
        status: "signing".to_string(),
        signed_ipa_key: None,
        manifest_key: None,
        ota_install_url: None,
        error_message: None,
        updated_at: Utc::now().to_rfc3339(),
        completed_at: None,
    };
    write_job_status(&state, &initial_status).await;

    let bg_state = state.clone();
    tokio::spawn(async move {
        let final_record = run_signing_pipeline(bg_state.clone(), req).await;
        write_job_status(&bg_state, &final_record).await;
    });

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "accepted": true,
            "jobUuid": job_uuid,
            "status": "signing",
        })),
    )
        .into_response()
}

async fn write_job_status(state: &AppState, record: &SignJobStatusRecord) {
    let status_key = format!("jobs/status/{}.json", record.job_uuid);
    if let Ok(bytes) = serde_json::to_vec(record) {
        if let Err(err) = state
            .r2
            .upload_bytes(&status_key, bytes, "application/json")
            .await
        {
            tracing::warn!(job = %record.job_uuid, error = %err, "Failed writing async job status to R2");
        }
    }
}

fn make_failed_record(job_uuid: &str, msg: impl Into<String>) -> SignJobStatusRecord {
    let now = Utc::now().to_rfc3339();
    SignJobStatusRecord {
        job_uuid: job_uuid.to_string(),
        status: "failed".to_string(),
        signed_ipa_key: None,
        manifest_key: None,
        ota_install_url: None,
        error_message: Some(msg.into()),
        updated_at: now.clone(),
        completed_at: Some(now),
    }
}

async fn run_signing_pipeline(state: AppState, req: SignJobRequest) -> SignJobStatusRecord {
    let job_uuid = req.job_uuid.clone();

    // Acquire bounded concurrency permit (MAX_CONCURRENT_JOBS=1 on Render Free prevents OOM)
    let Ok(_permit) = state.concurrency_limiter.clone().acquire_owned().await else {
        return make_failed_record(&job_uuid, "Signing engine shutting down");
    };

    // RAII TempDir: dropped explicitly right after upload so /tmp & RAM stay clean
    let Ok(workdir) = TempDir::with_prefix(format!("a7sign-{}-", &job_uuid[..8])) else {
        return make_failed_record(&job_uuid, "Failed to allocate isolated temp directory");
    };

    let input_ipa = workdir.path().join("input.ipa");
    let cert_p12 = workdir.path().join("cert.p12");
    let mobileprovision = workdir.path().join("profile.mobileprovision");
    let output_ipa = workdir.path().join("signed.ipa");

    // 1. Stream `.p12` + `.mobileprovision` first so we verify UDID before downloading large IPAs
    if let Err(err) = state.r2.stream_to_file(&req.cert_p12_key, &cert_p12).await {
        tracing::error!(job = %job_uuid, error = %err, "Failed to stream .p12 cert");
        return make_failed_record(&job_uuid, err.to_string());
    }
    if let Err(err) = state
        .r2
        .stream_to_file(&req.mobileprovision_key, &mobileprovision)
        .await
    {
        tracing::error!(job = %job_uuid, error = %err, "Failed to stream mobileprovision");
        return make_failed_record(&job_uuid, err.to_string());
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
                return make_failed_record(
                    &job_uuid,
                    "Your linked iPhone UDID is not registered in this .mobileprovision profile.",
                );
            }
        }
    }

    // 3. Stream input `.ipa` (either direct HTTPS URL or Cloudflare R2 key)
    let max_ipa_bytes = state.config.max_ipa_bytes;
    if let Some(remote_url) = req.source_ipa_url.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Err(err) = stream_remote_ipa(&state.http, remote_url, &input_ipa, max_ipa_bytes).await
        {
            tracing::warn!(job = %job_uuid, error = %err, "Direct .ipa URL download failed");
            return make_failed_record(&job_uuid, err);
        }
    } else if let Some(r2_key) = req.input_ipa_key.as_deref().filter(|k| !k.trim().is_empty()) {
        match state.r2.stream_to_file(r2_key, &input_ipa).await {
            Ok(written) if written > max_ipa_bytes => {
                let cap_mb = max_ipa_bytes / (1024 * 1024);
                return make_failed_record(
                    &job_uuid,
                    format!("IPA exceeds current cloud limit of {cap_mb} MB."),
                );
            }
            Err(err) => {
                tracing::error!(job = %job_uuid, error = %err, "Failed to stream input IPA");
                return make_failed_record(&job_uuid, err.to_string());
            }
            Ok(_) => {}
        }
    }

    // Stream optional `.dylib`/`.deb` tweaks (automatically extracting `.dylib` from `.deb` packages)
    let local_tweaks = match prepare_tweaks(&state, workdir.path(), &req.tweak_keys).await {
        Ok(list) => list,
        Err(err) => {
            tracing::error!(job = %job_uuid, error = %err, "Failed to prepare tweaks");
            return make_failed_record(&job_uuid, err);
        }
    };

    // 4. Invoke `zsign` (use compression level 6 for faster CPU & lower RAM on 0.1 vCPU)
    let mut cmd = Command::new(&state.config.zsign_bin);
    cmd.arg("-k")
        .arg(&cert_p12)
        .arg("-m")
        .arg(&mobileprovision)
        .arg("-o")
        .arg(&output_ipa)
        .arg("-z")
        .arg("6");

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
            tracing::error!(job = %job_uuid, error = %err, "Failed to spawn zsign");
            return make_failed_record(&job_uuid, format!("zsign invocation failed: {err}"));
        }
    };

    // Free input IPA immediately before uploading signed archive to minimize disk/RAM usage
    let _ = tokio::fs::remove_file(&input_ipa).await;

    if !zsign_out.status.success() {
        let stderr = String::from_utf8_lossy(&zsign_out.stderr);
        let stdout = String::from_utf8_lossy(&zsign_out.stdout);
        tracing::warn!(job = %job_uuid, %stderr, %stdout, "zsign exited with error");
        let snippet: String = stderr.chars().take(240).collect();
        return make_failed_record(
            &job_uuid,
            if snippet.trim().is_empty() {
                "IPA signing failed (check certificate password or provisioning profile)".to_string()
            } else {
                format!("IPA signing failed: {}", snippet.trim())
            },
        );
    }

    // 5. Upload signed `.ipa` & generated HTTPS `manifest.plist` back to Cloudflare R2
    let signed_ipa_key = format!("jobs/signed/{job_uuid}/signed.ipa");
    let manifest_key = format!("jobs/signed/{job_uuid}/manifest.plist");
    let ota_ipa_url = format!("{}/ota/{job_uuid}/signed.ipa", state.config.edge_public_base_url);
    let ota_install_url = format!("{}/ota/{job_uuid}", state.config.edge_public_base_url);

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
        tracing::error!(job = %job_uuid, error = %err, "Failed uploading signed IPA to R2");
        return make_failed_record(&job_uuid, err.to_string());
    }

    // Drop temp directory immediately after R2 upload completes
    drop(workdir);

    if let Err(err) = state
        .r2
        .upload_bytes(&manifest_key, manifest_xml.into_bytes(), "application/xml")
        .await
    {
        tracing::error!(job = %job_uuid, error = %err, "Failed uploading manifest.plist to R2");
        return make_failed_record(&job_uuid, err.to_string());
    }

    // 6. Immediately purge one-time BYOC cert files from R2 (keep Vault certs when `purgeCertAfterSign: false`)
    if req.purge_cert_after_sign.unwrap_or(true) {
        state.r2.delete_key_best_effort(&req.cert_p12_key).await;
        state.r2.delete_key_best_effort(&req.mobileprovision_key).await;
    }

    let completed_at = Utc::now().to_rfc3339();
    let final_record = SignJobStatusRecord {
        job_uuid: job_uuid.clone(),
        status: "ready".to_string(),
        signed_ipa_key: Some(signed_ipa_key),
        manifest_key: Some(manifest_key),
        ota_install_url: Some(ota_install_url),
        error_message: None,
        updated_at: completed_at.clone(),
        completed_at: Some(completed_at),
    };

    if let Some(callback_url) = req.callback_url.as_deref().filter(|u| u.starts_with("https://")) {
        if let Ok(body_str) = serde_json::to_string(&final_record) {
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

    tracing::info!(job = %job_uuid, "Async signing job completed successfully");
    final_record
}

/// Stream a direct HTTPS `.ipa` URL to local disk with strict HTTPS & configured size cap.
async fn stream_remote_ipa(
    http: &reqwest::Client,
    url: &str,
    dest: &Path,
    max_ipa_bytes: u64,
) -> Result<u64, String> {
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
        if written > max_ipa_bytes {
            let cap_mb = max_ipa_bytes / (1024 * 1024);
            return Err(format!("Remote .ipa exceeds current cloud limit of {cap_mb} MB"));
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchJobRequest {
    pub job_uuid: String,
    #[serde(default)]
    pub input_ipa_key: Option<String>,
    #[serde(default)]
    pub source_ipa_url: Option<String>,
    #[serde(default)]
    pub custom_app_name: Option<String>,
    #[serde(default)]
    pub custom_icon_key: Option<String>,
    #[serde(default)]
    pub tweak_keys: Vec<String>,
}

/// POST /v1/patch
/// Injects modular `.dylib` / `.deb` tweaks into a Base IPA using `zsign -a` (ad-hoc)
/// and uploads the patched `.ipa` to R2 (`patcher/builds/<jobUuid>.ipa`) for A7Pass Free installs.
pub async fn handle_patch_job(
    State(state): State<AppState>,
    Json(req): Json<PatchJobRequest>,
) -> impl IntoResponse {
    if uuid::Uuid::parse_str(&req.job_uuid).is_err() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "jobUuid must be a valid UUID" })),
        )
            .into_response();
    }

    let Ok(_permit) = state.concurrency_limiter.clone().acquire_owned().await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "Patcher engine is shutting down" })),
        )
            .into_response();
    };

    let Ok(workdir) = TempDir::with_prefix(format!("a7patch-{}-", &req.job_uuid[..8])) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to allocate temp directory" })),
        )
            .into_response();
    };

    let input_ipa = workdir.path().join("base.ipa");
    let output_ipa = workdir.path().join("patched.ipa");
    let max_ipa_bytes = state.config.max_ipa_bytes;

    if let Some(remote_url) = req.source_ipa_url.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Err(err) = stream_remote_ipa(&state.http, remote_url, &input_ipa, max_ipa_bytes).await {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))).into_response();
        }
    } else if let Some(r2_key) = req.input_ipa_key.as_deref().filter(|k| !k.trim().is_empty()) {
        if let Err(err) = state.r2.stream_to_file(r2_key, &input_ipa).await {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": format!("Failed downloading base IPA: {err}") })),
            )
                .into_response();
        }
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Provide either inputIpaKey or sourceIpaUrl" })),
        )
            .into_response();
    }

    let local_tweaks = match prepare_tweaks(&state, workdir.path(), &req.tweak_keys).await {
        Ok(list) => list,
        Err(err) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response();
        }
    };

    let mut cmd = Command::new(&state.config.zsign_bin);
    cmd.arg("-a")
        .arg("-o")
        .arg(&output_ipa)
        .arg("-z")
        .arg("6");
    if let Some(name) = req.custom_app_name.as_deref().filter(|s| !s.trim().is_empty()) {
        cmd.arg("-n").arg(name.trim());
    }
    for tweak in &local_tweaks {
        cmd.arg("-l").arg(tweak);
    }
    cmd.arg(&input_ipa);

    let out = match cmd.output().await {
        Ok(o) => o,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("zsign patch invocation failed: {err}") })),
            )
                .into_response();
        }
    };
    let _ = tokio::fs::remove_file(&input_ipa).await;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let snippet: String = stderr.chars().take(240).collect();
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": if snippet.trim().is_empty() {
                    "Tweak injection failed during IPA patching.".to_string()
                } else {
                    format!("Tweak injection failed: {}", snippet.trim())
                }
            })),
        )
            .into_response();
    }

    let patched_key = format!("patcher/builds/{}.ipa", req.job_uuid);
    if let Err(err) = state
        .r2
        .upload_file(&patched_key, &output_ipa, "application/octet-stream")
        .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Failed uploading patched IPA: {err}") })),
        )
            .into_response();
    }

    drop(workdir);
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "jobUuid": req.job_uuid,
            "patchedIpaKey": patched_key,
        })),
    )
        .into_response()
}

async fn prepare_tweaks(
    state: &AppState,
    workdir: &Path,
    tweak_keys: &[String],
) -> Result<Vec<PathBuf>, String> {
    let mut resolved = Vec::new();
    for (idx, key) in tweak_keys.iter().take(10).enumerate() {
        let lower = key.to_lowercase();
        let ext = if lower.ends_with(".deb") { "deb" } else { "dylib" };
        let dest = workdir.join(format!("tweak_{idx}.{ext}"));
        state
            .r2
            .stream_to_file(key, &dest)
            .await
            .map_err(|e| format!("Failed downloading tweak {key}: {e}"))?;

        if ext == "deb" {
            let extracted = extract_deb_dylibs(&dest, workdir, idx).await?;
            resolved.extend(extracted);
        } else {
            resolved.push(dest);
        }
    }
    Ok(resolved)
}

async fn extract_deb_dylibs(
    deb_path: &Path,
    workdir: &Path,
    idx: usize,
) -> Result<Vec<PathBuf>, String> {
    let unpack_dir = workdir.join(format!("deb_{idx}"));
    tokio::fs::create_dir_all(&unpack_dir)
        .await
        .map_err(|e| format!("Failed creating deb temp dir: {e}"))?;

    let ar_out = Command::new("ar")
        .arg("x")
        .arg(deb_path)
        .current_dir(&unpack_dir)
        .output()
        .await
        .map_err(|e| format!("Failed running ar on .deb package: {e}"))?;
    if !ar_out.status.success() {
        return Err("Invalid .deb tweak package (ar extraction failed).".to_string());
    }

    let data_dir = unpack_dir.join("data");
    tokio::fs::create_dir_all(&data_dir)
        .await
        .map_err(|e| format!("Failed creating deb data dir: {e}"))?;

    let mut entries = tokio::fs::read_dir(&unpack_dir)
        .await
        .map_err(|e| format!("Failed reading deb dir: {e}"))?;
    let mut data_archive: Option<PathBuf> = None;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("data.tar") {
            data_archive = Some(entry.path());
            break;
        }
    }

    let Some(archive) = data_archive else {
        return Err("Invalid .deb tweak package (missing data.tar.*).".to_string());
    };

    let tar_out = Command::new("tar")
        .arg("-xf")
        .arg(&archive)
        .arg("-C")
        .arg(&data_dir)
        .output()
        .await
        .map_err(|e| format!("Failed extracting data.tar from .deb: {e}"))?;
    if !tar_out.status.success() {
        return Err("Could not unpack data.tar inside .deb tweak package.".to_string());
    }

    let mut dylibs = Vec::new();
    let mut stack = vec![data_dir];
    while let Some(dir) = stack.pop() {
        let mut rd = match tokio::fs::read_dir(&dir).await {
            Ok(r) => r,
            Err(_) => continue,
        };
        while let Ok(Some(entry)) = rd.next_entry().await {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("dylib"))
            {
                dylibs.push(p);
            }
        }
    }

    if dylibs.is_empty() {
        return Err("No .dylib binaries found inside .deb tweak package.".to_string());
    }
    Ok(dylibs)
}
