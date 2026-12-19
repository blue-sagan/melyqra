use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Row, Transaction, postgres::PgPool};
use std::{env, str::FromStr, sync::Arc};
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    pool: PgPool,
    bootstrap_token: Arc<String>,
    field_cipher: Arc<Aes256Gcm>,
    inference_client: reqwest::Client,
    inference_url: String,
    inference_token: String,
    push_public_key: Option<String>,
    push_enabled: bool,
    mobile_push_enabled: bool,
}

impl AppState {
    pub fn from_env(pool: PgPool) -> anyhow::Result<Self> {
        let bootstrap_token = env::var("BOOTSTRAP_TOKEN")
            .map_err(|_| anyhow::anyhow!("BOOTSTRAP_TOKEN is required"))?;
        if bootstrap_token.len() < 32 {
            anyhow::bail!("BOOTSTRAP_TOKEN must contain at least 32 bytes");
        }
        let key_hex = env::var("FIELD_ENCRYPTION_KEY")
            .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is required"))?;
        let key = hex::decode(key_hex)?;
        if key.len() != 32 {
            anyhow::bail!(
                "FIELD_ENCRYPTION_KEY must be exactly 32 bytes encoded as 64 hex characters"
            );
        }
        let field_cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is invalid"))?;
        let inference_url = env::var("INFERENCE_URL")
            .unwrap_or_else(|_| "http://inference:8090".to_owned())
            .trim_end_matches('/')
            .to_owned();
        let inference_token = env::var("INFERENCE_API_TOKEN")
            .map_err(|_| anyhow::anyhow!("INFERENCE_API_TOKEN is required by the API"))?;
        if inference_token.len() < 32 {
            anyhow::bail!("INFERENCE_API_TOKEN must contain at least 32 bytes");
        }
        let inference_client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(45))
            .pool_max_idle_per_host(8)
            .build()?;
        let push_public_key = env::var("VAPID_PUBLIC_KEY")
            .ok()
            .filter(|value| !value.trim().is_empty());
        if let Some(public_key) = &push_public_key {
            let decoded = URL_SAFE_NO_PAD
                .decode(public_key)
                .map_err(|_| anyhow::anyhow!("VAPID_PUBLIC_KEY must be unpadded base64url"))?;
            if decoded.len() != 65 || decoded.first() != Some(&4) {
                anyhow::bail!("VAPID_PUBLIC_KEY must be an uncompressed P-256 public key");
            }
        }
        let push_enabled = push_public_key.is_some()
            && env::var("VAPID_PRIVATE_KEY").is_ok_and(|value| !value.trim().is_empty())
            && env::var("VAPID_SUBJECT").is_ok_and(|value| !value.trim().is_empty());
        Ok(Self {
            pool,
            bootstrap_token: Arc::new(bootstrap_token),
            field_cipher: Arc::new(field_cipher),
            inference_client,
            inference_url,
            inference_token,
            push_public_key,
            push_enabled,
            mobile_push_enabled: env::var("FCM_PROJECT_ID")
                .is_ok_and(|value| !value.trim().is_empty())
                && env::var("FCM_SENDER_ENABLED")
                    .is_ok_and(|value| value.eq_ignore_ascii_case("true")),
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
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    Router::new()
        .route("/health", get(health))
        .route("/api/v1/bootstrap/tenants", post(bootstrap_tenant))
        .route(
            "/api/v1/legal/acceptance",
            get(get_legal_acceptance).post(accept_legal_terms),
        )
        .route("/api/v1/edge/config", get(edge_config))
        .route("/api/v1/edge/events", post(ingest_event))
        .route("/api/v1/cameras", get(list_cameras).post(create_camera))
        .route("/api/v1/sites", get(list_sites).post(create_site))
        .route("/api/v1/sites/{id}", patch(update_site))
        .route("/api/v1/shifts", get(list_shifts).post(create_shift))
        .route("/api/v1/zones", get(list_zones).post(create_zone))
        .route("/api/v1/staff", get(list_staff).post(create_staff))
        .route("/api/v1/staff/{id}/exit", post(exit_staff))
        .route("/api/v1/staff/{id}/face", post(enroll_staff_face))
        .route("/api/v1/edge/attendance/match", post(match_attendance))
        .route("/api/v1/attendance", get(list_attendance))
        .route("/api/v1/attendance/{id}", patch(review_attendance))
        .route("/api/v1/attendance.csv", get(attendance_csv))
        .route("/api/v1/incidents", get(list_incidents))
        .route("/api/v1/incidents/{id}", patch(update_incident))
        .route("/api/v1/incidents/{id}/evidence", get(incident_evidence))
        .route(
            "/api/v1/incidents/{id}/evidence/clip",
            post(upload_incident_clip),
        )
        .route(
            "/api/v1/incidents/{id}/deliveries",
            get(incident_deliveries),
        )
        .route("/api/v1/push/config", get(push_config))
        .route(
            "/api/v1/push-subscriptions",
            post(register_push_subscription),
        )
        .route(
            "/api/v1/push-subscriptions/{id}",
            axum::routing::delete(delete_push_subscription),
        )
        .route(
            "/api/v1/mobile-push-tokens",
            post(register_mobile_push_token),
        )
        .route(
            "/api/v1/mobile-push-tokens/{id}",
            axum::routing::delete(delete_mobile_push_token),
        )
        .route(
            "/api/v1/escalation/settings",
            get(get_escalation_settings).put(save_escalation_settings),
        )
        .route(
            "/api/v1/escalation/contacts",
            get(list_escalation_contacts).post(create_escalation_contact),
        )
        .layer(DefaultBodyLimit::max(12 * 1024 * 1024))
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
        Self {
            status,
            message: message.into(),
        }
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
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "bearer token is required"))?;
    value
        .strip_prefix("Bearer ")
        .filter(|token| !token.trim().is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "bearer token is required"))
}

const TERMS_VERSION: &str = "2026-12-19";
const PRIVACY_VERSION: &str = "2026-12-15";

fn legal_versions_match(terms: &str, privacy: &str) -> bool {
    terms == TERMS_VERSION && privacy == PRIVACY_VERSION
}

async fn authenticate_identity(
    headers: &HeaderMap,
    state: &AppState,
) -> Result<(AuthContext, Vec<u8>), ApiError> {
    let token = bearer_token(headers)?;
    let digest = hash_secret(token);
    let row = sqlx::query(
        "SELECT tenant_id, role FROM public.api_keys WHERE key_hash = $1 AND revoked_at IS NULL",
    )
    .bind(digest.clone())
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "invalid or revoked API key"))?;

    let tenant_id: Uuid = row.try_get("tenant_id").map_err(|_| ApiError::internal())?;
    let role: String = row.try_get("role").map_err(|_| ApiError::internal())?;
    Ok((AuthContext { tenant_id, role }, digest))
}

async fn authenticate(headers: &HeaderMap, state: &AppState) -> Result<AuthContext, ApiError> {
    let (auth, key_hash) = authenticate_identity(headers, state).await?;
    if auth.role == "admin" {
        let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
        set_tenant_context(&mut tx, auth.tenant_id).await?;
        let accepted: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM public.tenant_legal_acceptances WHERE tenant_id = $1 AND api_key_hash = $2 AND terms_version = $3 AND privacy_version = $4)"
        )
        .bind(auth.tenant_id).bind(hex::encode(key_hash)).bind(TERMS_VERSION).bind(PRIVACY_VERSION)
        .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
        tx.commit().await.map_err(|_| ApiError::internal())?;
        if !accepted {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "Terms of Service and Privacy Policy acceptance is required before dashboard access",
            ));
        }
    }
    Ok(auth)
}

#[derive(Debug, Deserialize)]
struct LegalAcceptanceInput {
    terms_version: String,
    privacy_version: String,
    accept_terms: bool,
    acknowledge_privacy: bool,
}

async fn get_legal_acceptance(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let (auth, key_hash) = authenticate_identity(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let accepted: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM public.tenant_legal_acceptances WHERE tenant_id = $1 AND api_key_hash = $2 AND terms_version = $3 AND privacy_version = $4)"
    )
    .bind(auth.tenant_id).bind(hex::encode(key_hash)).bind(TERMS_VERSION).bind(PRIVACY_VERSION)
    .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(
        json!({ "accepted": accepted, "terms_version": TERMS_VERSION, "privacy_version": PRIVACY_VERSION }),
    ))
}

