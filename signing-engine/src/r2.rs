use std::path::Path;

use aws_credential_types::Credentials;
use aws_sdk_s3::{
    config::Region,
    primitives::ByteStream,
    Client,
};
use thiserror::Error;
use tokio::fs::File;
use tokio::io;

use crate::config::AppConfig;

#[derive(Debug, Error)]
pub enum R2Error {
    #[error("R2 get_object failed for key '{key}': {message}")]
    GetFailed { key: String, message: String },
    #[error("R2 put_object failed for key '{key}': {message}")]
    PutFailed { key: String, message: String },
    #[error("Local I/O error: {0}")]
    Io(#[from] io::Error),
}

#[derive(Clone)]
pub struct R2Store {
    client: Client,
    bucket: String,
}

impl R2Store {
    pub fn new(config: &AppConfig) -> Self {
        let creds = Credentials::new(
            config.r2_access_key_id.clone(),
            config.r2_secret_access_key.clone(),
            None,
            None,
            "a7shop-r2-static",
        );

        let s3_conf = aws_sdk_s3::Config::builder()
            .behavior_version_latest()
            .region(Region::new("auto"))
            .endpoint_url(config.r2_endpoint.clone())
            .credentials_provider(creds)
            .force_path_style(true)
            .build();

        Self {
            client: Client::from_conf(s3_conf),
            bucket: config.r2_bucket.clone(),
        }
    }

    /// Stream an object directly from Cloudflare R2 to a local file without full-file RAM buffering.
    pub async fn stream_to_file(&self, key: &str, dest: &Path) -> Result<u64, R2Error> {
        let resp = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| R2Error::GetFailed {
                key: key.to_string(),
                message: e.to_string(),
            })?;

        let mut reader = resp.body.into_async_read();
        let mut file = File::create(dest).await?;
        let bytes_written = io::copy(&mut reader, &mut file).await?;
        Ok(bytes_written)
    }

    /// Stream a local file directly back to Cloudflare R2.
    pub async fn upload_file(
        &self,
        key: &str,
        src: &Path,
        content_type: &str,
    ) -> Result<(), R2Error> {
        let body = ByteStream::from_path(src).await.map_err(|e| R2Error::PutFailed {
            key: key.to_string(),
            message: e.to_string(),
        })?;

        self.client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .content_type(content_type)
            .body(body)
            .send()
            .await
            .map_err(|e| R2Error::PutFailed {
                key: key.to_string(),
                message: e.to_string(),
            })?;

        Ok(())
    }

    /// Upload a small UTF-8 payload (e.g. `manifest.plist`) to Cloudflare R2.
    pub async fn upload_bytes(
        &self,
        key: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> Result<(), R2Error> {
        self.client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .content_type(content_type)
            .body(ByteStream::from(bytes))
            .send()
            .await
            .map_err(|e| R2Error::PutFailed {
                key: key.to_string(),
                message: e.to_string(),
            })?;
        Ok(())
    }

    /// Best-effort deletion of sensitive input artifacts (e.g., BYOC `.p12` / `.mobileprovision`).
    pub async fn delete_key_best_effort(&self, key: &str) {
        if let Err(err) = self
            .client
            .delete_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
        {
            tracing::warn!(%key, error = %err, "Failed best-effort R2 key cleanup");
        }
    }
}
