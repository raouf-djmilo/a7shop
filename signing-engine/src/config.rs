use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub bind_addr: String,
    pub hmac_secret: String,
    pub r2_endpoint: String,
    pub r2_bucket: String,
    pub r2_access_key_id: String,
    pub r2_secret_access_key: String,
    pub edge_public_base_url: String,
    pub zsign_bin: String,
    pub wwdr_dir: String,
    pub profile_cert_path: Option<String>,
    pub profile_key_path: Option<String>,
    pub profile_chain_path: Option<String>,
    pub max_concurrent_jobs: usize,
    pub max_ipa_bytes: u64,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let required = |key: &str| -> Result<String, String> {
            env::var(key)
                .map(|v| v.trim().to_string())
                .ok()
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("Missing required environment variable: {key}"))
        };

        let hmac_secret = required("HMAC_SECRET")?;
        if hmac_secret.len() < 32 {
            return Err("HMAC_SECRET must be at least 32 characters".to_string());
        }

        // Honor Cloud Run's injected `PORT` automatically if `BIND_ADDR` is not explicitly set
        let bind_addr = env::var("BIND_ADDR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| {
                let port = env::var("PORT").unwrap_or_else(|_| "8080".to_string());
                format!("0.0.0.0:{port}")
            });

        // Accept either explicit `R2_ENDPOINT` OR auto-derive from `R2_ACCOUNT_ID`
        let r2_endpoint = env::var("R2_ENDPOINT")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .or_else(|| {
                env::var("R2_ACCOUNT_ID")
                    .ok()
                    .map(|id| id.trim().to_string())
                    .filter(|id| !id.is_empty())
                    .map(|id| format!("https://{id}.r2.cloudflarestorage.com"))
            })
            .ok_or_else(|| {
                "Missing required environment variable: R2_ENDPOINT or R2_ACCOUNT_ID".to_string()
            })?;

        // Default to 1 concurrent zsign job for 512MB RAM safety (tunable via MAX_CONCURRENT_JOBS)
        let max_concurrent_jobs = env::var("MAX_CONCURRENT_JOBS")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, 32);

        let max_ipa_mb = env::var("MAX_IPA_MB")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(200)
            .clamp(20, 2048);
        let max_ipa_bytes = max_ipa_mb * 1024 * 1024;

        Ok(Self {
            bind_addr,
            hmac_secret,
            r2_endpoint,
            r2_bucket: required("R2_BUCKET")?,
            r2_access_key_id: required("R2_ACCESS_KEY_ID")?,
            r2_secret_access_key: required("R2_SECRET_ACCESS_KEY")?,
            edge_public_base_url: required("EDGE_PUBLIC_BASE_URL")?
                .trim_end_matches('/')
                .to_string(),
            zsign_bin: env::var("ZSIGN_BIN").unwrap_or_else(|_| "/usr/local/bin/zsign".to_string()),
            wwdr_dir: env::var("WWDR_DIR").unwrap_or_else(|_| "/etc/a7shop/wwdr".to_string()),
            profile_cert_path: env::var("PROFILE_CERT_PATH")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            profile_key_path: env::var("PROFILE_KEY_PATH")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            profile_chain_path: env::var("PROFILE_CHAIN_PATH")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            max_concurrent_jobs,
            max_ipa_bytes,
        })
    }
}