async fn accept_legal_terms(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<LegalAcceptanceInput>,
) -> Result<StatusCode, ApiError> {
    let (auth, key_hash) = authenticate_identity(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !input.accept_terms
        || !input.acknowledge_privacy
        || !legal_versions_match(&input.terms_version, &input.privacy_version)
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "You must accept the current Terms of Service and acknowledge the current Privacy Policy",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    sqlx::query(
        "INSERT INTO public.tenant_legal_acceptances (tenant_id, api_key_hash, terms_version, privacy_version, accepted_at, user_agent) VALUES ($1, $2, $3, $4, now(), $5) ON CONFLICT (tenant_id, api_key_hash) DO UPDATE SET terms_version = EXCLUDED.terms_version, privacy_version = EXCLUDED.privacy_version, accepted_at = now(), user_agent = EXCLUDED.user_agent"
    )
    .bind(auth.tenant_id).bind(hex::encode(key_hash)).bind(TERMS_VERSION).bind(PRIVACY_VERSION)
    .bind(headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("unknown").chars().take(512).collect::<String>())
    .execute(&mut *tx).await.map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

fn require_role(auth: &AuthContext, permitted: &[&str]) -> Result<(), ApiError> {
    if permitted.iter().any(|role| *role == auth.role) {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "API key does not have permission for this operation",
        ))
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
    left.iter()
        .zip(right)
        .fold(0_u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

fn valid_push_subscription(endpoint: &str, p256dh: &str, auth: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else {
        return false;
    };
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    let trusted_push_host = host == "fcm.googleapis.com"
        || host == "updates.push.services.mozilla.com"
        || host == "push.services.mozilla.com"
        || host.ends_with(".push.services.mozilla.com")
        || host == "notify.windows.com"
        || host.ends_with(".notify.windows.com")
        || host == "web.push.apple.com"
        || host == "push.apple.com"
        || host.ends_with(".push.apple.com");
    let valid_key = |value: &str, min: usize, max: usize| {
        (min..=max).contains(&value.len())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    };
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && trusted_push_host
        && valid_key(p256dh, 80, 100)
        && valid_key(auth, 16, 32)
}

fn new_api_key() -> String {
    format!(
        "sp_live_{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

fn encrypt_field(cipher: &Aes256Gcm, plaintext: &[u8]) -> Result<Vec<u8>, ApiError> {
    let random = Uuid::new_v4();
    let nonce_bytes = &random.as_bytes()[..12];
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(nonce_bytes), plaintext)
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
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce), encrypted)
        .map_err(|_| ApiError::internal())?;
    String::from_utf8(plaintext).map_err(|_| ApiError::internal())
}

async fn push_config(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "enabled": state.push_enabled,
        "public_key": state.push_public_key.as_deref()
    }))
}

#[derive(Debug, Deserialize)]
struct PushSubscriptionKeys {
    p256dh: String,
    auth: String,
}

#[derive(Debug, Deserialize)]
struct PushSubscriptionInput {
    site_id: Uuid,
    contact_id: Uuid,
    endpoint: String,
    keys: PushSubscriptionKeys,
}

async fn register_push_subscription(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<PushSubscriptionInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !state.push_enabled {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "background push is not configured on this server",
        ));
    }
    if !valid_push_subscription(&input.endpoint, &input.keys.p256dh, &input.keys.auth) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "push subscription is invalid or uses an unsupported push service",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let contact_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM public.escalation_contacts WHERE tenant_id = $1 AND site_id = $2 AND id = $3 AND enabled = true AND notify_push = true)"
    )
    .bind(auth.tenant_id).bind(input.site_id).bind(input.contact_id)
    .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
    if !contact_exists {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "select an enabled escalation contact for this site",
        ));
    }
    let endpoint_hash = hex::encode(hash_secret(&input.endpoint));
    let endpoint_ciphertext = encrypt_field(&state.field_cipher, input.endpoint.as_bytes())?;
    let p256dh_ciphertext = encrypt_field(&state.field_cipher, input.keys.p256dh.as_bytes())?;
    let auth_ciphertext = encrypt_field(&state.field_cipher, input.keys.auth.as_bytes())?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.push_subscriptions(tenant_id, contact_id, endpoint, p256dh, auth_secret, endpoint_ciphertext, p256dh_ciphertext, auth_secret_ciphertext) VALUES ($1, $2, $3, 'encrypted:v1', 'encrypted:v1', $4, $5, $6) ON CONFLICT (tenant_id, endpoint) DO UPDATE SET contact_id = EXCLUDED.contact_id, endpoint_ciphertext = EXCLUDED.endpoint_ciphertext, p256dh_ciphertext = EXCLUDED.p256dh_ciphertext, auth_secret_ciphertext = EXCLUDED.auth_secret_ciphertext, created_at = now() RETURNING id"
    )
    .bind(auth.tenant_id).bind(input.contact_id).bind(endpoint_hash)
    .bind(endpoint_ciphertext).bind(p256dh_ciphertext).bind(auth_ciphertext)
    .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "registered": true})),
    ))
}

async fn delete_push_subscription(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    sqlx::query("DELETE FROM public.push_subscriptions WHERE tenant_id = $1 AND id = $2")
        .bind(auth.tenant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct MobilePushTokenInput {
    site_id: Uuid,
    contact_id: Uuid,
    token: String,
}

fn valid_fcm_token(token: &str) -> bool {
    (20..=4096).contains(&token.len()) && token.bytes().all(|byte| byte.is_ascii_graphic())
}

async fn register_mobile_push_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<MobilePushTokenInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !state.mobile_push_enabled {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "native Android push is not configured on this server",
        ));
    }
    if !valid_fcm_token(&input.token) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "FCM registration token is invalid",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let contact_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM public.escalation_contacts WHERE tenant_id=$1 AND site_id=$2 AND id=$3 AND enabled=true AND notify_push=true)"
    )
    .bind(auth.tenant_id).bind(input.site_id).bind(input.contact_id)
    .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
    if !contact_exists {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "select an enabled push escalation contact for this site",
        ));
    }
    let token_hash = hex::encode(hash_secret(&input.token));
    let token_ciphertext = encrypt_field(&state.field_cipher, input.token.as_bytes())?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.android_push_tokens(tenant_id,site_id,contact_id,token_hash,token_ciphertext)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(tenant_id,token_hash) DO UPDATE
         SET site_id=EXCLUDED.site_id,contact_id=EXCLUDED.contact_id,token_ciphertext=EXCLUDED.token_ciphertext,updated_at=now()
         RETURNING id"
    )
    .bind(auth.tenant_id).bind(input.site_id).bind(input.contact_id).bind(token_hash).bind(token_ciphertext)
    .fetch_one(&mut *tx).await.map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id":id,"registered":true})),
    ))
}

async fn delete_mobile_push_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    sqlx::query("DELETE FROM public.android_push_tokens WHERE tenant_id=$1 AND id=$2")
        .bind(auth.tenant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    sqlx::query("SELECT 1")
        .execute(&state.pool)
        .await
        .map_err(|_| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "database unavailable"))?;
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
fn default_timezone() -> String {
    "Africa/Nairobi".to_owned()
}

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
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "invalid bootstrap token",
        ));
    }
    if request.name.trim().is_empty()
        || request.name.len() > 120
        || request.site_name.trim().is_empty()
        || request.site_name.len() > 120
        || request.slug.len() > 80
        || request.slug.is_empty()
        || !request
            .slug
            .bytes()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'-')
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "tenant name, site name or lowercase slug is invalid",
        ));
    }
    if chrono_tz::Tz::from_str(&request.timezone).is_err() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "timezone must be a valid IANA timezone",
        ));
    }

    let admin_key = new_api_key();
    let edge_key = new_api_key();
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    let tenant_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.tenants(name, slug, timezone) VALUES ($1, $2, $3) RETURNING id",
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
        "INSERT INTO public.sites(tenant_id, name) VALUES ($1, $2) RETURNING id",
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

    Ok((
        StatusCode::CREATED,
        Json(BootstrapResponse {
            tenant_id,
            site_id,
            admin_api_key: admin_key,
            edge_api_key: edge_key,
            warning: "API keys are shown once. Store them in a secrets manager; do not put them in the browser or Git.",
        }),
    ))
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
    let site_closed: Option<bool> =
        sqlx::query_scalar("SELECT is_closed FROM public.sites WHERE tenant_id = $1 AND id = $2")
            .bind(auth.tenant_id)
            .bind(query.site_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| ApiError::internal())?;
    let Some(site_closed) = site_closed else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "site not found"));
    };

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
        let encrypted: Vec<u8> = camera
            .try_get("rtsp_url_ciphertext")
            .map_err(|_| ApiError::internal())?;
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
            let tripwire: Option<Value> =
                zone.try_get("tripwire").map_err(|_| ApiError::internal())?;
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
        "site_closed": site_closed,
        "cameras": camera_values
    })))
}

fn decode_snapshot_base64(encoded: Option<&str>) -> Result<Option<Vec<u8>>, ApiError> {
    let bytes = encoded
        .map(|value| STANDARD.decode(value))
        .transpose()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "snapshot is not valid base64"))?;
    if bytes
        .as_ref()
        .is_some_and(|value| value.len() > 4 * 1024 * 1024)
    {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "snapshot exceeds 4 MiB",
        ));
    }
    Ok(bytes)
}

fn decode_clip_base64(encoded: Option<&str>) -> Result<Option<Vec<u8>>, ApiError> {
    const MAX_CLIP_BYTES: usize = 4 * 1024 * 1024;
    let bytes = encoded
        .map(|value| STANDARD.decode(value))
        .transpose()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "video clip is not valid base64"))?;
    if let Some(value) = &bytes {
        if value.len() > MAX_CLIP_BYTES {
            return Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "video clip exceeds 4 MiB",
            ));
        }
        if value.len() < 8 || &value[4..8] != b"ftyp" {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "video clip must be an MP4 file",
            ));
        }
    }
    Ok(bytes)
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
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "event payload is invalid for this tenant",
        ));
    }

    let snapshot = decode_snapshot_base64(event.snapshot_base64.as_deref())?;
    let clip = decode_clip_base64(event.clip_base64.as_deref())?;

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let inserted = sqlx::query(
        "INSERT INTO public.incidents( \
            id, tenant_id, site_id, camera_id, zone_id, severity, event_type, description, \
            confidence, metadata, detected_at \
         ) VALUES ($1, $2, $3, $4, $5, $6::public.incident_severity, $7, $8, $9, $10, $11) \
         ON CONFLICT (id) DO NOTHING",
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
    .map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "event references an unknown tenant site, camera or zone",
        )
    })?;

    if inserted.rows_affected() > 0 {
        sqlx::query(
            "INSERT INTO public.event_outbox(tenant_id, incident_id, event_type, payload) \
             VALUES ($1, $2, 'incident.created', jsonb_build_object( \
               'incident_id', $2::text, 'site_id', $3::text, 'severity', $4, 'event_type', $5 \
             ))",
        )
        .bind(auth.tenant_id)
        .bind(event.id)
        .bind(event.site_id)
        .bind(event.severity.as_db_value())
        .bind(&event.event_type)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    }

    if snapshot.is_some() || clip.is_some() {
        sqlx::query(
            "INSERT INTO public.incident_evidence(tenant_id, incident_id, snapshot_bytes, clip_bytes, mime_type) \\
             SELECT $1, $2, $3, $4, 'image/jpeg' \\
             WHERE NOT EXISTS (SELECT 1 FROM public.incident_evidence WHERE tenant_id = $1 AND incident_id = $2)"
        )
        .bind(auth.tenant_id)
        .bind(event.id)
        .bind(snapshot)
        .bind(clip)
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
fn default_sample_fps() -> i16 {
    2
}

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
    Ok(Json(json!(items?)))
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
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "camera name, FPS or RTSP URL is invalid",
        ));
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
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "name": input.name.trim(), "enabled": true })),
    ))
}

