package com.melyqra.smartpremises.data
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
object ApiFactory {
 fun create(baseUrl: String): SmartPremisesApi = Retrofit.Builder().baseUrl(ApiConfig.normalizeBaseUrl(baseUrl))
  .addConverterFactory(GsonConverterFactory.create()).build().create(SmartPremisesApi::class.java)
}
