# SmartPremises AI — CCTV Analytics and Security Operations

SmartPremises AI turns existing RTSP cameras and NVRs into a multi-site security operations system. It provides polygon intrusion zones, tripwire crossings, durable edge event delivery, incident evidence, an installable mobile operations app, and consent-managed staff attendance.

The codebase is a Rust-first platform with a separate Python ONNX inference service and React PWA dashboard. Model weights are not included: every detector, face, and liveness model must be supplied by the operator with commercial-use rights for the intended deployment.

## Current workspace

| Component | Responsibility |
|---|---|
| `crates/rust-api` | Axum API, tenant API keys, encrypted RTSP secrets, configuration, incident ingestion, staff, attendance, and escalation settings |
| `crates/rust-vision-edge` | FFmpeg RTSP ingestion, reconnect/backoff, frame sampling, geometry, camera tracking, and durable SQLite outbox |
| `crates/rust-escalator` | Mobile incident dispatcher; completes outbox work without third-party calls and leaves incidents open for operator response in the app |
| `crates/smart-common` | Shared request/response types and tested geometry functions |
| `inference` | FastAPI and ONNX Runtime service for object detection, face embeddings, and optional liveness |
| `dashboard` | Installable React PWA for mobile and desktop security operations, device notifications, sites, cameras/zones, incidents, staff enrolment, and attendance reports |
| `supabase/migrations` | Production migration notes plus a complete fresh/dev schema snapshot |
| `db/schema.sql` | Development schema reference; do not replay it over an already migrated project |

## Architecture

1. The edge node pulls its site camera and zone configuration from the authenticated API.
2. FFmpeg reads each RTSP stream over TCP, samples frames, and restarts failed streams using capped exponential backoff.
3. The inference service runs operator-supplied ONNX models. Rust tracks detections and applies polygon/tripwire geometry and cooldowns.
4. Events are persisted locally in SQLite before delivery. Payloads (including biometric vectors) and JPEG snapshots are encrypted with AES-256-GCM using the edge-only `EDGE_QUEUE_ENCRYPTION_KEY`; successful API delivery acknowledges the queue item, while network failures leave it encrypted and queued for retry. Existing plaintext queue records are encrypted in place on first startup without discarding pending events.
5. The API writes tenant-scoped incidents and evidence to Supabase PostgreSQL. Incident creation writes an outbox event for the escalation worker.
6. The event dispatcher completes its outbox work without making external calls. The incident remains open and is available through the authenticated mobile app incident feed. The mobile app polls that feed every 15 seconds while open and raises device notifications for newly observed incidents.
7. Attendance matching uses consented 512-dimensional embeddings and a configurable similarity threshold. Missing/weak liveness results do not produce verified attendance.

## Local development

Requirements: Docker Engine with Compose v2, Git, and a supported x86-64 or ARM64 environment. For native builds, use Rust 1.89 or newer, Python 3.12, and Node.js 22.12 or newer.

1. Clone the repository and check out `feat/smart-premises-cctv-platform`.
2. Copy `.env.example` to `.env`.
3. Set the Supabase PostgreSQL connection string in `DATABASE_URL` and `ESCALATOR_DATABASE_URL`. The configured database role must be able to authenticate API keys and access the tenant tables.
4. Generate new secrets; never keep the example values:
   - `BOOTSTRAP_TOKEN`: at least 32 random bytes.
   - `FIELD_ENCRYPTION_KEY`: exactly 32 random bytes encoded as 64 hexadecimal characters.
   - `INFERENCE_API_TOKEN`: at least 32 random bytes.
   - `EDGE_QUEUE_ENCRYPTION_KEY`: a unique 32-byte key encoded as 64 hexadecimal characters for each edge node (generate with `openssl rand -hex 32`). Keep it backed up securely: queued offline data cannot be recovered without the key, and do not rotate it while the queue contains pending records.
5. Install operator-licensed ONNX model files and their hash-bound `MODEL.LICENSE` manifests as described in [MODEL-PACK.md](MODEL-PACK.md). Keep the `models/` directory out of Git.
6. Build and start the dashboard, API, inference service, and escalation worker:

```bash
docker compose up --build
```

Open the dashboard at `http://localhost:8081` and the API health endpoint at `http://localhost:8080/health`. The inference endpoint is internal to the Compose network; its health endpoint is `http://inference:8090/health` from other services.

The stack expects the Supabase project to be already migrated. It does not create a local PostgreSQL service or alter Supabase schema during startup.

### Create the first tenant

After the API is healthy, create a tenant and initial site using the one-time bootstrap token:

```bash
curl -X POST http://localhost:8080/api/v1/bootstrap/tenants \
  -H "Authorization: Bearer $BOOTSTRAP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Demo Site Group","slug":"demo-site-group","site_name":"Main Site","timezone":"Africa/Nairobi"}'
```

The response contains an administrator API key and an edge API key. They are returned once. Store them securely. Paste only the administrator key into the dashboard. Set the edge key and returned site UUID in `.env` before enabling an edge node.

### Start an edge node

The edge service is opt-in because it requires a real site ID, edge API key, accessible RTSP cameras, and persistent storage:

```bash
docker compose --profile edge up --build edge
```

The edge node exits safely if the site has no enabled cameras. Add camera records and zones in the dashboard first. Use a dedicated read-only camera/NVR account and private LAN/VPN connectivity.

## ONNX model pack contract

The service deliberately does not download models automatically. The required input/output formats, license manifest fields, SHA-256 verification, and model setup steps are documented in [MODEL-PACK.md](MODEL-PACK.md).

- Object model: YOLOv8-style raw ONNX predictions, `xywh + class scores`, output `[1, 4 + classes, candidates]` or `[1, candidates, 4 + classes]`.
- Face detector: one output tensor of `[N, 5]` rows, each `x1,y1,x2,y2,confidence`, in 640-by-640 letterboxed model coordinates.
- Face embedding model: one 512-value output for a 112-by-112 RGB crop normalized to [-1, 1].
- Optional liveness model: one probability in [0, 1] for the same 112-by-112 normalized crop.

A face model must pass the hash-bound commercial license manifest checks and have `FACE_MODEL_LICENSE_ACCEPTED=true`. The object model independently requires `OBJECT_MODEL_LICENSE_ACCEPTED=true`. Liveness is fail-closed by default: with `BIOMETRIC_REQUIRE_LIVENESS=true`, attendance is not marked verified when the liveness model is absent or returns a score below `LIVENESS_THRESHOLD`.

## Incident evidence storage

The Rust API can store incident snapshots in a private Cloudflare R2 bucket using S3-compatible SigV4 authentication. Configure the server-only `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` values in the API runtime. Do not expose these values to Vite or the dashboard.

When R2 is configured, incoming snapshots are written under the tenant-scoped `pending-archive/{tenant_id}/{incident_id}/snapshot.jpg` key before the incident transaction is committed. The API records the object key, SHA-256 digest, and byte size in `incident_evidence`; the authenticated evidence endpoint retrieves the image from R2. If R2 upload fails, the API returns a retryable service-unavailable response so the edge outbox can retain and retry the event. If R2 is not configured, the existing PostgreSQL bytea storage path remains available for local development and backward compatibility.

The `pending-archive/` prefix is intentionally outside the bucket's seven-day `incidents/` lifecycle rule. Evidence remains in the pending prefix until an authorised archive worker confirms the TeraBox copy. The worker API is tenant-scoped and uses a dedicated one-time `archive_worker_api_key` returned by tenant bootstrap:
- `POST /api/v1/evidence/archive/claim` leases one eligible pending evidence item for five minutes.
- `GET /api/v1/evidence/archive/{incident_id}/source` returns the leased snapshot after SHA-256 verification; send the claim's `lease_token` as the `X-Archive-Lease-Token` header.
- `POST /api/v1/evidence/archive/{incident_id}/complete` accepts `sha256` and `lease_token`, copies and verifies the object under `incidents/{tenant}/{incident}/snapshot.jpg`, marks the archive verified, and removes the pending R2 copy.
- `POST /api/v1/evidence/archive/{incident_id}/fail` accepts `error` and `lease_token`, records a bounded error, and schedules exponential retry (capped at six hours).

Each claim receives a fresh, unguessable lease token. Source reads, completion, and failure reports must present the current token, so a delayed worker cannot complete or fail a job after another worker has reclaimed its expired lease.

The claim endpoint uses row locking with `SKIP LOCKED` so concurrent workers do not receive the same lease. Expired leases can be reclaimed. The API exposes the archive-worker contract, but the TeraBox OAuth/API client and background worker process still require approved TeraBox developer credentials. Clip upload/capture and full cloud end-to-end verification also remain follow-up work.

Apply `supabase/migrations/20261221090000_r2_evidence_storage.sql` before enabling R2 in a deployed API.

## API routes

All tenant API routes require a tenant-scoped bearer API key. Bootstrap uses a separate one-time bootstrap token.

