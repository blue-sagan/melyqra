use anyhow::{Context, Result};
use sqlx::postgres::PgPoolOptions;
use std::{env, net::SocketAddr, time::Duration};
use tracing::info;

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let database_url = env::var("DATABASE_URL").context("DATABASE_URL is required")?;
    let pool = PgPoolOptions::new()
        .max_connections(20)
        .acquire_timeout(Duration::from_secs(10))
        .max_lifetime(Duration::from_secs(30 * 60))
        .connect(&database_url)
        .await
        .context("could not connect to PostgreSQL")?;

    let state = rust_api::AppState::from_env(pool)?;
    let app = rust_api::router(state);
    let address: SocketAddr = env::var("API_BIND")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()
        .context("API_BIND must be a socket address")?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    info!(%address, "SmartPremises API listening");
    axum::serve(listener, app)
        .await
        .context("HTTP server failed")?;
    Ok(())
}
