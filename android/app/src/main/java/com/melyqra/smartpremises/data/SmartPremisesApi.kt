package com.melyqra.smartpremises.data
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.*
interface SmartPremisesApi {
 @GET("api/v1/sites") suspend fun sites(@Header("Authorization") authorization: String): Response<List<SiteOption>>
 @GET("api/v1/escalation/contacts") suspend fun escalationContacts(@Header("Authorization") authorization: String, @Query("site_id") siteId: String): List<EscalationContactOption>
 @GET("api/v1/incidents") suspend fun incidents(@Header("Authorization") authorization: String, @Query("status") status: String = "open", @Query("limit") limit: Int = 100): List<Incident>
 @POST("api/v1/mobile-push-tokens") suspend fun registerMobilePushToken(@Header("Authorization") authorization: String, @Body request: MobilePushTokenRequest): Response<MobilePushTokenRegistrationResponse>
 @DELETE("api/v1/mobile-push-tokens/{id}") suspend fun deleteMobilePushToken(@Header("Authorization") authorization: String, @Path("id") id: String): Response<Unit>
 @PATCH("api/v1/incidents/{id}") suspend fun updateIncident(@Header("Authorization") authorization: String, @Path("id") id: String, @Body update: IncidentUpdate): Response<Unit>
}
