use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration as ChronoDuration, NaiveTime, Utc};
use chrono_tz::Tz;
use reqwest::Client;
use rsa::{
    RsaPrivateKey,
    pkcs1v15::SigningKey,
    pkcs8::DecodePrivateKey,
    signature::{SignatureEncoding, Signer},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use sqlx::{Row, postgres::PgPool};
use std::{env, str::FromStr, time::Duration};
use tracing::{info, warn};
use uuid::Uuid;
use webpush::{Client as WebPushClient, Subscription, Urgency, VapidKey};

use smart_common::Severity;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VoiceWindow {
    pub minimum_severity: Severity,
    pub quiet_start: NaiveTime,
    pub quiet_end: NaiveTime,
}

pub fn is_quiet_hours(now: NaiveTime, start: NaiveTime, end: NaiveTime) -> bool {
    if start == end {
        return false;
    }
    if start < end {
        now >= start && now < end
    } else {
        now >= start || now < end
    }
}

pub fn voice_is_allowed(severity: Severity, local_time: NaiveTime, window: VoiceWindow) -> bool {
    severity >= window.minimum_severity
        && (severity == Severity::Critical
            || !is_quiet_hours(local_time, window.quiet_start, window.quiet_end))
}

fn voice_webhook_enabled(url: Option<&str>) -> bool {
    url.is_some_and(|value| !value.trim().is_empty())
}

fn parse_severity(value: &str) -> Option<Severity> {
    match value {
        "low" => Some(Severity::Low),
        "medium" => Some(Severity::Medium),
        "high" => Some(Severity::High),
        "critical" => Some(Severity::Critical),
        _ => None,
    }
}

fn parse_time(value: &str, fallback: &str) -> NaiveTime {
    NaiveTime::parse_from_str(value, "%H:%M:%S")
        .or_else(|_| NaiveTime::parse_from_str(value, "%H:%M"))
        .or_else(|_| NaiveTime::parse_from_str(fallback, "%H:%M"))
        .unwrap_or(NaiveTime::MIN)
}

fn whatsapp_config_error(phone_id: &str, graph_version: &str) -> Option<&'static str> {
    let valid_version = graph_version
        .strip_prefix('v')
        .and_then(|version| version.split_once('.'))
        .is_some_and(|(major, minor)| {
            !major.is_empty()
                && !minor.is_empty()
                && major.bytes().all(|byte| byte.is_ascii_digit())
                && minor.bytes().all(|byte| byte.is_ascii_digit())
        });
    if phone_id.is_empty() || !phone_id.bytes().all(|byte| byte.is_ascii_digit()) {
        Some("WhatsApp phone number ID must contain digits only")
    } else if !valid_version {
        Some("WhatsApp Graph API version must use the vMAJOR.MINOR format")
    } else {
        None
    }
}

fn cooldown_cutoff(now: DateTime<Utc>, seconds: i32) -> DateTime<Utc> {
    now - ChronoDuration::seconds(i64::from(seconds.clamp(30, 86_400)))
}

#[derive(Debug, Clone)]
struct OutboxItem {
    id: i64,
    tenant_id: Uuid,
    incident_id: Uuid,
}

pub struct PushSender {
    client: WebPushClient,
    cipher: Aes256Gcm,
}

pub fn push_sender_from_env() -> anyhow::Result<Option<PushSender>> {
    let private_key = env::var("VAPID_PRIVATE_KEY")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let subject = env::var("VAPID_SUBJECT")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let public_key = env::var("VAPID_PUBLIC_KEY")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let (Some(private_key), Some(subject), Some(public_key)) = (private_key, subject, public_key)
    else {
        warn!("VAPID keys or VAPID_SUBJECT are missing; background push is disabled");
        return Ok(None);
    };
    let encryption_key = env::var("FIELD_ENCRYPTION_KEY").map_err(|_| {
        anyhow::anyhow!("FIELD_ENCRYPTION_KEY is required for encrypted push subscriptions")
    })?;
    let encryption_key = hex::decode(encryption_key)?;
    if encryption_key.len() != 32 {
        anyhow::bail!("FIELD_ENCRYPTION_KEY must be exactly 32 bytes");
    }
    let cipher = Aes256Gcm::new_from_slice(&encryption_key)
        .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is invalid"))?;
    let vapid_key = VapidKey::from_str(&private_key)
        .map_err(|_| anyhow::anyhow!("VAPID_PRIVATE_KEY is invalid"))?;
    let client = WebPushClient::new(vapid_key, subject)?
        .with_ttl(Duration::from_secs(3600))
        .with_urgency(Urgency::High);
    if client.public_key() != public_key {
        anyhow::bail!("VAPID_PUBLIC_KEY does not match VAPID_PRIVATE_KEY");
    }
    info!("VAPID Web Push sender configured");
    Ok(Some(PushSender { client, cipher }))
}

#[derive(Debug, Deserialize)]
struct FcmServiceAccount {
    project_id: String,
    client_email: String,
    private_key: String,
}

pub struct FcmSender {
    project_id: String,
    client_email: String,
    private_key: RsaPrivateKey,
    cipher: Aes256Gcm,
}

