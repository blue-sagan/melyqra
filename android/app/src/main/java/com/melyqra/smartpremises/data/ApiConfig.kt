package com.melyqra.smartpremises.data
object ApiConfig {
 fun normalizeBaseUrl(raw: String): String {
  val value = raw.trim().let { if ("://" in it) it else "https://$it" }.trimEnd('/')
  val uri = runCatching { java.net.URI(value) }.getOrElse { throw IllegalArgumentException("Enter a valid API address") }
  require(uri.scheme == "http" || uri.scheme == "https") { "API address must use HTTP or HTTPS" }
  require(!uri.host.isNullOrBlank()) { "API address must include a host" }
  require(uri.rawQuery == null && uri.rawFragment == null) { "API address cannot include a query or fragment" }
  return "$value/"
 }
}