#[derive(Debug, Deserialize)]
struct SiteInput {
    name: String,
    #[serde(default = "default_timezone")]
    timezone: String,
}

async fn list_sites(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin", "edge"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, name, timezone, is_closed FROM public.sites WHERE tenant_id = $1 ORDER BY name",
    )
    .bind(auth.tenant_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    let sites: Result<Vec<Value>, ApiError> = rows
        .into_iter()
        .map(|row| {
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
                "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
                "timezone": row.try_get::<String, _>("timezone").map_err(|_| ApiError::internal())?,
                "is_closed": row.try_get::<bool, _>("is_closed").map_err(|_| ApiError::internal())?
            }))
        })
        .collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(sites?)))
}

async fn create_site(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SiteInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.name.trim().is_empty()
        || input.name.len() > 120
        || chrono_tz::Tz::from_str(&input.timezone).is_err()
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "site name or IANA timezone is invalid",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(
        "INSERT INTO public.sites(tenant_id, name, timezone) VALUES ($1, $2, $3) RETURNING id, name, timezone, is_closed"
    ).bind(auth.tenant_id).bind(input.name.trim()).bind(input.timezone)
     .fetch_one(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::CONFLICT, "site name already exists"))?;
    let value = json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
        "timezone": row.try_get::<String, _>("timezone").map_err(|_| ApiError::internal())?,
        "is_closed": row.try_get::<bool, _>("is_closed").map_err(|_| ApiError::internal())?
    });
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(value)))
}

#[derive(Debug, Deserialize)]
struct SiteStateInput {
    is_closed: bool,
}

async fn update_site(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<SiteStateInput>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(
        "UPDATE public.sites SET is_closed = $3 WHERE tenant_id = $1 AND id = $2 RETURNING id, name, timezone, is_closed"
    ).bind(auth.tenant_id).bind(id).bind(input.is_closed)
     .fetch_optional(&mut *tx).await.map_err(|_| ApiError::internal())?
     .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "site not found"))?;
    let value = json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
        "timezone": row.try_get::<String, _>("timezone").map_err(|_| ApiError::internal())?,
        "is_closed": row.try_get::<bool, _>("is_closed").map_err(|_| ApiError::internal())?
    });
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(value))
}

#[derive(Debug, Deserialize)]
struct ShiftQuery {
    site_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct ShiftInput {
    site_id: Uuid,
    name: String,
    start_time: String,
    end_time: String,
    clock_in_start: String,
    clock_in_end: String,
    clock_out_start: String,
    grace_minutes: i32,
    minimum_gap_minutes: i32,
}

async fn list_shifts(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ShiftQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin", "edge"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, site_id, name, start_time::text AS start_time, end_time::text AS end_time, \
                clock_in_start::text AS clock_in_start, clock_in_end::text AS clock_in_end, \
                clock_out_start::text AS clock_out_start, grace_minutes, minimum_gap_minutes, active \
         FROM public.shifts WHERE tenant_id = $1 AND site_id = $2 ORDER BY name"
    ).bind(auth.tenant_id).bind(query.site_id).fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
        "start_time": row.try_get::<String, _>("start_time").map_err(|_| ApiError::internal())?,
        "end_time": row.try_get::<String, _>("end_time").map_err(|_| ApiError::internal())?,
        "clock_in_start": row.try_get::<String, _>("clock_in_start").map_err(|_| ApiError::internal())?,
        "clock_in_end": row.try_get::<String, _>("clock_in_end").map_err(|_| ApiError::internal())?,
        "clock_out_start": row.try_get::<String, _>("clock_out_start").map_err(|_| ApiError::internal())?,
        "grace_minutes": row.try_get::<i32, _>("grace_minutes").map_err(|_| ApiError::internal())?,
        "minimum_gap_minutes": row.try_get::<i32, _>("minimum_gap_minutes").map_err(|_| ApiError::internal())?,
        "active": row.try_get::<bool, _>("active").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(result?)))
}

async fn create_shift(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<ShiftInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.name.trim().is_empty()
        || input.name.len() > 100
        || !(0..=240).contains(&input.grace_minutes)
        || !(0..=1440).contains(&input.minimum_gap_minutes)
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "shift name or timing policy is invalid",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(
        "INSERT INTO public.shifts(tenant_id, site_id, name, start_time, end_time, clock_in_start, clock_in_end, clock_out_start, grace_minutes, minimum_gap_minutes) \
         VALUES ($1, $2, $3, $4::time, $5::time, $6::time, $7::time, $8::time, $9, $10) \
         RETURNING id, site_id, name, start_time::text AS start_time, end_time::text AS end_time, grace_minutes, minimum_gap_minutes"
    ).bind(auth.tenant_id).bind(input.site_id).bind(input.name.trim())
     .bind(input.start_time).bind(input.end_time).bind(input.clock_in_start).bind(input.clock_in_end)
     .bind(input.clock_out_start).bind(input.grace_minutes).bind(input.minimum_gap_minutes)
     .fetch_one(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "site or shift values are invalid"))?;
    let value = json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
        "start_time": row.try_get::<String, _>("start_time").map_err(|_| ApiError::internal())?,
        "end_time": row.try_get::<String, _>("end_time").map_err(|_| ApiError::internal())?,
        "grace_minutes": row.try_get::<i32, _>("grace_minutes").map_err(|_| ApiError::internal())?,
        "minimum_gap_minutes": row.try_get::<i32, _>("minimum_gap_minutes").map_err(|_| ApiError::internal())?
    });
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(value)))
}

async fn list_zones(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin", "edge"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, site_id, camera_id, name, kind, polygon, tripwire, severity::text AS severity, cooldown_seconds, armed_only, enabled \
         FROM public.zones WHERE tenant_id = $1 ORDER BY created_at DESC"
    ).bind(auth.tenant_id).fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "camera_id": row.try_get::<Uuid, _>("camera_id").map_err(|_| ApiError::internal())?,
        "name": row.try_get::<String, _>("name").map_err(|_| ApiError::internal())?,
        "kind": row.try_get::<String, _>("kind").map_err(|_| ApiError::internal())?,
        "polygon": row.try_get::<Value, _>("polygon").map_err(|_| ApiError::internal())?,
        "tripwire": row.try_get::<Option<Value>, _>("tripwire").map_err(|_| ApiError::internal())?,
        "severity": row.try_get::<String, _>("severity").map_err(|_| ApiError::internal())?,
        "cooldown_seconds": row.try_get::<i32, _>("cooldown_seconds").map_err(|_| ApiError::internal())?,
        "armed_only": row.try_get::<bool, _>("armed_only").map_err(|_| ApiError::internal())?,
        "enabled": row.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(result?)))
}

#[derive(Debug, Deserialize)]
struct ZoneInput {
    site_id: Uuid,
    camera_id: Uuid,
    name: String,
    kind: String,
    #[serde(default)]
    polygon: Vec<smart_common::Point>,
    #[serde(default)]
    tripwire: Option<[smart_common::Point; 2]>,
    #[serde(default = "default_severity")]
    severity: String,
    #[serde(default = "default_zone_cooldown")]
    cooldown_seconds: i32,
    #[serde(default)]
    armed_only: bool,
}
fn default_severity() -> String {
    "high".to_owned()
}
fn default_zone_cooldown() -> i32 {
    300
}

async fn create_zone(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<ZoneInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let valid_kind = matches!(
        input.kind.as_str(),
        "restricted" | "tripwire" | "attendance_entry" | "attendance_exit"
    );
    let valid_polygon = input.polygon.iter().all(|p| {
        p.x.is_finite()
            && p.y.is_finite()
            && (0.0..=1.0).contains(&p.x)
            && (0.0..=1.0).contains(&p.y)
    });
    let valid_tripwire = input.tripwire.as_ref().is_none_or(|line| {
        line.iter().all(|p| {
            p.x.is_finite()
                && p.y.is_finite()
                && (0.0..=1.0).contains(&p.x)
                && (0.0..=1.0).contains(&p.y)
        })
    });
    let shape_valid = match input.kind.as_str() {
        "restricted" => input.polygon.len() >= 3 && input.tripwire.is_none(),
        "tripwire" => input.tripwire.is_some(),
        _ => input.tripwire.is_none(),
    };
    if input.name.trim().is_empty()
        || input.name.len() > 120
        || !valid_kind
        || !valid_polygon
        || !valid_tripwire
        || !shape_valid
        || !(1..=86400).contains(&input.cooldown_seconds)
        || !matches!(
            input.severity.as_str(),
            "low" | "medium" | "high" | "critical"
        )
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "zone geometry, severity or settings are invalid",
        ));
    }
    let polygon = serde_json::to_value(&input.polygon).map_err(|_| ApiError::internal())?;
    let tripwire = input
        .tripwire
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| ApiError::internal())?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.zones(tenant_id, site_id, camera_id, name, kind, polygon, tripwire, severity, cooldown_seconds, armed_only) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::public.incident_severity, $9, $10) RETURNING id"
    ).bind(auth.tenant_id).bind(input.site_id).bind(input.camera_id).bind(input.name.trim())
     .bind(&input.kind).bind(polygon).bind(tripwire).bind(input.severity).bind(input.cooldown_seconds).bind(input.armed_only)
     .fetch_one(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "camera/site association is invalid or zone name conflicts"))?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id":id,"name":input.name.trim(),"kind":input.kind,"enabled":true})),
    ))
}

