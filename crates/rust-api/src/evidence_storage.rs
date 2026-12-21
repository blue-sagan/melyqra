use anyhow::{Context, Result, bail};
use chrono::Utc;
use reqwest::{Client, Method, Response};
use sha2::{Digest, Sha256};
use std::{env, sync::Arc, time::Duration};

#[derive(Clone)]
pub struct R2ObjectStore {
    endpoint: String,
    bucket: String,
    access_key_id: String,
    secret_access_key: Arc<String>,
    region: String,
    client: Client,
}

impl R2ObjectStore {
    /// Returns None when R2 is not configured. Partial configuration is an error,
    /// so production cannot silently fall back to database-only evidence storage.
    pub fn from_env() -> Result<Option<Self>> {
        let names = [
            "R2_ACCOUNT_ID",
            "R2_BUCKET",
            "R2_ACCESS_KEY_ID",
            "R2_SECRET_ACCESS_KEY",
        ];
        let values = names
            .iter()
            .map(|name| env::var(name).ok().filter(|value| !value.trim().is_empty()))
            .collect::<Vec<_>>();
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        if values.iter().any(Option::is_none) {
            bail!("R2 configuration is incomplete; set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY");
        }
        let account_id = values[0].as_deref().unwrap();
        if !account_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            bail!("R2_ACCOUNT_ID contains invalid characters");
        }
        let bucket = values[1].as_deref().unwrap();
        if !bucket.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            bail!("R2_BUCKET contains invalid characters");
        }
        let endpoint = format!("https://{account_id}.r2.cloudflarestorage.com");
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .build()
            .context("could not build R2 HTTP client")?;
        Ok(Some(Self {
            endpoint,
            bucket: bucket.to_owned(),
            access_key_id: values[2].as_deref().unwrap().to_owned(),
            secret_access_key: Arc::new(values[3].as_deref().unwrap().to_owned()),
            region: env::var("R2_REGION").unwrap_or_else(|_| "auto".to_owned()),
            client,
        }))
    }

    pub async fn put(&self, key: &str, content_type: &str, bytes: &[u8]) -> Result<()> {
        validate_object_key(key)?;
        let url = format!("{}/{}/{}", self.endpoint, self.bucket, key);
        let response = self.signed_request(Method::PUT, &url, bytes, content_type).await?;
        ensure_success(response, "R2 object upload")
    }

    /// Uploads an object and verifies it with an authenticated read-back before
    /// the database is allowed to reference it.
    pub async fn put_verified(&self, key: &str, content_type: &str, bytes: &[u8]) -> Result<()> {
        self.put(key, content_type, bytes).await?;
        let stored = self.get(key).await?;
        if stored.as_slice() != bytes {
            bail!("R2 read-after-write verification failed");
        }
        Ok(())
    }

    /// Copies an object to a new key and verifies the destination by reading it back.
    pub async fn copy_verified(&self, source_key: &str, destination_key: &str) -> Result<Vec<u8>> {
        validate_object_key(source_key)?;
        validate_object_key(destination_key)?;
        let bytes = self.get(source_key).await?;
        self.put_verified(destination_key, "image/jpeg", &bytes).await?;
        Ok(bytes)
    }

    /// Deletes an object after its replacement has been durably verified.
    pub async fn delete(&self, key: &str) -> Result<()> {
        validate_object_key(key)?;
        let url = format!("{}/{}/{}", self.endpoint, self.bucket, key);
        let response = self.signed_request(Method::DELETE, &url, &[], "application/octet-stream").await?;
        ensure_success(response, "R2 object deletion")
    }

    pub async fn get(&self, key: &str) -> Result<Vec<u8>> {
        validate_object_key(key)?;
        let url = format!("{}/{}/{}", self.endpoint, self.bucket, key);
        let response = self.signed_request(Method::GET, &url, &[], "application/octet-stream").await?;
        let response = response.error_for_status().context("R2 object download failed")?;
        Ok(response.bytes().await.context("could not read R2 object body")?.to_vec())
    }

    async fn signed_request(
        &self,
        method: Method,
        url: &str,
        body: &[u8],
        content_type: &str,
    ) -> Result<Response> {
        let parsed = reqwest::Url::parse(url).context("invalid R2 endpoint URL")?;
        let host = parsed.host_str().context("R2 endpoint has no host")?;
        let canonical_uri = parsed.path();
        let payload_hash = hex::encode(Sha256::digest(body));
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();
        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";
        let canonical_request = format!(
            "{}\n{}\n\n{}\n{}\n{}",
            method.as_str(),
            canonical_uri,
            canonical_headers,
            signed_headers,
            payload_hash
        );
        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex::encode(Sha256::digest(canonical_request.as_bytes()))
        );
        let date_key = hmac_sha256(format!("AWS4{}", self.secret_access_key).as_bytes(), date_stamp.as_bytes())?;
        let region_key = hmac_sha256(&date_key, self.region.as_bytes())?;
        let service_key = hmac_sha256(&region_key, b"s3")?;
        let signing_key = hmac_sha256(&service_key, b"aws4_request")?;
        let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes())?);
        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key_id
        );
        let mut request = self.client.request(method, parsed)
            .header("x-amz-date", amz_date)
            .header("x-amz-content-sha256", payload_hash)
            .header("Authorization", authorization)
            .header(reqwest::header::CONTENT_TYPE, content_type);
        if !body.is_empty() {
            request = request.body(body.to_vec());
        }
        request.send().await.context("R2 request failed")
    }
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> Result<Vec<u8>> {
    const BLOCK_SIZE: usize = 64;
    let normalized_key = if key.len() > BLOCK_SIZE {
        Sha256::digest(key).to_vec()
    } else {
        key.to_vec()
    };
    let mut key_block = [0_u8; BLOCK_SIZE];
    key_block[..normalized_key.len()].copy_from_slice(&normalized_key);
    let mut inner_pad = [0x36_u8; BLOCK_SIZE];
    let mut outer_pad = [0x5c_u8; BLOCK_SIZE];
    for (index, key_byte) in key_block.iter().enumerate() {
        inner_pad[index] ^= *key_byte;
        outer_pad[index] ^= *key_byte;
    }
    let mut inner = Sha256::new();
    inner.update(inner_pad);
    inner.update(message);
    let inner_hash = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(outer_pad);
    outer.update(inner_hash);
    Ok(outer.finalize().to_vec())
}