| Route | Purpose |
|---|---|
| `GET /health` | API and database readiness |
| `POST /api/v1/bootstrap/tenants` | Create tenant/site and issue one-time API keys |
| `GET /api/v1/sites`, `POST /api/v1/sites`, `PATCH /api/v1/sites/{id}` | Site management |
| `GET/POST /api/v1/cameras` | Camera management |
| `GET/POST /api/v1/zones` | Restricted polygons and tripwires |
| `GET/POST /api/v1/shifts` | Shift configuration |
| `GET/POST /api/v1/staff` | Employee roster and consent record |
| `POST /api/v1/staff/{id}/face` | Consent- and license-gated face enrollment |
| `POST /api/v1/staff/{id}/exit` | Employee exit and database-triggered face-template purge |
| `GET /api/v1/attendance`, `GET /api/v1/attendance.csv` | Attendance reports and CSV export |
| `GET /api/v1/incidents`, `PATCH /api/v1/incidents/{id}` | Incident review and status updates |
| `GET /api/v1/incidents/{id}/evidence` | Authenticated snapshot retrieval |
| `POST /api/v1/evidence/archive/claim`, `GET /api/v1/evidence/archive/{id}/source`, `POST /api/v1/evidence/archive/{id}/complete`, `POST /api/v1/evidence/archive/{id}/fail` | Tenant-scoped evidence archive worker API; requires the one-time archive worker key and current lease token |
| `GET/PUT /api/v1/escalation/settings`, `GET/POST /api/v1/escalation/contacts` | Legacy response-policy and contact configuration; not used for mobile-app notification delivery |
| `GET /api/v1/edge/config` | Edge-only camera configuration with decrypted RTSP URLs |
| `POST /api/v1/edge/events` | Edge incident ingestion and outbox creation |
| `POST /api/v1/edge/attendance/match` | Edge-to-API attendance matching |

The inference service exposes authenticated internal endpoints `POST /v1/analyze` and `POST /v1/face-embedding`.

## Mobile app installation

The dashboard is an installable Progressive Web App served from the same origin as the API. Use HTTPS in production.

- Android: open the dashboard in Chrome, choose **Install app** when offered, then allow notifications.
- iPhone: open the dashboard in Safari, tap **Share**, then **Add to Home Screen**. Allow notifications if prompted by the installed app.
- Desktop: use the browser install control where available.

The **Mobile alerts** section explains device setup. In-app notification polling currently runs every 15 seconds while the app is open and authenticated. Background delivery while the app is closed is not available yet.

## Security and privacy controls

- Tenant-scoped API keys are stored as SHA-256 hashes. Raw keys are only returned at bootstrap.
- RTSP URLs are encrypted at rest using AES-256-GCM and are never returned by the dashboard camera-list API.
- Supabase RLS remains enabled for tenant-owned tables. API and worker database credentials must be kept server-side.
- Staff face enrollment requires an active employee and an active, unwithdrawn biometric consent record. Employee exit triggers deletion of stored face templates and withdrawal of active consent records.
- Face embeddings are not retained as raw image files by the enrollment endpoint. The camera frames are processed in memory by the inference service.
- Attendance is advisory. Face similarity or liveness failures must go to human review; do not use this system as the sole basis for payroll or disciplinary decisions.
- Complete the required privacy impact assessment, lawful-basis review, notices, retention design, and ODPC obligations before any real staff biometric deployment in Kenya. Technical consent flags are not legal advice or proof of lawful processing.
- Keep camera, database, inference and edge ports private. Terminate TLS at a trusted reverse proxy for any deployment outside localhost.

## Verification

Run the repository checks after installing the appropriate dependencies:

```bash
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace

python -m pip install -r inference/requirements.txt
python -m pytest inference -q

cd dashboard
npm install
npm test -- --run
npm run build
```

GitHub Actions runs Rust format/lint/tests, Python inference tests, dashboard tests/build, fresh PostgreSQL 17 + pgvector schema validation, all production Docker image builds, and an inference liveness/readiness smoke test on pushes and pull requests to `main` and this feature branch.

## Current limitations and production gates

- Real model packs are not stored in this repository. Object detection, face enrollment, and verified biometric attendance remain unavailable until the correct ONNX files and license manifests are supplied.
- The face detector, embedding model, and liveness adapter follow the explicit tensor contract above; the operator must verify that supplied model preprocessing/output matches this contract before deployment.
- Mobile notifications currently use authenticated incident-feed polling every 15 seconds while the PWA is open. The service worker is installable and prepared to display Web Push events, but background delivery while the app is closed is not enabled because a server-side push sender and per-device push-subscription endpoints have not yet been implemented. No third-party voice or SMS provider is configured or called by the dispatcher.
- No live RTSP cameras have been connected or performance-tested from this workspace.
- Deployment to a production host and DNS/TLS setup have not been completed by this repository build pass.
