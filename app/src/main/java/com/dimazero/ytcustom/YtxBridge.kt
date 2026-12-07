package com.dimazero.ytcustom

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.util.Log
import android.webkit.JavascriptInterface
import org.json.JSONObject

data class AppSettings(
    val bgPlay: Boolean = true,
    val adBlock: Boolean = true,
    val pip: Boolean = true
) {
    fun toJson(): String = JSONObject()
        .put("bgPlay", bgPlay)
        .put("adBlock", adBlock)
        .put("pip", pip)
        .toString()

    companion object {
        fun fromJson(raw: String?): AppSettings {
            if (raw.isNullOrBlank()) return AppSettings()
            return try {
                val j = JSONObject(raw)
                AppSettings(
                    bgPlay = j.optBoolean("bgPlay", true),
                    adBlock = j.optBoolean("adBlock", true),
                    pip = j.optBoolean("pip", true)
                )
            } catch (_: Exception) {
                AppSettings()
            }
        }
    }
}

class YtxBridge(
    private val context: Context,
    private val storage: YtxStorage,
    private val syncClient: YtxSyncClient,
    private val onSettingsChanged: (AppSettings) -> Unit,
    private val onPlaybackChanged: (Boolean, String, String) -> Unit,
    private val onReloadRequested: () -> Unit
) {

    @JavascriptInterface
    fun getItem(key: String): String {
        return storage.get(key) ?: ""
    }

    @JavascriptInterface
    fun setItem(key: String, value: String) {
        val old = storage.get(key)
        storage.set(key, value)
        syncClient.onLocalWrite(key, old, value)
    }

    @JavascriptInterface
    fun removeItem(key: String) {
        storage.remove(key)
    }

    @JavascriptInterface
    fun getSyncConfig(): String {
        return syncClient.getConfigJson()
    }

    @JavascriptInterface
    fun setSyncConfig(json: String) {
        syncClient.setConfigJson(json)
    }

    @JavascriptInterface
    fun getSyncStatus(): String {
        return syncClient.getStatusJson()
    }

    @JavascriptInterface
    fun syncNow() {
        syncClient.triggerManualSync()
    }

    @JavascriptInterface
    fun getAppSettings(): String {
        return AppSettings.fromJson(storage.get("appSettings")).toJson()
    }

    @JavascriptInterface
    fun setAppSettings(json: String) {
        val parsed = AppSettings.fromJson(json)
        storage.set("appSettings", parsed.toJson())
        onSettingsChanged(parsed)
    }

    @JavascriptInterface
    fun setPlaybackState(playing: Boolean, title: String, author: String) {
        onPlaybackChanged(playing, title, author)
    }

    @JavascriptInterface
    fun exportUserData(): String {
        return storage.exportUserData()
    }

    @JavascriptInterface
    fun importUserData(json: String): Boolean {
        val ok = storage.importUserData(json)
        if (ok) {
            onSettingsChanged(AppSettings.fromJson(storage.get("appSettings")))
        }
        return ok
    }

    @JavascriptInterface
    fun copyToClipboard(text: String): Boolean {
        return try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("YouTube Custom Backup", text))
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun readClipboard(): String {
        return try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val clip = cm.primaryClip ?: return ""
            if (clip.itemCount <= 0) return ""
            clip.getItemAt(0).coerceToText(context)?.toString() ?: ""
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun reloadPage() {
        onReloadRequested()
    }

    @JavascriptInterface
    fun log(msg: String) {
        Log.d("YtxJS", msg)
    }
}
