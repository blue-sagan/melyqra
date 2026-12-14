use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{postgres::PgPool, Row, Transaction, Postgres};
use std::{env, str::FromStr, sync::Arc};
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    pool: PgPool,
    bootstrap_token: Arc<String>,
    field_cipher: Arc<Aes256Gcm>,
}

impl AppState {
    pub fn from_env(pool: PgPool) -> anyhow::Result<Self> {
        let bootstrap_token = env::var("BOOTSTRAP_TOKEN")
            .map_err(|_| anyhow::anyhow!("BOOTSTRAP_TOKEN is required"))?;
        if bootstrap_token.as_bytes().len() < 32 {
            anyhow::bail!("BOOTSTRAP_TOKEN must contain at least 32 bytes");
        }
        let key_hex = env::var("FIELD_ENCRYPTION_KEY")
            .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is required"))?;
        let key = hex::decode(key_hex)?;
        if key.len() != 32 {
            anyhow::bail!("FIELD_ENCRYPTION_KEY must be exactly 32 bytes encoded as 64 hex characters");
        }
        let field_cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is invalid"))?;
        Ok(Self {
            pool,
            bootstrap_token: Arc::new(bootstrap_token),
            field_cipher: Arc::new(field_cipher),
        })
    }
}

pub fn router(state: AppState) -> Router {
    let allowed_origins: Vec<HeaderValue> = env::var("CORS_ALLOWED_ORIGINS")
        .unwrap_or_else(|_| "http://localhost:5173".to_owned())
        .split(',')
        .filter_map(|origin| HeaderValue::from_str(origin.trim()).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::PUT, Method::OPTIONS])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    Router::new()
        .route("/health", get(health))
        .route("/api/v1/bootstrap/tenants", post(bootstrap_tenant))
        .route("/api/v1/edge/config", get(edge_config))
        .route("/api/v1/edge/events", post(ingest_event))
        .route("/api/v1/cameras", get(list_cameras).post(create_camera))
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into() }
    }

    fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response<Body> {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

#[derive(Debug, Clone)]
struct AuthContext {
    tenant_id: Uuid,
    role: String,
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, ApiError> {
    let value = headers.get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "bearer token is required"))?;
    value.strip_prefix("Bearer ")
        .filter(|token| !token.trim().is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "bearer token is required"))
}

async fn authenticate(headers: &HeaderMap, state: &AppState) -> Result<AuthContext, ApiError> {
    let token = bearer_token(headers)?;
    let digest = hash_secret(token);
    let row = sqlx::query(
        "SELECT tenant_id, role FROM public.api_keys WHERE key_hash = $1 AND revoked_at IS NULL"
    )
    .bind(digest)
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "invalid or revoked API key"))?;

    let tenant_id: Uuid = row.try_get("tenant_id").map_err(|_| ApiError::internal())?;
    let role: String = row.try_get("role").map_err(|_| ApiError::internal())?;
    Ok(AuthContext { tenant_id, role })
}

fn require_role(auth: &AuthContext, permitted: &[&str]) -> Result<(), ApiError> {
    if permitted.iter().any(|role| *role == auth.role) {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::FORBIDDEN, "API key does not have permission for this operation"))
    }
}

async fn set_tenant_context(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
) -> Result<(), ApiError> {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant_id.to_string())
        .execute(&mut **tx)
        .await
        .map_err(|_| ApiError::internal())?;
    Ok(())
}

