package com.example.mutualfundstracker

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        
        webView = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            
            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    if (request.url.host == "appassets.androidplatform.net" &&
                        request.url.path?.endsWith("/api/live-psx") == true
                    ) {
                        return handleLivePsxRequest()
                    }
                    return assetLoader.shouldInterceptRequest(request.url)
                }

                @Deprecated("Deprecated in Java")
                override fun shouldInterceptRequest(
                    view: WebView,
                    url: String
                ): WebResourceResponse? {
                    val uri = Uri.parse(url)
                    if (uri.host == "appassets.androidplatform.net" &&
                        uri.path?.endsWith("/api/live-psx") == true
                    ) {
                        return handleLivePsxRequest()
                    }
                    return assetLoader.shouldInterceptRequest(uri)
                }
            }
            
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = true
                allowContentAccess = true
                cacheMode = WebSettings.LOAD_DEFAULT
            }
        }
        
        setContentView(webView)
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    private fun handleLivePsxRequest(): WebResourceResponse {
        val headers = mapOf(
            "Cache-Control" to "no-store",
            "Access-Control-Allow-Origin" to "*"
        )
        var lastError = "unavailable"
        for (attempt in 1..3) {
            try {
                val conn = (URL("https://dps.psx.com.pk/").openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 12_000
                    readTimeout = 12_000
                    useCaches = false
                    setRequestProperty(
                        "User-Agent",
                        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
                    )
                    setRequestProperty(
                        "Accept",
                        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
                    )
                    setRequestProperty("Accept-Language", "en-US,en;q=0.9")
                    setRequestProperty("Referer", "https://dps.psx.com.pk/")
                }
                val responseCode = conn.responseCode
                val html = try {
                    if (responseCode in 200..299) {
                        conn.inputStream.bufferedReader().use { it.readText() }
                    } else {
                        lastError = "HTTP $responseCode"
                        ""
                    }
                } finally {
                    conn.disconnect()
                }
                val kse = parsePsxIndex(html, "KSE100")
                val kmi = parsePsxIndex(html, "KMI30")
                if (kse != null) {
                    val root = JSONObject().apply {
                        put("price", kse.getString("price"))
                        put("direction", kse.getString("direction"))
                        put("change_points", kse.getString("change_points"))
                        put("change_percent", kse.getString("change_percent"))
                        put("as_of", kse.getString("as_of"))
                        if (kmi != null) put("kmi30", kmi)
                    }
                    return WebResourceResponse(
                        "application/json",
                        "utf-8",
                        200,
                        "OK",
                        headers,
                        ByteArrayInputStream(root.toString().toByteArray(Charsets.UTF_8))
                    )
                }
                if (responseCode in 200..299) {
                    lastError = "parse_failed"
                }
            } catch (e: Exception) {
                lastError = "${e.javaClass.simpleName}: ${e.message ?: "unknown"}"
            }
            if (attempt < 3) {
                try {
                    Thread.sleep(400)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    break
                }
            }
        }
        val errJson = JSONObject().apply {
            put("error", "unavailable")
            put("error_detail", lastError)
        }.toString()
        return WebResourceResponse(
            "application/json",
            "utf-8",
            502,
            "Bad Gateway",
            headers,
            ByteArrayInputStream(errJson.toByteArray(Charsets.UTF_8))
        )
    }

    private fun parsePsxIndex(html: String, dataName: String): JSONObject? {
        if (html.isBlank()) return null
        val regex = Regex(
            """data-name="$dataName"[^>]*>\s*<h1 class="marketIndices__price">([\d,]+\.\d+)<span class="marketIndices__change\s+([a-zA-Z\-_0-9]+)">.*?([\d,]+\.\d+)\s*\(([^)]+)\)</span></h1>\s*<div class="marketIndices__date">As of\s+([^<]+)</div>""",
            setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
        )
        val m = regex.find(html) ?: return null
        return JSONObject().apply {
            put("price", m.groupValues[1].trim())
            put("direction", if (m.groupValues[2].contains("pos", ignoreCase = true)) "+" else "-")
            put("change_points", m.groupValues[3].trim())
            put("change_percent", m.groupValues[4].trim())
            put("as_of", m.groupValues[5].trim())
        }
    }

    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
