use anyhow::{Context, Result};
use reqwest::Client;
use sqlx::postgres::PgPoolOptions;
use std::{env, time::Duration};
use tracing::{error, info, warn};

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let database_url = env::var("ESCALATOR_DATABASE_URL")
        .or_else(|_| env::var("DATABASE_URL"))
        .context("ESCALATOR_DATABASE_URL or DATABASE_URL is required")?;
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(10))
        .connect(&database_url)
        .await
        .context("could not connect to PostgreSQL")?;

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
        .pool_max_idle_per_host(8)
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let push_sender = rust_escalator::push_sender_from_env()?;
    let fcm_sender = rust_escalator::fcm_sender_from_env()?;
    if push_sender.is_none() {
        warn!("background push is disabled; in-app incident polling remains the fallback");
    }
    // This deployment uses the SmartPremises mobile app as its alert channel.
    // No third-party voice/SMS provider is configured or called.
    let poll_seconds = env::var("ESCALATOR_POLL_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(2)
        .clamp(1, 60);

    info!(
        poll_seconds,
        "SmartPremises mobile incident dispatcher started"
    );
    loop {
        if let Err(error) = rust_escalator::process_batch_with_push_and_fcm(
            &pool,
            &client,
            None,
            None,
            push_sender.as_ref(),
            fcm_sender.as_ref(),
        )
        .await
        {
            error!(%error, "escalation batch failed");
        }
        tokio::time::sleep(Duration::from_secs(poll_seconds)).await;
    }
}
