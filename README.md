# SmartPremises AI — CCTV Analytics and Security Operations

SmartPremises AI turns existing RTSP cameras and NVRs into a multi-site security operations system. It provides polygon intrusion zones, tripwire crossings, durable edge event delivery, incident evidence, an installable mobile operations app, and consent-managed staff attendance.

The codebase is a Rust-first platform with a separate Python ONNX inference service and React PWA dashboard. Model weights are not included: every detector, face, and liveness model must be supplied by the operator with commercial-use rights for the intended deployment.

## Current workspace

| Component | Responsibility |
|---|---|
| `crates/rust-api` | Axum API, tenant API keys, encrypted RTSP secrets, configuration, incident ingestion, staff, attendance, and escalation settings |
| `crates/rust-vision-edge` | FFmpeg RTSP ingestion, reconnect/backoff, frame sampling, geometry, camera tracking, and durable SQLite outbox |
| `crates/rust-escalator` | Incident dispatcher for Web Push, native Android FCM, optional email/WhatsApp and optional voice webhook escalation |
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
6. The event dispatcher claims incident outbox work and sends configured Web Push, Android FCM, email and WhatsApp alerts. The incident remains open for operator review unless a configured voice escalation answers. The native Android app also polls the incident feed while connected and uses WorkManager as a best-effort fallback.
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

### Human account onboarding

The web dashboard uses Supabase Auth Google OAuth. Users select **Continue with Google**, then create their organisation and first premises from the onboarding screen. The authenticated Supabase user is made the owner inside one database transaction; the client cannot submit a user ID or assign itself a role. The operation is idempotent on retry.

Configure `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` on the Rust API runtime. The dashboard uses the project's public publishable key and does not contain a service-role key. Copy `dashboard/.env.example` to `dashboard/.env` for local builds and set `VITE_API_BASE_URL` to the verified HTTPS Rust API origin. Configure the same variables in the Cloudflare Pages build environment; the API origin is deliberately not guessed. Configure the Supabase Auth redirect allowlist to include `https://melyqraguard.melyqratech.site/app` and `melyqra.guard://auth-callback` for the native Android app (plus any local development callback you actually use).

The migration `supabase/migrations/20261219094249_tenant_membership_google_onboarding.sql` creates tenant membership and profile records plus the restricted onboarding RPC. Human API requests are validated against Supabase Auth and then resolved through an active tenant membership. If a user belongs to multiple organisations, the API accepts an `X-Tenant-ID` header only when that membership is active.

The legacy `POST /api/v1/bootstrap/tenants` route remains for controlled machine provisioning and edge-agent setup; do not use it as the normal human signup flow.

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

## API routes

Tenant API routes accept either a tenant-scoped machine API key or a verified Supabase user access token with an active tenant membership. Human sessions are verified with Supabase Auth; tenant selection is checked against membership. Bootstrap uses a separate one-time bootstrap token.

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
| `GET /api/v1/incidents/{id}/evidence` | Authenticated JPEG snapshot retrieval; add `?kind=clip` for a stored MP4 clip |
| `POST /api/v1/mobile-push-tokens`, `DELETE /api/v1/mobile-push-tokens/{id}` | Register/remove encrypted native Android FCM device tokens |
| `GET/PUT /api/v1/escalation/settings`, `GET/POST /api/v1/escalation/contacts` | Legacy response-policy and contact configuration; not used for mobile-app notification delivery |
| `GET /api/v1/edge/config` | Edge-only camera configuration with decrypted RTSP URLs |
| `POST /api/v1/edge/events` | Edge incident ingestion and outbox creation |
| `POST /api/v1/edge/attendance/match` | Edge-to-API attendance matching |

The inference service exposes authenticated internal endpoints `POST /v1/analyze` and `POST /v1/face-embedding`.

## Native Android Google sign-in

The Android app starts Google OAuth through Supabase Auth in the system browser and returns through the `melyqra.guard://auth-callback` deep link. The PKCE verifier and Supabase access/refresh session are encrypted with Android Keystore. The first signed-in user completes the same organisation and first-premises setup as the web dashboard; the database assigns the owner role from the authenticated Supabase identity.

Before distributing an Android build, add `melyqra.guard://auth-callback` to Supabase **Authentication → URL Configuration → Redirect URLs**. Build with the deployed API origin supplied as a Gradle property:

```bash
cd android
./gradlew -PGUARD_API_BASE_URL=https://your-real-api-host assembleRelease
```

