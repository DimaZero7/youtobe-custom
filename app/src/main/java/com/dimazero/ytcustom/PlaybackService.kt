package com.dimazero.ytcustom

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

class PlaybackService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        val title = intent?.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "YouTube Custom" }
        val author = intent?.getStringExtra(EXTRA_AUTHOR).orEmpty().ifBlank { "Фоновое воспроизведение" }
        val notif = buildNotification(title, author)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIF_ID, notif)
        }
        return START_STICKY
    }

    private fun ensureChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Фоновое воспроизведение",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Удерживает воспроизведение видео при выключенном экране"
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(title: String, author: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(author)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(pi)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "ytx_playback"
        private const val NOTIF_ID = 1001
        private const val ACTION_STOP = "com.dimazero.ytcustom.STOP_PLAYBACK"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_AUTHOR = "author"

        fun update(context: Context, playing: Boolean, title: String, author: String) {
            try {
                if (playing) {
                    val intent = Intent(context, PlaybackService::class.java).apply {
                        putExtra(EXTRA_TITLE, title)
                        putExtra(EXTRA_AUTHOR, author)
                    }
                    context.startForegroundService(intent)
                } else {
                    val intent = Intent(context, PlaybackService::class.java).apply {
                        action = ACTION_STOP
                    }
                    context.startService(intent)
                }
            } catch (_: Exception) {
            }
        }
    }
}