pub fn fcm_sender_from_env() -> anyhow::Result<Option<FcmSender>> {
    let enabled =
        env::var("FCM_SENDER_ENABLED").is_ok_and(|value| value.eq_ignore_ascii_case("true"));
    if !enabled {
        warn!("FCM_SENDER_ENABLED is not true; native Android push is disabled");
        return Ok(None);
    }
    let account_json = env::var("FCM_SERVICE_ACCOUNT_JSON")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let Some(account_json) = account_json else {
        warn!("FCM service account is missing; native Android push is disabled");
        return Ok(None);
    };
    let account: FcmServiceAccount = serde_json::from_str(&account_json)?;
    let project_id = env::var("FCM_PROJECT_ID")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(account.project_id);
    if project_id.is_empty() || account.client_email.is_empty() {
        anyhow::bail!("FCM project ID and service-account client email are required");
    }
    let private_key = RsaPrivateKey::from_pkcs8_pem(&account.private_key)
        .map_err(|_| anyhow::anyhow!("FCM service-account private key is invalid"))?;
    let encryption_key = env::var("FIELD_ENCRYPTION_KEY").map_err(|_| {
        anyhow::anyhow!("FIELD_ENCRYPTION_KEY is required for encrypted FCM tokens")
    })?;
    let encryption_key = hex::decode(encryption_key)?;
    if encryption_key.len() != 32 {
        anyhow::bail!("FIELD_ENCRYPTION_KEY must be exactly 32 bytes");
    }
    let cipher = Aes256Gcm::new_from_slice(&encryption_key)
        .map_err(|_| anyhow::anyhow!("FIELD_ENCRYPTION_KEY is invalid"))?;
    info!("Firebase Cloud Messaging sender configured");
    Ok(Some(FcmSender {
        project_id,
        client_email: account.client_email,
        private_key,
        cipher,
    }))
}

#[derive(Serialize)]
struct FcmJwtClaims<'a> {
    iss: &'a str,
    scope: &'static str,
    aud: &'static str,
    iat: i64,
    exp: i64,
}

#[derive(Debug, Deserialize)]
struct GoogleOAuthResponse {
    access_token: String,
}

impl FcmSender {
    async fn access_token(&self, client: &Client) -> anyhow::Result<String> {
        let now = Utc::now().timestamp();
        let header = serde_json::json!({"alg":"RS256","typ":"JWT"});
        let claims = FcmJwtClaims {
            iss: &self.client_email,
            scope: "https://www.googleapis.com/auth/firebase.messaging",
            aud: "https://oauth2.googleapis.com/token",
            iat: now,
            exp: now + 3600,
        };
        let unsigned = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header)?),
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims)?)
        );
        let signing_key = SigningKey::<Sha256>::new(self.private_key.clone());
        let signature = signing_key.sign(unsigned.as_bytes());
        let assertion = format!(
            "{}.{}",
            unsigned,
            URL_SAFE_NO_PAD.encode(signature.to_bytes())
        );
        let response = client
            .post("https://oauth2.googleapis.com/token")
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
                ("assertion", assertion.as_str()),
            ])
            .send()
            .await?;
        if !response.status().is_success() {
            anyhow::bail!(
                "Google OAuth token exchange returned HTTP {}",
                response.status()
            );
        }
        Ok(response.json::<GoogleOAuthResponse>().await?.access_token)
    }
}

async fn send_fcm_notifications(
    pool: &PgPool,
    client: &Client,
    item: &OutboxItem,
    site_id: Uuid,
    severity: &str,
    event_type: &str,
    sender: &FcmSender,
) -> anyhow::Result<usize> {
    let context = sqlx::query(
        "SELECT s.name AS site_name, c.name AS camera_name FROM public.sites s
         JOIN public.cameras c ON c.tenant_id=s.tenant_id AND c.site_id=s.id
         JOIN public.incidents i ON i.tenant_id=s.tenant_id AND i.site_id=s.id AND i.camera_id=c.id
         WHERE i.tenant_id=$1 AND i.id=$2",
    )
    .bind(item.tenant_id)
    .bind(item.incident_id)
    .fetch_one(pool)
    .await?;
    let site_name: String = context.try_get("site_name")?;
    let camera_name: String = context.try_get("camera_name")?;
    let rows = sqlx::query(
        "SELECT t.id, t.contact_id, t.token_hash, t.token_ciphertext
         FROM public.android_push_tokens t
         JOIN public.escalation_contacts c ON c.tenant_id=t.tenant_id AND c.id=t.contact_id
         WHERE t.tenant_id=$1 AND t.site_id=$2 AND c.enabled=true AND c.notify_push=true
         ORDER BY c.sequence_order, t.created_at",
    )
    .bind(item.tenant_id)
    .bind(site_id)
    .fetch_all(pool)
    .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let access_token = sender.access_token(client).await?;
    let url = format!(
        "https://fcm.googleapis.com/v1/projects/{}/messages:send",
        sender.project_id
    );
    let mut sent = 0_usize;
    let mut failures = Vec::new();
    for row in rows {
        let token_id: Uuid = row.try_get("id")?;
        let contact_id: Uuid = row.try_get("contact_id")?;
        let token_hash: String = row.try_get("token_hash")?;
        let delivery_id: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO public.notification_deliveries
             (tenant_id,incident_id,contact_id,channel,destination_key,status,attempts)
             VALUES($1,$2,$3,'android_fcm',$4,'queued',1)
             ON CONFLICT(tenant_id,incident_id,channel,destination_key) DO UPDATE
             SET status='queued',attempts=notification_deliveries.attempts+1,last_error=NULL,updated_at=now()
             WHERE notification_deliveries.status NOT IN ('sent','skipped')
             RETURNING id"
        ).bind(item.tenant_id).bind(item.incident_id).bind(contact_id).bind(&token_hash)
         .fetch_optional(pool).await?;
        let Some(delivery_id) = delivery_id else {
            continue;
        };
        let token = decrypt_push_field(
            &sender.cipher,
            &row.try_get::<Vec<u8>, _>("token_ciphertext")?,
        )?;
        let message = serde_json::json!({
            "message": {
                "token": token,
                "notification": {
                    "title": format!("{} security incident", severity.to_uppercase()),
                    "body": format!("{} · {} · {}", event_type.replace('_'," "), site_name, camera_name)
                },
                "data": {
                    "incident_id": item.incident_id.to_string(),
                    "site_id": site_id.to_string(),
                    "severity": severity,
                    "event_type": event_type,
                    "route": "incidents"
                },
                "android": {
                    "priority": "HIGH",
                    "notification": {
                        "channel_id": "smartpremises_incidents",
                        "click_action": "OPEN_INCIDENT"
                    }
                }
            }
        });
        let response = client
            .post(&url)
            .bearer_auth(&access_token)
            .json(&message)
            .send()
            .await?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if status.is_success() {
            sqlx::query("UPDATE public.notification_deliveries SET status='sent',delivered_at=now(),updated_at=now(),last_error=NULL WHERE id=$1")
                .bind(delivery_id).execute(pool).await?;
            sent += 1;
        } else {
            let safe_error = format!("FCM returned HTTP {}", status);
            sqlx::query("UPDATE public.notification_deliveries SET status='failed',last_error=$2,updated_at=now() WHERE id=$1")
                .bind(delivery_id).bind(&safe_error).execute(pool).await?;
            if body.contains("UNREGISTERED") || body.contains("registration-token-not-registered") {
                sqlx::query("DELETE FROM public.android_push_tokens WHERE tenant_id=$1 AND id=$2")
                    .bind(item.tenant_id)
                    .bind(token_id)
                    .execute(pool)
                    .await?;
            }
            failures.push(safe_error);
        }
    }
    if !failures.is_empty() {
        anyhow::bail!("{} Android push delivery attempt(s) failed", failures.len());
    }
    Ok(sent)
}

