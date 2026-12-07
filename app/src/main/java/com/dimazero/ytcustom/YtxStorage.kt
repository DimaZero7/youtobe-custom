package com.dimazero.ytcustom

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class YtxStorage(context: Context) {

    private val dir = File(context.filesDir, "ytx_storage").apply { mkdirs() }
    private val cache = ConcurrentHashMap<String, String>()
    private val io = Executors.newSingleThreadExecutor()
    private val safeKeyRegex = Regex("[^a-zA-Z0-9_-]")

    private val exportableKeys = listOf(
        "watchLater",
        "notInterested",
        "channelPrefs",
        "subsFeedFilters",
        "homeView",
        "skipWatchedShorts",
        "appSettings"
    )

    private fun fileFor(key: String): File {
        val safe = safeKeyRegex.replace(key, "_")
        return File(dir, "$safe.json")
    }

    fun get(key: String): String? {
        cache[key]?.let { return it }
        val file = fileFor(key)
        if (!file.exists()) return null
        return try {
            val content = file.readText(Charsets.UTF_8)
            cache[key] = content
            content
        } catch (_: Exception) {
            null
        }
    }

    fun set(key: String, value: String) {
        cache[key] = value
        io.execute {
            try {
                val target = fileFor(key)
                val tmp = File(dir, "${target.name}.tmp")
                tmp.writeText(value, Charsets.UTF_8)
                if (!tmp.renameTo(target)) {
                    target.writeText(value, Charsets.UTF_8)
                    tmp.delete()
                }
            } catch (_: Exception) {
            }
        }
    }

    fun remove(key: String) {
        cache.remove(key)
        io.execute {
            try {
                fileFor(key).delete()
            } catch (_: Exception) {
            }
        }
    }

    fun exportUserData(): String {
        val root = JSONObject()
        for (key in exportableKeys) {
            val raw = get(key) ?: continue
            try {
                root.put(key, org.json.JSONTokener(raw).nextValue())
            } catch (_: Exception) {
                root.put(key, raw)
            }
        }
        return root.toString(2)
    }

    fun importUserData(json: String): Boolean {
        return try {
            val root = JSONObject(json)
            for (key in exportableKeys) {
                if (!root.has(key)) continue
                val value = root.get(key)
                val serialized = when (value) {
                    is JSONObject -> value.toString()
                    is org.json.JSONArray -> value.toString()
                    is Boolean, is Number -> value.toString()
                    else -> JSONObject.quote(value.toString())
                }
                set(key, serialized)
            }
            true
        } catch (_: Exception) {
            false
        }
    }
}
