use anyhow::{Context, Result};
use reqwest::Client;
use sqlx::postgres::PgPoolOptions;
use std::{env, time::Duration};
use tracing::{error, info};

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
        .timeout(Duration::from_secs(130))
        .pool_max_idle_per_host(8)
        .build()?;
    let webhook = env::var("VOIP_RING_WEBHOOK_URL")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let webhook_token = env::var("VOIP_RING_WEBHOOK_TOKEN").ok();
    let poll_seconds = env::var("ESCALATOR_POLL_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(2)
        .clamp(1, 60);

    info!(
        poll_seconds,
        webhook_configured = webhook.is_some(),
        "SmartPremises escalation worker started"
    );
    loop {
        if let Err(error) = rust_escalator::process_batch(
            &pool,
            &client,
            webhook.as_deref(),
            webhook_token.as_deref(),
        )
        .await
        {
            error!(%error, "escalation batch failed");
        }
        tokio::time::sleep(Duration::from_secs(poll_seconds)).await;
    }
}
