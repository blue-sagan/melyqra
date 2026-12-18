use crate::config::EdgeCamera;
use anyhow::{Context, Result};
use std::{
    fs,
    sync::OnceLock,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, SystemTime},
};
use tokio::{
    process::Command,
    sync::Semaphore,
    time::{sleep, timeout},
};
use tracing::{info, warn};
use uuid::Uuid;

const MAX_CLIP_BYTES: u64 = 4 * 1024 * 1024;
const SEGMENT_COUNT: &str = "36";
const MAX_CONCURRENT_CLIP_ASSEMBLIES: usize = 2;
static GLOBAL_CLIP_CAPTURE_LIMIT: OnceLock<std::sync::Arc<Semaphore>> = OnceLock::new();

#[derive(Clone)]
pub struct RollingRecorder {
    directory: PathBuf,
    ffmpeg_path: String,
    pre_roll: Duration,
    post_roll: Duration,
    capture_guard: std::sync::Arc<Semaphore>,
}

impl RollingRecorder {
    pub fn start(
        camera: EdgeCamera,
        ffmpeg_path: String,
        root: &Path,
        pre_roll_seconds: u64,
        post_roll_seconds: u64,
    ) -> Result<Self> {
        let directory = root.join(camera.id.to_string());
        fs::create_dir_all(&directory)
            .with_context(|| format!("cannot create clip directory {}", directory.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
        }
        cleanup_stale_capture_directories(&directory)?;

        let recorder = Self {
            directory: directory.clone(),
            ffmpeg_path: ffmpeg_path.clone(),
            pre_roll: Duration::from_secs(pre_roll_seconds.clamp(5, 20)),
            post_roll: Duration::from_secs(post_roll_seconds.clamp(2, 10)),
            capture_guard: std::sync::Arc::new(Semaphore::new(1)),
        };

        tokio::spawn(async move {
            loop {
                let output_pattern = directory.join("segment-%02d.mp4");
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
                        "scale=640:-2,fps=8",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "ultrafast",
                        "-tune",
                        "zerolatency",
                        "-b:v",
                        "250k",
                        "-maxrate",
                        "300k",
                        "-bufsize",
                        "600k",
                        "-g",
                        "8",
                        "-f",
                        "segment",
                        "-segment_time",
                        "1",
                        "-segment_wrap",
                        SEGMENT_COUNT,
                        "-reset_timestamps",
                        "1",
                        "-segment_format",
                        "mp4",
                    ])
                    .arg(output_pattern)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .spawn()
                {
                    Ok(child) => child,
                    Err(error) => {
                        warn!(camera_id = %camera.id, %error, "could not start rolling clip recorder");
                        sleep(Duration::from_secs(5)).await;
                        continue;
                    }
                };

                let status = child.wait().await;
                warn!(camera_id = %camera.id, ?status, "rolling clip recorder stopped; restarting");
                sleep(Duration::from_secs(2)).await;
            }
        });

