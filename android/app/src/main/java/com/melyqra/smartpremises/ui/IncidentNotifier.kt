package com.melyqra.smartpremises.ui
import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.melyqra.smartpremises.data.Incident
object IncidentNotifier {
 private const val CHANNEL_ID="smartpremises_incidents"
 fun show(context:Context,incident:Incident) {
  if(Build.VERSION.SDK_INT>=Build.VERSION_CODES.TIRAMISU && ContextCompat.checkSelfPermission(context,Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) return
  val manager=context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  if(Build.VERSION.SDK_INT>=Build.VERSION_CODES.O) manager.createNotificationChannel(NotificationChannel(CHANNEL_ID,"Security incidents",NotificationManager.IMPORTANCE_HIGH))
  val title=if(incident.severity.equals("critical",true)) "Critical security incident" else "New security incident"
  val notification=NotificationCompat.Builder(context,CHANNEL_ID).setSmallIcon(android.R.drawable.ic_dialog_alert).setContentTitle(title)
   .setContentText("A new incident needs operator review.").setPriority(NotificationCompat.PRIORITY_HIGH).setAutoCancel(true).build()
  NotificationManagerCompat.from(context).notify(incident.id.hashCode(),notification)
 }
}
