use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use smart_common::Zone;
use std::env;
use uuid::Uuid;

#[derive(Clone)]
pub struct EdgeSettings {
    pub api_url: String,
    pub api_key: String,
    pub site_id: Uuid,
    pub database_path: String,
    pub queue_encryption_key: [u8; 32],
    pub ffmpeg_path: String,
    pub inference_url: String,
    pub inference_token: String,
    pub reconnect_min_seconds: u64,
    pub reconnect_max_seconds: u64,
    pub flush_interval_seconds: u64,
    pub config_poll_seconds: u64,
    pub clip_recording_enabled: bool,
    pub clip_directory: String,
    pub clip_pre_roll_seconds: u64,
    pub clip_post_roll_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdgeCamera {
    pub id: Uuid,
    pub name: String,
    pub rtsp_url: String,
    pub sample_fps: u8,
    pub enabled: bool,
    #[serde(default)]
    pub attendance_camera: bool,
    #[serde(default)]
    pub zones: Vec<Zone>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdgeConfig {
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    #[serde(default)]
    pub site_closed: bool,
    pub cameras: Vec<EdgeCamera>,
}

impl EdgeSettings {
    pub fn from_env() -> Result<Self> {
        let site_id = env::var("EDGE_SITE_ID")
            .context("EDGE_SITE_ID must be set to a site UUID")?
            .parse()
            .context("EDGE_SITE_ID is not a valid UUID")?;

        let api_key = env::var("EDGE_API_KEY").context("EDGE_API_KEY is required")?;
        if api_key.len() < 32 {
            anyhow::bail!("EDGE_API_KEY must be a long, randomly generated tenant key");
        }

        let queue_key_hex = env::var("EDGE_QUEUE_ENCRYPTION_KEY")
            .context("EDGE_QUEUE_ENCRYPTION_KEY is required to protect the local offline queue")?;
        let queue_encryption_key = parse_queue_encryption_key(&queue_key_hex)?;

        Ok(Self {
            api_url: env::var("EDGE_API_URL").unwrap_or_else(|_| "http://api:8080".into()),
            api_key,
            site_id,
            database_path: env::var("EDGE_DATABASE_PATH")
                .unwrap_or_else(|_| "/var/lib/smartpremises/edge.sqlite3".into()),
            queue_encryption_key,
            ffmpeg_path: env::var("EDGE_FFMPEG_PATH").unwrap_or_else(|_| "ffmpeg".into()),
            inference_url: env::var("EDGE_INFERENCE_URL")
                .unwrap_or_else(|_| "http://inference:8090".into()),
            inference_token: env::var("INFERENCE_API_TOKEN")
                .context("INFERENCE_API_TOKEN is required on the edge node")?,
            reconnect_min_seconds: parse_u64("EDGE_RECONNECT_MIN_SECONDS", 1)?,
            reconnect_max_seconds: parse_u64("EDGE_RECONNECT_MAX_SECONDS", 30)?,
            flush_interval_seconds: parse_u64("EDGE_FLUSH_INTERVAL_SECONDS", 3)?,
            config_poll_seconds: parse_u64("EDGE_CONFIG_POLL_SECONDS", 30)?,
            clip_recording_enabled: env::var("EDGE_CLIP_RECORDING_ENABLED")
                .is_ok_and(|value| value.eq_ignore_ascii_case("true")),
            clip_directory: env::var("EDGE_CLIP_DIRECTORY")
                .unwrap_or_else(|_| "/var/lib/smartpremises/clips".into()),
            clip_pre_roll_seconds: parse_u64("EDGE_CLIP_PRE_ROLL_SECONDS", 15)?.clamp(5, 20),
            clip_post_roll_seconds: parse_u64("EDGE_CLIP_POST_ROLL_SECONDS", 5)?.clamp(2, 10),
        })
    }
}

fn parse_queue_encryption_key(value: &str) -> Result<[u8; 32]> {
    let decoded =
        hex::decode(value.trim()).context("EDGE_QUEUE_ENCRYPTION_KEY must be hexadecimal")?;
    decoded.try_into().map_err(|_| {
        anyhow::anyhow!(
            "EDGE_QUEUE_ENCRYPTION_KEY must encode exactly 32 bytes (64 hex characters)"
        )
    })
}

fn parse_u64(key: &str, default: u64) -> Result<u64> {
    match env::var(key) {
        Ok(value) => Ok(value
            .parse()
            .with_context(|| format!("{key} must be an integer"))?),
        Err(_) => Ok(default),
    }
}

pub async fn fetch_edge_config(
    client: &reqwest::Client,
    settings: &EdgeSettings,
) -> Result<EdgeConfig> {
    let url = format!(
        "{}/api/v1/edge/config?site_id={}",
        settings.api_url.trim_end_matches('/'),
        settings.site_id
    );
    let response = client
        .get(url)
        .bearer_auth(&settings.api_key)
        .send()
        .await?
        .error_for_status()
        .context("backend rejected edge configuration request")?;
    let config = response.json::<EdgeConfig>().await?;
    if config.site_id != settings.site_id {
        anyhow::bail!("backend returned configuration for an unexpected site");
    }
    for camera in &config.cameras {
        if !(1..=5).contains(&camera.sample_fps) {
            anyhow::bail!("camera {} has an invalid sample FPS setting", camera.id);
        }
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_encryption_key_requires_exactly_32_hex_bytes() {
        assert_eq!(
            parse_queue_encryption_key(&"ab".repeat(32)).unwrap(),
            [0xab; 32]
        );
        assert!(parse_queue_encryption_key("not-hex").is_err());
        assert!(parse_queue_encryption_key(&"ab".repeat(31)).is_err());
        assert!(parse_queue_encryption_key(&"ab".repeat(33)).is_err());
    }
}
