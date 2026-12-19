package com.melyqra.smartpremises.data
import android.content.Context
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject
data class StoredAuthSession(val baseUrl: String, val accessToken: String, val refreshToken: String, val expiresAt: Long)

class SecureTokenStore(context: Context) {
 private val preferences = context.getSharedPreferences("secure_session", Context.MODE_PRIVATE)
 private val alias = "smartpremises_session_key"
 fun save(baseUrl: String, token: String) {
  val cipher = Cipher.getInstance("AES/GCM/NoPadding")
  cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
  val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
  preferences.edit().putString("base_url", baseUrl).putString("token_iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
   .putString("token_data", Base64.encodeToString(encrypted, Base64.NO_WRAP)).apply()
 }
 fun read(): Pair<String, String>? {
  val baseUrl = preferences.getString("base_url", null) ?: return null
  val ivText = preferences.getString("token_iv", null) ?: return null
  val dataText = preferences.getString("token_data", null) ?: return null
  return runCatching {
   val cipher = Cipher.getInstance("AES/GCM/NoPadding")
   cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, Base64.decode(ivText, Base64.NO_WRAP)))
   baseUrl to String(cipher.doFinal(Base64.decode(dataText, Base64.NO_WRAP)), Charsets.UTF_8)
  }.getOrNull()
 }

 fun saveAuthSession(baseUrl: String, accessToken: String, refreshToken: String, expiresAt: Long) {
  val payload = JSONObject().put("access_token", accessToken).put("refresh_token", refreshToken).put("expires_at", expiresAt).toString()
  save(baseUrl, payload)
 }
 fun readAuthSession(): StoredAuthSession? {
  val (baseUrl, payload) = read() ?: return null
  return runCatching {
   val json = JSONObject(payload)
   StoredAuthSession(baseUrl, json.getString("access_token"), json.getString("refresh_token"), json.getLong("expires_at"))
  }.getOrNull()
 }
 fun savePendingVerifier(verifier: String) {
  val cipher = Cipher.getInstance("AES/GCM/NoPadding")
  cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
  val encrypted = cipher.doFinal(verifier.toByteArray(Charsets.UTF_8))
  preferences.edit().putString("pkce_iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
   .putString("pkce_data", Base64.encodeToString(encrypted, Base64.NO_WRAP)).apply()
 }
 fun readPendingVerifier(): String? {
  val iv = preferences.getString("pkce_iv", null) ?: return null
  val data = preferences.getString("pkce_data", null) ?: return null
  return runCatching {
   val cipher = Cipher.getInstance("AES/GCM/NoPadding")
   cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
   String(cipher.doFinal(Base64.decode(data, Base64.NO_WRAP)), Charsets.UTF_8)
  }.getOrNull()
 }
 fun clearPendingVerifier() { preferences.edit().remove("pkce_iv").remove("pkce_data").apply() }
 fun clear() { preferences.edit().clear().apply() }
 private fun getOrCreateKey(): SecretKey {
  val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
  val generator = KeyGenerator.getInstance("AES", "AndroidKeyStore")
  generator.init(android.security.keystore.KeyGenParameterSpec.Builder(alias,
   android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
   .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
   .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
   .setRandomizedEncryptionRequired(true).build())
  return generator.generateKey()
 }
}
