use crate::{
    camera::Frame, config::EdgeSettings, inference::InferenceClient, queue::OfflineQueue,
    recorder::RollingRecorder,
};
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use dashmap::DashMap;
use serde_json::json;
use smart_common::{
    AttendanceMatchRequest, Detection, Point, SecurityEvent, ZoneKind,
    geometry::{crossed_tripwire, point_in_polygon},
};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{sync::mpsc, time::sleep};
use tracing::{debug, error, info, warn};
use uuid::Uuid;

#[derive(Default)]
struct CameraTracks {
    items: HashMap<u64, Point>,
}

#[derive(Default)]
struct Tracker {
    cameras: HashMap<Uuid, CameraTracks>,
    next_id: AtomicU64,
}

impl Tracker {
    fn assign(&mut self, camera_id: Uuid, detections: &mut [Detection]) {
        let tracks = self.cameras.entry(camera_id).or_default();
        let mut used = std::collections::HashSet::new();
        let mut next = HashMap::new();

        for detection in detections {
            if !detection.bbox.is_valid() {
                continue;
            }
            let center = detection.bbox.center();
            let nearest = tracks
                .items
                .iter()
                .filter(|(id, _)| !used.contains(*id))
                .map(|(id, old)| (*id, distance(center, *old)))
                .filter(|(_, distance)| *distance <= 0.08)
                .min_by(|a, b| a.1.total_cmp(&b.1));

            let id = nearest
                .map(|(id, _)| id)
                .unwrap_or_else(|| self.next_id.fetch_add(1, Ordering::Relaxed) + 1);
            used.insert(id);
            detection.track_id = Some(id);
            next.insert(id, center);
        }
        tracks.items = next;
    }
}

fn zone_is_active(armed_only: bool, site_closed: bool) -> bool {
    !armed_only || site_closed
}

fn distance(a: Point, b: Point) -> f64 {
    ((a.x - b.x).powi(2) + (a.y - b.y).powi(2)).sqrt()
}

fn prune_inactive_tracks(
    positions: &DashMap<(Uuid, Uuid, u64), Point>,
    camera_id: Uuid,
    active_tracks: &std::collections::HashSet<u64>,
) {
    positions.retain(|(camera, _, track_id), _| {
        *camera != camera_id || active_tracks.contains(track_id)
    });
}

fn payload_with_evidence(
    mut payload: serde_json::Value,
    snapshot: Option<&[u8]>,
    clip: Option<&[u8]>,
) -> serde_json::Value {
    if let (Some(snapshot), Some(object)) = (snapshot, payload.as_object_mut()) {
        object.insert(
            "snapshot_base64".to_owned(),
            serde_json::Value::String(STANDARD.encode(snapshot)),
        );
    }
    if let (Some(clip), Some(object)) = (clip, payload.as_object_mut()) {
        object.insert(
            "clip_base64".to_owned(),
            serde_json::Value::String(STANDARD.encode(clip)),
        );
    }
    payload
}

#[derive(Default)]
struct Cooldowns {
    last: DashMap<(Uuid, Uuid), Instant>,
}

impl Cooldowns {
    fn should_emit(&self, camera_id: Uuid, zone_id: Uuid, seconds: u64) -> bool {
        let key = (camera_id, zone_id);
        let now = Instant::now();
        match self.last.entry(key) {
            dashmap::mapref::entry::Entry::Occupied(mut entry) => {
                if now.duration_since(*entry.get()) < Duration::from_secs(seconds) {
                    false
                } else {
                    entry.insert(now);
                    true
                }
            }
            dashmap::mapref::entry::Entry::Vacant(entry) => {
                entry.insert(now);
                true
            }
        }
    }
}

