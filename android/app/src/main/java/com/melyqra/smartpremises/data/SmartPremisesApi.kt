package com.melyqra.smartpremises.data
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.*
interface SmartPremisesApi {
 @GET("api/v1/sites") suspend fun verifyKey(@Header("Authorization") authorization: String): Response<ResponseBody>
 @GET("api/v1/incidents") suspend fun incidents(@Header("Authorization") authorization: String, @Query("status") status: String = "open", @Query("limit") limit: Int = 100): List<Incident>
 @PATCH("api/v1/incidents/{id}") suspend fun updateIncident(@Header("Authorization") authorization: String, @Path("id") id: String, @Body update: IncidentUpdate): Response<Unit>
}
