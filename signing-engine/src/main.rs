mod auth;
mod config;
mod ocsp;
mod r2;
mod signer;

use std::sync::Arc;

use axum::{
    middleware,
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use tokio::sync::Semaphore;
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use crate::{config::AppConfig, r2::R2Store};

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub r2: R2Store,
    pub http: reqwest::Client,
    pub concurrency_limiter: Arc<Semaphore>,
}

#[tokio::main]
async fn main() {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,a7shop_signing_engine=debug".into()),
        )
        .with(tracing_subscriber::fmt::layer().json())
        .init();

    let config = match AppConfig::from_env() {
        Ok(cfg) => Arc::new(cfg),
        Err(err) => {
            tracing::error!(error = %err, "Invalid signing-engine configuration");
            std::process::exit(1);
        }
    };

    let r2 = R2Store::new(&config);
    let http = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(240))
        .build()
        .expect("Failed to initialize HTTP client");

    let concurrency_limiter = Arc::new(Semaphore::new(config.max_concurrent_jobs));
    let bind_addr = config.bind_addr.clone();

    let state = AppState {
        config,
        r2,
        http,
        concurrency_limiter,
    };

    let protected_v1 = Router::new()
        .route("/sign", post(signer::handle_sign_job))
        .route("/patch", post(signer::handle_patch_job))
        .route("/ocsp/check", post(ocsp::handle_ocsp_check))
        .route("/certs/verify-and-ingest", post(ocsp::handle_verify_and_ingest))
        .route("/profile/sign", post(ocsp::handle_sign_mobileconfig))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::hmac_auth_middleware,
        ));

    let app = Router::new()
        .route(
            "/health",
            get(|| async { Json(json!({ "ok": true, "service": "a7shop-signing-engine" })) }),
        )
        .nest("/v1", protected_v1)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&bind_addr)
        .await
        .expect("Failed to bind TCP listener");

    tracing::info!(%bind_addr, "A7SHOP Rust Signing Engine listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("Server exited unexpectedly");
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut sig) = signal(SignalKind::terminate()) {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received, draining active signing jobs");
}
