package io.github.thewh1teagle.blip.update

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import io.github.thewh1teagle.blip.BuildConfig
import io.github.thewh1teagle.blip.LinkService
import io.github.thewh1teagle.blip.MainActivity
import io.github.thewh1teagle.blip.R
import io.github.thewh1teagle.blip.app

class UpdateReceiver : BroadcastReceiver() {
    companion object {
        const val RESULT = "io.github.thewh1teagle.blip.UPDATE_RESULT"
        private const val NOTIFICATION = 2
    }

    override fun onReceive(context: Context, i: Intent) {
        val updater = Updater.get(context)
        when (i.action) {
            RESULT -> when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_SUCCESS -> Unit
                PackageInstaller.STATUS_PENDING_USER_ACTION -> { // Android wants to ask first
                    updater.failed("needs a confirmation")
                    @Suppress("DEPRECATION") val ask = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    if (updater.visible && ask != null) context.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                else -> updater.failed(i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
            }
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                LinkService.start(context) // first of all, the connection
                if (updater.installed()) notifyUpdated(context.app.local)
            }
        }
    }

    private fun notifyUpdated(c: Context) {
        val m = c.getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel("updates", c.getString(R.string.updates), NotificationManager.IMPORTANCE_DEFAULT))
        m.notify(NOTIFICATION, Notification.Builder(c, "updates").setSmallIcon(R.drawable.ic_notification).setColor(c.getColor(R.color.brand)).setAutoCancel(true)
            .setContentTitle(c.getString(R.string.updated_title, BuildConfig.VERSION_NAME)).setContentText(c.getString(R.string.updated_body))
            .setContentIntent(PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build())
    }
}