fn decrypt_push_field(cipher: &Aes256Gcm, encrypted: &[u8]) -> anyhow::Result<String> {
    if encrypted.len() <= 12 {
        anyhow::bail!("encrypted push subscription field is truncated");
    }
    let (nonce, ciphertext) = encrypted.split_at(12);
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| anyhow::anyhow!("could not decrypt push subscription field"))?;
    String::from_utf8(plaintext)
        .map_err(|_| anyhow::anyhow!("push subscription field is not UTF-8"))
}

async fn send_push_notifications(
    pool: &PgPool,
    transport: &Client,
    item: &OutboxItem,
    site_id: Uuid,
    severity: &str,
    event_type: &str,
    sender: &PushSender,
) -> anyhow::Result<usize> {
    let context = sqlx::query(
        "SELECT s.name AS site_name, c.name AS camera_name FROM public.sites s
         JOIN public.cameras c ON c.tenant_id = s.tenant_id AND c.site_id = s.id
         JOIN public.incidents i ON i.tenant_id = s.tenant_id AND i.site_id = s.id AND i.camera_id = c.id
         WHERE i.tenant_id = $1 AND i.id = $2"
    ).bind(item.tenant_id).bind(item.incident_id).fetch_one(pool).await?;
    let site_name: String = context.try_get("site_name")?;
    let camera_name: String = context.try_get("camera_name")?;
    let subscriptions = sqlx::query(
        "SELECT ps.id, ps.contact_id, ps.endpoint_ciphertext, ps.p256dh_ciphertext, ps.auth_secret_ciphertext
         FROM public.push_subscriptions ps
         JOIN public.escalation_contacts ec ON ec.tenant_id = ps.tenant_id AND ec.id = ps.contact_id
         WHERE ps.tenant_id = $1 AND ec.site_id = $2 AND ec.enabled = true AND ec.notify_push = true
           AND ps.endpoint_ciphertext IS NOT NULL AND ps.p256dh_ciphertext IS NOT NULL AND ps.auth_secret_ciphertext IS NOT NULL
         ORDER BY ec.sequence_order, ps.created_at"
    ).bind(item.tenant_id).bind(site_id).fetch_all(pool).await?;

    let payload = serde_json::to_vec(&json!({
        "title": format!("{} security incident", severity.to_uppercase()),
        "body": format!("{} · {} · {}", event_type.replace('_', " "), site_name, camera_name),
        "tag": format!("incident-{}", item.incident_id),
        "severity": severity,
        "url": format!("/app?page=incidents&incident={}", item.incident_id)
    }))?;
    let mut sent = 0_usize;
    let mut failed = 0_usize;
    for row in subscriptions {
        let subscription_id: Uuid = row.try_get("id")?;
        let contact_id: Uuid = row.try_get("contact_id")?;
        let delivery_id: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO public.notification_deliveries
             (tenant_id, incident_id, contact_id, push_subscription_id, channel, destination_key, status, attempts)
             VALUES ($1, $2, $3, $4, 'web_push', $4::text, 'queued', 1)
             ON CONFLICT (tenant_id, incident_id, channel, destination_key) DO UPDATE
             SET status = 'queued', attempts = notification_deliveries.attempts + 1,
                 last_error = NULL, updated_at = now()
             WHERE notification_deliveries.status <> 'sent'
             RETURNING id"
        ).bind(item.tenant_id).bind(item.incident_id).bind(contact_id).bind(subscription_id)
         .fetch_optional(pool).await?;
        let Some(delivery_id) = delivery_id else {
            continue;
        };

        let result = async {
            let endpoint = decrypt_push_field(
                &sender.cipher,
                &row.try_get::<Vec<u8>, _>("endpoint_ciphertext")?,
            )?;
            let p256dh = decrypt_push_field(
                &sender.cipher,
                &row.try_get::<Vec<u8>, _>("p256dh_ciphertext")?,
            )?;
            let auth = decrypt_push_field(
                &sender.cipher,
                &row.try_get::<Vec<u8>, _>("auth_secret_ciphertext")?,
            )?;
            let subscription = Subscription {
                endpoint,
                keys: webpush::Keys { p256dh, auth },
            };
            subscription.validate()?;
            let push_request = sender.client.request(&subscription, &payload)?;
            let request: reqwest::Request = push_request.try_into()?;
            let response = transport.execute(request).await.map_err(|error| {
                anyhow::anyhow!("push transport failed: {}", error.without_url())
            })?;
            let status = response.status();
            let body = response.bytes().await.unwrap_or_default();
            webpush::check_response(status, &body)?;
            Ok::<(), anyhow::Error>(())
        }
        .await;

        match result {
            Ok(()) => {
                sqlx::query("UPDATE public.notification_deliveries SET status='sent', delivered_at=now(), updated_at=now(), last_error=NULL WHERE id=$1")
                    .bind(delivery_id).execute(pool).await?;
                sent += 1;
            }
            Err(error) => {
                let message = error.to_string();
                sqlx::query("UPDATE public.notification_deliveries SET status='failed', last_error=$2, updated_at=now() WHERE id=$1")
                    .bind(delivery_id).bind(&message).execute(pool).await?;
                if message.contains("404") || message.contains("410") {
                    sqlx::query(
                        "DELETE FROM public.push_subscriptions WHERE tenant_id=$1 AND id=$2",
                    )
                    .bind(item.tenant_id)
                    .bind(subscription_id)
                    .execute(pool)
                    .await?;
                }
                warn!(incident_id=%item.incident_id, subscription_id=%subscription_id, "background push delivery failed");
                failed += 1;
            }
        }
    }
    if failed > 0 {
        anyhow::bail!(
            "{failed} background push delivery attempt(s) failed; successful deliveries will not be repeated"
        );
    }
    Ok(sent)
}

