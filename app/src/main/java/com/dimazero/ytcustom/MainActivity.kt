package com.dimazero.ytcustom

import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: YtxWebView
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var storage: YtxStorage
    private lateinit var syncClient: YtxSyncClient

    @Volatile
    private var appSettings: AppSettings = AppSettings()

    @Volatile
    private var isMediaPlaying: Boolean = false
    private var mediaTitle: String = ""
    private var mediaAuthor: String = ""

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var combinedScript: String = ""
    private var hasDocStartScript: Boolean = false

    private val allowedInternalHosts = setOf(
        "m.youtube.com",
        "www.youtube.com",
        "youtube.com",
        "accounts.google.com",
        "accounts.youtube.com",
        "myaccount.google.com",
        "consent.youtube.com",
        "consent.google.com",
        "gds.google.com",
        "studio.youtube.com"
    )

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, true)
        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        storage = YtxStorage(applicationContext)
        appSettings = AppSettings.fromJson(storage.get("appSettings"))
        syncClient = YtxSyncClient(storage) { changed, statusJson ->
            runOnUiThread {
                val safeStatus = JSONObject.quote(statusJson)
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('ytx-synced',{detail:{changed:$changed,status:JSON.parse($safeStatus)}}));",
                    null
                )
            }
        }

        buildLayout()
        combinedScript = buildBootstrapScript()
        configureWebView()
        setupBackNavigation()

        val initialUrl = normalizeIntentUrl(intent) ?: HOME_URL
        webView.loadUrl(initialUrl)
    }

    private fun buildLayout() {
        val bgColor = Color.parseColor("#0F0F0F")

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(bgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = YtxWebView(this).apply {
            setBackgroundColor(bgColor)
            keepAliveInBackground = appSettings.bgPlay
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                (3 * resources.displayMetrics.density).toInt()
            )
        }

        fullscreenContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        rootContainer.addView(webView)
        rootContainer.addView(progressBar)
        rootContainer.addView(fullscreenContainer)
        setContentView(rootContainer)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

        // Strip "; wv" so Google Sign-In works inside WebView without 403 disallowed_useragent.
        val defaultUa = settings.userAgentString ?: ""
        val cleanUa = defaultUa
            .replace("; wv)", ")")
            .replace("Version/4.0 ", "")
        settings.userAgentString = cleanUa

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        val bridge = YtxBridge(
            context = applicationContext,
            storage = storage,
            syncClient = syncClient,
            onSettingsChanged = { updated ->
                appSettings = updated
                runOnUiThread {
                    webView.keepAliveInBackground = updated.bgPlay
                    if (!updated.bgPlay) {
                        PlaybackService.update(this, false, "", "")
                    }
                }
            },
            onPlaybackChanged = { playing, title, author ->
                isMediaPlaying = playing
                mediaTitle = title
                mediaAuthor = author
                runOnUiThread {
                    if (playing) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    }
                }
                if (appSettings.bgPlay && isInBackground) {
                    PlaybackService.update(applicationContext, playing, title, author)
                } else if (!playing) {
                    PlaybackService.update(applicationContext, false, "", "")
                }
            },
            onReloadRequested = {
                runOnUiThread { webView.reload() }
            }
        )
        webView.addJavascriptInterface(bridge, "YtxBridge")

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                combinedScript,
                setOf("https://m.youtube.com", "https://www.youtube.com")
            )
            hasDocStartScript = true
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url ?: return null
                if (appSettings.adBlock && AdBlocker.isAdRequest(uri)) {
                    return AdBlocker.emptyResponse()
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                // Never hijack main WebView or open external browser for sub-frame/iframe requests
                if (request?.isForMainFrame == false) return false
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: return false
                if (scheme != "http" && scheme != "https") {
                    openExternal(uri)
                    return true
                }
                val host = uri.host?.lowercase() ?: return false
                if (host == "youtu.be") {
                    val vid = uri.pathSegments.firstOrNull()
                    if (!vid.isNullOrBlank()) {
                        view?.loadUrl("https://m.youtube.com/watch?v=$vid")
                        return true
                    }
                }
                if (host == "www.youtube.com" || host == "youtube.com") {
                    val path = uri.encodedPath ?: "/"
                    val query = uri.encodedQuery?.let { "?$it" } ?: ""
                    view?.loadUrl("https://m.youtube.com$path$query")
                    return true
                }
                if (allowedInternalHosts.any { host == it || host.endsWith(".$it") }) {
                    return false
                }
                openExternal(uri)
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                val host = url?.let { Uri.parse(it).host?.lowercase() } ?: return
                if (!hasDocStartScript && (host == "m.youtube.com" || host == "www.youtube.com")) {
                    view?.evaluateJavascript(combinedScript, null)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) {
                    callback?.onCustomViewHidden()
                    return
                }
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    )
                )
                fullscreenContainer.visibility = View.VISIBLE
                webView.visibility = View.INVISIBLE
                setImmersiveMode(true)
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }

            override fun onHideCustomView() {
                exitFullscreen()
            }
        }
    }

    private fun exitFullscreen() {
        val view = customView ?: return
        fullscreenContainer.removeView(view)
        fullscreenContainer.visibility = View.GONE
        webView.visibility = View.VISIBLE
        customView = null
        try {
            customViewCallback?.onCustomViewHidden()
        } catch (_: Exception) {
        }
        customViewCallback = null
        setImmersiveMode(false)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    private fun setImmersiveMode(enable: Boolean) {
        val controller = WindowInsetsControllerCompat(window, rootContainer)
        if (enable) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    exitFullscreen()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){var m=document.getElementById('ytx-settings-modal');if(m&&m.classList.contains('ytx-open')){m.classList.remove('ytx-open');return '1';}return '0';})()"
                ) { res ->
                    if (res == "\"1\"") return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        moveTaskToBack(true)
                    }
                }
            }
        })
    }

    private fun buildBootstrapScript(): String {
        val early = assets.open("ytx-early.js").bufferedReader().use { it.readText() }
        val css = assets.open("ytx-style.css").bufferedReader().use { it.readText() }
        val content = assets.open("ytx-content.js").bufferedReader().use { it.readText() }
        val quotedCss = JSONObject.quote(css)

        return """
            (function() {
              if (window.__ytxBootstrapped) return;
              window.__ytxBootstrapped = true;
              window.__ytxCssText = $quotedCss;
            })();
            $early
            $content
        """.trimIndent()
    }

    private fun normalizeIntentUrl(intent: Intent?): String? {
        val data = intent?.data ?: return null
        val host = data.host?.lowercase() ?: return null
        if (host == "youtu.be") {
            val vid = data.pathSegments.firstOrNull() ?: return null
            return "https://m.youtube.com/watch?v=$vid"
        }
        if (host.endsWith("youtube.com")) {
            val path = data.encodedPath ?: "/"
            val query = data.encodedQuery?.let { "?$it" } ?: ""
            return "https://m.youtube.com$path$query"
        }
        return null
    }

    private fun openExternal(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: Exception) {
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        normalizeIntentUrl(intent)?.let { webView.loadUrl(it) }
    }

    @Volatile
    private var isInBackground: Boolean = false
    @Volatile
    private var exitedFromPip: Boolean = false

    override fun onResume() {
        super.onResume()
        isInBackground = false
        exitedFromPip = false
        webView.onResume()
        PlaybackService.update(this, false, "", "")
        syncClient.startPeriodic()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (appSettings.pip && isMediaPlaying && !isInPictureInPictureMode) {
            try {
                val params = PictureInPictureParams.Builder()
                    .setAspectRatio(Rational(16, 9))
                    .build()
                enterPictureInPictureMode(params)
            } catch (_: Exception) {
            }
        }
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        if (isInPictureInPictureMode) {
            exitedFromPip = false
            webView.evaluateJavascript("document.documentElement.classList.add('ytx-pip');", null)
        } else {
            webView.evaluateJavascript("document.documentElement.classList.remove('ytx-pip');", null)
            // If lifecycle is not resumed (user closed PiP with X), pause playback instead of forcing bg audio.
            if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) {
                exitedFromPip = true
                webView.evaluateJavascript("document.querySelectorAll('video').forEach(function(v){v.pause();});", null)
                PlaybackService.update(applicationContext, false, "", "")
            }
        }
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
        isInBackground = true
        if (isInPictureInPictureMode) return
        if (appSettings.bgPlay && isMediaPlaying && !exitedFromPip) {
            PlaybackService.update(applicationContext, true, mediaTitle, mediaAuthor)
        } else {
            webView.onPause()
        }
    }

    override fun onStop() {
        super.onStop()
        syncClient.stopPeriodic()
        if (exitedFromPip) {
            PlaybackService.update(applicationContext, false, "", "")
            return
        }
        if (appSettings.bgPlay && isMediaPlaying) {
            PlaybackService.update(applicationContext, true, mediaTitle, mediaAuthor)
        }
    }

    override fun onDestroy() {
        syncClient.stopPeriodic()
        PlaybackService.update(applicationContext, false, "", "")
        exitFullscreen()
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        private const val HOME_URL = "https://m.youtube.com/"
    }
}
