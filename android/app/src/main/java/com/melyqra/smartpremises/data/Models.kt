package com.melyqra.smartpremises.data
import com.google.gson.annotations.SerializedName
data class Incident(
 val id: String, val severity: String, val status: String,
 @SerializedName("event_type") val eventType: String,
 val description: String, val confidence: Float,
 @SerializedName("detected_at") val detectedAt: String,
 @SerializedName("site_id") val siteId: String,
 @SerializedName("camera_id") val cameraId: String
)
data class IncidentUpdate(val status: String, @SerializedName("review_note") val reviewNote: String? = null)
