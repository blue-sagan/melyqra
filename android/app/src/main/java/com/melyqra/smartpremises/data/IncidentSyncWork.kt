package com.melyqra.smartpremises.data

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.melyqra.smartpremises.ui.IncidentNotifier
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.util.concurrent.TimeUnit

class IncidentSyncWorker(
    context: Context,
    parameters: WorkerParameters
) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val (baseUrl, apiKey) = SecureTokenStore(applicationContext).read() ?: return@withContext Result.success()
        try {
            val incidents = ApiFactory.create(baseUrl).incidents(
                authorization = "Bearer $apiKey",
                status = "open",
                limit = 100
            )
            val newIds = IncidentSyncStore(applicationContext)
                .claimNewIncidentIds(incidents.map { it.id })
            if (IncidentSyncPolicy.shouldShowLocalNotification(MobilePushRegistrationStore(applicationContext).isRegistered())) {
                incidents.filter { it.id in newIds }.forEach {
                    IncidentNotifier.show(applicationContext, it)
                }
            }
            Result.success()
        } catch (error: HttpException) {
            if (error.code() == 401 || error.code() == 403) Result.failure() else Result.retry()
        } catch (_: Exception) {
            Result.retry()
        }
    }
}

object IncidentSyncWork {
    private const val UNIQUE_NAME = "smartpremises-background-incident-sync"

    fun enqueue(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<IncidentSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            UNIQUE_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_NAME)
    }
}
