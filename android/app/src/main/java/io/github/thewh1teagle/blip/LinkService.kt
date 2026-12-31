package io.github.thewh1teagle.blip

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log

/** Keeps the process alive so that [Engine] can hold its connections, and plays recordings from notifications. */
class LinkService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        foreground(playing = false)
        app.engine.start()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (app.store.pairings().isEmpty()) {
            foreground(playing = false)
            stopSelf()
            return START_NOT_STICKY
        }
        val room = intent?.getStringExtra(EXTRA_ROOM)
        val id = intent?.getStringExtra(EXTRA_ID)
        if (intent?.action == ACTION_PLAY && room != null && id != null) play(room, id) else foreground(app.player.playing.value != null)
        return START_STICKY
    }

    private fun play(room: String, id: String) {
        val message = app.store.message(room, id)
        val ref = message?.ask?.audio?.firstOrNull()
        val file = ref?.let { app.store.file(room, it) }?.takeIf { it.exists() }
        foreground(playing = file != null)
        if (message == null || ref == null || file == null) return
        app.player.toggle(ref.blob, file) {
            foreground(playing = false)
            app.store.message(room, id)?.let { app.notifier.refresh(it) }
        }
        app.notifier.refresh(message)
    }

    /** Android lets an app play sound in the background only with a service that says so. */
    private fun foreground(playing: Boolean) {
        val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or (if (playing) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0)
        try {
            startForeground(Notifier.SERVICE_ID, app.notifier.service(app.engine.state.value.values), type)
        } catch (e: RuntimeException) {
            Log.w(TAG, "foreground service refused: ${e.javaClass.simpleName}")
        }
    }

    override fun onDestroy() {
        app.engine.stop()
        super.onDestroy()
    }

    companion object {
        const val ACTION_PLAY = "play"
        const val EXTRA_ROOM = "room"
        const val EXTRA_ID = "id"

        fun start(context: Context) {
            if (context.app.store.pairings().isEmpty()) return
            try {
                context.startForegroundService(Intent(context, LinkService::class.java))
            } catch (e: IllegalStateException) {
                Log.w(TAG, "cannot start the service now: ${e.javaClass.simpleName}")
            }
        }

        fun stop(context: Context) = context.stopService(Intent(context, LinkService::class.java))
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) LinkService.start(context)
    }
}

/** The alarm of [Engine] before Android 17. */
class TickReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = context.app.engine.onAlarm()
}
