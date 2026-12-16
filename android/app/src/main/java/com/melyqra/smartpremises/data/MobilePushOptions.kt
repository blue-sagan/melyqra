package com.melyqra.smartpremises.data

import com.google.gson.annotations.SerializedName

data class SiteOption(
    val id: String,
    val name: String
)

data class EscalationContactOption(
    val id: String,
    @SerializedName("display_name") val displayName: String,
    @SerializedName("role_name") val roleName: String,
    val enabled: Boolean,
    @SerializedName("notify_push") val notifyPush: Boolean
)