#[derive(Debug, Deserialize)]
struct StaffInput {
    site_id: Uuid,
    shift_id: Option<Uuid>,
    employee_code: String,
    full_name: String,
    department: Option<String>,
    email: Option<String>,
    phone: Option<String>,
    #[serde(default)]
    consent_granted: bool,
}

async fn list_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT e.id, e.site_id, e.shift_id, e.employee_code, e.full_name, e.department, e.email, e.phone, e.active, \
                EXISTS(SELECT 1 FROM public.biometric_consents c WHERE c.tenant_id = e.tenant_id AND c.employee_id = e.id AND c.consent_granted = true AND c.withdrawn_at IS NULL) AS consent_granted, \
                EXISTS(SELECT 1 FROM public.employee_face_embeddings f WHERE f.tenant_id = e.tenant_id AND f.employee_id = e.id) AS has_face_template \
         FROM public.employees e WHERE e.tenant_id = $1 ORDER BY e.full_name"
    ).bind(auth.tenant_id).fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "shift_id": row.try_get::<Option<Uuid>, _>("shift_id").map_err(|_| ApiError::internal())?,
        "employee_code": row.try_get::<String, _>("employee_code").map_err(|_| ApiError::internal())?,
        "full_name": row.try_get::<String, _>("full_name").map_err(|_| ApiError::internal())?,
        "department": row.try_get::<Option<String>, _>("department").map_err(|_| ApiError::internal())?,
        "email": row.try_get::<Option<String>, _>("email").map_err(|_| ApiError::internal())?,
        "phone": row.try_get::<Option<String>, _>("phone").map_err(|_| ApiError::internal())?,
        "active": row.try_get::<bool, _>("active").map_err(|_| ApiError::internal())?,
        "consent_granted": row.try_get::<bool, _>("consent_granted").map_err(|_| ApiError::internal())?,
        "has_face_template": row.try_get::<bool, _>("has_face_template").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(result?)))
}

async fn create_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<StaffInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.employee_code.trim().is_empty()
        || input.employee_code.len() > 60
        || input.full_name.trim().is_empty()
        || input.full_name.len() > 160
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "employee code and full name are required",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let employee_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.employees(tenant_id, site_id, shift_id, employee_code, full_name, department, email, phone) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id"
    ).bind(auth.tenant_id).bind(input.site_id).bind(input.shift_id)
     .bind(input.employee_code.trim()).bind(input.full_name.trim()).bind(input.department)
     .bind(input.email).bind(input.phone)
     .fetch_one(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "site, shift or employee code is invalid"))?;

    sqlx::query(
        "INSERT INTO public.biometric_consents(tenant_id, employee_id, consent_purpose, policy_version, lawful_basis, consent_granted, consented_at, withdrawn_at, recorded_by, notice_delivered_at) \
         VALUES ($1,$2,'staff_attendance','2026-12-14',$3,$4,CASE WHEN $4 THEN now() ELSE NULL END,NULL,'tenant-admin',CASE WHEN $4 THEN now() ELSE NULL END)"
    ).bind(auth.tenant_id).bind(employee_id)
     .bind(if input.consent_granted { "consent" } else { "pending" })
     .bind(input.consent_granted)
     .execute(&mut *tx).await.map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": employee_id,
            "employee_code": input.employee_code.trim(),
            "full_name": input.full_name.trim(),
            "active": true,
            "consent_granted": input.consent_granted,
            "has_face_template": false
        })),
    ))
}

async fn exit_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let result = sqlx::query(
        "UPDATE public.employees SET active = false, exited_at = now(), updated_at = now() \
         WHERE tenant_id = $1 AND id = $2 AND exited_at IS NULL",
    )
    .bind(auth.tenant_id)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "active employee not found",
        ));
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct AttendanceQuery {
    start_date: Option<chrono::NaiveDate>,
    end_date: Option<chrono::NaiveDate>,
}

async fn attendance_rows(
    state: &AppState,
    auth: &AuthContext,
    query: &AttendanceQuery,
) -> Result<Vec<Value>, ApiError> {
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT a.id, a.employee_id, a.site_id, a.camera_id, a.attendance_type::text AS attendance_type, \
                a.observed_at, a.local_work_date, a.similarity, a.liveness_score, a.verification_status, a.review_note, \
                e.full_name, e.employee_code, \
                CASE WHEN a.attendance_type = 'clock_in'::public.attendance_type AND sh.id IS NOT NULL THEN \
                  GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (((a.observed_at AT TIME ZONE s.timezone)::time - sh.start_time) - (sh.grace_minutes * interval '1 minute'))) / 60))::int \
                ELSE 0 END AS late_minutes \
         FROM public.attendance_logs a \
         JOIN public.employees e ON e.tenant_id = a.tenant_id AND e.id = a.employee_id \
         JOIN public.sites s ON s.tenant_id = a.tenant_id AND s.id = a.site_id \
         LEFT JOIN public.shifts sh ON sh.tenant_id = e.tenant_id AND sh.id = e.shift_id \
         WHERE a.tenant_id = $1 AND ($2::date IS NULL OR a.local_work_date >= $2) AND ($3::date IS NULL OR a.local_work_date <= $3) \
         ORDER BY a.observed_at DESC LIMIT 1000"
    ).bind(auth.tenant_id).bind(query.start_date).bind(query.end_date)
     .fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "employee_id": row.try_get::<Uuid, _>("employee_id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "camera_id": row.try_get::<Option<Uuid>, _>("camera_id").map_err(|_| ApiError::internal())?,
        "attendance_type": row.try_get::<String, _>("attendance_type").map_err(|_| ApiError::internal())?,
        "observed_at": row.try_get::<chrono::DateTime<chrono::Utc>, _>("observed_at").map_err(|_| ApiError::internal())?,
        "local_work_date": row.try_get::<chrono::NaiveDate, _>("local_work_date").map_err(|_| ApiError::internal())?,
        "similarity": row.try_get::<f32, _>("similarity").map_err(|_| ApiError::internal())?,
        "liveness_score": row.try_get::<Option<f32>, _>("liveness_score").map_err(|_| ApiError::internal())?,
        "verification_status": row.try_get::<String, _>("verification_status").map_err(|_| ApiError::internal())?,
        "review_note": row.try_get::<Option<String>, _>("review_note").map_err(|_| ApiError::internal())?,
        "full_name": row.try_get::<String, _>("full_name").map_err(|_| ApiError::internal())?,
        "employee_code": row.try_get::<String, _>("employee_code").map_err(|_| ApiError::internal())?,
        "late_minutes": row.try_get::<i32, _>("late_minutes").unwrap_or(0)
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    result
}

async fn list_attendance(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AttendanceQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    Ok(Json(json!(attendance_rows(&state, &auth, &query).await?)))
}

async fn attendance_csv(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AttendanceQuery>,
) -> Result<Response, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let rows = attendance_rows(&state, &auth, &query).await?;
    let mut csv = String::from(
        "employee_name,employee_code,local_work_date,attendance_type,observed_at,similarity,liveness_score,verification_status,late_minutes\n",
    );
    for row in rows {
        let values = vec![
            row["full_name"].as_str().unwrap_or("").to_owned(),
            row["employee_code"].as_str().unwrap_or("").to_owned(),
            row["local_work_date"].as_str().unwrap_or("").to_owned(),
            row["attendance_type"].as_str().unwrap_or("").to_owned(),
            row["observed_at"].as_str().unwrap_or("").to_owned(),
            row["similarity"].to_string(),
            if row["liveness_score"].is_null() {
                String::new()
            } else {
                row["liveness_score"].to_string()
            },
            row["verification_status"].as_str().unwrap_or("").to_owned(),
            row["late_minutes"].to_string(),
        ];
        let escaped = values
            .iter()
            .map(|value| format!("\"{}\"", value.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(",");
        csv.push_str(&escaped);
        csv.push('\n');
    }
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"smartpremises-attendance.csv\"",
            ),
        ],
        csv,
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
struct AttendanceReviewInput {
    verification_status: String,
    review_note: String,
}

async fn review_attendance(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<AttendanceReviewInput>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !matches!(
        input.verification_status.as_str(),
        "manual_override" | "rejected"
    ) || input.review_note.trim().is_empty()
        || input.review_note.len() > 1000
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "review decision must be manual_override or rejected and include a reason",
        ));
    }

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let updated = sqlx::query(
        "UPDATE public.attendance_logs SET verification_status = $3, review_note = $4, source = 'manager' \
         WHERE tenant_id = $1 AND id = $2 AND verification_status = 'needs_review' \
         RETURNING employee_id, site_id"
    )
    .bind(auth.tenant_id)
    .bind(id)
    .bind(&input.verification_status)
    .bind(input.review_note.trim())
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "attendance review item not found or already decided"))?;

    sqlx::query(
        "INSERT INTO public.audit_log(tenant_id, actor, action, resource_type, resource_id, metadata) \
         VALUES ($1, 'tenant-admin', $2, 'attendance_log', $3, jsonb_build_object( \
           'employee_id', $4::text, 'site_id', $5::text, 'review_note', $6 \
         ))"
    )
    .bind(auth.tenant_id)
    .bind(format!("attendance.{}", input.verification_status))
    .bind(id)
    .bind(updated.try_get::<Uuid, _>("employee_id").map_err(|_| ApiError::internal())?)
    .bind(updated.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?)
    .bind(input.review_note.trim())
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct IncidentQuery {
    status: Option<String>,
    limit: Option<i64>,
}

