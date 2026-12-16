package com.melyqra.smartpremises.data
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
class ApiConfigTest {
 @Test fun normalizesHostAndSlash() { assertEquals("https://security.example.com/", ApiConfig.normalizeBaseUrl("security.example.com/")) }
 @Test fun preservesLocalHttp() { assertEquals("http://10.0.2.2:8080/", ApiConfig.normalizeBaseUrl("http://10.0.2.2:8080")) }
 @Test fun rejectsRemoteHttpHosts() { assertThrows(IllegalArgumentException::class.java) { ApiConfig.normalizeBaseUrl("http://security.example.com") } }
 @Test fun rejectsNonHttpSchemes() { assertThrows(IllegalArgumentException::class.java) { ApiConfig.normalizeBaseUrl("file:///tmp/api") } }
 @Test fun rejectsMissingHost() { assertThrows(IllegalArgumentException::class.java) { ApiConfig.normalizeBaseUrl("https:///api") } }
}
