package com.dimazero.ytcustom

import android.net.Uri
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream

object AdBlocker {

    private val blockedHosts = setOf(
        "doubleclick.net",
        "googleads.g.doubleclick.net",
        "static.doubleclick.net",
        "ad.doubleclick.net",
        "pubads.g.doubleclick.net",
        "pagead2.googlesyndication.com",
        "googlesyndication.com",
        "googleadservices.com",
        "www.googleadservices.com",
        "adservice.google.com",
        "tpc.googlesyndication.com"
    )

    private val blockedPathFragments = listOf(
        "/pagead/",
        "/api/stats/ads",
        "/get_midroll_info",
        "/youtubei/v1/ad/"
    )

    fun isAdRequest(uri: Uri): Boolean {
        val host = uri.host?.lowercase() ?: return false
        if (blockedHosts.any { host == it || host.endsWith(".$it") }) {
            return true
        }
        val path = uri.path?.lowercase() ?: return false
        return blockedPathFragments.any { path.contains(it) }
    }

    fun emptyResponse(): WebResourceResponse {
        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
    }
}