Do not publish a release build with a blank API origin. The source default is intentionally blank because this repository does not yet contain a verified production API hostname.

## Mobile app installation

The dashboard is an installable Progressive Web App served from the same origin as the API. Use HTTPS in production. Human users authenticate with Google through Supabase Auth; incomplete accounts are routed to organisation setup before the operations console. Sessions refresh using Supabase refresh tokens.

- Android: open the dashboard in Chrome, choose **Install app** when offered, then allow notifications.
- iPhone: open the dashboard in Safari, tap **Share**, then **Add to Home Screen**. Allow notifications if prompted by the installed app.
- Desktop: use the browser install control where available.

The **Mobile alerts** section lets an administrator create opt-in escalation contacts and register each supported PWA device. The service worker receives server-delivered Web Push while the app is closed; authenticated incident-feed polling remains an in-app fallback while the dashboard is open.

Incident evidence currently produced by the camera edge node is a JPEG snapshot. The API also supports retrieving an MP4 clip if one is stored, but automatic pre/post-event video recording is not enabled in the edge agent yet.\n\n## Security and privacy controls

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
- Web Push registration and server-side delivery, optional Resend email, and optional WhatsApp Cloud API template delivery are implemented in the Rust API/escalator. They are not operational in production until the API and escalator are deployed on a secure host with the matching VAPID pair, field-encryption key, and any selected provider secrets configured. No SMS provider is included; voice webhook escalation remains optional.
- No live RTSP cameras have been connected or performance-tested from this workspace.
- Deployment to a production host and DNS/TLS setup have not been completed by this repository build pass.

## Incident notification delivery

The incident outbox supports four opt-in channels per escalation contact:

- **Web Push** for installed browser/PWA devices, using VAPID and encrypted subscription secrets.
- **Android FCM** for the native Android app, using Firebase Cloud Messaging HTTP v1 and encrypted registration tokens.
- **Email** through the Resend transactional email API.
- **WhatsApp** through the Meta WhatsApp Cloud API and an approved message template.

### Web Push setup

Generate a stable P-256 VAPID key pair on a trusted workstation:

```powershell
node scripts/generate-vapid-keys.mjs
```

Set the resulting `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` on both the API and escalation worker. Use the same `FIELD_ENCRYPTION_KEY` (64 hex characters) already used by the API. Keep the VAPID pair stable; rotating it requires devices to subscribe again.

### Native Android FCM setup

1. Create a Firebase project and register an Android app with application ID `com.melyqra.smartpremises`.
2. Download `google-services.json` into `android/app/` on the build workstation. Do not commit this file.
3. Enable the Firebase Cloud Messaging API for the project and create a dedicated service account with the Firebase Cloud Messaging API Admin permission.
4. Set `FCM_PROJECT_ID` and `FCM_SENDER_ENABLED=true` for the API. Set `FCM_PROJECT_ID`, `FCM_SENDER_ENABLED=true`, and `FCM_SERVICE_ACCOUNT_JSON` for the escalator only. The JSON value is the complete service-account key document; never put it in the API container, Android app, or frontend.
5. Apply the migration `20261216095916_android_fcm_tokens.sql` before enabling token registration.
6. In the Android app, sign in with a human account that has active organisation membership, choose a site and an enabled escalation contact with push opt-in from the loaded dropdowns, then choose Enable Android push. Native Android sign-in uses the Supabase PKCE browser flow and stores access/refresh tokens encrypted with Android Keystore. Set the real API origin at build time with `-PGUARD_API_BASE_URL=https://<your-api-host>`; do not substitute a guessed hostname. If the API origin is omitted, users can complete organisation setup but the app cannot load incidents until a configured API build is installed.

The API encrypts token values with `FIELD_ENCRYPTION_KEY`. The escalator signs a short-lived RS256 service-account assertion, exchanges it for a Google OAuth access token, and sends FCM HTTP v1 messages. Invalid/unregistered FCM tokens are removed. FCM remains disabled until the Firebase app file and server-side credentials are configured.

### Optional email setup

Set `RESEND_API_KEY` and `ALERT_EMAIL_FROM` on the escalation worker. Verify the sender domain with Resend before sending to operators. A contact must have an email address and opt in to email alerts.