fn ensure_success(response: Response, operation: &str) -> Result<()> {
    if response.status().is_success() {
        Ok(())
    } else {
        bail!("{operation} returned HTTP {}", response.status())
    }
}

/// Object keys are deliberately restricted to stable ASCII path segments. This
/// prevents traversal and avoids ambiguity in SigV4 canonical URI encoding.
pub fn validate_object_key(key: &str) -> Result<()> {
    if key.is_empty()
        || key.starts_with('/')
        || key.len() > 1024
        || key.split('/').any(|segment| {
            segment.is_empty()
                || segment == "."
                || segment == ".."
                || !segment.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        })
    {
        bail!("R2 object key is invalid");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_tenant_scoped_pending_archive_keys() {
        assert!(validate_object_key("pending-archive/tenant-123/incident-456/snapshot.jpg").is_ok());
    }

    #[test]
    fn rejects_path_traversal_and_ambiguous_keys() {
        for key in ["../secret", "incidents/../secret", "/leading", "a//b", "a/./b", "a?x=1"] {
            assert!(validate_object_key(key).is_err(), "accepted unsafe key: {key}");
        }
    }

    #[test]
    fn hmac_sha256_matches_known_aws_sigv4_primitive() {
        let result = hex::encode(hmac_sha256(b"key", b"The quick brown fox jumps over the lazy dog").unwrap());
        assert_eq!(result, "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
    }
}
