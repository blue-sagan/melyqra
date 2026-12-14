use crate::config::EdgeCamera;
use chrono::{DateTime, Utc};
use std::process::Stdio;
use tokio::{
    io::AsyncReadExt,
    process::Command,
    sync::mpsc,
    time::{Duration, sleep},
};
use tracing::{info, warn};

#[derive(Debug)]
pub struct Frame {
    pub camera: EdgeCamera,
    pub jpeg: Vec<u8>,
    pub captured_at: DateTime<Utc>,
}

/// Runs FFmpeg as a supervised child process. The fps filter bounds decode and
/// downstream inference work; failures restart with capped exponential backoff.
pub async fn run_camera(
    camera: EdgeCamera,
    sender: mpsc::Sender<Frame>,
    ffmpeg_path: String,
    minimum_backoff: u64,
    maximum_backoff: u64,
) {
    let mut backoff = minimum_backoff.max(1);
    loop {
        if sender.is_closed() {
            return;
        }

        info!(camera_id = %camera.id, fps = camera.sample_fps, "starting RTSP stream");
        let mut child = match Command::new(&ffmpeg_path)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-rtsp_transport",
                "tcp",
                "-rw_timeout",
                "10000000",
                "-i",
                &camera.rtsp_url,
                "-an",
                "-vf",
                &format!("fps={}", camera.sample_fps),
                "-q:v",
                "5",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                warn!(camera_id = %camera.id, %error, "could not start FFmpeg");
                sleep(Duration::from_secs(backoff)).await;
                backoff = (backoff.saturating_mul(2)).min(maximum_backoff.max(1));
                continue;
            }
        };

        let Some(mut stdout) = child.stdout.take() else {
            warn!(camera_id = %camera.id, "FFmpeg stdout pipe was unavailable");
            let _ = child.kill().await;
            sleep(Duration::from_secs(backoff)).await;
            continue;
        };

        let mut read_buffer = [0_u8; 64 * 1024];
        let mut carry = Vec::<u8>::with_capacity(1024 * 1024);
        let mut produced_frame = false;

        loop {
            let read = match stdout.read(&mut read_buffer).await {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) => {
                    warn!(camera_id = %camera.id, %error, "RTSP read failed");
                    break;
                }
            };
            carry.extend_from_slice(&read_buffer[..read]);

            for jpeg in extract_jpegs(&mut carry) {
                produced_frame = true;
                let frame = Frame {
                    camera: camera.clone(),
                    jpeg,
                    captured_at: Utc::now(),
                };
                if sender.send(frame).await.is_err() {
                    let _ = child.kill().await;
                    return;
                }
            }

            if carry.len() > 16 * 1024 * 1024 {
                // Corrupt/truncated stream protection: discard stale bytes but
                // keep a possible JPEG start marker at the tail.
                let keep = carry.len().min(1);
                carry.drain(..carry.len().saturating_sub(keep));
            }
            if sender.is_closed() {
                let _ = child.kill().await;
                return;
            }
        }

        let status = child.wait().await;
        if produced_frame {
            backoff = minimum_backoff.max(1);
        }
        warn!(camera_id = %camera.id, ?status, "RTSP stream ended; reconnecting");
        sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff.saturating_mul(2)).min(maximum_backoff.max(1));
    }
}

/// Extracts concatenated MJPEG frames from FFmpeg image2pipe output.
fn extract_jpegs(buffer: &mut Vec<u8>) -> Vec<Vec<u8>> {
    let mut frames = Vec::new();
    loop {
        let Some(start) = find_marker(buffer, [0xff, 0xd8], 0) else {
            if buffer.len() > 1 {
                let last = *buffer.last().unwrap();
                buffer.clear();
                if last == 0xff {
                    buffer.push(last);
                }
            }
            break;
        };
        if start > 0 {
            buffer.drain(..start);
        }
        let Some(end) = find_marker(buffer, [0xff, 0xd9], 2) else {
            break;
        };
        let frame_end = end + 2;
        frames.push(buffer[..frame_end].to_vec());
        buffer.drain(..frame_end);
    }
    frames
}

fn find_marker(buffer: &[u8], marker: [u8; 2], from: usize) -> Option<usize> {
    buffer
        .get(from..)?
        .windows(2)
        .position(|window| window == marker)
        .map(|position| position + from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_concatenated_jpeg_frames_without_corrupting_partial_frame() {
        let mut bytes = vec![0, 1, 0xff, 0xd8, 3, 4, 0xff, 0xd9, 0xff, 0xd8, 9, 0xff];
        let frames = extract_jpegs(&mut bytes);
        assert_eq!(frames, vec![vec![0xff, 0xd8, 3, 4, 0xff, 0xd9]]);
        assert_eq!(bytes, vec![0xff, 0xd8, 9, 0xff]);
        bytes.extend_from_slice(&[0xd9]);
        assert_eq!(
            extract_jpegs(&mut bytes),
            vec![vec![0xff, 0xd8, 9, 0xff, 0xd9]]
        );
    }
}