#[derive(Debug, Clone, Deserialize)]
struct ProviderResponse {
    #[serde(default)]
    answered: bool,
    provider_reference: Option<String>,
}

#[derive(Debug, Serialize)]
struct RingRequest<'a> {
    incident_id: Uuid,
    tenant_id: Uuid,
    severity: &'a str,
    description: &'a str,
    contact_id: Uuid,
    contact_name: &'a str,
    contact_role: &'a str,
    phone_e164: Option<&'a str>,
    voip_target: Option<&'a str>,
    timeout_seconds: i32,
}

#[derive(Debug)]
struct EscalationSettings {
    window: VoiceWindow,
    timeout_seconds: i32,
    camera_cooldown_seconds: i32,
    timezone: Tz,
    enabled: bool,
}

async fn claim_batch(pool: &PgPool, limit: i64) -> anyhow::Result<Vec<OutboxItem>> {
    let mut tx = pool.begin().await?;
    let rows = sqlx::query(
        "SELECT id, tenant_id, incident_id FROM public.event_outbox \
         WHERE (status IN ('pending', 'failed') AND available_at <= now()) \
            OR (status = 'processing' AND locked_at < now() - interval '5 minutes') \
         ORDER BY available_at, id LIMIT $1 FOR UPDATE SKIP LOCKED",
    )
    .bind(limit.clamp(1, 50))
    .fetch_all(&mut *tx)
    .await?;

    let mut claimed = Vec::with_capacity(rows.len());
    for row in rows {
        let item = OutboxItem {
            id: row.try_get("id")?,
            tenant_id: row.try_get("tenant_id")?,
            incident_id: row.try_get("incident_id")?,
        };
        sqlx::query(
            "UPDATE public.event_outbox SET status = 'processing', locked_at = now(), attempts = attempts + 1 \
             WHERE id = $1"
        )
        .bind(item.id)
        .execute(&mut *tx)
        .await?;
        claimed.push(item);
    }
    tx.commit().await?;
    Ok(claimed)
}

async fn load_settings(
    pool: &PgPool,
    tenant_id: Uuid,
    site_id: Uuid,
) -> anyhow::Result<EscalationSettings> {
    let row = sqlx::query(
        "SELECT s.timezone, \
                COALESCE(p.minimum_voice_severity::text, 'high') AS minimum_voice_severity, \
                COALESCE(p.quiet_start::text, '21:00:00') AS quiet_start, \
                COALESCE(p.quiet_end::text, '06:00:00') AS quiet_end, \
                COALESCE(p.voice_timeout_seconds, 20) AS voice_timeout_seconds, \
                COALESCE(p.camera_cooldown_seconds, 300) AS camera_cooldown_seconds, \
                COALESCE(p.enabled, true) AS escalation_enabled \
         FROM public.sites s \
         LEFT JOIN public.alert_policies p ON p.tenant_id = s.tenant_id AND p.site_id = s.id \
         WHERE s.tenant_id = $1 AND s.id = $2",
    )
    .bind(tenant_id)
    .bind(site_id)
    .fetch_one(pool)
    .await?;

    let minimum = row.try_get::<String, _>("minimum_voice_severity")?;
    let minimum_severity = parse_severity(&minimum)
        .ok_or_else(|| anyhow::anyhow!("database contains invalid minimum voice severity"))?;
    let timezone_name: String = row.try_get("timezone")?;
    let timezone = Tz::from_str(&timezone_name)
        .map_err(|_| anyhow::anyhow!("site has an invalid IANA timezone"))?;
    let quiet_start: String = row.try_get("quiet_start")?;
    let quiet_end: String = row.try_get("quiet_end")?;

    Ok(EscalationSettings {
        window: VoiceWindow {
            minimum_severity,
            quiet_start: parse_time(&quiet_start, "21:00"),
            quiet_end: parse_time(&quiet_end, "06:00"),
        },
        timeout_seconds: row.try_get("voice_timeout_seconds")?,
        camera_cooldown_seconds: row.try_get("camera_cooldown_seconds")?,
        timezone,
        enabled: row.try_get("escalation_enabled")?,
    })
}

async fn finish_item(
    pool: &PgPool,
    item: &OutboxItem,
    status: &str,
    error: Option<&str>,
) -> anyhow::Result<()> {
    if status == "failed" {
        sqlx::query(
            "UPDATE public.event_outbox SET status = $2, locked_at = NULL, last_error = $3, available_at = now() + interval '30 seconds' WHERE id = $1"
        )
        .bind(item.id)
        .bind(status)
        .bind(error)
        .execute(pool)
        .await?;
    } else {
        sqlx::query(
            "UPDATE public.event_outbox SET status = $2, locked_at = NULL, last_error = $3 WHERE id = $1"
        )
        .bind(item.id)
        .bind(status)
        .bind(error)
        .execute(pool)
        .await?;
    }
    Ok(())
}