async fn list_incidents(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<IncidentQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if let Some(status) = &query.status
        && !matches!(
            status.as_str(),
            "open" | "acknowledged" | "resolved" | "false_positive"
        )
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid incident status",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, site_id, camera_id, zone_id, severity::text AS severity, status::text AS status, \
                event_type, description, confidence, detected_at, metadata \
         FROM public.incidents WHERE tenant_id = $1 AND ($2::text IS NULL OR status::text = $2) \
         ORDER BY detected_at DESC LIMIT $3"
    ).bind(auth.tenant_id).bind(query.status).bind(query.limit.unwrap_or(100).clamp(1, 200))
     .fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "camera_id": row.try_get::<Uuid, _>("camera_id").map_err(|_| ApiError::internal())?,
        "zone_id": row.try_get::<Option<Uuid>, _>("zone_id").map_err(|_| ApiError::internal())?,
        "severity": row.try_get::<String, _>("severity").map_err(|_| ApiError::internal())?,
        "status": row.try_get::<String, _>("status").map_err(|_| ApiError::internal())?,
        "event_type": row.try_get::<String, _>("event_type").map_err(|_| ApiError::internal())?,
        "description": row.try_get::<String, _>("description").map_err(|_| ApiError::internal())?,
        "confidence": row.try_get::<f32, _>("confidence").map_err(|_| ApiError::internal())?,
        "detected_at": row.try_get::<chrono::DateTime<chrono::Utc>, _>("detected_at").map_err(|_| ApiError::internal())?,
        "metadata": row.try_get::<Value, _>("metadata").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(result?)))
}

#[derive(Debug, Deserialize)]
struct IncidentUpdate {
    status: String,
    review_note: Option<String>,
}

async fn update_incident(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<IncidentUpdate>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !matches!(
        input.status.as_str(),
        "acknowledged" | "resolved" | "false_positive"
    ) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid incident transition",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let result = sqlx::query(
        "UPDATE public.incidents SET status = $3::public.incident_status, \
         acknowledged_at = CASE WHEN $3 = 'acknowledged' THEN now() ELSE acknowledged_at END, \
         acknowledged_by = CASE WHEN $3 = 'acknowledged' THEN 'tenant-admin' ELSE acknowledged_by END, \
         resolved_at = CASE WHEN $3 IN ('resolved','false_positive') THEN now() ELSE resolved_at END, \
         metadata = metadata || jsonb_build_object('review_note', $4::text) \
         WHERE tenant_id = $1 AND id = $2"
    ).bind(auth.tenant_id).bind(id).bind(&input.status).bind(input.review_note)
     .execute(&mut *tx).await.map_err(|_| ApiError::internal())?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "incident not found"));
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct IncidentEvidenceQuery {
    kind: Option<String>,
}

fn incident_evidence_selection(
    kind: Option<&str>,
) -> Result<(&'static str, &'static str), ApiError> {
    match kind.unwrap_or("snapshot") {
        "snapshot" => Ok(("snapshot_bytes", "image/jpeg")),
        "clip" => Ok(("clip_bytes", "video/mp4")),
        _ => Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "evidence kind must be snapshot or clip",
        )),
    }
}

#[derive(Debug, Deserialize)]
struct IncidentClipInput {
    clip_base64: String,
}

async fn upload_incident_clip(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<IncidentClipInput>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin", "edge"])?;
    let clip = decode_clip_base64(Some(&input.clip_base64))?
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "video clip is required"))?;

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM public.incidents WHERE tenant_id = $1 AND id = $2)",
    )
    .bind(auth.tenant_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    if !exists {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "incident not found"));
    }

    let updated = sqlx::query(
        "UPDATE public.incident_evidence SET clip_bytes = $3 WHERE tenant_id = $1 AND incident_id = $2",
    )
    .bind(auth.tenant_id)
    .bind(id)
    .bind(&clip)
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;

    if updated.rows_affected() == 0 {
        sqlx::query(
            "INSERT INTO public.incident_evidence(tenant_id, incident_id, clip_bytes, mime_type) VALUES ($1, $2, $3, 'video/mp4')",
        )
        .bind(auth.tenant_id)
        .bind(id)
        .bind(clip)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
    }

    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::ACCEPTED)
}

async fn incident_evidence(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<IncidentEvidenceQuery>,
) -> Result<Response, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let (column, content_type) = incident_evidence_selection(query.kind.as_deref())?;
    let statement = match column {
        "snapshot_bytes" => {
            "SELECT snapshot_bytes AS evidence_bytes FROM public.incident_evidence WHERE tenant_id = $1 AND incident_id = $2 ORDER BY created_at DESC LIMIT 1"
        }
        "clip_bytes" => {
            "SELECT clip_bytes AS evidence_bytes FROM public.incident_evidence WHERE tenant_id = $1 AND incident_id = $2 ORDER BY created_at DESC LIMIT 1"
        }
        _ => return Err(ApiError::internal()),
    };
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(statement)
        .bind(auth.tenant_id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "incident evidence not found"))?;
    let bytes: Option<Vec<u8>> = row
        .try_get("evidence_bytes")
        .map_err(|_| ApiError::internal())?;
    let bytes = bytes.ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            if column == "clip_bytes" {
                "video clip not found"
            } else {
                "snapshot not found"
            },
        )
    })?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

async fn incident_deliveries(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM public.incidents WHERE tenant_id = $1 AND id = $2)",
    )
    .bind(auth.tenant_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    if !exists {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "incident not found"));
    }
    let rows = sqlx::query(
        "SELECT channel, status, attempts, provider_reference, last_error, delivered_at, created_at
         FROM public.notification_deliveries
         WHERE tenant_id = $1 AND incident_id = $2
         ORDER BY created_at DESC LIMIT 50",
    )
    .bind(auth.tenant_id)
    .bind(id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    let deliveries: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "channel": row.try_get::<String, _>("channel").map_err(|_| ApiError::internal())?,
        "status": row.try_get::<String, _>("status").map_err(|_| ApiError::internal())?,
        "attempts": row.try_get::<i32, _>("attempts").map_err(|_| ApiError::internal())?,
        "provider_reference": row.try_get::<Option<String>, _>("provider_reference").map_err(|_| ApiError::internal())?,
        "last_error": row.try_get::<Option<String>, _>("last_error").map_err(|_| ApiError::internal())?,
        "delivered_at": row.try_get::<Option<chrono::DateTime<chrono::Utc>>, _>("delivered_at").map_err(|_| ApiError::internal())?,
        "created_at": row.try_get::<chrono::DateTime<chrono::Utc>, _>("created_at").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(deliveries?)))
}

#[derive(Debug, Deserialize)]
struct SiteIdQuery {
    site_id: Uuid,
}

async fn get_escalation_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<SiteIdQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(
        "SELECT minimum_voice_severity::text AS minimum_voice_severity, quiet_start::text AS quiet_start, quiet_end::text AS quiet_end, \
                voice_timeout_seconds, camera_cooldown_seconds, enabled \
         FROM public.alert_policies WHERE tenant_id = $1 AND site_id = $2"
    ).bind(auth.tenant_id).bind(query.site_id).fetch_optional(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let value = if let Some(row) = row {
        json!({
            "site_id": query.site_id,
            "minimum_voice_severity": row.try_get::<String, _>("minimum_voice_severity").map_err(|_| ApiError::internal())?,
            "quiet_start": row.try_get::<String, _>("quiet_start").map_err(|_| ApiError::internal())?,
            "quiet_end": row.try_get::<String, _>("quiet_end").map_err(|_| ApiError::internal())?,
            "voice_timeout_seconds": row.try_get::<i32, _>("voice_timeout_seconds").map_err(|_| ApiError::internal())?,
            "camera_cooldown_seconds": row.try_get::<i32, _>("camera_cooldown_seconds").map_err(|_| ApiError::internal())?,
            "enabled": row.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?
        })
    } else {
        json!({"site_id":query.site_id,"minimum_voice_severity":"high","quiet_start":"21:00:00","quiet_end":"06:00:00","voice_timeout_seconds":20,"camera_cooldown_seconds":300,"enabled":true})
    };
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(value))
}

#[derive(Debug, Deserialize)]
struct EscalationPolicyInput {
    site_id: Uuid,
    minimum_voice_severity: String,
    quiet_start: String,
    quiet_end: String,
    voice_timeout_seconds: i32,
    camera_cooldown_seconds: i32,
    enabled: bool,
}

