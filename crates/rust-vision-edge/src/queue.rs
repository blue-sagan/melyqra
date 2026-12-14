use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::sync::Mutex;

#[derive(Debug, Clone)]
pub struct QueueRecord {
    pub id: i64,
    pub path: String,
    pub payload: Value,
    pub snapshot: Option<Vec<u8>>,
}

pub struct OfflineQueue {
    connection: Mutex<Connection>,
}

impl OfflineQueue {
    pub fn open(path: &str) -> Result<Self> {
        if let Some(parent) = std::path::Path::new(path)
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("cannot create queue directory {}", parent.display()))?;
        }
        let connection = Connection::open(path).context("cannot open SQLite offline queue")?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS pending_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                snapshot BLOB,
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             CREATE INDEX IF NOT EXISTS pending_events_due_idx
             ON pending_events(next_attempt_at, id);",
        )?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn enqueue(&self, path: &str, payload: &Value, snapshot: Option<&[u8]>) -> Result<()> {
        if !path.starts_with("/api/v1/") {
            anyhow::bail!("offline queue only accepts versioned API paths");
        }
        let json = serde_json::to_string(payload)?;
        self.connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?
            .execute(
                "INSERT INTO pending_events(path, payload_json, snapshot) VALUES (?1, ?2, ?3)",
                params![path, json, snapshot],
            )?;
        Ok(())
    }

    pub fn due_batch(&self, limit: usize) -> Result<Vec<QueueRecord>> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("offline queue mutex is poisoned"))?;
        let mut statement = connection.prepare(
            "SELECT id, path, payload_json, snapshot FROM pending_events
             WHERE next_attempt_at <= unixepoch() ORDER BY id LIMIT ?1",
        )?;
        let rows = statement.query_map([limit.min(100) as i64], |row| {
            let id: i64 = row.get(0)?;
            let path: String = row.get(1)?;
            let payload: String = row.get(2)?;
            let snapshot: Option<Vec<u8>> = row.get(3)?;
            Ok((id, path, payload, snapshot))
        })?;
        let mut result = Vec::new();
        for row in rows {
            let (id, path, payload, snapshot) = row?;
            result.push(QueueRecord {
                id,
                path,
                payload: serde_json::from_str(&payload)?,
                snapshot,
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

    #[test]
    fn durable_queue_retries_then_acknowledges_items() {
        let queue = OfflineQueue::open(":memory:").expect("queue should open");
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
    fn queue_rejects_unversioned_paths() {
        let queue = OfflineQueue::open(":memory:").unwrap();
        assert!(
            queue
                .enqueue("/admin/delete", &serde_json::json!({}), None)
                .is_err()
        );
    }
}
