# SmartPremises AI — CCTV Security, Voice Escalation & Biometric Attendance

SmartPremises AI connects to existing RTSP IP cameras and NVRs to provide zone and tripwire security analytics, resilient edge processing, an incident dashboard, hybrid voice escalation, and consent-managed staff attendance.

The project is a Rust-first workspace with a separate Python ONNX inference service and a React PWA dashboard. Rust owns stream orchestration, durable offline queueing, geometry/cooldowns, tenant API routing and escalation workflow. Python owns GPU/CPU model execution.

## Workspace

- \`crates/rust-vision-edge\`: concurrent RTSP ingestion through FFmpeg, reconnect/backoff, frame sampling, inference calls, zone/tripwire evaluation and SQLite outbox.
- \`crates/rust-escalator\`: severity/quiet-hours policy, per-camera cooldowns, sequential contacts, free-first VoIP webhook and Africa's Talking cellular fallback.
- \`crates/rust-api\`: tenant-scoped REST API, Postgres persistence, staff enrollment, attendance matching/CSV, incident review and configuration.
- \`crates/smart-common\`: shared types and tested polygon/segment geometry.
- \`inference\`: FastAPI + ONNX Runtime adapter for object detection, face embedding and optional liveness model.
- \`dashboard\`: React PWA for zones, incidents, enrollment, attendance exports and escalation contacts.
- \`db/schema.sql\`: PostgreSQL schema and pgvector indexes/RLS.
- \`docker-compose.yml\`: local deployment profile.

## Local start

1. Install Docker Engine + Compose, Rust stable (edition 2024), Python 3.12, and Node 22.
2. Copy \`.env.example\` to \`.env\`; generate a random bootstrap token, API keys and a 32-byte hex encryption key. Do not use example values in production.
3. Put operator-licensed ONNX model files in the model directories described by the environment variables. The inference service deliberately does not download pretrained weights.
4. Run \`docker compose up --build\`.
5. Create a tenant and two scoped API keys:

\`\`\`bash
curl -X POST http://localhost:8080/api/v1/bootstrap/tenants \\
  -H "Authorization: Bearer $BOOTSTRAP_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Demo Site Group","slug":"demo-site-group","site_name":"Main Site","timezone":"Africa/Nairobi"}'
\`\`\`

The response returns an admin key and an edge key once. Store them securely. Enter the admin key in the dashboard, then configure cameras and zones. Configure the edge node with the edge key and site ID. The edge service encrypts no RTSP credentials itself; the API encrypts camera URLs at rest before returning them only to an authorized edge key.

## Important production gates

- **Biometric model license:** InsightFace's code is MIT, but public pretrained weights such as \`buffalo_l\` are restricted to non-commercial research unless separately licensed. Supply a model pack with explicit commercial rights and its license manifest; do not use public research weights in a paid customer deployment. See the [InsightFace license notice](https://github.com/deepinsight/insightface#license).
- **Kenya privacy:** biometric data is sensitive personal data. Configure a lawful basis, give an accessible privacy notice, record freely given informed consent where consent is relied on, support withdrawal/deletion, complete the required DPIA before high-risk deployment, and confirm ODPC registration/obligations. The software consent flag is a technical record, not legal advice or proof that the processing is lawful.
- **Attendance is advisory:** face matching is not the sole basis for disciplinary or payroll action. Low-confidence, absent-liveness, disputed and failed matches go to manager review; provide a non-biometric alternative and correction process.
- **Calling costs:** the VoIP webhook is the free-first integration boundary (connect a self-hosted WebRTC/PWA or approved Telegram calling bridge). Africa's Talking cellular calls are paid outside sandbox. Set timeouts and per-site budgets.
- **Security:** terminate TLS at a trusted reverse proxy, rotate tenant keys, restrict database access, keep camera/AI ports private, encrypt backups, configure retention/deletion, and never expose RTSP credentials or inference tokens in the browser.

## Build and test

\`\`\`bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
python -m pip install -r inference/requirements.txt
python -m pytest inference
cd dashboard && npm ci && npm test -- --run && npm run build
\`\`\`

## Camera setup

The edge node pulls encrypted camera stream URLs and zone policy from the API. Use a dedicated read-only camera/NVR account, prefer RTSP over a private LAN/VPN, and use the lowest-resolution substream that meets the detection requirement. Sampling defaults to 2 FPS and is configurable per camera (1–5 FPS). FFmpeg must be installed in the edge image.

## Edge reliability

Each event and JPEG snapshot is first committed to the edge SQLite outbox. Successful API delivery acknowledges the row; failures retain it for retry with bounded exponential backoff. The edge database should live on persistent local storage, not an ephemeral container layer.

## API overview

- \`GET /health\`
- \`POST /api/v1/bootstrap/tenants\`
- \`GET /api/v1/edge/config\`
- \`POST /api/v1/edge/events\`
- \`POST /api/v1/edge/attendance/match\`
- \`GET/POST /api/v1/cameras\`
- \`GET/POST /api/v1/zones\`
- \`GET/POST /api/v1/staff\`
- \`POST /api/v1/staff/{id}/face\`
- \`GET /api/v1/attendance\` and \`GET /api/v1/attendance.csv\`
- \`GET /api/v1/incidents\`, \`PATCH /api/v1/incidents/{id}\`
- \`GET/PUT /api/v1/escalation/settings\`, \`GET/POST /api/v1/escalation/contacts\`

All tenant APIs require a tenant-scoped bearer key. Bootstrap is separately protected. Routes are versioned under \`/api/v1\`.

## Licensing

Application code is MIT. Model weights are not bundled. Each detector, face-recognition model, liveness model, and optional telephony/WebRTC adapter must be reviewed and licensed for the intended deployment. NVIDIA LocateAnything-3B is not a default runtime dependency.


## Supabase database

This deployment uses the user's Supabase project `eoxwfqzildmtqfnkchwl` (PostgreSQL 17, `eu-central-1`), not a separate local Postgres service. The core schema is applied as migration `smartpremises_cctv_attendance_core`; a second migration hardens function search paths and adds tenant foreign-key indexes. pgvector 0.8.2 is installed in the `extensions` schema and the 512-dimensional face vector index is present.

Set `DATABASE_URL` and `ESCALATOR_DATABASE_URL` in your private `.env` using the password from the Supabase project Connect panel. The checked-in `.env.example` contains only the project host and a password placeholder. Keep all database credentials and the server-only service-role key out of Git and out of browser bundles. All tenant-scoped SQL requests must run inside a transaction that sets `app.tenant_id` before accessing tenant tables; the database enforces tenant isolation with RLS.