async fn save_escalation_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<EscalationPolicyInput>,
) -> Result<StatusCode, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if !matches!(
        input.minimum_voice_severity.as_str(),
        "low" | "medium" | "high" | "critical"
    ) || !(5..=120).contains(&input.voice_timeout_seconds)
        || !(30..=86400).contains(&input.camera_cooldown_seconds)
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "escalation policy values are invalid",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    sqlx::query(
        "INSERT INTO public.alert_policies(tenant_id, site_id, minimum_voice_severity, quiet_start, quiet_end, voice_timeout_seconds, camera_cooldown_seconds, enabled) \
         VALUES ($1, $2, $3::public.incident_severity, $4::time, $5::time, $6, $7, $8) \
         ON CONFLICT (tenant_id, site_id) DO UPDATE SET minimum_voice_severity = EXCLUDED.minimum_voice_severity, \
         quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end, voice_timeout_seconds = EXCLUDED.voice_timeout_seconds, \
         camera_cooldown_seconds = EXCLUDED.camera_cooldown_seconds, enabled = EXCLUDED.enabled"
    ).bind(auth.tenant_id).bind(input.site_id).bind(input.minimum_voice_severity)
     .bind(input.quiet_start).bind(input.quiet_end).bind(input.voice_timeout_seconds)
     .bind(input.camera_cooldown_seconds).bind(input.enabled)
     .execute(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "site or policy value is invalid"))?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_escalation_contacts(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<SiteIdQuery>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let rows = sqlx::query(
        "SELECT id, site_id, display_name, role_name, phone_e164, email, voip_target, sequence_order, enabled, notify_push, notify_email, notify_whatsapp \
         FROM public.escalation_contacts WHERE tenant_id = $1 AND site_id = $2 ORDER BY sequence_order"
    ).bind(auth.tenant_id).bind(query.site_id).fetch_all(&mut *tx).await.map_err(|_| ApiError::internal())?;
    let result: Result<Vec<Value>, ApiError> = rows.into_iter().map(|row| Ok(json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "display_name": row.try_get::<String, _>("display_name").map_err(|_| ApiError::internal())?,
        "role_name": row.try_get::<String, _>("role_name").map_err(|_| ApiError::internal())?,
        "phone_e164": row.try_get::<Option<String>, _>("phone_e164").map_err(|_| ApiError::internal())?,
        "email": row.try_get::<Option<String>, _>("email").map_err(|_| ApiError::internal())?,
        "voip_target": row.try_get::<Option<String>, _>("voip_target").map_err(|_| ApiError::internal())?,
        "sequence_order": row.try_get::<i16, _>("sequence_order").map_err(|_| ApiError::internal())?,
        "enabled": row.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?,
        "notify_push": row.try_get::<bool, _>("notify_push").map_err(|_| ApiError::internal())?,
        "notify_email": row.try_get::<bool, _>("notify_email").map_err(|_| ApiError::internal())?,
        "notify_whatsapp": row.try_get::<bool, _>("notify_whatsapp").map_err(|_| ApiError::internal())?
    }))).collect();
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!(result?)))
}

#[derive(Debug, Deserialize)]
struct EscalationContactInput {
    site_id: Uuid,
    display_name: String,
    role_name: String,
    phone_e164: Option<String>,
    email: Option<String>,
    voip_target: Option<String>,
    sequence_order: i16,
    #[serde(default = "default_notify_push")]
    notify_push: bool,
    #[serde(default)]
    notify_email: bool,
    #[serde(default)]
    notify_whatsapp: bool,
}
fn default_notify_push() -> bool {
    true
}

async fn create_escalation_contact(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<EscalationContactInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.display_name.trim().is_empty()
        || input.display_name.len() > 120
        || input.role_name.trim().is_empty()
        || input.role_name.len() > 80
        || !(1..=20).contains(&input.sequence_order)
        || input
            .phone_e164
            .as_ref()
            .is_some_and(|value| !value.starts_with('+') || value.len() > 18)
        || (input.notify_email
            && input
                .email
                .as_deref()
                .is_none_or(|value| value.trim().is_empty()))
        || (input.notify_whatsapp && input.phone_e164.is_none())
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "contact fields are invalid",
        ));
    }
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let row = sqlx::query(
        "INSERT INTO public.escalation_contacts(tenant_id, site_id, display_name, role_name, phone_e164, email, voip_target, sequence_order, notify_push, notify_email, notify_whatsapp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, site_id, display_name, role_name, sequence_order, enabled, notify_push, notify_email, notify_whatsapp"
    ).bind(auth.tenant_id).bind(input.site_id).bind(input.display_name.trim()).bind(input.role_name.trim())
     .bind(input.phone_e164).bind(input.email).bind(input.voip_target).bind(input.sequence_order)
     .bind(input.notify_push).bind(input.notify_email).bind(input.notify_whatsapp)
     .fetch_one(&mut *tx).await.map_err(|_| ApiError::new(StatusCode::CONFLICT, "site invalid or sequence order already used"))?;
    let value = json!({
        "id": row.try_get::<Uuid, _>("id").map_err(|_| ApiError::internal())?,
        "site_id": row.try_get::<Uuid, _>("site_id").map_err(|_| ApiError::internal())?,
        "display_name": row.try_get::<String, _>("display_name").map_err(|_| ApiError::internal())?,
        "role_name": row.try_get::<String, _>("role_name").map_err(|_| ApiError::internal())?,
        "sequence_order": row.try_get::<i16, _>("sequence_order").map_err(|_| ApiError::internal())?,
        "enabled": row.try_get::<bool, _>("enabled").map_err(|_| ApiError::internal())?,
        "notify_push": row.try_get::<bool, _>("notify_push").map_err(|_| ApiError::internal())?,
        "notify_email": row.try_get::<bool, _>("notify_email").map_err(|_| ApiError::internal())?,
        "notify_whatsapp": row.try_get::<bool, _>("notify_whatsapp").map_err(|_| ApiError::internal())?
    });
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok((StatusCode::CREATED, Json(value)))
}

#[derive(Debug, Deserialize)]
struct FaceEnrollmentInput {
    image_base64: String,
    model_id: String,
}

#[derive(Debug, Deserialize)]
struct FaceEmbeddingResponse {
    embedding: Vec<f32>,
    quality_score: f32,
    model_id: String,
    license_verified: bool,
}

async fn enroll_staff_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(employee_id): Path<Uuid>,
    Json(input): Json<FaceEnrollmentInput>,
) -> Result<Json<Value>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["admin"])?;
    if input.model_id.trim().is_empty() || input.model_id.len() > 120 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "a valid licensed model ID is required",
        ));
    }

    let image = STANDARD.decode(&input.image_base64).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "enrollment image must be valid base64",
        )
    })?;
    if image.is_empty() || image.len() > 4 * 1024 * 1024 {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "enrollment image must be between 1 byte and 4 MiB",
        ));
    }
    if !image.starts_with(&[0xff, 0xd8, 0xff]) && !image.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "enrollment image must be JPEG or PNG",
        ));
    }

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let consent_id: Uuid = sqlx::query_scalar(
        "SELECT c.id FROM public.employees e \
         JOIN public.biometric_consents c ON c.tenant_id = e.tenant_id AND c.employee_id = e.id \
         WHERE e.tenant_id = $1 AND e.id = $2 AND e.active = true AND e.exited_at IS NULL \
           AND c.consent_granted = true AND c.withdrawn_at IS NULL \
         ORDER BY c.consented_at DESC NULLS LAST, c.created_at DESC LIMIT 1",
    )
    .bind(auth.tenant_id)
    .bind(employee_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "active employee and recorded biometric consent are required",
        )
    })?;
    tx.commit().await.map_err(|_| ApiError::internal())?;

    let image_part = reqwest::multipart::Part::bytes(image)
        .file_name("enrollment.jpg")
        .mime_str(if input.image_base64.starts_with("/9j/") {
            "image/jpeg"
        } else {
            "image/png"
        })
        .map_err(|_| ApiError::internal())?;
    let form = reqwest::multipart::Form::new()
        .part("frame", image_part)
        .text("model_id", input.model_id.clone());
    let response = state
        .inference_client
        .post(format!("{}/v1/face-embedding", state.inference_url))
        .bearer_auth(&state.inference_token)
        .multipart(form)
        .send()
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                "face inference service is unavailable",
            )
        })?;
    if !response.status().is_success() {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "face inference service rejected the enrollment image",
        ));
    }
    let output = response
        .json::<FaceEmbeddingResponse>()
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                "face inference service returned an invalid response",
            )
        })?;
    if output.embedding.len() != smart_common::EMBEDDING_DIMENSIONS
        || output.embedding.iter().any(|value| !value.is_finite())
        || !output.quality_score.is_finite()
        || !(0.0..=1.0).contains(&output.quality_score)
        || !output.license_verified
        || output.model_id != input.model_id
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "face model output or commercial license verification is invalid",
        ));
    }
    let vector_literal = format!(
        "[{}]",
        output
            .embedding
            .iter()
            .map(|value| value.to_string())
            .collect::<Vec<_>>()
            .join(",")
    );

    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;
    let stored = sqlx::query(
        "INSERT INTO public.employee_face_embeddings(tenant_id, employee_id, consent_id, model_id, embedding, quality_score) \
         SELECT $1, e.id, c.id, $4, $5::extensions.vector, $6 \
         FROM public.employees e \
         JOIN public.biometric_consents c ON c.tenant_id = e.tenant_id AND c.employee_id = e.id \
         WHERE e.tenant_id = $1 AND e.id = $2 AND e.active = true AND e.exited_at IS NULL \
           AND c.id = $3 AND c.consent_granted = true AND c.withdrawn_at IS NULL \
         ON CONFLICT (tenant_id, employee_id, model_id) DO UPDATE SET \
           consent_id = EXCLUDED.consent_id, embedding = EXCLUDED.embedding, \
           quality_score = EXCLUDED.quality_score, created_at = now()"
    )
    .bind(auth.tenant_id)
    .bind(employee_id)
    .bind(consent_id)
    .bind(&output.model_id)
    .bind(vector_literal)
    .bind(output.quality_score)
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    if stored.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "employee consent was withdrawn during enrollment",
        ));
    }
    tx.commit().await.map_err(|_| ApiError::internal())?;
    Ok(Json(json!({
        "employee_id": employee_id,
        "model_id": output.model_id,
        "quality_score": output.quality_score,
        "stored": true
    })))
}

