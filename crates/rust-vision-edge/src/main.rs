mod camera;
mod config;
mod inference;
mod pipeline;
mod queue;
mod recorder;

use anyhow::{Context, Result};
use config::EdgeSettings;
use inference::InferenceClient;
use queue::OfflineQueue;
use std::sync::Arc;
use tokio::{
    sync::{mpsc, watch},
    time::{Duration, sleep},
};
use tracing::{info, warn};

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

    let edge_config = loop {
        match config::fetch_edge_config(&api, &settings).await {
            Ok(config) => break config,
            Err(error) => {
                warn!(%error, "initial edge configuration request failed; retrying");
                sleep(Duration::from_secs(settings.reconnect_min_seconds.max(1))).await;
            }
        }
    };
    if edge_config.cameras.is_empty() {
        anyhow::bail!("No enabled cameras are assigned to this edge site");
    }
    info!(site_id = %edge_config.site_id, cameras = edge_config.cameras.len(), "edge config loaded");
    let initial_config = serde_json::to_value(&edge_config)?;
    let tenant_id = edge_config.tenant_id;
    let site_id = edge_config.site_id;
    let site_closed = edge_config.site_closed;

    let queue = Arc::new(OfflineQueue::open(
        &settings.database_path,
        &settings.queue_encryption_key,
    )?);

    let recorders = Arc::new(dashmap::DashMap::new());
    if settings.clip_recording_enabled {
        let clip_root = std::path::Path::new(&settings.clip_directory);
        for camera in edge_config.cameras.iter().filter(|camera| camera.enabled) {
            let recorder = recorder::RollingRecorder::start(
                camera.clone(),
                settings.ffmpeg_path.clone(),
                clip_root,
                settings.clip_pre_roll_seconds,
                settings.clip_post_roll_seconds,
            )?;
            recorders.insert(camera.id, Arc::new(recorder));
        }
    }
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

    let (config_changed_tx, mut config_changed_rx) = watch::channel(false);
    let monitor_api = api.clone();
    let monitor_settings = settings.clone();
    let poll_interval = Duration::from_secs(settings.config_poll_seconds.max(5));
    tokio::spawn(async move {
        loop {
            sleep(poll_interval).await;
            match config::fetch_edge_config(&monitor_api, &monitor_settings).await {
                Ok(current) => match serde_json::to_value(&current) {
                    Ok(snapshot) if snapshot == initial_config => {}
                    Ok(_) => {
                        info!(
                            "edge configuration changed; restarting to reconcile camera processes"
                        );
                        let _ = config_changed_tx.send(true);
                        return;
                    }
                    Err(error) => warn!(%error, "could not compare edge configuration"),
                },
                Err(error) => warn!(%error, "edge configuration refresh failed; will retry"),
            }
        }
    });

    tokio::select! {
        result = pipeline::process_frames(
            frame_rx,
            tenant_id,
            site_id,
            site_closed,
            inference,
            queue,
            recorders,
        ) => {
            result.context("edge frame pipeline stopped")?;
        }
        changed = config_changed_rx.changed() => {
            changed.context("edge configuration monitor stopped")?;
            anyhow::bail!("edge configuration changed; restart the edge service to load updated cameras and zones");
        }
    }

    Ok(())
}
