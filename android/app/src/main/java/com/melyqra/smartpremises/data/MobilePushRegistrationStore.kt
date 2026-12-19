package com.melyqra.smartpremises.data

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MobilePushRegistrationStore(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("mobile_push_target", Context.MODE_PRIVATE)

    fun target(): Pair<String, String>? {
        val site = prefs.getString("site_id", null)?.takeIf { it.isNotBlank() } ?: return null
        val contact = prefs.getString("contact_id", null)?.takeIf { it.isNotBlank() } ?: return null
        return site to contact
    }

    fun isRegistered(): Boolean = prefs.getBoolean("registered", false)

    fun saveTarget(siteId: String, contactId: String) {
        prefs.edit()
            .putString("site_id", siteId.trim())
            .putString("contact_id", contactId.trim())
            .putBoolean("registered", false)
            .apply()
    }

    suspend fun registerCurrentToken(): String = withContext(Dispatchers.IO) {
        check(FirebaseApp.getApps(appContext).isNotEmpty()) {
            "Add Firebase configuration at android/app/google-services.json to enable native push."
        }
        val (siteId, contactId) = target()
            ?: throw IllegalStateException("Enter the site ID and escalation contact ID for this device.")
        val (baseUrl, apiKey) = credentials()
            ?: throw IllegalStateException("Sign in with Google and connect the Guard API first.")
        val token = Tasks.await(FirebaseMessaging.getInstance().token)
        registerTokenWithApi(baseUrl, apiKey, siteId, contactId, token)
        "Android push notifications are registered for this device."
    }

    suspend fun registerToken(token: String) = withContext(Dispatchers.IO) {
        val target = target() ?: return@withContext
        val (baseUrl, apiKey) = credentials() ?: return@withContext
        registerTokenWithApi(baseUrl, apiKey, target.first, target.second, token)
    }

    suspend fun unregister() = withContext(Dispatchers.IO) {
        val session = credentials()
        val tokenId = prefs.getString("token_id", null)
        if (session != null && tokenId != null) {
            runCatching {
                ApiFactory.create(session.first).deleteMobilePushToken("Bearer ${session.second}", tokenId)
            }
        }
        runCatching { Tasks.await(FirebaseMessaging.getInstance().deleteToken()) }
        prefs.edit().clear().apply()
    }

    private suspend fun credentials(): Pair<String, String>? {
        val authSession = SupabaseAuthManager(appContext).validSession()
        if (authSession != null) return authSession.baseUrl to authSession.accessToken
        return SecureTokenStore(appContext).read()?.takeIf { !it.second.trimStart().startsWith("{") }
    }

    private suspend fun registerTokenWithApi(
        baseUrl: String, apiKey: String, siteId: String, contactId: String, token: String
    ) {
        val api = ApiFactory.create(baseUrl)
        try {
            val authorization = "Bearer $apiKey"
            val previousId = prefs.getString("token_id", null)
            val response = api.registerMobilePushToken(
                authorization = authorization,
                request = MobilePushTokenRequest(siteId, contactId, token)
            )
            if (!response.isSuccessful) {
                throw IllegalStateException("FCM registration failed (${response.code()}). Verify the API credentials and opted-in contact.")
            }
            val registration = response.body()
                ?: throw IllegalStateException("FCM registration response was empty.")
            prefs.edit().putString("token_id", registration.id).putBoolean("registered", true).apply()
            if (MobilePushRegistrationPolicy.shouldDeletePrevious(previousId, registration.id)) {
                runCatching { api.deleteMobilePushToken(authorization, previousId!!) }
            }
        } catch (error: Exception) {
            prefs.edit().putBoolean("registered", false).apply()
            throw error
        }
    }
}
