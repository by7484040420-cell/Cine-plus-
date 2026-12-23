package com.example.ui.components

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.example.utils.EmbedParser
import com.example.utils.SmartBrainEngine
import java.io.ByteArrayInputStream
import java.util.Locale

private const val EMBED_MOBILE_CHROME_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"

private val BLOCKED_AD_DOMAINS = setOf(
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "popads.net",
    "popcash.net",
    "propellerads.com",
    "exoclick.com",
    "juicyads.com",
    "adsterra.com",
    "clickadu.com",
    "hilltopads.net",
    "a-ads.com",
    "trafficjunky.net",
    "adnxs.com",
    "pubmatic.com",
    "criteo.com",
    "taboola.com",
    "outbrain.com",
    "mgid.com",
    "revcontent.com",
    "smartadserver.com",
    "adroll.com"
)

private val NOT_FOUND_JS_REGEX = Regex(
    "^(?:not found|404\\b|error\\s*404|video\\s*(?:not\\s*found|unavailable)|page\\s*not\\s*found|no\\s*sources?\\s*found|movie\\s*not\\s*found)",
    RegexOption.IGNORE_CASE
)

private fun isBlockedPopupOrAd(uri: Uri?): Boolean {
    val host = uri?.host?.lowercase(Locale.ROOT) ?: return false
    if (BLOCKED_AD_DOMAINS.any { host == it || host.endsWith(".$it") }) return true
    val raw = uri.toString().lowercase(Locale.ROOT)
    return raw.contains("/popunder") || raw.contains("/ads/vast") || raw.contains("/vast.xml")
}

private fun emptyBlockedResponse(): WebResourceResponse =
    WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))

/**
 * Hardware-accelerated Android WebView player built for third-party cinema embed mirrors:
 * - Strips "; wv)" from the User-Agent so embed players treat it as standard mobile Chrome.
 * - Blocks popups, redirect hijacks, and ad-network domains.
 * - Sends clean host Referer headers and avoids broken autoplay query parameters.
 * - Detects HTTP 404/410/5xx AND soft-404 "Not found" page text, triggering auto-failover.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun EmbedWebViewPlayer(
    url: String,
    reloadNonce: Int,
    onLoaded: (latencyMs: Long) -> Unit,
    onFailed: (reason: String, httpCode: Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val normalizedUrl = remember(url) { EmbedParser.normalizeEmbedUrl(url) }
    val host = remember(normalizedUrl) { SmartBrainEngine.extractHost(normalizedUrl) }

    val webViewHolder = remember { arrayOfNulls<WebView>(1) }

    DisposableEffect(Unit) {
        onDispose {
            webViewHolder[0]?.let { wv ->
                runCatching {
                    wv.stopLoading()
                    wv.loadUrl("about:blank")
                    wv.destroy()
                }
            }
            webViewHolder[0] = null
        }
    }

    Box(modifier = modifier.background(ComposeColor.Black)) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    webViewHolder[0] = this
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    setBackgroundColor(Color.BLACK)
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        databaseEnabled = true
                        loadWithOverviewMode = true
                        useWideViewPort = true
                        mediaPlaybackRequiresUserGesture = false
                        javaScriptCanOpenWindowsAutomatically = false
                        setSupportMultipleWindows(false)
                        mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                        cacheMode = WebSettings.LOAD_DEFAULT
                        userAgentString = EMBED_MOBILE_CHROME_UA
                    }
                    runCatching {
                        CookieManager.getInstance().setAcceptCookie(true)
                        CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
                    }
                    webChromeClient = WebChromeClient()
                }
            },
            update = { wv ->
                val loadKey = "$normalizedUrl#$reloadNonce"
                if (wv.tag == loadKey) return@AndroidView
                wv.tag = loadKey
                val startTimeMs = System.currentTimeMillis()
                var alreadyFailed = false

                wv.webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): WebResourceResponse? {
                        val reqUri = request?.url
                        if (isBlockedPopupOrAd(reqUri)) {
                            return emptyBlockedResponse()
                        }
                        return super.shouldInterceptRequest(view, request)
                    }

                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): Boolean {
                        val reqUri = request?.url ?: return false
                        val scheme = reqUri.scheme?.lowercase(Locale.ROOT).orEmpty()
                        if (scheme != "http" && scheme != "https") {
                            return true // Block intent://, market://, tg://, etc.
                        }
                        if (isBlockedPopupOrAd(reqUri)) {
                            return true
                        }
                        // Block unexpected top-frame redirects away from the mirror player
                        if (request.isForMainFrame) {
                            val reqHost = reqUri.host?.removePrefix("www.")?.lowercase(Locale.ROOT).orEmpty()
                            val isAllowed = reqHost == host ||
                                reqHost.endsWith(".$host") ||
                                host.endsWith(".$reqHost") ||
                                EmbedParser.isStrictCinemaRouter(reqUri.toString())
                            if (!isAllowed) {
                                return true
                            }
                        }
                        return false
                    }

                    override fun onReceivedHttpError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        errorResponse: WebResourceResponse?
                    ) {
                        if (request?.isForMainFrame == true && !alreadyFailed) {
                            val code = errorResponse?.statusCode ?: 0
                            if (code == 404 || code == 410 || code >= 500) {
                                alreadyFailed = true
                                onFailed("HTTP $code Not Found", code)
                            }
                        }
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?
                    ) {
                        if (request?.isForMainFrame == true && !alreadyFailed) {
                            alreadyFailed = true
                            val desc = error?.description?.toString() ?: "Connection error"
                            onFailed(desc, 0)
                        }
                    }

                    override fun onPageFinished(view: WebView?, finishedUrl: String?) {
                        if (alreadyFailed || view == null) return
                        view.evaluateJavascript(
                            "(function(){try{return (document.body&&document.body.innerText||'').trim().slice(0,220);}catch(e){return '';}})();"
                        ) { raw ->
                            val clean = raw
                                ?.trim()
                                ?.removeSurrounding("\"")
                                ?.replace("\\n", " ")
                                ?.replace("\\\"", "\"")
                                ?.trim()
                                .orEmpty()
                            if (clean.length in 1..180 && NOT_FOUND_JS_REGEX.containsMatchIn(clean)) {
                                if (!alreadyFailed) {
                                    alreadyFailed = true
                                    onFailed("Page returned 'Not found'", 404)
                                }
                            } else {
                                onLoaded(System.currentTimeMillis() - startTimeMs)
                            }
                        }
                    }
                }

                val headers = if (host.isNotBlank() && host != "cinepulse.local") {
                    mapOf("Referer" to "https://$host/")
                } else {
                    emptyMap()
                }
                wv.loadUrl(normalizedUrl, headers)
            }
        )
    }
}