async fn reserve_channel_delivery(
    pool: &PgPool,
    item: &OutboxItem,
    contact_id: Uuid,
    channel: &str,
) -> anyhow::Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "INSERT INTO public.notification_deliveries(tenant_id, incident_id, contact_id, channel, destination_key, status, attempts)
         VALUES ($1,$2,$3,$4,$3::text,'queued',1)
         ON CONFLICT (tenant_id, incident_id, channel, destination_key) DO UPDATE
         SET status='queued', attempts=notification_deliveries.attempts+1, last_error=NULL, updated_at=now()
         WHERE notification_deliveries.status NOT IN ('sent','skipped')
         RETURNING id"
    ).bind(item.tenant_id).bind(item.incident_id).bind(contact_id).bind(channel)
     .fetch_optional(pool).await?)
}

async fn mark_channel_skipped(
    pool: &PgPool,
    item: &OutboxItem,
    contact_id: Uuid,
    channel: &str,
    reason: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO public.notification_deliveries(tenant_id, incident_id, contact_id, channel, destination_key, status, last_error)
         VALUES ($1,$2,$3,$4,$3::text,'skipped',$5)
         ON CONFLICT (tenant_id, incident_id, channel, destination_key) DO UPDATE
         SET status='skipped', last_error=EXCLUDED.last_error, updated_at=now()
         WHERE notification_deliveries.status <> 'sent'"
    ).bind(item.tenant_id).bind(item.incident_id).bind(contact_id).bind(channel).bind(reason)
     .execute(pool).await?;
    Ok(())
}

async fn finish_channel_delivery(
    pool: &PgPool,
    id: Uuid,
    result: anyhow::Result<Option<String>>,
) -> anyhow::Result<()> {
    match result {
        Ok(reference) => {
            sqlx::query("UPDATE public.notification_deliveries SET status='sent', provider_reference=$2, delivered_at=now(), updated_at=now(), last_error=NULL WHERE id=$1")
                .bind(id).bind(reference).execute(pool).await?;
        }
        Err(error) => {
            sqlx::query("UPDATE public.notification_deliveries SET status='failed', last_error=$2, updated_at=now() WHERE id=$1")
                .bind(id).bind(error.to_string()).execute(pool).await?;
            return Err(error);
        }
    }
    Ok(())
}

