package com.melyqra.smartpremises.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import com.melyqra.smartpremises.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom

class SupabaseAuthManager(context: Context) {
    private val store = SecureTokenStore(context)
    private val client = OkHttpClient()
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val redirectUri = "melyqra.guard://auth-callback"

    fun googleSignInIntent(): Intent {
        val verifierBytes = ByteArray(48).also { SecureRandom().nextBytes(it) }
        val verifier = Base64.encodeToString(verifierBytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        store.savePendingVerifier(verifier)
        val challengeBytes = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8))
        val challenge = Base64.encodeToString(challengeBytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        val uri = Uri.parse(BuildConfig.SUPABASE_URL.trimEnd('/') + "/auth/v1/authorize").buildUpon()
            .appendQueryParameter("provider", "google")
            .appendQueryParameter("redirect_to", redirectUri)
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("code_challenge_method", "s256")
            .build()
        return Intent(Intent.ACTION_VIEW, uri)
    }

    suspend fun exchangeRedirect(uri: Uri, apiBaseUrl: String): StoredAuthSession = withContext(Dispatchers.IO) {
        require(uri.scheme == "melyqra.guard" && uri.host == "auth-callback") { "Invalid sign-in callback." }
        val code = uri.getQueryParameter("code") ?: throw IllegalStateException(
            uri.getQueryParameter("error_description") ?: "Google sign-in was cancelled or failed."
        )
        val verifier = store.readPendingVerifier() ?: throw IllegalStateException("Sign-in expired. Please try again.")
        val body = JSONObject().put("auth_code", code).put("code_verifier", verifier)
        val request = Request.Builder()
            .url(BuildConfig.SUPABASE_URL.trimEnd('/') + "/auth/v1/token?grant_type=pkce")
            .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
            .post(body.toString().toRequestBody(jsonType))
            .build()
        val payload = executeJson(request)
        val session = StoredAuthSession(
            apiBaseUrl,
            payload.getString("access_token"),
            payload.getString("refresh_token"),
            System.currentTimeMillis() / 1000 + payload.optLong("expires_in", 3600)
        )
        store.saveAuthSession(session.baseUrl, session.accessToken, session.refreshToken, session.expiresAt)
        store.clearPendingVerifier()
        session
    }

    suspend fun validSession(): StoredAuthSession? = withContext(Dispatchers.IO) {
        val current = store.readAuthSession() ?: return@withContext null
        if (current.expiresAt > System.currentTimeMillis() / 1000 + 60) return@withContext current
        val body = JSONObject().put("refresh_token", current.refreshToken)
        val request = Request.Builder()
            .url(BuildConfig.SUPABASE_URL.trimEnd('/') + "/auth/v1/token?grant_type=refresh_token")
            .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
            .post(body.toString().toRequestBody(jsonType))
            .build()
        runCatching {
            val payload = executeJson(request)
            StoredAuthSession(
                current.baseUrl,
                payload.getString("access_token"),
                payload.getString("refresh_token"),
                System.currentTimeMillis() / 1000 + payload.optLong("expires_in", 3600)
            ).also { store.saveAuthSession(it.baseUrl, it.accessToken, it.refreshToken, it.expiresAt) }
        }.getOrElse { error ->
            if (error.message?.contains("(400)") == true || error.message?.contains("(401)") == true) {
                store.clear()
            }
            null
        }
    }

    suspend fun hasActiveMembership(session: StoredAuthSession): Boolean = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/tenant_members?select=tenant_id&status=eq.active&limit=1")
            .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
            .header("Authorization", "Bearer " + session.accessToken)
            .get()
            .build()
        runCatching { executeJsonArray(request).length() > 0 }.getOrDefault(false)
    }

    suspend fun createInitialAccount(session: StoredAuthSession, details: JSONObject) = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("p_business_name", details.getString("business_name"))
            .put("p_business_type", details.getString("business_type"))
            .put("p_country", details.getString("country"))
            .put("p_contact_name", details.optString("contact_name"))
            .put("p_contact_email", details.optString("contact_email"))
            .put("p_contact_phone", details.optString("contact_phone"))
            .put("p_site_name", details.getString("site_name"))
            .put("p_site_address", details.getString("site_address"))
            .put("p_operational_details", details.optString("operational_details"))
            .put("p_timezone", details.optString("timezone", "Africa/Nairobi"))
        val request = Request.Builder()
            .url(BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/rpc/setup_initial_account")
            .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
            .header("Authorization", "Bearer " + session.accessToken)
            .post(body.toString().toRequestBody(jsonType))
            .build()
        executeJson(request)
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        store.readAuthSession()?.let { session ->
            val request = Request.Builder()
                .url(BuildConfig.SUPABASE_URL.trimEnd('/') + "/auth/v1/logout")
                .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
                .header("Authorization", "Bearer " + session.accessToken)
                .post("{}".toRequestBody(jsonType))
                .build()
            runCatching { executeJson(request) }
        }
        store.clear()
    }

    private fun executeJsonArray(request: Request): JSONArray {
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw IllegalStateException("Could not verify organisation membership (" + response.code + ").")
            return JSONArray(text)
        }
    }

    private fun executeJson(request: Request): JSONObject {
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching { JSONObject(text).optString("message").ifBlank { JSONObject(text).optString("msg") } }.getOrNull()
                throw IllegalStateException(message?.takeIf { it.isNotBlank() } ?: "Authentication request failed (${response.code}).")
            }
            return if (text.trimStart().startsWith("[")) {
                JSONArray(text).optJSONObject(0) ?: JSONObject()
            } else JSONObject(text)
        }
    }
}
