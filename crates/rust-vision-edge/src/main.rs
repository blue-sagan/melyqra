mod camera;
mod config;
mod inference;
mod pipeline;
mod queue;

use anyhow::{Context, Result};
use config::EdgeSettings;
use inference::InferenceClient;
use queue::OfflineQueue;
use std::sync::Arc;
use tokio::sync::mpsc;
use tracing::info;


#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let settings = EdgeSettings::from_env()?;
    let api = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(20))
        .pool_max_idle_per_host(8)
        .build()?;

    let edge_config = config::fetch_edge_config(&api, &settings).await?;
    if edge_config.cameras.is_empty() {
        anyhow::bail!("No enabled cameras are assigned to this edge site");
    }
    info!(site_id = %edge_config.site_id, cameras = edge_config.cameras.len(), "edge config loaded");

    let queue = Arc::new(OfflineQueue::open(&settings.database_path)?);
    let flush_queue = Arc::clone(&queue);
    let flush_settings = settings.clone();
    let flush_client = api.clone();
    tokio::spawn(async move {
        pipeline::flush_loop(flush_client, flush_settings, flush_queue).await;
    });

    let inference = Arc::new(InferenceClient::new(
        settings.inference_url.clone(),
        settings.inference_token.clone(),
    )?);

    let (frame_tx, frame_rx) = mpsc::channel(128);
    for camera in edge_config.cameras {
        if !camera.enabled {
            continue;
        }
        let sender = frame_tx.clone();
        let ffmpeg = settings.ffmpeg_path.clone();
        let min_backoff = settings.reconnect_min_seconds;
        let max_backoff = settings.reconnect_max_seconds;
        tokio::spawn(async move {
            camera::run_camera(camera, sender, ffmpeg, min_backoff, max_backoff).await;
        });
    }
    drop(frame_tx);

    let tenant_id = edge_config.tenant_id;
    let site_id = edge_config.site_id;
    let site_closed = edge_config.site_closed;
    pipeline::process_frames(
        frame_rx,
        tenant_id,
        site_id,
        site_closed,
        inference,
        queue,
    )
    .await
    .context("edge frame pipeline stopped")?;

    Ok(())
}
