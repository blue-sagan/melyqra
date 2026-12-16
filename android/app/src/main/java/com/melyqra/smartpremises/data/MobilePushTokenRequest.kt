package com.melyqra.smartpremises.data

import com.google.gson.annotations.SerializedName

data class MobilePushTokenRequest(
    @SerializedName("site_id") val siteId: String,
    @SerializedName("contact_id") val contactId: String,
    val token: String
)

data class MobilePushTokenRegistrationResponse(val id: String, val registered: Boolean)