#[derive(Debug, Deserialize)]
struct AttendanceSettings {
    require_liveness: bool,
    liveness_threshold: f32,
    match_threshold: f32,
}

fn attendance_settings() -> AttendanceSettings {
    let require_liveness = env::var("BIOMETRIC_REQUIRE_LIVENESS")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(true);
    let liveness_threshold = env::var("LIVENESS_THRESHOLD")
        .ok()
        .and_then(|value| value.parse::<f32>().ok())
        .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        .unwrap_or(0.90);
    let match_threshold = env::var("FACE_MATCH_THRESHOLD")
        .ok()
        .and_then(|value| value.parse::<f32>().ok())
        .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        .unwrap_or(0.50);
    AttendanceSettings {
        require_liveness,
        liveness_threshold,
        match_threshold,
    }
}

fn end_of_day() -> chrono::NaiveTime {
    chrono::NaiveTime::from_hms_nano_opt(23, 59, 59, 999_999_999)
        .expect("23:59:59.999999999 is a valid time")
}

fn time_in_window(
    now: chrono::NaiveTime,
    start: chrono::NaiveTime,
    end: chrono::NaiveTime,
) -> bool {
    if start <= end {
        now >= start && now <= end
    } else {
        now >= start || now <= end
    }
}

fn parse_db_time(value: &str, fallback: &str) -> chrono::NaiveTime {
    chrono::NaiveTime::parse_from_str(value, "%H:%M:%S")
        .or_else(|_| chrono::NaiveTime::parse_from_str(value, "%H:%M"))
        .or_else(|_| chrono::NaiveTime::parse_from_str(fallback, "%H:%M"))
        .unwrap_or(chrono::NaiveTime::MIN)
}