### Optional WhatsApp setup

Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_TEMPLATE_NAME`. Optional settings are `WHATSAPP_TEMPLATE_LANGUAGE` (defaults to `en`), `WHATSAPP_GRAPH_API_VERSION` (defaults to `v27.0`), and `GUARD_APP_URL`.

Create and get approval for a WhatsApp utility template with four body text parameters in this order: **severity**, **site name**, **camera name**, and **event type**. A contact must have an E.164 phone number and opt in to WhatsApp alerts. The worker sends template messages so alerts can be initiated outside the 24-hour customer-service window.

### Delivery behavior

Each channel is recorded in `public.notification_deliveries`. Successful destinations are not re-sent when another destination fails and the outbox retries. Missing provider configuration is recorded as skipped; provider errors are recorded as failed. The dashboard's authenticated incident-feed polling remains the fallback when no background-push subscription is registered or the sender is unavailable. The native Android app also uses WorkManager as a best-effort 15-minute fallback; this is not guaranteed delivery and does not run after a force-stop.

Do not put provider tokens or VAPID private keys in the dashboard build, browser storage, or source control. Configure them as secrets in the backend runtime.



## Production deployment path

Melyqra Guard uses **Cloudflare Pages for the public web dashboard** and **Oracle Cloud Infrastructure (OCI) for the Rust API, escalation worker, and private inference service**. Supabase remains the managed authentication and PostgreSQL platform. The camera edge agent runs at each customer premises or private site server, close to its RTSP cameras; camera streams are never exposed as public endpoints.

### Cloudflare Pages

The `melyqra-guard` Pages project and `melyqraguard.melyqratech.site` custom domain are provisioned. The project is connected to `blue-sagan/melyqra` with `dashboard` as its root directory, `npm run build` as its build command, and `dist` as its output directory. Keep production deployments disabled until the API is healthy. After OCI is provisioned, set the production build variable `VITE_API_BASE_URL` to the verified HTTPS API origin, enable the intended production deployment workflow, and set API `CORS_ALLOWED_ORIGINS` to `https://melyqraguard.melyqratech.site`.

### Oracle Cloud runtime (pending account registration)

1. Provision an Always Free-eligible VM only if the OCI console confirms that the selected shape and capacity are free in the chosen region. Do not accept a paid shape, paid support, or an upgrade prompt without explicit approval.
2. Use a supported Ubuntu LTS image, a reserved public IP, encrypted boot volume, and a dedicated non-root deployment user. Restrict SSH ingress to the administrator's trusted IP; expose only HTTPS publicly. Configure the host firewall and OCI network security list consistently.
3. Deploy the root Dockerfile's `api` target and `escalator` target. Configure the API's Supabase URL and publishable key for Auth token verification, PostgreSQL connection, bootstrap token, field-encryption key, inference URL and inference API token. The escalator needs the database connection and field-encryption key plus only the notification credentials for channels that have been explicitly enabled.
4. Deploy `inference/Dockerfile` on the same private network. Do not publish its port. Install only operator-supplied ONNX models with verified commercial-use rights and matching hash-bound license manifests.
5. Create the Cloudflare DNS record for the API hostname only after the OCI public IP exists. Terminate TLS with a valid origin certificate and use Cloudflare SSL/TLS Full (strict). Do not publish a guessed IP or placeholder hostname.
6. Configure `VITE_API_BASE_URL` for Pages and `GUARD_API_BASE_URL` for Android release builds to the same verified API origin. Keep all service-role keys, database passwords, bootstrap tokens, encryption keys, inference tokens, VAPID private keys, FCM service-account JSON, Resend keys, and WhatsApp tokens exclusively in server-side secrets.

### Camera edge and release verification

Deploy the `edge` target at each monitored site using the Compose edge profile, a dedicated read-only RTSP account, persistent encrypted SQLite queue storage, and a unique backed-up `EDGE_QUEUE_ENCRYPTION_KEY`. Connect it to the API over HTTPS or a private tunnel.

Do not declare production ready until the API health endpoint, Google-authenticated tenant onboarding, tenant-scoped endpoints, evidence retrieval, and escalation worker have been tested against the production Supabase project. Complete a controlled synthetic incident test before connecting live cameras. Real camera analytics and biometric attendance additionally require operator-licensed model files, privacy impact assessment, lawful-basis review, notices, retention controls, and applicable ODPC obligations in Kenya.

**Current deployment boundary:** Supabase is active and its Google onboarding migration is applied. The Cloudflare Pages project/domain exist, but production deploys are intentionally disabled while the API hostname does not exist. OCI registration, VM provisioning, API DNS, and production API deployment are the remaining infrastructure steps.
