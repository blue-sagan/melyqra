package com.melyqra.smartpremises.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.melyqra.smartpremises.MainActivity
import com.melyqra.smartpremises.data.MobilePushRegistrationStore
import kotlinx.coroutines.runBlocking

class GuardFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        runCatching { runBlocking { MobilePushRegistrationStore(applicationContext).registerToken(token) } }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return

        val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Security incidents", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        val title = message.notification?.title ?: "New security incident"
        val body = message.notification?.body ?: "An incident needs operator review."
        val id = message.data["incident_id"]?.hashCode() ?: System.currentTimeMillis().toInt()
        val openIncident = Intent(this, MainActivity::class.java).apply {
            action = "OPEN_INCIDENT"
            message.data["incident_id"]?.let { putExtra("incident_id", it) }
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            id,
            openIncident,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
            .build()
        NotificationManagerCompat.from(this).notify(id, notification)
    }

    companion object {
        private const val CHANNEL_ID = "smartpremises_incidents"
    }
}