async fn send_optional_alerts(
    pool: &PgPool,
    client: &Client,
    item: &OutboxItem,
    site_id: Uuid,
    severity: &str,
    event_type: &str,
) -> anyhow::Result<(usize, usize)> {
    let context = sqlx::query(
        "SELECT s.name AS site_name, c.name AS camera_name FROM public.sites s
         JOIN public.cameras c ON c.tenant_id=s.tenant_id AND c.site_id=s.id
         JOIN public.incidents i ON i.tenant_id=s.tenant_id AND i.site_id=s.id AND i.camera_id=c.id
         WHERE i.tenant_id=$1 AND i.id=$2",
    )
    .bind(item.tenant_id)
    .bind(item.incident_id)
    .fetch_one(pool)
    .await?;
    let site_name: String = context.try_get("site_name")?;
    let camera_name: String = context.try_get("camera_name")?;
    let contacts = sqlx::query(
        "SELECT id, email, phone_e164, notify_email, notify_whatsapp FROM public.escalation_contacts
         WHERE tenant_id=$1 AND site_id=$2 AND enabled=true AND (notify_email=true OR notify_whatsapp=true)
         ORDER BY sequence_order"
    ).bind(item.tenant_id).bind(site_id).fetch_all(pool).await?;

    let resend_key = env::var("RESEND_API_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let email_from = env::var("ALERT_EMAIL_FROM")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let wa_token = env::var("WHATSAPP_ACCESS_TOKEN")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let wa_phone_id = env::var("WHATSAPP_PHONE_NUMBER_ID")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let wa_template = env::var("WHATSAPP_TEMPLATE_NAME")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let wa_language = env::var("WHATSAPP_TEMPLATE_LANGUAGE").unwrap_or_else(|_| "en".to_owned());
    let wa_version = env::var("WHATSAPP_GRAPH_API_VERSION").unwrap_or_else(|_| "v27.0".to_owned());
    let app_url = env::var("GUARD_APP_URL")
        .unwrap_or_else(|_| "https://melyqraguard.melyqratech.site/app".to_owned());
    let mut email_sent = 0_usize;
    let mut whatsapp_sent = 0_usize;
    let mut failures = Vec::new();

    for contact in contacts {
        let contact_id: Uuid = contact.try_get("id")?;
        let email: Option<String> = contact.try_get("email")?;
        let phone: Option<String> = contact.try_get("phone_e164")?;
        let notify_email: bool = contact.try_get("notify_email")?;
        let notify_whatsapp: bool = contact.try_get("notify_whatsapp")?;

        if notify_email {
            if let (Some(key), Some(from), Some(to)) = (&resend_key, &email_from, email.as_deref())
            {
                if let Some(delivery_id) =
                    reserve_channel_delivery(pool, item, contact_id, "email").await?
                {
                    let response = client.post("https://api.resend.com/emails")
                        .bearer_auth(key)
                        .header("Idempotency-Key", format!("guard-{}-{}", item.incident_id, contact_id))
                        .json(&json!({
                            "from": from,
                            "to": [to],
                            "subject": format!("Melyqra Guard: {} incident at {}", severity.to_uppercase(), site_name),
                            "text": format!("{} security incident detected at {} on camera {}. Review incident {}: {}", event_type.replace('_', " "), site_name, camera_name, item.incident_id, app_url)
                        }))
                        .send().await
                        .map_err(|error| anyhow::anyhow!("email provider request failed: {}", error.without_url()));
                    let result = match response {
                        Ok(response) if response.status().is_success() => {
                            let body: serde_json::Value = response.json().await.unwrap_or_default();
                            Ok(body
                                .get("id")
                                .and_then(|value| value.as_str())
                                .map(str::to_owned))
                        }
                        Ok(response) => Err(anyhow::anyhow!(
                            "email provider returned HTTP {}",
                            response.status()
                        )),
                        Err(error) => Err(error),
                    };
                    match finish_channel_delivery(pool, delivery_id, result).await {
                        Ok(()) => email_sent += 1,
                        Err(error) => failures.push(error.to_string()),
                    }
                }
            } else {
                mark_channel_skipped(
                    pool,
                    item,
                    contact_id,
                    "email",
                    "email provider or recipient address is not configured",
                )
                .await?;
            }
        }

        if notify_whatsapp {
            if let (Some(token), Some(phone_id), Some(template), Some(to)) =
                (&wa_token, &wa_phone_id, &wa_template, phone.as_deref())
            {
                if let Some(reason) = whatsapp_config_error(phone_id, &wa_version) {
                    mark_channel_skipped(pool, item, contact_id, "whatsapp", reason).await?;
                } else if let Some(delivery_id) =
                    reserve_channel_delivery(pool, item, contact_id, "whatsapp").await?
                {
                    let url = format!(
                        "https://graph.facebook.com/{}/{}/messages",
                        wa_version, phone_id
                    );
                    let response = client
                        .post(url)
                        .bearer_auth(token)
                        .json(&json!({
                            "messaging_product": "whatsapp",
                            "to": to.trim_start_matches('+'),
                            "type": "template",
                            "biz_opaque_callback_data": format!("guard-delivery:{}", delivery_id),
                            "template": {
                                "name": template,
                                "language": { "code": wa_language },
                                "components": [{
                                    "type": "body",
                                    "parameters": [
                                        { "type": "text", "text": severity.to_uppercase() },
                                        { "type": "text", "text": site_name },
                                        { "type": "text", "text": camera_name },
                                        { "type": "text", "text": event_type.replace('_', " ") }
                                    ]
                                }]
                            }
                        }))
                        .send()
                        .await
                        .map_err(|error| {
                            anyhow::anyhow!(
                                "WhatsApp provider request failed: {}",
                                error.without_url()
                            )
                        });
                    let result = match response {
                        Ok(response) if response.status().is_success() => {
                            let body: serde_json::Value = response.json().await.unwrap_or_default();
                            Ok(body
                                .get("messages")
                                .and_then(|v| v.get(0))
                                .and_then(|v| v.get("id"))
                                .and_then(|v| v.as_str())
                                .map(str::to_owned))
                        }
                        Ok(response) => Err(anyhow::anyhow!(
                            "WhatsApp provider returned HTTP {}",
                            response.status()
                        )),
                        Err(error) => Err(error),
                    };
                    match finish_channel_delivery(pool, delivery_id, result).await {
                        Ok(()) => whatsapp_sent += 1,
                        Err(error) => failures.push(error.to_string()),
                    }
                }
            } else {
                mark_channel_skipped(pool, item, contact_id, "whatsapp", "WhatsApp Cloud API credentials, approved template or recipient number are not configured").await?;
            }
        }
    }
    if !failures.is_empty() {
        anyhow::bail!(
            "one or more optional alert deliveries failed: {}",
            failures.join("; ")
        );
    }
    Ok((email_sent, whatsapp_sent))
}

/// Atomically reserve a camera's voice-alert window. The upsert serializes
/// concurrent incidents from the same camera, so only one worker can dispatch
/// a call during the configured cooldown interval.
async fn claim_camera_cooldown(
    pool: &PgPool,
    tenant_id: Uuid,
    camera_id: Uuid,
    incident_id: Uuid,
    cooldown_seconds: i32,
) -> anyhow::Result<bool> {
    let now = Utc::now();
    let cutoff = cooldown_cutoff(now, cooldown_seconds);
    let cooldown_seconds = cooldown_seconds.clamp(30, 86_400);
    let claimed = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO public.camera_voice_cooldowns AS cooldown \
         (tenant_id, camera_id, last_triggered_at, cooldown_seconds, last_incident_id) \
         VALUES ($1, $2, $3, $4, $5) \
         ON CONFLICT (tenant_id, camera_id) DO UPDATE SET \
           last_triggered_at = EXCLUDED.last_triggered_at, \
           cooldown_seconds = EXCLUDED.cooldown_seconds, \
           last_incident_id = EXCLUDED.last_incident_id \
         WHERE cooldown.last_triggered_at <= $6 \
         RETURNING camera_id",
    )
    .bind(tenant_id)
    .bind(camera_id)
    .bind(now)
    .bind(cooldown_seconds)
    .bind(incident_id)
    .bind(cutoff)
    .fetch_optional(pool)
    .await?;
    Ok(claimed.is_some())
}

