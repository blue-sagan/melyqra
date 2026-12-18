pub mod geometry;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub const EMBEDDING_DIMENSIONS: usize = 512;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Low,
    Medium,
    High,
    Critical,
}

impl Severity {
    pub fn as_db_value(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Critical => "critical",
        }
    }

    pub fn requires_voice(self) -> bool {
        matches!(self, Self::High | Self::Critical)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ZoneKind {
    Restricted,
    Tripwire,
    AttendanceEntry,
    AttendanceExit,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoundingBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl BoundingBox {
    pub fn center(&self) -> Point {
        Point {
            x: (self.left + self.right) / 2.0,
            y: (self.top + self.bottom) / 2.0,
        }
    }

    pub fn is_valid(&self) -> bool {
        self.left.is_finite()
            && self.top.is_finite()
            && self.right.is_finite()
            && self.bottom.is_finite()
            && self.left < self.right
            && self.top < self.bottom
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Zone {
    pub id: Uuid,
    pub camera_id: Uuid,
    pub name: String,
    pub kind: ZoneKind,
    pub polygon: Vec<Point>,
    #[serde(default)]
    pub tripwire: Option<[Point; 2]>,
    pub severity: Severity,
    #[serde(default = "default_cooldown")]
    pub cooldown_seconds: u64,
    #[serde(default)]
    pub armed_only: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_cooldown() -> u64 {
    300
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Detection {
    pub class_name: String,
    pub confidence: f32,
    pub bbox: BoundingBox,
    #[serde(default)]
    pub track_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceObservation {
    pub bbox: BoundingBox,
    pub embedding: Vec<f32>,
    pub detection_confidence: f32,
    #[serde(default)]
    pub live_score: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InferenceResult {
    #[serde(default)]
    pub detections: Vec<Detection>,
    #[serde(default)]
    pub faces: Vec<FaceObservation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityEvent {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub site_id: Uuid,
    pub camera_id: Uuid,
    pub zone_id: Uuid,
    pub severity: Severity,
    pub event_type: String,
    pub description: String,
    pub confidence: f32,
    pub detected_at: DateTime<Utc>,
    #[serde(default)]
    pub snapshot_base64: Option<String>,
    #[serde(default)]
    pub clip_base64: Option<String>,
    #[serde(default)]
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttendanceMatchRequest {
    pub camera_id: Uuid,
    pub occurred_at: DateTime<Utc>,
    pub embedding: Vec<f32>,
    pub liveness_score: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttendanceMatchResponse {
    pub status: String,
    pub employee_id: Option<Uuid>,
    pub employee_name: Option<String>,
    pub similarity: Option<f32>,
    pub attendance_type: Option<String>,
    pub review_reason: Option<String>,
}