pub async fn process_frames(
    mut receiver: mpsc::Receiver<Frame>,
    tenant_id: Uuid,
    site_id: Uuid,
    site_closed: bool,
    inference: Arc<InferenceClient>,
    queue: Arc<OfflineQueue>,
    recorders: Arc<DashMap<Uuid, Arc<RollingRecorder>>>,
) -> Result<()> {
    let cooldowns = Cooldowns::default();
    let mut tracker = Tracker::default();
    let last_centers: DashMap<(Uuid, Uuid, u64), Point> = DashMap::new();

    while let Some(frame) = receiver.recv().await {
        let result = match inference
            .analyze(&frame.jpeg, frame.camera.attendance_camera)
            .await
        {
            Ok(result) => result,
            Err(error) => {
                warn!(camera_id = %frame.camera.id, %error, "inference failed; frame skipped");
                continue;
            }
        };

        let mut detections = result.detections;
        tracker.assign(frame.camera.id, &mut detections);
        let active_tracks = detections
            .iter()
            .filter(|detection| detection.confidence >= 0.35 && detection.bbox.is_valid())
            .filter_map(|detection| detection.track_id)
            .collect::<std::collections::HashSet<_>>();
        let mut zone_events = 0_u64;

        for detection in &detections {
            let Some(track_id) = detection.track_id else {
                continue;
            };
            if detection.confidence < 0.35 || !detection.bbox.is_valid() {
                continue;
            }
            let center = detection.bbox.center();

            for zone in &frame.camera.zones {
                if !zone.enabled
                    || !zone_is_active(zone.armed_only, site_closed)
                    || matches!(
                        zone.kind,
                        ZoneKind::AttendanceEntry | ZoneKind::AttendanceExit
                    )
                {
                    continue;
                }
                let previous_key = (frame.camera.id, zone.id, track_id);
                let previous = last_centers.get(&previous_key).map(|value| *value);
                let triggered = match zone.kind {
                    ZoneKind::Restricted => point_in_polygon(center, &zone.polygon),
                    ZoneKind::Tripwire => zone
                        .tripwire
                        .map(|line| {
                            previous
                                .map(|old| crossed_tripwire(old, center, line))
                                .unwrap_or(false)
                        })
                        .unwrap_or(false),
                    ZoneKind::AttendanceEntry | ZoneKind::AttendanceExit => false,
                };
                last_centers.insert(previous_key, center);

                if !triggered
                    || !cooldowns.should_emit(frame.camera.id, zone.id, zone.cooldown_seconds)
                {
                    continue;
                }

                let event = SecurityEvent {
                    id: Uuid::new_v4(),
                    tenant_id,
                    site_id,
                    camera_id: frame.camera.id,
                    zone_id: zone.id,
                    severity: zone.severity,
                    event_type: match zone.kind {
                        ZoneKind::Tripwire => "tripwire_crossing".into(),
                        _ => "restricted_zone_entry".into(),
                    },
                    description: format!(
                        "{} detected in zone '{}' on camera '{}'",
                        detection.class_name, zone.name, frame.camera.name
                    ),
                    confidence: detection.confidence,
                    detected_at: frame.captured_at,
                    snapshot_base64: None,
                    clip_base64: None,
                    metadata: json!({
                        "track_id": track_id,
                        "class_name": detection.class_name,
                        "bbox": detection.bbox,
                        "zone_name": zone.name
                    }),
                };
                let incident_id = event.id;
                let payload = serde_json::to_value(event)?;
                queue.enqueue("/api/v1/edge/events", &payload, Some(&frame.jpeg))?;

                // The incident is durable immediately. Video capture is a separate
                // queued upload so a camera/FFmpeg delay cannot delay the alert itself.
                let recorder = recorders
                    .get(&frame.camera.id)
                    .map(|entry| Arc::clone(entry.value()));
                if let Some(recorder) = recorder {
                    let clip_queue = Arc::clone(&queue);
                    tokio::spawn(async move {
                        let clip = match recorder.capture_clip().await {
                            Ok(clip) => clip,
                            Err(error) => {
                                warn!(%error, incident_id = %incident_id, "video clip capture failed; snapshot evidence remains available");
                                None
                            }
                        };
                        if let Some(clip) = clip {
                            let path = format!("/api/v1/incidents/{incident_id}/evidence/clip");
                            if let Err(error) =
                                clip_queue.enqueue_with_clip(&path, &json!({}), None, Some(&clip))
                            {
                                error!(%error, incident_id = %incident_id, "could not queue delayed video evidence");
                            }
                        }
                    });
                }
                zone_events += 1;
            }
        }

        prune_inactive_tracks(&last_centers, frame.camera.id, &active_tracks);

        if zone_events > 0 {
            info!(camera_id = %frame.camera.id, emitted = zone_events, "zone events queued");
        }

        if frame.camera.attendance_camera {
            for face in result.faces {
                if face.embedding.len() != smart_common::EMBEDDING_DIMENSIONS {
                    continue;
                }
                let request = AttendanceMatchRequest {
                    camera_id: frame.camera.id,
                    occurred_at: frame.captured_at,
                    embedding: face.embedding,
                    liveness_score: face.live_score,
                };
                let payload = serde_json::to_value(request)?;
                // The vector and liveness result are transmitted only over the
                // private edge-to-API connection; they are never logged.
                queue.enqueue("/api/v1/edge/attendance/match", &payload, None)?;
            }
        }

        debug!(camera_id = %frame.camera.id, bytes = frame.jpeg.len(), detections = detections.len(), "frame processed");
    }
    Ok(())
}