async fn process_item(
    pool: &PgPool,
    client: &Client,
    webhook_url: Option<&str>,
    webhook_token: Option<&str>,
    push_sender: Option<&PushSender>,
    fcm_sender: Option<&FcmSender>,
    item: &OutboxItem,
) -> anyhow::Result<()> {
    let incident = sqlx::query(
        "SELECT id, site_id, camera_id, severity::text AS severity, status::text AS status, description, event_type \
         FROM public.incidents WHERE tenant_id = $1 AND id = $2",
    )
    .bind(item.tenant_id)
    .bind(item.incident_id)
    .fetch_optional(pool)
    .await?;

    let Some(incident) = incident else {
        finish_item(pool, item, "failed", Some("incident record was not found")).await?;
        return Ok(());
    };
    let site_id: Uuid = incident.try_get("site_id")?;
    let camera_id: Uuid = incident.try_get("camera_id")?;
    let severity: String = incident.try_get("severity")?;
    let incident_status: String = incident.try_get("status")?;
    let description: String = incident.try_get("description")?;
    let event_type: String = incident.try_get("event_type")?;

    if incident_status != "open" {
        finish_item(pool, item, "completed", None).await?;
        return Ok(());
    }

    let mut channel_errors = Vec::new();
    let push_sent = if let Some(sender) = push_sender {
        match send_push_notifications(pool, client, item, site_id, &severity, &event_type, sender)
            .await
        {
            Ok(sent) => sent,
            Err(error) => {
                channel_errors.push(error.to_string());
                0
            }
        }
    } else {
        0
    };
    let fcm_sent = if let Some(sender) = fcm_sender {
        match send_fcm_notifications(pool, client, item, site_id, &severity, &event_type, sender)
            .await
        {
            Ok(sent) => sent,
            Err(error) => {
                channel_errors.push(error.to_string());
                0
            }
        }
    } else {
        0
    };
    let (email_sent, whatsapp_sent) =
        match send_optional_alerts(pool, client, item, site_id, &severity, &event_type).await {
            Ok(counts) => counts,
            Err(error) => {
                channel_errors.push(error.to_string());
                (0, 0)
            }
        };
    if !channel_errors.is_empty() {
        anyhow::bail!(
            "one or more incident notification channels failed: {}",
            channel_errors.join("; ")
        );
    }

    // The mobile incident feed remains a fallback. Failed device deliveries are retried;
    // successful devices are not notified twice.
    if !voice_webhook_enabled(webhook_url) {
        let reason = if push_sender.is_none() && fcm_sender.is_none() {
            Some(
                "background push senders are not configured; mobile feed polling remains the fallback",
            )
        } else if push_sent + fcm_sent == 0 {
            Some("no active browser or Android push subscriptions are registered for this site")
        } else {
            None
        };
        finish_item(pool, item, "completed", reason).await?;
        info!(incident_id = %item.incident_id, push_deliveries = push_sent, android_fcm_deliveries = fcm_sent, email_deliveries = email_sent, whatsapp_deliveries = whatsapp_sent, "incident alert escalation processed");
        return Ok(());
    }

    let settings = load_settings(pool, item.tenant_id, site_id).await?;
    if !settings.enabled {
        finish_item(pool, item, "completed", None).await?;
        info!(incident_id = %item.incident_id, "voice escalation disabled for this site");
        return Ok(());
    }
    let local_time = chrono::Utc::now().with_timezone(&settings.timezone).time();
    let severity_value = parse_severity(&severity)
        .ok_or_else(|| anyhow::anyhow!("database contains invalid incident severity"))?;
    if !voice_is_allowed(severity_value, local_time, settings.window) {
        finish_item(pool, item, "completed", None).await?;
        info!(incident_id = %item.incident_id, "voice escalation suppressed by severity or quiet-hours policy");
        return Ok(());
    }

    let contacts = sqlx::query(
        "SELECT id, display_name, role_name, phone_e164, voip_target, email \
         FROM public.escalation_contacts \
         WHERE tenant_id = $1 AND site_id = $2 AND enabled = true \
         ORDER BY sequence_order ASC",
    )
    .bind(item.tenant_id)
    .bind(site_id)
    .fetch_all(pool)
    .await?;

    if contacts.is_empty() {
        finish_item(
            pool,
            item,
            "failed",
            Some("no enabled escalation contacts are configured"),
        )
        .await?;
        return Ok(());
    }
    let url = webhook_url.expect("voice webhook presence was checked before processing");

    if !claim_camera_cooldown(
        pool,
        item.tenant_id,
        camera_id,
        item.incident_id,
        settings.camera_cooldown_seconds,
    )
    .await?
    {
        finish_item(pool, item, "completed", None).await?;
        info!(
            incident_id = %item.incident_id,
            camera_id = %camera_id,
            cooldown_seconds = settings.camera_cooldown_seconds,
            "voice escalation suppressed by camera cooldown"
        );
        return Ok(());
    }

    let mut last_error: Option<String> = None;
    for (index, contact) in contacts.iter().enumerate() {
        let contact_id: Uuid = contact.try_get("id")?;
        let name: String = contact.try_get("display_name")?;
        let role: String = contact.try_get("role_name")?;
        let phone: Option<String> = contact.try_get("phone_e164")?;
        let voip_target: Option<String> = contact.try_get("voip_target")?;
        let request = RingRequest {
            incident_id: item.incident_id,
            tenant_id: item.tenant_id,
            severity: &severity,
            description: &description,
            contact_id,
            contact_name: &name,
            contact_role: &role,
            phone_e164: phone.as_deref(),
            voip_target: voip_target.as_deref(),
            timeout_seconds: settings.timeout_seconds,
        };

        let mut call = client.post(url).json(&request);
        if let Some(token) = webhook_token {
            call = call.bearer_auth(token);
        }
        let response = call
            .timeout(Duration::from_secs(
                (settings.timeout_seconds.max(5) + 10) as u64,
            ))
            .send()
            .await;

        let (attempt_status, provider_reference, response_payload, call_error) = match response {
            Ok(response) if response.status().is_success() => {
                match response.json::<ProviderResponse>().await {
                    Ok(body) => {
                        let status = if body.answered {
                            "answered"
                        } else {
                            "unanswered"
                        };
                        (
                            status,
                            body.provider_reference,
                            json!({"answered": body.answered}),
                            None,
                        )
                    }
                    Err(error) => ("failed", None, json!({}), Some(error.to_string())),
                }
            }
            Ok(response) => {
                let status = response.status();
                (
                    "failed",
                    None,
                    json!({"http_status": status.as_u16()}),
                    Some(format!("voice webhook returned HTTP {status}")),
                )
            }
            Err(error) => ("failed", None, json!({}), Some(error.to_string())),
        };

        sqlx::query(
            "INSERT INTO public.escalation_attempts(tenant_id, incident_id, contact_id, channel, attempt_number, status, provider_reference, completed_at, response_payload) \
             VALUES ($1, $2, $3, 'web_rtc', $4, $5, $6, now(), $7)"
        )
        .bind(item.tenant_id)
        .bind(item.incident_id)
        .bind(contact_id)
        .bind((index + 1) as i16)
        .bind(attempt_status)
        .bind(&provider_reference)
        .bind(&response_payload)
        .execute(pool)
        .await?;

        if attempt_status == "answered" {
            sqlx::query(
                "UPDATE public.incidents SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = $3 \
                 WHERE tenant_id = $1 AND id = $2 AND status = 'open'"
            )
            .bind(item.tenant_id)
            .bind(item.incident_id)
            .bind(format!("voice-contact:{contact_id}"))
            .execute(pool)
            .await?;
            finish_item(pool, item, "completed", None).await?;
            info!(incident_id = %item.incident_id, contact_id = %contact_id, "incident acknowledged by voice contact");
            return Ok(());
        }
        if let Some(error) = call_error {
            last_error = Some(error);
            warn!(incident_id = %item.incident_id, contact_id = %contact_id, "voice escalation attempt failed; trying next contact");
        }
    }

    let reason = last_error
        .as_deref()
        .unwrap_or("all enabled contacts were unanswered");
    finish_item(pool, item, "completed", Some(reason)).await?;
    Ok(())
}

