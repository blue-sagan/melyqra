# Edge incident video evidence

Melyqra Guard can optionally maintain a short rolling MP4 buffer per enabled camera and attach a bounded clip to a zone-triggered incident.

## Enable on an edge node

Set these values in the edge node's private environment file:

```dotenv
EDGE_CLIP_RECORDING_ENABLED=true
EDGE_CLIP_DIRECTORY=/var/lib/smartpremises/clips
EDGE_CLIP_PRE_ROLL_SECONDS=15
EDGE_CLIP_POST_ROLL_SECONDS=5
```

The feature is disabled by default. Enabling it starts a second RTSP/FFmpeg session for each enabled camera, so check camera connection limits, edge CPU capacity, and available disk before enabling it fleet-wide.

## Resource and privacy limits

- The recorder keeps a rolling set of 1-second MP4 segments (36 segment slots per camera).
- Video is downscaled to 640 pixels wide and sampled at 8 FPS with a constrained bitrate.
- Requested pre-roll is clamped to 5–20 seconds; post-roll is clamped to 2–10 seconds.
- Final incident clips are limited to 4 MiB. If stream-copy output is too large, the edge node makes a lower-bitrate compact copy; if that still exceeds the limit, the incident is queued with its JPEG snapshot only.
- Clips and snapshots are encrypted at rest in the SQLite offline queue with the edge node's existing AES-256-GCM queue key.
- The rolling MP4 segment ring is stored as temporary files inside a per-camera directory with mode `0700`; those segment files are not individually encrypted. Use host full-disk encryption or an encrypted data volume on edge nodes.
- The edge node queues the incident and JPEG snapshot immediately, so post-roll capture never delays alert delivery. When the clip is ready, it is queued as a separate upload to `/api/v1/incidents/{id}/evidence/clip`.
- The API validates the base64 payload, MP4 container signature, tenant ownership, and decoded-size limit before storing the clip.
- Temporary clip assembly files are deleted after capture. The rolling segment files are overwritten by the bounded segment ring.

## Operational validation still required

Test with the actual camera models and RTSP firmware before enabling in production. Verify that the camera permits a second stream, that the edge node has adequate CPU/disk headroom, and that clips play correctly in the dashboard. Do not use this feature as the sole evidence source for safety-critical monitoring until that test is complete.