async fn match_attendance(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<smart_common::AttendanceMatchRequest>,
) -> Result<Json<smart_common::AttendanceMatchResponse>, ApiError> {
    let auth = authenticate(&headers, &state).await?;
    require_role(&auth, &["edge", "admin"])?;
    if input.embedding.len() != smart_common::EMBEDDING_DIMENSIONS
        || input.embedding.iter().any(|value| !value.is_finite())
        || input
            .liveness_score
            .is_some_and(|value| !value.is_finite() || !(0.0..=1.0).contains(&value))
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "attendance embedding or liveness score is invalid",
        ));
    }

    let settings = attendance_settings();
    let liveness_failed = settings.require_liveness
        && input
            .liveness_score
            .is_none_or(|score| score < settings.liveness_threshold);
    let liveness_review_reason = "liveness check is missing or below the configured threshold";

    let vector_literal = format!(
        "[{}]",
        input
            .embedding
            .iter()
            .map(|value| value.to_string())
            .collect::<Vec<_>>()
            .join(",")
    );
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    set_tenant_context(&mut tx, auth.tenant_id).await?;

    let camera = sqlx::query(
        "SELECT c.site_id, c.attendance_camera, s.timezone \
         FROM public.cameras c JOIN public.sites s ON s.tenant_id = c.tenant_id AND s.id = c.site_id \
         WHERE c.tenant_id = $1 AND c.id = $2 AND c.enabled = true"
    )
    .bind(auth.tenant_id)
    .bind(input.camera_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "attendance camera not found"))?;
    if !camera
        .try_get::<bool, _>("attendance_camera")
        .map_err(|_| ApiError::internal())?
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "camera is not enabled for staff attendance",
        ));
    }
    let site_id: Uuid = camera
        .try_get("site_id")
        .map_err(|_| ApiError::internal())?;
    let timezone_name: String = camera
        .try_get("timezone")
        .map_err(|_| ApiError::internal())?;
    let timezone = chrono_tz::Tz::from_str(&timezone_name).map_err(|_| ApiError::internal())?;
    let local_observed = input.occurred_at.with_timezone(&timezone);
    let local_time = local_observed.time();
    let local_date = local_observed.date_naive();

    let vector_match = sqlx::query(
        "SELECT e.id, e.full_name, e.shift_id, fe.embedding <=> $2::extensions.vector AS distance \
         FROM public.employee_face_embeddings fe \
         JOIN public.employees e ON e.tenant_id = fe.tenant_id AND e.id = fe.employee_id \
         JOIN public.biometric_consents c ON c.tenant_id = fe.tenant_id AND c.id = fe.consent_id \
         WHERE fe.tenant_id = $1 AND e.site_id = $3 AND e.active = true AND e.exited_at IS NULL \
           AND c.consent_granted = true AND c.withdrawn_at IS NULL \
         ORDER BY fe.embedding <=> $2::extensions.vector ASC LIMIT 1",
    )
    .bind(auth.tenant_id)
    .bind(&vector_literal)
    .bind(site_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    let Some(vector_match) = vector_match else {
        tx.commit().await.map_err(|_| ApiError::internal())?;
        return Ok(Json(smart_common::AttendanceMatchResponse {
            status: "not_matched".to_owned(),
            employee_id: None,
            employee_name: None,
            similarity: None,
            attendance_type: None,
            review_reason: Some("no active, consented employee face template matched".to_owned()),
        }));
    };
    let employee_id: Uuid = vector_match
        .try_get("id")
        .map_err(|_| ApiError::internal())?;
    let employee_name: String = vector_match
        .try_get("full_name")
        .map_err(|_| ApiError::internal())?;
    let shift_id: Option<Uuid> = vector_match
        .try_get("shift_id")
        .map_err(|_| ApiError::internal())?;
    let distance: f64 = vector_match
        .try_get("distance")
        .map_err(|_| ApiError::internal())?;
    let similarity = (1.0 - distance) as f32;
    if !similarity.is_finite() || similarity < settings.match_threshold {
        tx.commit().await.map_err(|_| ApiError::internal())?;
        return Ok(Json(smart_common::AttendanceMatchResponse {
            status: "not_matched".to_owned(),
            employee_id: None,
            employee_name: None,
            similarity: Some(similarity),
            attendance_type: None,
            review_reason: Some(
                "face similarity is below the configured matching threshold".to_owned(),
            ),
        }));
    }

    let shift = if let Some(shift_id) = shift_id {
        sqlx::query(
            "SELECT clock_in_start::text AS clock_in_start, clock_in_end::text AS clock_in_end, \
                    clock_out_start::text AS clock_out_start, minimum_gap_minutes \
             FROM public.shifts WHERE tenant_id = $1 AND id = $2 AND active = true",
        )
        .bind(auth.tenant_id)
        .bind(shift_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?
    } else {
        None
    };
    let (clock_in_start, clock_in_end, clock_out_start, minimum_gap_minutes) =
        if let Some(shift) = shift {
            (
                parse_db_time(
                    &shift
                        .try_get::<String, _>("clock_in_start")
                        .map_err(|_| ApiError::internal())?,
                    "06:00",
                ),
                parse_db_time(
                    &shift
                        .try_get::<String, _>("clock_in_end")
                        .map_err(|_| ApiError::internal())?,
                    "11:00",
                ),
                parse_db_time(
                    &shift
                        .try_get::<String, _>("clock_out_start")
                        .map_err(|_| ApiError::internal())?,
                    "15:00",
                ),
                shift
                    .try_get::<i32, _>("minimum_gap_minutes")
                    .map_err(|_| ApiError::internal())?,
            )
        } else {
            (
                parse_db_time("06:00", "06:00"),
                parse_db_time("11:00", "11:00"),
                parse_db_time("15:00", "15:00"),
                240,
            )
        };

    let attendance_lock_key = format!("{}:{}:{}", auth.tenant_id, employee_id, local_date);
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(attendance_lock_key)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;

    let logs = sqlx::query(
        "SELECT attendance_type::text AS attendance_type, observed_at, verification_status \
         FROM public.attendance_logs WHERE tenant_id = $1 AND employee_id = $2 AND local_work_date = $3 \
         ORDER BY observed_at ASC"
    )
    .bind(auth.tenant_id)
    .bind(employee_id)
    .bind(local_date)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    let pending_review = logs.iter().find(|row| {
        row.try_get::<String, _>("verification_status")
            .ok()
            .as_deref()
            == Some("needs_review")
    });
    if let Some(pending) = pending_review {
        let pending_type = pending
            .try_get::<String, _>("attendance_type")
            .unwrap_or_else(|_| "attendance".to_owned());
        tx.commit().await.map_err(|_| ApiError::internal())?;
        return Ok(Json(smart_common::AttendanceMatchResponse {
            status: "needs_review".to_owned(),
            employee_id: Some(employee_id),
            employee_name: Some(employee_name),
            similarity: Some(similarity),
            attendance_type: Some(pending_type),
            review_reason: Some(
                "an earlier attendance event is awaiting manager review".to_owned(),
            ),
        }));
    }

    let first_clock_in = logs.iter().find_map(|row| {
        let event_type = row.try_get::<String, _>("attendance_type").ok()?;
        let status = row.try_get::<String, _>("verification_status").ok()?;
        if event_type == "clock_in" && matches!(status.as_str(), "verified" | "manual_override") {
            row.try_get::<chrono::DateTime<chrono::Utc>, _>("observed_at")
                .ok()
        } else {
            None
        }
    });
    let has_clock_out = logs.iter().any(|row| {
        row.try_get::<String, _>("attendance_type").ok().as_deref() == Some("clock_out")
            && row
                .try_get::<String, _>("verification_status")
                .ok()
                .is_some_and(|status| matches!(status.as_str(), "verified" | "manual_override"))
    });

    if has_clock_out {
        tx.commit().await.map_err(|_| ApiError::internal())?;
        return Ok(Json(smart_common::AttendanceMatchResponse {
            status: "already_recorded".to_owned(),
            employee_id: Some(employee_id),
            employee_name: Some(employee_name),
            similarity: Some(similarity),
            attendance_type: Some("clock_out".to_owned()),
            review_reason: Some(
                "clock-out has already been recorded for this work date".to_owned(),
            ),
        }));
    }

    let suggested_type = if first_clock_in.is_some() {
        "clock_out"
    } else {
        "clock_in"
    };
    if liveness_failed {
        sqlx::query(
            "INSERT INTO public.attendance_logs(tenant_id, site_id, employee_id, camera_id, attendance_type, observed_at, local_work_date, similarity, liveness_score, verification_status, source, review_note) \
             VALUES ($1, $2, $3, $4, $5::public.attendance_type, $6, $7, $8, $9, 'needs_review', 'biometric', $10)"
        )
        .bind(auth.tenant_id)
        .bind(site_id)
        .bind(employee_id)
        .bind(input.camera_id)
        .bind(suggested_type)
        .bind(input.occurred_at)
        .bind(local_date)
        .bind(similarity)
        .bind(input.liveness_score)
        .bind(liveness_review_reason)
        .execute(&mut *tx)
        .await
        .map_err(|_| ApiError::internal())?;
        tx.commit().await.map_err(|_| ApiError::internal())?;
        return Ok(Json(smart_common::AttendanceMatchResponse {
            status: "needs_review".to_owned(),
            employee_id: Some(employee_id),
            employee_name: Some(employee_name),
            similarity: Some(similarity),
            attendance_type: Some(suggested_type.to_owned()),
            review_reason: Some(liveness_review_reason.to_owned()),
        }));
    }

    let attendance_type = match first_clock_in {
        None => {
            if !time_in_window(local_time, clock_in_start, clock_in_end) {
                tx.commit().await.map_err(|_| ApiError::internal())?;
                return Ok(Json(smart_common::AttendanceMatchResponse {
                    status: "needs_review".to_owned(),
                    employee_id: Some(employee_id),
                    employee_name: Some(employee_name),
                    similarity: Some(similarity),
                    attendance_type: None,
                    review_reason: Some("outside the configured clock-in window".to_owned()),
                }));
            }
            "clock_in"
        }
        Some(clock_in) => {
            if !time_in_window(local_time, clock_out_start, end_of_day()) {
                tx.commit().await.map_err(|_| ApiError::internal())?;
                return Ok(Json(smart_common::AttendanceMatchResponse {
                    status: "needs_review".to_owned(),
                    employee_id: Some(employee_id),
                    employee_name: Some(employee_name),
                    similarity: Some(similarity),
                    attendance_type: None,
                    review_reason: Some("outside the configured clock-out window".to_owned()),
                }));
            }
            let elapsed = input.occurred_at.signed_duration_since(clock_in);
            if elapsed < chrono::Duration::minutes(minimum_gap_minutes as i64) {
                tx.commit().await.map_err(|_| ApiError::internal())?;
                return Ok(Json(smart_common::AttendanceMatchResponse {
                    status: "needs_review".to_owned(),
                    employee_id: Some(employee_id),
                    employee_name: Some(employee_name),
                    similarity: Some(similarity),
                    attendance_type: None,
                    review_reason: Some(
                        "minimum shift gap has not elapsed; manager review is required".to_owned(),
                    ),
                }));
            }
            "clock_out"
        }
    };

    sqlx::query(
        "INSERT INTO public.attendance_logs(tenant_id, site_id, employee_id, camera_id, attendance_type, observed_at, local_work_date, similarity, liveness_score, verification_status, source) \
         VALUES ($1, $2, $3, $4, $5::public.attendance_type, $6, $7, $8, $9, 'verified', 'biometric')"
    )
    .bind(auth.tenant_id)
    .bind(site_id)
    .bind(employee_id)
    .bind(input.camera_id)
    .bind(attendance_type)
    .bind(input.occurred_at)
    .bind(local_date)
    .bind(similarity)
    .bind(input.liveness_score)
    .execute(&mut *tx)
    .await
    .map_err(|_| ApiError::internal())?;
    tx.commit().await.map_err(|_| ApiError::internal())?;

    Ok(Json(smart_common::AttendanceMatchResponse {
        status: "verified".to_owned(),
        employee_id: Some(employee_id),
        employee_name: Some(employee_name),
        similarity: Some(similarity),
        attendance_type: Some(attendance_type.to_owned()),
        review_reason: None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incident_clip_decoding_requires_valid_mp4_and_enforces_size_limit() {
        let mp4 = STANDARD.encode([
            0_u8, 0, 0, 24, b'f', b't', b'y', b'p', b'i', b's', b'o', b'm',
        ]);
        assert_eq!(
            decode_clip_base64(Some(&mp4)).unwrap(),
            Some(STANDARD.decode(mp4).unwrap())
        );
        assert_eq!(decode_clip_base64(None).unwrap(), None);
        assert!(decode_clip_base64(Some("not-base64!")).is_err());
        let invalid_container = STANDARD.encode(b"not an mp4");
        assert!(decode_clip_base64(Some(&invalid_container)).is_err());
        let oversized = STANDARD.encode(vec![0_u8; 4 * 1024 * 1024 + 1]);
        assert!(decode_clip_base64(Some(&oversized)).is_err());
    }

    #[test]
    fn snapshot_evidence_decoding_is_optional_validated_and_size_limited() {
        assert_eq!(decode_snapshot_base64(None).unwrap(), None);
        let jpeg = STANDARD.encode([0xff, 0xd8, 0xff, 0xd9]);
        assert_eq!(
            decode_snapshot_base64(Some(&jpeg)).unwrap(),
            Some(vec![0xff, 0xd8, 0xff, 0xd9])
        );
        assert!(decode_snapshot_base64(Some("not-base64!")).is_err());
        let oversized = STANDARD.encode(vec![0_u8; 4 * 1024 * 1024 + 1]);
        assert!(decode_snapshot_base64(Some(&oversized)).is_err());
    }

    #[test]
    fn incident_evidence_kind_is_restricted_to_snapshot_or_video_clip() {
        assert_eq!(
            incident_evidence_selection(None).unwrap(),
            ("snapshot_bytes", "image/jpeg")
        );
        assert_eq!(
            incident_evidence_selection(Some("snapshot")).unwrap(),
            ("snapshot_bytes", "image/jpeg")
        );
        assert_eq!(
            incident_evidence_selection(Some("clip")).unwrap(),
            ("clip_bytes", "video/mp4")
        );
        assert!(incident_evidence_selection(Some("html")).is_err());
    }

    #[test]
    fn end_of_day_includes_the_final_nanosecond() {
        assert_eq!(
            end_of_day(),
            chrono::NaiveTime::from_hms_nano_opt(23, 59, 59, 999_999_999).unwrap()
        );
    }

    #[test]
    fn clock_out_window_accepts_times_through_end_of_day() {
        let start = chrono::NaiveTime::from_hms_opt(15, 0, 0).unwrap();
        assert!(time_in_window(end_of_day(), start, end_of_day()));
    }

    #[test]
    fn legal_acceptance_requires_the_current_terms_and_privacy_versions() {
        assert!(legal_versions_match("2026-12-19", "2026-12-15"));
        assert!(!legal_versions_match("2026-12-18", "2026-12-15"));
        assert!(!legal_versions_match("2026-12-19", "2026-12-14"));
        assert!(!legal_versions_match("", ""));
    }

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
        assert_eq!(
            decrypt_field(&cipher, &first).unwrap().as_bytes(),
            plaintext
        );
    }

    #[test]
    fn rejects_ciphertext_without_nonce_and_authentication_tag() {
        let cipher = Aes256Gcm::new_from_slice(&[7_u8; 32]).unwrap();
        assert!(decrypt_field(&cipher, &[1, 2, 3]).is_err());
    }

    #[test]
    fn fcm_tokens_are_bounded_and_reject_whitespace_or_control_characters() {
        assert!(valid_fcm_token(&"A".repeat(140)));
        assert!(!valid_fcm_token("short"));
        assert!(!valid_fcm_token(&format!("{} ", "A".repeat(140))));
        assert!(!valid_fcm_token(&format!("{}\n", "A".repeat(140))));
        assert!(!valid_fcm_token(&"A".repeat(4097)));
    }

    #[test]
    fn push_subscriptions_accept_only_trusted_https_push_services() {
        let p256dh = "B".repeat(87);
        let auth = "A".repeat(22);
        assert!(valid_push_subscription(
            "https://fcm.googleapis.com/fcm/send/token",
            &p256dh,
            &auth
        ));
        assert!(valid_push_subscription(
            "https://updates.push.services.mozilla.com/wpush/v2/token",
            &p256dh,
            &auth
        ));
        assert!(!valid_push_subscription(
            "http://fcm.googleapis.com/fcm/send/token",
            &p256dh,
            &auth
        ));
        assert!(!valid_push_subscription(
            "https://localhost/private",
            &p256dh,
            &auth
        ));
        assert!(!valid_push_subscription(
            "https://user:pass@fcm.googleapis.com/fcm/send/token",
            &p256dh,
            &auth
        ));
        assert!(!valid_push_subscription(
            "https://fcm.googleapis.com/fcm/send/token",
            "",
            &auth
        ));
    }
}