fn hash_secret(secret: &str) -> Vec<u8> {
    Sha256::digest(secret.as_bytes()).to_vec()
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().zip(right).fold(0_u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn new_api_key() -> String {
    format!("sp_live_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn encrypt_field(cipher: &Aes256Gcm, plaintext: &[u8]) -> Result<Vec<u8>, ApiError> {
    let random = Uuid::new_v4();
    let nonce_bytes = &random.as_bytes()[..12];
    let ciphertext = cipher.encrypt(Nonce::from_slice(nonce_bytes), plaintext)
        .map_err(|_| ApiError::internal())?;
    let mut output = Vec::with_capacity(12 + ciphertext.len());
    output.extend_from_slice(nonce_bytes);
    output.extend_from_slice(&ciphertext);
    Ok(output)
}

fn decrypt_field(cipher: &Aes256Gcm, ciphertext: &[u8]) -> Result<String, ApiError> {
    if ciphertext.len() <= 12 {
        return Err(ApiError::internal());
    }
    let (nonce, encrypted) = ciphertext.split_at(12);
    let plaintext = cipher.decrypt(Nonce::from_slice(nonce), encrypted)
        .map_err(|_| ApiError::internal())?;
    String::from_utf8(plaintext).map_err(|_| ApiError::internal())
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    sqlx::query("SELECT 1").execute(&state.pool).await.map_err(|_| {
        ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "database unavailable")
    })?;
    Ok(Json(json!({ "ok": true, "service": "smartpremises-api" })))
}

#[derive(Debug, Deserialize)]
struct BootstrapRequest {
    name: String,
    slug: String,
    site_name: String,
    #[serde(default = "default_timezone")]
    timezone: String,
}
fn default_timezone() -> String { "Africa/Nairobi".to_owned() }

#[derive(Debug, Serialize)]
struct BootstrapResponse {
    tenant_id: Uuid,
    site_id: Uuid,
    admin_api_key: String,
    edge_api_key: String,
    warning: &'static str,
}

async fn bootstrap_tenant(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<BootstrapRequest>,
) -> Result<(StatusCode, Json<BootstrapResponse>), ApiError> {
    let supplied = bearer_token(&headers)?;
    if !constant_time_eq(supplied.as_bytes(), state.bootstrap_token.as_bytes()) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "invalid bootstrap token"));
    }
    if request.name.trim().is_empty()
        || request.name.len() > 120
        || request.site_name.trim().is_empty()
        || request.site_name.len() > 120
        || request.slug.len() > 80
        || request.slug.is_empty()
        || !request.slug.bytes().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'-')
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "tenant name, site name or lowercase slug is invalid"));
    }
    if chrono_tz::Tz::from_str(&request.timezone).is_err() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "timezone must be a valid IANA timezone"));
    }

    let admin_key = new_api_key();
    let edge_key = new_api_key();
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    let tenant_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.tenants(name, slug, timezone) VALUES ($1, $2, $3) RETURNING id"
    )
    .bind(request.name.trim())
    .bind(request.slug)
    .bind(request.timezone)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        if error.as_database_error().and_then(|e| e.code()).as_deref() == Some("23505") {
            ApiError::new(StatusCode::CONFLICT, "tenant slug already exists")
        } else {
            ApiError::internal()
        }
    })?;

    set_tenant_context(&mut tx, tenant_id).await?;
    let site_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.sites(tenant_id, name) VALUES ($1, $2) RETURNING id"
    )
    .bind(tenant_id)
    .bind(request.site_name.trim())
    .fetch_one(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;

    for (key, label, role) in [
        (&admin_key, "Initial administrator", "admin"),
        (&edge_key, "Initial edge node", "edge"),
    ] {
        sqlx::query(
            "INSERT INTO public.api_keys(key_hash, tenant_id, label, role, scopes) VALUES ($1, $2, $3, $4, $5)"
        )
        .bind(hash_secret(key))
        .bind(tenant_id)
        .bind(label)
        .bind(role)
        .bind(Vec::<String>::new())
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;

    Ok((StatusCode::CREATED, Json(BootstrapResponse {
        tenant_id,
        site_id,
        admin_api_key: admin_key,
        edge_api_key: edge_key,
        warning: "API keys are shown once. Store them in a secrets manager; do not put them in the browser or Git.",
    })))
}

#[derive(Debug, Deserialize)]
struct SiteQuery {
    site_id: Uuid,
}

async fn edge_config(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<SiteQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["edge", "admin"])?;

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let site_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM public.sites WHERE tenant_id = $1 AND id = $2 AND is_closed = false)"
    )
    .bind(auth.tenant_id)
    .bind(query.site_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    if !site_exists {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "site not found or closed"));
    }

    let cameras = sqlx::query(
        "SELECT id, name, rtsp_url_ciphertext, sample_fps, enabled, attendance_camera \
         FROM public.cameras WHERE tenant_id = $1 AND site_id = $2 AND enabled = true ORDER BY name"
    )
    .bind(auth.tenant_id)
    .bind(query.site_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;

    let mut camera_values = Vec::with_capacity(cameras.len());
    for camera in cameras {
        let camera_id: Uuid = camera.try_get("id").map_err(|_| ApiError::internal())?;
        let encrypted: Vec<u8> = camera.try_get("rtsp_url_ciphertext").map_err(|_| ApiError::internal())?;
        let rtsp_url = decrypt_field(&state.field_cipher, &encrypted)?;
        let zones = sqlx::query(
            "SELECT id, camera_id, name, kind, polygon, tripwire, severity::text AS severity, \
                    cooldown_seconds, armed_only, enabled \
             FROM public.zones WHERE tenant_id = $1 AND site_id = $2 AND camera_id = $3 AND enabled = true ORDER BY name"
        )
        .bind(auth.tenant_id)
        .bind(query.site_id)
        .bind(camera_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;

        let mut zone_values = Vec::with_capacity(zones.len());
        for zone in zones {
            let polygon: Value = zone.try_get("polygon").map_err(|_| ApiError::internal())?;
            let tripwire: Option<Value> = zone.try_get("tripwire").map_err(|_| ApiError::internal())?;
            zone_values.push(json!({
                "id": zone.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
                "camera_id": camera_id,
                "name": zone.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
                "kind": zone.try_get::<String, _>("kind").map_err(|_| ApiError::internal())?,
                "polygon": polygon,
                "tripwire": tripwire,
                "severity": zone.try_get::<String, _>("severity").map_err(|_| ApiError::internal())?,
                "cooldown_seconds": zone.try_get::<i32, _>("cooldown_seconds").map_err(|_| ApiError::internal())?,
                "armed_only": zone.try_get::<bool, _>("armed_only").map_err(|_| ApiError::internal())?,
                "enabled": zone.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?
            }));
        }

        camera_values.push(json!({
            "id": camera_id,
            "name": camera.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
            "rtsp_url": rtsp_url,
            "sample_fps": camera.try_get::<i16, _>("sample_fps").map_err(|_| ApiError::internal())?,
            "enabled": camera.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?,
            "attendance_camera": camera.try_get::<bool, _>("attendance_camera").map_err(|_| ApiError::internal())?,
            "zones": zone_values
        }));
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;

    Ok(Json(json!({
        "tenant_id": auth.tenant_id,
        "site_id": query.site_id,
        "cameras": camera_values
    })))
}

async fn ingest_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<smart_common::SecurityEvent>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["edge", "admin"])?;
    if event.tenant_id != auth.tenant_id
        || !event.confidence.is_finite()
        || !(0.0..=1.0).contains(&event.confidence)
        || event.description.len() > 2000
        || event.event_type.len() > 80
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "event payload is invalid for this tenant"));
    }

    let snapshot = event.snapshot_base64.as_deref()
        .map(|encoded| STANDARD.decode(encoded))
        .transpose()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "snapshot is not valid base64"))?;
    if snapshot.as_ref().is_some_and(|bytes| bytes.len() > 4 * 1024 * 1024) {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "snapshot exceeds 4 MiB"));
    }

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    sqlx::query(
        "INSERT INTO public.incidents( \
            id, tenant_id, site_id, camera_id, zone_id, severity, event_type, description, \
            confidence, metadata, detected_at \
         ) VALUES ($1, $2, $3, $4, $5, $6::public.incident_severity, $7, $8, $9, $10, $11) \
         ON CONFLICT (id) DO NOTHING"
    )
    .bind(event.id)
    .bind(auth.tenant_id)
    .bind(event.site_id)
    .bind(event.camera_id)
    .bind(event.zone_id)
    .bind(event.severity.as_db_value())
    .bind(&event.event_type)
    .bind(&event.description)
    .bind(event.confidence)
    .bind(&event.metadata)
    .bind(event.detected_at)
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "event references an unknown tenant site, camera or zone"))?;

    if let Some(bytes) = snapshot {
        sqlx::query(
            "INSERT INTO public.incident_evidence(tenant_id, incident_id, snapshot_bytes, mime_type) \
             VALUES ($1, $2, $3, 'image/jpeg') ON CONFLICT DO NOTHING"
        )
        .bind(auth.tenant_id)
        .bind(event.id)
        .bind(bytes)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::ACCEPTED)
}