pub async fn flush_loop(client: reqwest::Client, settings: EdgeSettings, queue: Arc<OfflineQueue>) {
    let interval = Duration::from_secs(settings.flush_interval_seconds.max(1));
    loop {
        let queue_clone = Arc::clone(&queue);
        let batch = match tokio::task::spawn_blocking(move || queue_clone.due_batch(25)).await {
            Ok(Ok(batch)) => batch,
            Ok(Err(error)) => {
                error!(%error, "failed to read offline queue");
                sleep(interval).await;
                continue;
            }
            Err(error) => {
                error!(%error, "offline queue worker failed");
                sleep(interval).await;
                continue;
            }
        };

        for item in batch {
            let payload =
                payload_with_evidence(item.payload, item.snapshot.as_deref(), item.clip.as_deref());
            let response = client
                .post(format!(
                    "{}{}",
                    settings.api_url.trim_end_matches('/'),
                    item.path
                ))
                .bearer_auth(&settings.api_key)
                .json(&payload)
                .send()
                .await;
            let queue_clone = Arc::clone(&queue);
            let id = item.id;
            match response {
                Ok(response) if response.status().is_success() => {
                    match tokio::task::spawn_blocking(move || queue_clone.acknowledge(id)).await {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => {
                            warn!(queue_id = id, %error, "could not acknowledge delivered event")
                        }
                        Err(error) => {
                            warn!(queue_id = id, %error, "queue acknowledgement worker failed")
                        }
                    }
                }
                Ok(response) => {
                    warn!(queue_id = id, status = %response.status(), "backend rejected queued event");
                    let _ = tokio::task::spawn_blocking(move || queue_clone.retry_later(id)).await;
                }
                Err(error) => {
                    warn!(queue_id = id, %error, "backend unavailable; keeping event offline");
                    let _ = tokio::task::spawn_blocking(move || queue_clone.retry_later(id)).await;
                    break;
                }
            }
        }
        let queue_clone = Arc::clone(&queue);
        match tokio::task::spawn_blocking(move || queue_clone.pending_count()).await {
            Ok(Ok(pending)) if pending > 0 => {
                debug!(pending_events = pending, "offline event queue depth");
            }
            Ok(Ok(_)) => {}
            Ok(Err(error)) => warn!(%error, "could not inspect offline queue depth"),
            Err(error) => warn!(%error, "offline queue depth worker failed"),
        }
        sleep(interval).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queued_snapshot_is_attached_to_the_payload_only_when_flushing() {
        let payload = json!({"event_type": "intrusion", "snapshot_base64": null});
        let enriched =
            payload_with_evidence(payload, Some(&[1, 2, 3]), Some(b"\x00\x00\x00\x18ftypisom"));
        assert_eq!(enriched["snapshot_base64"], STANDARD.encode([1, 2, 3]));
        assert_eq!(
            enriched["clip_base64"],
            STANDARD.encode(b"\x00\x00\x00\x18ftypisom")
        );
    }

    #[test]
    fn inactive_track_positions_are_pruned_without_touching_other_cameras() {
        let camera = Uuid::new_v4();
        let other_camera = Uuid::new_v4();
        let zone = Uuid::new_v4();
        let positions = DashMap::new();
        positions.insert((camera, zone, 1), Point { x: 0.1, y: 0.1 });
        positions.insert((camera, zone, 2), Point { x: 0.2, y: 0.2 });
        positions.insert((other_camera, zone, 3), Point { x: 0.3, y: 0.3 });

        prune_inactive_tracks(&positions, camera, &std::collections::HashSet::from([1]));

        assert!(positions.contains_key(&(camera, zone, 1)));
        assert!(!positions.contains_key(&(camera, zone, 2)));
        assert!(positions.contains_key(&(other_camera, zone, 3)));
    }

    #[test]
    fn armed_only_zones_trigger_only_when_the_site_is_closed() {
        assert!(!zone_is_active(true, false));
        assert!(zone_is_active(true, true));
        assert!(zone_is_active(false, false));
        assert!(zone_is_active(false, true));
    }

    #[test]
    fn tracker_retains_ids_for_nearby_centroids() {
        let mut tracker = Tracker::default();
        let camera = Uuid::new_v4();
        let mut first = vec![Detection {
            class_name: "person".into(),
            confidence: 0.9,
            bbox: smart_common::BoundingBox {
                left: 0.1,
                top: 0.1,
                right: 0.2,
                bottom: 0.3,
            },
            track_id: None,
        }];
        tracker.assign(camera, &mut first);
        let id = first[0].track_id.unwrap();

        let mut second = vec![Detection {
            class_name: "person".into(),
            confidence: 0.9,
            bbox: smart_common::BoundingBox {
                left: 0.11,
                top: 0.1,
                right: 0.21,
                bottom: 0.3,
            },
            track_id: None,
        }];
        tracker.assign(camera, &mut second);
        assert_eq!(second[0].track_id, Some(id));
    }
}
