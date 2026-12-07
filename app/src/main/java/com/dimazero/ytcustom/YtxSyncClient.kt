package com.dimazero.ytcustom

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class YtxSyncClient(
    private val storage: YtxStorage,
    private val onSynced: (changed: Boolean, statusJson: String) -> Unit
) {

    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    private val running = AtomicBoolean(false)
    private var pendingTask: ScheduledFuture<*>? = null
    private var periodicTask: ScheduledFuture<*>? = null

    @Volatile
    private var lastSyncAt: Long = 0L

    @Volatile
    private var lastConnectedHost: String = ""

    @Volatile
    private var lastError: String = ""

    @Volatile
    private var isConnected: Boolean = false

    private val syncMapKeys = setOf("watchLater", "notInterested", "channelPrefs")

    fun startPeriodic() {
        periodicTask?.cancel(false)
        periodicTask = scheduler.scheduleWithFixedDelay(
            { syncNow(forceDiscovery = false) },
            2,
            45,
            TimeUnit.SECONDS
        )
    }

    fun stopPeriodic() {
        periodicTask?.cancel(false)
        periodicTask = null
    }

    fun getConfigJson(): String {
        val raw = storage.get("syncConfig")
        val j = try {
            if (!raw.isNullOrBlank()) JSONObject(raw) else JSONObject()
        } catch (_: Exception) {
            JSONObject()
        }
        return JSONObject()
            .put("hosts", j.optString("hosts", ""))
            .put("lastHost", j.optString("lastHost", ""))
            .put("pin", j.optString("pin", ""))
            .put("port", j.optInt("port", DEFAULT_PORT))
            .put("enabled", j.optBoolean("enabled", true))
            .toString()
    }

    fun setConfigJson(json: String) {
        try {
            val incoming = JSONObject(json)
            val prev = JSONObject(getConfigJson())
            if (incoming.has("hosts")) prev.put("hosts", incoming.optString("hosts", "").trim())
            if (incoming.has("pin")) prev.put("pin", incoming.optString("pin", "").trim())
            if (incoming.has("port")) prev.put("port", incoming.optInt("port", DEFAULT_PORT))
            if (incoming.has("enabled")) prev.put("enabled", incoming.optBoolean("enabled", true))
            if (incoming.has("lastHost")) prev.put("lastHost", incoming.optString("lastHost", "").trim())
            storage.set("syncConfig", prev.toString())
        } catch (_: Exception) {
        }
    }

    fun getStatusJson(): String {
        val cfg = JSONObject(getConfigJson())
        return JSONObject()
            .put("connected", isConnected)
            .put("host", lastConnectedHost.ifBlank { cfg.optString("lastHost", "") })
            .put("lastSyncAt", lastSyncAt)
            .put("error", lastError)
            .toString()
    }

    // Automatically record deletion tombstones whenever watchLater / notInterested / channelPrefs change
    fun onLocalWrite(key: String, oldRaw: String?, newRaw: String) {
        val now = System.currentTimeMillis()
        if (key in syncMapKeys) {
            try {
                val oldObj = if (!oldRaw.isNullOrBlank()) JSONObject(oldRaw) else JSONObject()
                val newObj = if (newRaw.isNotBlank()) JSONObject(newRaw) else JSONObject()
                val tombs = readTombstones()
                val mapTomb = tombs.optJSONObject(key) ?: JSONObject().also { tombs.put(key, it) }
                var tombChanged = false
                val it = oldObj.keys()
                while (it.hasNext()) {
                    val id = it.next()
                    if (!newObj.has(id)) {
                        mapTomb.put(id, now)
                        tombChanged = true
                    }
                }
                if (tombChanged) {
                    storage.set("ytxTombstones", tombs.toString())
                }
            } catch (_: Exception) {
            }
            scheduleSync(1200)
        } else if (key == "skipWatchedShorts") {
            storage.set("ytxSkipAt", now.toString())
            scheduleSync(1200)
        }
    }

    fun scheduleSync(delayMs: Long = 1000) {
        pendingTask?.cancel(false)
        pendingTask = scheduler.schedule({ syncNow(forceDiscovery = false) }, delayMs, TimeUnit.MILLISECONDS)
    }

    fun triggerManualSync() {
        scheduler.execute { syncNow(forceDiscovery = true) }
    }

    private fun readJsonObj(key: String): JSONObject {
        val raw = storage.get(key) ?: return JSONObject()
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun readTombstones(): JSONObject {
        val root = readJsonObj("ytxTombstones")
        for (k in syncMapKeys) {
            if (!root.has(k) || root.optJSONObject(k) == null) root.put(k, JSONObject())
        }
        return root
    }

    private fun parseHostPort(entry: String, defaultPort: Int): Pair<String, Int>? {
        val clean = entry.trim().removePrefix("http://").removePrefix("https://").substringBefore("/")
        if (clean.isBlank()) return null
        val idx = clean.lastIndexOf(':')
        return if (idx > 0) {
            val host = clean.substring(0, idx).trim()
            val port = clean.substring(idx + 1).toIntOrNull() ?: defaultPort
            if (host.isNotBlank()) host to port else null
        } else {
            clean to defaultPort
        }
    }

    private fun discoverLanEndpoints(defaultPort: Int): List<Pair<String, Int>> {
        val found = LinkedHashSet<Pair<String, Int>>()
        var sock: DatagramSocket? = null
        try {
            sock = DatagramSocket()
            sock.broadcast = true
            sock.soTimeout = 700
            val probe = "YTX_DISCOVER".toByteArray(Charsets.UTF_8)

            // Send global broadcast + interface-specific subnet broadcasts
            val broadcastAddrs = LinkedHashSet<InetAddress>()
            broadcastAddrs.add(InetAddress.getByName("255.255.255.255"))
            try {
                val ifaces = NetworkInterface.getNetworkInterfaces()
                while (ifaces.hasMoreElements()) {
                    val iface = ifaces.nextElement()
                    if (!iface.isUp || iface.isLoopback) continue
                    for (ia in iface.interfaceAddresses) {
                        ia.broadcast?.let { broadcastAddrs.add(it) }
                    }
                }
            } catch (_: Exception) {
            }

            for (addr in broadcastAddrs) {
                try {
                    sock.send(DatagramPacket(probe, probe.size, addr, DISCOVERY_PORT))
                } catch (_: Exception) {
                }
            }

            val deadline = System.currentTimeMillis() + 900
            val buf = ByteArray(1024)
            while (System.currentTimeMillis() < deadline) {
                val pkt = DatagramPacket(buf, buf.size)
                try {
                    sock.receive(pkt)
                    val text = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                    val j = JSONObject(text)
                    if (j.optString("app") == "ytx-sync") {
                        val port = j.optInt("port", defaultPort)
                        val senderIp = pkt.address?.hostAddress
                        if (!senderIp.isNullOrBlank()) found.add(senderIp to port)
                        val ips = j.optJSONArray("ips")
                        if (ips != null) {
                            for (i in 0 until ips.length()) {
                                val ip = ips.optString(i, "").trim()
                                if (ip.isNotBlank()) found.add(ip to port)
                            }
                        }
                    }
                } catch (_: Exception) {
                    break
                }
            }
        } catch (_: Exception) {
        } finally {
            try {
                sock?.close()
            } catch (_: Exception) {
            }
        }
        return found.toList()
    }

    private fun buildPayload(): JSONObject {
        val skipVal = storage.get("skipWatchedShorts") == "true"
        val skipAt = storage.get("ytxSkipAt")?.toLongOrNull() ?: 0L
        return JSONObject()
            .put("watchLater", readJsonObj("watchLater"))
            .put("notInterested", readJsonObj("notInterested"))
            .put("channelPrefs", readJsonObj("channelPrefs"))
            .put("tombstones", readTombstones())
            .put("skipWatchedShorts", JSONObject().put("value", skipVal).put("at", skipAt))
    }

    private fun postSync(host: String, port: Int, pin: String, payloadBytes: ByteArray): Pair<Int, String> {
        val url = URL("http://$host:$port/sync")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 1800
            readTimeout = 4000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (pin.isNotBlank()) setRequestProperty("X-Ytx-Key", pin)
        }
        return try {
            conn.outputStream.use { it.write(payloadBytes) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = if (stream != null) {
                BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            } else {
                ""
            }
            code to body
        } finally {
            conn.disconnect()
        }
    }

    private fun applyMergedState(st: JSONObject): Boolean {
        var changed = false
        for (key in syncMapKeys) {
            val remoteObj = st.optJSONObject(key) ?: continue
            val remoteStr = remoteObj.toString()
            val localStr = storage.get(key)
            if (localStr != remoteStr) {
                storage.set(key, remoteStr)
                changed = true
            }
        }
        val remoteTombs = st.optJSONObject("tombstones")
        if (remoteTombs != null) {
            val remoteStr = remoteTombs.toString()
            if (storage.get("ytxTombstones") != remoteStr) {
                storage.set("ytxTombstones", remoteStr)
            }
        }
        val remoteSkip = st.optJSONObject("skipWatchedShorts")
        if (remoteSkip != null) {
            val remoteAt = remoteSkip.optLong("at", 0L)
            val localAt = storage.get("ytxSkipAt")?.toLongOrNull() ?: 0L
            if (remoteAt > localAt) {
                storage.set("skipWatchedShorts", remoteSkip.optBoolean("value", false).toString())
                storage.set("ytxSkipAt", remoteAt.toString())
                changed = true
            }
        }
        return changed
    }

    fun syncNow(forceDiscovery: Boolean) {
        if (!running.compareAndSet(false, true)) return
        try {
            val cfg = JSONObject(getConfigJson())
            if (!cfg.optBoolean("enabled", true)) return
            val pin = cfg.optString("pin", "").trim()
            val defaultPort = cfg.optInt("port", DEFAULT_PORT)

            val candidates = LinkedHashSet<Pair<String, Int>>()
            val manualRaw = cfg.optString("hosts", "")
            for (token in manualRaw.split(Regex("[,;\\s]+"))) {
                parseHostPort(token, defaultPort)?.let { candidates.add(it) }
            }
            parseHostPort(cfg.optString("lastHost", ""), defaultPort)?.let { candidates.add(it) }
            candidates.add("127.0.0.1" to defaultPort)

            val payloadBytes = buildPayload().toString().toByteArray(Charsets.UTF_8)

            var triedDiscovery = false
            fun attemptList(list: Collection<Pair<String, Int>>): Boolean {
                for ((host, port) in list) {
                    try {
                        val (code, body) = postSync(host, port, pin, payloadBytes)
                        if (code == 401) {
                            isConnected = false
                            lastConnectedHost = host
                            lastError = "Неверный PIN-код ($host)"
                            onSynced(false, getStatusJson())
                            return true // reached server, just wrong PIN
                        }
                        if (code == 200) {
                            val resp = JSONObject(body)
                            val st = resp.optJSONObject("state")
                            if (resp.optBoolean("ok") && st != null) {
                                val changed = applyMergedState(st)
                                isConnected = true
                                lastConnectedHost = host
                                lastSyncAt = System.currentTimeMillis()
                                lastError = ""
                                if (host != "127.0.0.1") {
                                    setConfigJson(JSONObject().put("lastHost", "$host:$port").toString())
                                }
                                onSynced(changed, getStatusJson())
                                return true
                            }
                        }
                    } catch (_: Exception) {
                    }
                }
                return false
            }

            if (forceDiscovery) {
                triedDiscovery = true
                val discovered = discoverLanEndpoints(defaultPort)
                val merged = LinkedHashSet<Pair<String, Int>>().apply {
                    addAll(discovered)
                    addAll(candidates)
                }
                if (attemptList(merged)) return
            } else {
                if (attemptList(candidates)) return
                if (!triedDiscovery) {
                    val discovered = discoverLanEndpoints(defaultPort).filterNot { it in candidates }
                    if (discovered.isNotEmpty() && attemptList(discovered)) return
                }
            }

            isConnected = false
            lastError = "ПК не найден в сети"
            if (forceDiscovery) {
                onSynced(false, getStatusJson())
            }
        } finally {
            running.set(false)
        }
    }

    companion object {
        const val DEFAULT_PORT = 18765
        const val DISCOVERY_PORT = 18766
    }
}
