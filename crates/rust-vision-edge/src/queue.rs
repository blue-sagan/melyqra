use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::sync::Mutex;
use uuid::Uuid;

const ENCRYPTED_PREFIX: &str = "enc:v1:";
const NONCE_LEN: usize = 12;

#[derive(Debug, Clone)]
pub struct QueueRecord {
    pub id: i64,
    pub path: String,
    pub payload: Value,
    pub snapshot: Option<Vec<u8>>,
    pub clip: Option<Vec<u8>>,
}

pub struct OfflineQueue {
    connection: Mutex<Connection>,
    key: [u8; 32],
}

impl OfflineQueue {
    pub fn open(path: &str, key: &[u8; 32]) -> Result<Self> {
        if let Some(parent) = std::path::Path::new(path)
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("cannot create queue directory {}", parent.display()))?;
        }
        let connection = Connection::open(path).context("cannot open SQLite offline queue")?;
        #[cfg(unix)]
        if path != ":memory:" {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
                .context("cannot restrict offline queue file permissions")?;
        }
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "secure_delete", "ON")?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS pending_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                snapshot BLOB,
                clip BLOB,
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             CREATE INDEX IF NOT EXISTS pending_events_due_idx
             ON pending_events(next_attempt_at, id);",
        )?;
        let has_clip_column = {
            let mut statement = connection.prepare("PRAGMA table_info(pending_events)")?;
            let columns = statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            columns.iter().any(|column| column == "clip")
        };
        if !has_clip_column {
            connection.execute("ALTER TABLE pending_events ADD COLUMN clip BLOB", [])?;
        }
        let queue = Self {
            connection: Mutex::new(connection),
            key: *key,
        };
        queue.encrypt_legacy_rows()?;
        Ok(queue)
    }

    fn cipher(&self) -> Result<Aes256Gcm> {
        Aes256Gcm::new_from_slice(&self.key)
            .map_err(|_| anyhow::anyhow!("invalid offline queue encryption key"))
    }

    fn encrypt_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
        let cipher = self.cipher()?;
        let nonce = *Uuid::new_v4().as_bytes();
        let encrypted = cipher
            .encrypt(Nonce::from_slice(&nonce[..NONCE_LEN]), plaintext)
            .map_err(|_| anyhow::anyhow!("offline queue encryption failed"))?;
        let mut stored = Vec::with_capacity(NONCE_LEN + encrypted.len());
        stored.extend_from_slice(&nonce[..NONCE_LEN]);
        stored.extend_from_slice(&encrypted);
        Ok(stored)
    }

    fn decrypt_bytes(&self, stored: &[u8]) -> Result<Vec<u8>> {
        if stored.len() <= NONCE_LEN {
            anyhow::bail!("encrypted offline queue value is truncated");
        }
        self.cipher()?
            .decrypt(
                Nonce::from_slice(&stored[..NONCE_LEN]),
                &stored[NONCE_LEN..],
            )
            .map_err(|_| {
                anyhow::anyhow!("offline queue decryption failed; verify EDGE_QUEUE_ENCRYPTION_KEY")
            })
    }

    fn encrypt_payload(&self, plaintext: &str) -> Result<String> {
        if plaintext.starts_with(ENCRYPTED_PREFIX) {
            return Ok(plaintext.to_owned());
        }
        Ok(format!(
            "{ENCRYPTED_PREFIX}{}",
            STANDARD.encode(self.encrypt_bytes(plaintext.as_bytes())?)
        ))
    }

    fn decrypt_payload(&self, stored: &str) -> Result<String> {
        let encoded = stored
            .strip_prefix(ENCRYPTED_PREFIX)
            .context("offline queue payload is not encrypted")?;
        let bytes = STANDARD
            .decode(encoded)
            .context("offline queue payload encoding is invalid")?;
        String::from_utf8(self.decrypt_bytes(&bytes)?)
            .context("offline queue payload is not valid UTF-8")
    }

    fn encrypt_legacy_rows(&self) -> Result<()> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?;
        let transaction = connection.transaction()?;
        let rows = {
            let mut statement = transaction.prepare(
                "SELECT id, payload_json, snapshot, clip FROM pending_events ORDER BY id",
            )?;
            let mapped = statement.query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<Vec<u8>>>(2)?,
                    row.get::<_, Option<Vec<u8>>>(3)?,
                ))
            })?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut migrated_plaintext = false;
        for (id, payload, snapshot, clip) in rows {
            let needs_payload_migration = !payload.starts_with(ENCRYPTED_PREFIX);
            let needs_snapshot_migration = snapshot
                .as_ref()
                .is_some_and(|bytes| !bytes.starts_with(b"SPQ1"));

            // Validate every already-encrypted record before allowing the edge process
            // to append anything. A wrong/missing key must fail startup, not silently
            // strand old events while accepting new records under another key.
            if !needs_payload_migration {
                let plaintext = self.decrypt_payload(&payload)?;
                let _: Value = serde_json::from_str(&plaintext)
                    .context("encrypted offline queue payload is invalid JSON")?;
            }
            if let Some(bytes) = snapshot.as_ref().filter(|bytes| bytes.starts_with(b"SPQ1")) {
                self.decrypt_bytes(&bytes[4..])?;
            }

            let needs_clip_migration = clip
                .as_ref()
                .is_some_and(|bytes| !bytes.starts_with(b"SPQ1"));
            if let Some(bytes) = clip.as_ref().filter(|bytes| bytes.starts_with(b"SPQ1")) {
                self.decrypt_bytes(&bytes[4..])?;
            }
            if !needs_payload_migration && !needs_snapshot_migration && !needs_clip_migration {
                continue;
            }
            migrated_plaintext = true;
            let encrypted_payload = self.encrypt_payload(&payload)?;
            let encrypted_snapshot = match snapshot {
                Some(bytes) if !bytes.starts_with(b"SPQ1") => {
                    let encrypted = self.encrypt_bytes(&bytes)?;
                    let mut versioned = b"SPQ1".to_vec();
                    versioned.extend_from_slice(&encrypted);
                    Some(versioned)
                }
                other => other,
            };
            let encrypted_clip = match clip {
                Some(bytes) if !bytes.starts_with(b"SPQ1") => {
                    let mut value = b"SPQ1".to_vec();
                    value.extend_from_slice(&self.encrypt_bytes(&bytes)?);
                    Some(value)
                }
                other => other,
            };
            transaction.execute(
                "UPDATE pending_events SET payload_json = ?2, snapshot = ?3, clip = ?4 WHERE id = ?1",
                params![id, encrypted_payload, encrypted_snapshot, encrypted_clip],
            )?;
        }
        transaction.commit()?;
        if migrated_plaintext {
            // Rewrite old plaintext pages and truncate WAL frames so migration does not
            // leave the previous unencrypted values recoverable from the SQLite files.
            connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")?;
        }
        Ok(())
    }

    pub fn enqueue(&self, path: &str, payload: &Value, snapshot: Option<&[u8]>) -> Result<()> {
        self.enqueue_with_clip(path, payload, snapshot, None)
    }

    pub fn enqueue_with_clip(
        &self,
        path: &str,
        payload: &Value,
        snapshot: Option<&[u8]>,
        clip: Option<&[u8]>,
    ) -> Result<()> {
        if !path.starts_with("/api/v1/") {
            anyhow::bail!("offline queue only accepts versioned API paths");
        }
        if clip.is_some_and(|bytes| bytes.len() > 4 * 1024 * 1024) {
            anyhow::bail!("queued MP4 clip exceeds 4 MiB");
        }
        let json = serde_json::to_string(payload)?;
        let encrypted_payload = self.encrypt_payload(&json)?;
        let encrypt_evidence = |bytes: &[u8]| -> Result<Vec<u8>> {
            let mut versioned = b"SPQ1".to_vec();
            versioned.extend_from_slice(&self.encrypt_bytes(bytes)?);
            Ok(versioned)
        };
        let encrypted_snapshot = snapshot.map(encrypt_evidence).transpose()?;
        let encrypted_clip = clip.map(encrypt_evidence).transpose()?;
        self.connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?
            .execute(
                "INSERT INTO pending_events(path, payload_json, snapshot, clip) VALUES (?1, ?2, ?3, ?4)",
                params![path, encrypted_payload, encrypted_snapshot, encrypted_clip],
            )?;
        Ok(())
    }

    pub fn due_batch(&self, limit: usize) -> Result<Vec<QueueRecord>> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?;
        let mut statement = connection.prepare(
            "SELECT id, path, payload_json, snapshot, clip FROM pending_events
             WHERE next_attempt_at <= unixepoch() ORDER BY id LIMIT ?1",
        )?;
        let rows = statement.query_map([limit.min(100) as i64], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<Vec<u8>>>(3)?,
                row.get::<_, Option<Vec<u8>>>(4)?,
            ))
        })?;
        let mut result = Vec::new();
        for row in rows {
            let (id, path, payload, snapshot, clip) = row?;
            let payload: Value = serde_json::from_str(&self.decrypt_payload(&payload)?)?;
            let snapshot = snapshot
                .map(|bytes| {
                    if let Some(encrypted) = bytes.strip_prefix(b"SPQ1") {
                        self.decrypt_bytes(encrypted)
                    } else {
                        anyhow::bail!("offline queue snapshot is not encrypted")
                    }
                })
                .transpose()?;
            let clip = clip
                .map(|bytes| {
                    if let Some(encrypted) = bytes.strip_prefix(b"SPQ1") {
                        self.decrypt_bytes(encrypted)
                    } else {
                        anyhow::bail!("offline queue clip is not encrypted")
                    }
                })
                .transpose()?;
            result.push(QueueRecord {
                id,
                path,
                payload,
                snapshot,
                clip,
            });
        }
        Ok(result)
    }

    pub fn acknowledge(&self, id: i64) -> Result<()> {
        self.connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?
            .execute("DELETE FROM pending_events WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn retry_later(&self, id: i64) -> Result<()> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?;
        let attempts: Option<i64> = connection
            .query_row(
                "SELECT attempts FROM pending_events WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(attempts) = attempts {
            let delay = 2_i64.saturating_pow((attempts as u32).min(8)).min(300);
            connection.execute(
                "UPDATE pending_events SET attempts = attempts + 1, next_attempt_at = unixepoch() + ?2 WHERE id = ?1",
                params![id, delay],
            )?;
        }
        Ok(())
    }

    pub fn pending_count(&self) -> Result<i64> {
        Ok(self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?
            .query_row("SELECT COUNT(*) FROM pending_events", [], |row| row.get(0))?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_key() -> [u8; 32] {
        [7_u8; 32]
    }

    #[test]
    fn durable_queue_retries_then_acknowledges_items() {
        let queue = OfflineQueue::open(":memory:", &test_key()).expect("queue should open");
        queue
            .enqueue(
                "/api/v1/edge/events",
                &serde_json::json!({"id":"event-1"}),
                Some(&[1, 2, 3]),
            )
            .unwrap();
        assert_eq!(queue.pending_count().unwrap(), 1);
        let batch = queue.due_batch(5).unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].payload["id"], "event-1");
        assert_eq!(batch[0].snapshot.as_deref(), Some(&[1, 2, 3][..]));
        queue.acknowledge(batch[0].id).unwrap();
        assert_eq!(queue.pending_count().unwrap(), 0);
    }

    #[test]
    fn queued_mp4_clip_is_encrypted_and_survives_retry_batch_reads() {
        let queue = OfflineQueue::open(":memory:", &test_key()).unwrap();
        let clip = b"\x00\x00\x00\x18ftypisom";
        queue
            .enqueue_with_clip(
                "/api/v1/edge/events",
                &serde_json::json!({"id":"clip-event"}),
                Some(b"jpeg"),
                Some(clip),
            )
            .unwrap();
        let batch = queue.due_batch(1).unwrap();
        assert_eq!(batch[0].clip.as_deref(), Some(clip.as_slice()));
        assert_eq!(batch[0].snapshot.as_deref(), Some(b"jpeg".as_slice()));

        let encrypted_clip: Vec<u8> = queue
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT clip FROM pending_events WHERE id = ?1",
                [batch[0].id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(encrypted_clip.starts_with(b"SPQ1"));
        assert!(
            !encrypted_clip
                .windows(clip.len())
                .any(|window| window == clip.as_slice())
        );
    }

    #[test]
    fn queue_rejects_unversioned_paths() {
        let queue = OfflineQueue::open(":memory:", &test_key()).unwrap();
        assert!(
            queue
                .enqueue("/admin/delete", &serde_json::json!({}), None)
                .is_err()
        );
    }

    #[test]
    fn queued_payload_and_snapshot_are_encrypted_at_rest() {
        let path = std::env::temp_dir().join(format!("edge-queue-{}.sqlite3", Uuid::new_v4()));
        let queue = OfflineQueue::open(path.to_str().unwrap(), &test_key()).unwrap();
        let secret = "sensitive-face-vector-should-not-be-readable";
        queue
            .enqueue(
                "/api/v1/edge/events",
                &serde_json::json!({"secret": secret}),
                Some(b"private-jpeg-bytes"),
            )
            .unwrap();
        let raw = Connection::open(&path).unwrap();
        let (payload, snapshot): (String, Vec<u8>) = raw
            .query_row(
                "SELECT payload_json, snapshot FROM pending_events",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(!payload.contains(secret));
        assert!(
            !snapshot
                .windows(b"private-jpeg-bytes".len())
                .any(|w| w == b"private-jpeg-bytes")
        );
        let batch = queue.due_batch(1).unwrap();
        assert_eq!(batch[0].payload["secret"], secret);
        assert_eq!(
            batch[0].snapshot.as_deref(),
            Some(&b"private-jpeg-bytes"[..])
        );
        drop(raw);
        drop(queue);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn existing_plaintext_queue_rows_are_encrypted_without_data_loss() {
        let path =
            std::env::temp_dir().join(format!("edge-queue-legacy-{}.sqlite3", Uuid::new_v4()));
        let raw = Connection::open(&path).unwrap();
        raw.execute_batch("CREATE TABLE pending_events (id INTEGER PRIMARY KEY, path TEXT NOT NULL, payload_json TEXT NOT NULL, snapshot BLOB, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT (unixepoch()));").unwrap();
        raw.execute(
            "INSERT INTO pending_events(id,path,payload_json,snapshot) VALUES (1,?1,?2,?3)",
            params![
                "/api/v1/edge/events",
                r#"{"legacy":"keep-me"}"#,
                b"legacy-image".as_slice()
            ],
        )
        .unwrap();
        drop(raw);
        let queue = OfflineQueue::open(path.to_str().unwrap(), &test_key()).unwrap();
        let batch = queue.due_batch(1).unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].payload["legacy"], "keep-me");
        assert_eq!(batch[0].snapshot.as_deref(), Some(&b"legacy-image"[..]));
        drop(queue);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn wrong_key_fails_closed_without_deleting_queued_data() {
        let path = std::env::temp_dir().join(format!("edge-queue-key-{}.sqlite3", Uuid::new_v4()));
        let queue = OfflineQueue::open(path.to_str().unwrap(), &test_key()).unwrap();
        queue
            .enqueue(
                "/api/v1/edge/events",
                &serde_json::json!({"secret":"keep"}),
                None,
            )
            .unwrap();
        drop(queue);
        assert!(OfflineQueue::open(path.to_str().unwrap(), &[8_u8; 32]).is_err());
        let raw = Connection::open(&path).unwrap();
        let pending: i64 = raw
            .query_row("SELECT COUNT(*) FROM pending_events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(pending, 1);
        drop(raw);
        let _ = std::fs::remove_file(&path);
    }
}