#[derive(Debug, Deserialize)]
struct CameraInput {
    site_id: Uuid,
    name: String,
    #[serde(default)]
    location_label: Option<String>,
    rtsp_url: String,
    #[serde(default = "default_sample_fps")]
    sample_fps: i16,
    #[serde(default)]
    attendance_camera: bool,
}
fn default_sample_fps() -> i16 { 2 }

async fn list_cameras(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin", "edge", "worker"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, site_id, name, location_label, sample_fps, enabled, attendance_camera, last_seen_at \
         FROM public.cameras WHERE tenant_id = $1 ORDER BY created_at DESC"
    )
    .bind(auth.tenant_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    let items: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| {
        Ok(json!({
            "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
            "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
            "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
            "location_label": row.try_get::<Option<String>, _>("location_label").map_err(|_| ApiError::internal())?,
            "sample_fps": row.try_get::<i16, _>("sample_fps").map_err(|_| ApiError::internal())?,
            "enabled": row.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?,
            "attendance_camera": row.try_get::<bool, _>("attendance_camera").map_err(|_| ApiError::internal())?,
            "last_seen_at": row.try_get::<Option<chrono::DateTime<chrono::Utc>>, _>("last_seen_at").map_err(|_| ApiError::internal())?
        }))
    }).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!({ "cameras": items? })))
}