        info!(
            camera_id = %camera.id,
            pre_roll_seconds = recorder.pre_roll.as_secs(),
            post_roll_seconds = recorder.post_roll.as_secs(),
            "bounded rolling video recorder started"
        );
        Ok(recorder)
    }

    /// Waits for post-roll, then packages the bounded rolling MP4 segments.
    /// Returns no clip when the camera has not produced usable segments.
    pub async fn capture_clip(&self) -> Result<Option<Vec<u8>>> {
        let _permit = match self.capture_guard.clone().try_acquire_owned() {
            Ok(permit) => permit,
            Err(_) => return Ok(None),
        };
        let global_limit = GLOBAL_CLIP_CAPTURE_LIMIT
            .get_or_init(|| std::sync::Arc::new(Semaphore::new(MAX_CONCURRENT_CLIP_ASSEMBLIES)))
            .clone();
        let _global_permit = match global_limit.try_acquire_owned() {
            Ok(permit) => permit,
            Err(_) => return Ok(None),
        };
        // Allow the segment muxer to close and finalize the last MP4 atom before copying.
        sleep(self.post_roll + Duration::from_secs(2)).await;
        let cutoff = SystemTime::now()
            .checked_sub(self.pre_roll + self.post_roll + Duration::from_secs(3))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let segments = recent_segments(&self.directory, cutoff)?;
        if segments.is_empty() {
            return Ok(None);
        }

        let id = Uuid::new_v4();
        let capture_dir = self.directory.join(format!("capture-{id}"));
        fs::create_dir(&capture_dir)?;
        let _capture_guard = CaptureDirectory(capture_dir.clone());
        let list_path = capture_dir.join("concat.txt");
        let output_path = capture_dir.join("clip.mp4");
        let compact_path = capture_dir.join("compact.mp4");

        // Copy selected ring segments before assembling so FFmpeg cannot overwrite
        // a wrapped segment while another FFmpeg process is reading it.
        let mut list = String::new();
        for (index, source) in segments.iter().enumerate() {
            let copy_path = capture_dir.join(format!("segment-{index:02}.mp4"));
            fs::copy(source, &copy_path)?;
            let escaped = copy_path
                .to_string_lossy()
                .replace('\\', "\\\\")
                .replace('\'', "\\'");
            list.push_str(&format!("file '{escaped}'\n"));
        }
        fs::write(&list_path, list)?;

        let concat = timeout(
            Duration::from_secs(15),
            Command::new(&self.ffmpeg_path)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                ])
                .arg(&list_path)
                .args(["-c", "copy", "-movflags", "+faststart", "-y"])
                .arg(&output_path)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .status(),
        )
        .await;

        let mut chosen_path = output_path.clone();
        if !matches!(concat, Ok(Ok(status)) if status.success())
            || fs::metadata(&output_path)
                .map(|meta| meta.len())
                .unwrap_or(0)
                > MAX_CLIP_BYTES
        {
            let compact = timeout(
                Duration::from_secs(15),
                Command::new(&self.ffmpeg_path)
                    .args([
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-f",
                        "concat",
                        "-safe",
                        "0",
                        "-i",
                    ])
                    .arg(&list_path)
                    .args([
                        "-vf",
                        "scale=480:-2,fps=6",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "ultrafast",
                        "-b:v",
                        "160k",
                        "-maxrate",
                        "180k",
                        "-bufsize",
                        "320k",
                        "-an",
                        "-movflags",
                        "+faststart",
                        "-y",
                    ])
                    .arg(&compact_path)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .status(),
            )
            .await;
            if !matches!(compact, Ok(Ok(status)) if status.success()) {
                return Ok(None);
            }
            chosen_path = compact_path.clone();
        }

        let result = match fs::metadata(&chosen_path) {
            Ok(metadata) if metadata.len() <= MAX_CLIP_BYTES => Some(fs::read(&chosen_path)?),
            _ => None,
        };
        Ok(result)
    }
}

struct CaptureDirectory(PathBuf);

impl Drop for CaptureDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cleanup_stale_capture_directories(directory: &Path) -> Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        if entry.file_type()?.is_dir() && name.to_string_lossy().starts_with("capture-") {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

fn recent_segments(directory: &Path, cutoff: SystemTime) -> Result<Vec<PathBuf>> {
    let stable_before = SystemTime::now()
        .checked_sub(Duration::from_secs(2))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut files = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !file_type.is_file() || !name.starts_with("segment-") || !name.ends_with(".mp4") {
            continue;
        }
        let metadata = entry.metadata()?;
        if metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH) >= cutoff
            && metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH) <= stable_before
        {
            files.push((
                metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                entry.path(),
            ));
        }
    }
    files.sort_by_key(|(modified, _)| *modified);
    Ok(files.into_iter().map(|(_, path)| path).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_cleanup_removes_abandoned_capture_directories_only() {
        let directory =
            std::env::temp_dir().join(format!("melyqra-recorder-clean-{}", Uuid::new_v4()));
        let abandoned = directory.join("capture-abandoned");
        fs::create_dir_all(&abandoned).unwrap();
        fs::write(abandoned.join("partial.mp4"), b"partial").unwrap();
        fs::write(directory.join("segment-00.mp4"), b"keep").unwrap();

        cleanup_stale_capture_directories(&directory).unwrap();

        assert!(!abandoned.exists());
        assert!(directory.join("segment-00.mp4").exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn recent_segments_ignores_unrelated_files_and_old_segments() {
        let directory = std::env::temp_dir().join(format!("melyqra-recorder-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let segment = fs::File::create(directory.join("segment-00.mp4")).unwrap();
        segment
            .set_times(
                fs::FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(5)),
            )
            .unwrap();
        fs::write(directory.join("other.mp4"), b"ignored").unwrap();
        let files = recent_segments(&directory, SystemTime::UNIX_EPOCH).unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("segment-00.mp4"));
        fs::remove_dir_all(directory).unwrap();
    }
}