pub async fn process_batch(
    pool: &PgPool,
    client: &Client,
    webhook_url: Option<&str>,
    webhook_token: Option<&str>,
) -> anyhow::Result<usize> {
    process_batch_with_push(pool, client, webhook_url, webhook_token, None).await
}

pub async fn process_batch_with_push(
    pool: &PgPool,
    client: &Client,
    webhook_url: Option<&str>,
    webhook_token: Option<&str>,
    push_sender: Option<&PushSender>,
) -> anyhow::Result<usize> {
    process_batch_with_push_and_fcm(pool, client, webhook_url, webhook_token, push_sender, None)
        .await
}

pub async fn process_batch_with_push_and_fcm(
    pool: &PgPool,
    client: &Client,
    webhook_url: Option<&str>,
    webhook_token: Option<&str>,
    push_sender: Option<&PushSender>,
    fcm_sender: Option<&FcmSender>,
) -> anyhow::Result<usize> {
    let items = claim_batch(pool, 10).await?;
    let count = items.len();
    for item in items {
        if let Err(error) = process_item(
            pool,
            client,
            webhook_url,
            webhook_token,
            push_sender,
            fcm_sender,
            &item,
        )
        .await
        {
            let reason = error.to_string();
            let _ = finish_item(pool, &item, "failed", Some(&reason)).await;
            warn!(outbox_id = item.id, %error, "could not process escalation event");
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(value: &str) -> NaiveTime {
        NaiveTime::parse_from_str(value, "%H:%M").unwrap()
    }

    #[test]
    fn mobile_app_is_the_default_delivery_when_no_voice_webhook_is_configured() {
        assert!(!voice_webhook_enabled(None));
        assert!(!voice_webhook_enabled(Some("  ")));
        assert!(voice_webhook_enabled(Some(
            "https://alerts.example.test/ring"
        )));
    }

    #[test]
    fn camera_cooldown_cutoff_respects_the_policy_window_and_database_limits() {
        let now = DateTime::<Utc>::from_timestamp(1_800_000_000, 0).unwrap();
        assert_eq!(
            cooldown_cutoff(now, 300),
            now - ChronoDuration::seconds(300)
        );
        assert_eq!(cooldown_cutoff(now, 10), now - ChronoDuration::seconds(30));
        assert_eq!(
            cooldown_cutoff(now, 90_000),
            now - ChronoDuration::seconds(86_400)
        );
    }

    #[test]
    fn quiet_window_supports_midnight_crossing() {
        assert!(is_quiet_hours(time("22:00"), time("21:00"), time("06:00")));
        assert!(is_quiet_hours(time("05:59"), time("21:00"), time("06:00")));
        assert!(!is_quiet_hours(time("06:00"), time("21:00"), time("06:00")));
        assert!(!is_quiet_hours(time("14:00"), time("21:00"), time("06:00")));
    }

    #[test]
    fn equal_quiet_start_and_end_means_no_quiet_window() {
        assert!(!is_quiet_hours(time("22:00"), time("08:00"), time("08:00")));
    }

    #[test]
    fn web_push_payload_is_encrypted_and_decryptable_by_the_registered_browser() {
        let server_key = VapidKey::generate();
        let client = WebPushClient::new(server_key, "mailto:security@melyqratech.site").unwrap();
        let browser = webpush::UserAgent::generate();
        let subscription =
            browser.subscription("https://updates.push.services.mozilla.com/wpush/v2/test");
        let payload =
            br#"{"title":"HIGH security incident","body":"restricted zone at Main site"}"#;
        let request = client.request(&subscription, payload).unwrap();
        assert_eq!(request.method(), "POST");
        assert_eq!(
            request.headers().get("content-encoding").unwrap(),
            "aes128gcm"
        );
        assert_eq!(browser.decrypt(request.body()).unwrap(), payload);
    }

    #[test]
    fn push_subscription_secret_decryption_uses_the_shared_field_key() {
        let cipher = Aes256Gcm::new_from_slice(&[9_u8; 32]).unwrap();
        let nonce = [4_u8; 12];
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                b"https://updates.push.services.mozilla.com/secret".as_slice(),
            )
            .unwrap();
        let mut stored = nonce.to_vec();
        stored.extend(ciphertext);
        assert_eq!(
            decrypt_push_field(&cipher, &stored).unwrap(),
            "https://updates.push.services.mozilla.com/secret"
        );
        assert!(
            decrypt_push_field(&Aes256Gcm::new_from_slice(&[8_u8; 32]).unwrap(), &stored).is_err()
        );
    }

    #[test]
    fn whatsapp_provider_configuration_requires_numeric_phone_id_and_version() {
        assert_eq!(whatsapp_config_error("123456789", "v27.0"), None);
        assert!(whatsapp_config_error("phone-id", "v27.0").is_some());
        assert!(whatsapp_config_error("123456789", "v27").is_some());
        assert!(whatsapp_config_error("123456789", "v27.0/attacker").is_some());
    }

    #[test]
    fn critical_incidents_bypass_quiet_hours_but_low_severity_does_not_escalate() {
        let policy = VoiceWindow {
            minimum_severity: Severity::High,
            quiet_start: time("21:00"),
            quiet_end: time("06:00"),
        };
        assert!(voice_is_allowed(Severity::Critical, time("23:00"), policy));
        assert!(!voice_is_allowed(Severity::High, time("23:00"), policy));
        assert!(!voice_is_allowed(Severity::Medium, time("12:00"), policy));
        assert!(voice_is_allowed(Severity::High, time("12:00"), policy));
    }
}