async fn create_camera(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<CameraInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.name.trim().is_empty()
        || input.name.len() > 120
        || !(1..=5).contains(&input.sample_fps)
        || !(input.rtsp_url.starts_with("rtsp://") || input.rtsp_url.starts_with("rtsps://"))
        || input.rtsp_url.len() > 2048
        || input.rtsp_url.chars().any(char::is_control)
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "camera name, FPS or RTSP URL is invalid"));
    }
    let encrypted_url = encrypt_field(&state.field_cipher, input.rtsp_url.as_bytes())?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.cameras(tenant_id, site_id, name, location_label, rtsp_url_ciphertext, sample_fps, attendance_camera) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id"
    )
    .bind(auth.tenant_id)
    .bind(input.site_id)
    .bind(input.name.trim())
    .bind(input.location_label)
    .bind(encrypted_url)
    .bind(input.sample_fps)
    .bind(input.attendance_camera)
    .fetch_one(&mut *tx)
    .await
    .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "site does not exist or camera name is already in use"))?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "name": input.name.trim(), "enabled": true }))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_key_hash_is_fixed_length_and_never_the_plaintext() {
        let secret = "sp_live_test_key_0123456789";
        let digest = hash_secret(secret);
        assert_eq!(digest.len(), 32);
        assert_ne!(digest, secret.as_bytes());
    }

    #[test]
    fn constant_time_comparison_checks_equal_and_unequal_values() {
        assert!(constant_time_eq(b"same-secret", b"same-secret"));
        assert!(!constant_time_eq(b"same-secret", b"other-secret"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn rtsp_field_encryption_round_trips_and_uses_a_fresh_nonce() {
        let cipher = Aes256Gcm::new_from_slice(&[7_u8; 32]).unwrap();
        let plaintext = b"rtsp://camera.local/private";
        let first = encrypt_field(&cipher, plaintext).unwrap();
        let second = encrypt_field(&cipher, plaintext).unwrap();
        assert_ne!(first, second);
        assert_eq!(decrypt_field(&cipher, &first).unwrap().as_bytes(), plaintext);
    }

    #[test]
    fn rejects_ciphertext_without_nonce_and_authentication_tag() {
        let cipher = Aes256Gcm::new_from_slice(&[7_u8; 32]).unwrap();
        assert!(decrypt_field(&cipher, &[1, 2, 3]).is_err());
    }
}
