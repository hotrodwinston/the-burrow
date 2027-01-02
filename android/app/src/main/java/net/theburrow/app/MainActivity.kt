package net.theburrow.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.security.KeyChain
import android.security.KeyChainAliasCallback
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.webkit.ClientCertRequest
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import java.net.URI
import java.security.PrivateKey
import java.security.cert.X509Certificate

/**
 * A small WebView shell for The Burrow, meant to be reached through a Pangolin
 * tunnel that requires a client certificate (mTLS).
 *
 * The app never holds the certificate or its key. Android's KeyChain keeps the
 * key, and the WebView presents the user-selected certificate only when the
 * Pangolin resource asks for it during the TLS handshake.
 */
class MainActivity : Activity() {

    private lateinit var setupView: View
    private lateinit var webContainer: View
    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var errorView: View
    private lateinit var errorDetail: TextView
    private lateinit var urlInput: EditText
    private lateinit var certStatus: TextView

    /** Host of the configured Burrow address. Only this host loads inside the WebView. */
    private var burrowHost: String? = null
    private var certPromptShowing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        setupView = findViewById(R.id.setupView)
        webContainer = findViewById(R.id.webContainer)
        webView = findViewById(R.id.webView)
        progress = findViewById(R.id.progress)
        errorView = findViewById(R.id.errorView)
        errorDetail = findViewById(R.id.errorDetail)
        urlInput = findViewById(R.id.urlInput)
        certStatus = findViewById(R.id.certStatus)

        findViewById<Button>(R.id.openButton).setOnClickListener { saveAndOpen() }
        findViewById<Button>(R.id.certButton).setOnClickListener { pickCertificate(thenRetry = false) }
        findViewById<Button>(R.id.retryButton).setOnClickListener { retry() }
        findViewById<Button>(R.id.errorCertButton).setOnClickListener { pickCertificate(thenRetry = true) }
        findViewById<Button>(R.id.errorAddressButton).setOnClickListener { showSetup() }

        configureWebView()

        val saved = savedUrl()
        if (saved == null) {
            showSetup()
        } else {
            burrowHost = Uri.parse(saved).host?.lowercase()
            load(saved)
        }
        updateCertStatus()
    }

    private fun prefs() = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun savedUrl(): String? = prefs().getString(PREF_URL, null)?.takeIf { it.isNotBlank() }

    private fun savedAlias(): String? = prefs().getString(PREF_ALIAS, null)?.takeIf { it.isNotBlank() }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            safeBrowsingEnabled = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = false
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, false)
        }
        webView.setBackgroundColor(getColor(R.color.bg))
        webView.webViewClient = BurrowWebViewClient()
    }

    private inner class BurrowWebViewClient : WebViewClient() {

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            errorView.visibility = View.GONE
            webView.visibility = View.VISIBLE
            progress.visibility = View.VISIBLE
        }

        override fun onPageFinished(view: WebView, url: String?) {
            progress.visibility = View.GONE
            CookieManager.getInstance().flush()
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase()
            // The Burrow itself stays in the WebView (same host, HTTPS only).
            if (scheme == "https" && host == burrowHost) return false
            // Everything else opens in the device's browser or another app.
            if (scheme == "https" || scheme == "http" || scheme == "mailto" || scheme == "tel") {
                openExternally(uri)
            }
            return true
        }

        override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) {
            handleCertRequest(request)
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            // Never continue past a bad server certificate.
            handler.cancel()
            showError(getString(R.string.error_tls_detail))
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            progress.visibility = View.GONE
            val detail = if (error.errorCode == ERROR_FAILED_SSL_HANDSHAKE) {
                getString(R.string.error_cert_detail)
            } else {
                error.description?.toString()?.takeIf { it.isNotBlank() }
                    ?: getString(R.string.error_generic)
            }
            showError(detail)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // The WebView renderer died. Rebuild the WebView instead of letting the app crash.
            recreateWebView()
            return true
        }
    }

    /** Replace a dead WebView with a fresh one and reload the current page. */
    private fun recreateWebView() {
        val url = webView.url ?: savedUrl()
        val wasSetup = setupView.visibility == View.VISIBLE
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        webView = WebView(this)
        configureWebView()
        (webContainer as ViewGroup).addView(
            webView,
            0,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        if (wasSetup || url == null) showSetup() else load(url)
    }

    // ---- certificate handling -------------------------------------------------

    /**
     * Called when Pangolin (through the TLS handshake) asks for a client
     * certificate. Reuse the certificate the user already picked, or ask
     * Android's KeyChain chooser if there is none or access was revoked.
     */
    private fun handleCertRequest(request: ClientCertRequest) {
        val alias = savedAlias()
        if (alias == null) {
            chooseForRequest(request)
            return
        }
        val appContext = applicationContext
        Thread {
            var key: PrivateKey? = null
            var chain: Array<X509Certificate>? = null
            try {
                key = KeyChain.getPrivateKey(appContext, alias)
                chain = KeyChain.getCertificateChain(appContext, alias)
            } catch (_: Exception) {
                // The certificate was removed or access was revoked.
            }
            val finalKey = key
            val finalChain = chain
            runOnUiThread {
                if (isFinishing || isDestroyed) {
                    request.cancel()
                    return@runOnUiThread
                }
                if (finalKey != null && finalChain != null && finalChain.isNotEmpty()) {
                    request.proceed(finalKey, finalChain)
                } else {
                    prefs().edit().remove(PREF_ALIAS).apply()
                    updateCertStatus()
                    chooseForRequest(request)
                }
            }
        }.start()
    }

    private fun chooseForRequest(request: ClientCertRequest) {
        if (certPromptShowing) {
            request.cancel()
            return
        }
        certPromptShowing = true
        val keyTypes: Array<String> = request.keyTypes?.takeIf { it.isNotEmpty() } ?: arrayOf("RSA", "EC")
        val issuers = request.principals?.takeIf { it.isNotEmpty() }
        try {
            KeyChain.choosePrivateKeyAlias(
                this,
                KeyChainAliasCallback { chosen ->
                    runOnUiThread {
                        certPromptShowing = false
                        if (isFinishing || isDestroyed) {
                            request.cancel()
                            return@runOnUiThread
                        }
                        if (chosen.isNullOrBlank()) {
                            request.cancel()
                            Toast.makeText(this, R.string.cert_not_chosen, Toast.LENGTH_LONG).show()
                            return@runOnUiThread
                        }
                        prefs().edit().putString(PREF_ALIAS, chosen).apply()
                        updateCertStatus()
                        deliverAlias(chosen, request)
                    }
                },
                keyTypes,
                issuers,
                request.host,
                request.port,
                null,
            )
        } catch (_: Exception) {
            certPromptShowing = false
            request.cancel()
            Toast.makeText(this, R.string.cert_picker_failed, Toast.LENGTH_LONG).show()
        }
    }

    /** Fetch the chosen private key from KeyChain off the main thread, then present it. */
    private fun deliverAlias(alias: String, request: ClientCertRequest) {
        val appContext = applicationContext
        Thread {
            var key: PrivateKey? = null
            var chain: Array<X509Certificate>? = null
            try {
                key = KeyChain.getPrivateKey(appContext, alias)
                chain = KeyChain.getCertificateChain(appContext, alias)
            } catch (_: Exception) {
                // Fall through and cancel the request.
            }
            val finalKey = key
            val finalChain = chain
            runOnUiThread {
                if (isFinishing || isDestroyed) {
                    request.cancel()
                    return@runOnUiThread
                }
                if (finalKey != null && finalChain != null && finalChain.isNotEmpty()) {
                    request.proceed(finalKey, finalChain)
                } else {
                    request.cancel()
                    Toast.makeText(this, R.string.cert_not_chosen, Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    /**
     * Let the user grant the app access to an installed certificate ahead of
     * time. When [thenRetry] is true (the error panel button), reload after a
     * certificate is chosen so the user does not have to tap Try again.
     */
    private fun pickCertificate(thenRetry: Boolean) {
        try {
            KeyChain.choosePrivateKeyAlias(
                this,
                KeyChainAliasCallback { chosen ->
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        if (chosen.isNullOrBlank()) return@runOnUiThread
                        prefs().edit().putString(PREF_ALIAS, chosen).apply()
                        updateCertStatus()
                        Toast.makeText(this, getString(R.string.cert_selected, chosen), Toast.LENGTH_SHORT).show()
                        if (thenRetry) retry()
                    }
                },
                arrayOf("RSA", "EC"),
                null,
                null,
                -1,
                null,
            )
        } catch (_: Exception) {
            Toast.makeText(this, R.string.cert_picker_failed, Toast.LENGTH_LONG).show()
        }
    }

    private fun updateCertStatus() {
        val alias = savedAlias()
        certStatus.text = if (alias == null) {
            getString(R.string.cert_status_none)
        } else {
            getString(R.string.cert_status_selected, alias)
        }
    }

    // ---- navigation and screens ------------------------------------------------

    private fun showSetup() {
        webContainer.visibility = View.GONE
        setupView.visibility = View.VISIBLE
        urlInput.setText(savedUrl() ?: "https://")
        urlInput.setSelection(urlInput.text.length)
        updateCertStatus()
    }

    private fun saveAndOpen() {
        val normalized = normalizeUrl(urlInput.text?.toString().orEmpty())
        if (normalized == null) {
            Toast.makeText(this, R.string.error_https_only, Toast.LENGTH_LONG).show()
            return
        }
        prefs().edit().putString(PREF_URL, normalized).apply()
        burrowHost = Uri.parse(normalized).host?.lowercase()
        load(normalized)
    }

    private fun load(url: String) {
        setupView.visibility = View.GONE
        webContainer.visibility = View.VISIBLE
        errorView.visibility = View.GONE
        webView.visibility = View.VISIBLE
        progress.visibility = View.VISIBLE
        webView.loadUrl(url)
    }

    private fun retry() {
        val url = webView.url ?: savedUrl()
        if (url == null) showSetup() else load(url)
    }

    private fun showError(detail: String) {
        errorDetail.text = detail
        errorView.visibility = View.VISIBLE
        webView.visibility = View.INVISIBLE
    }

    /**
     * Accept only HTTPS addresses. A bare host gets https:// added. The URL
     * must have a host, no user name or password, and a valid port.
     */
    private fun normalizeUrl(raw: String): String? {
        var text = raw.trim()
        if (text.isEmpty()) return null
        if (!text.contains("://")) text = "https://$text"
        val parsed = try {
            URI(text)
        } catch (_: Exception) {
            return null
        }
        if (!parsed.scheme.equals("https", ignoreCase = true)) return null
        if (parsed.host.isNullOrBlank() || parsed.userInfo != null) return null
        if (parsed.port != -1 && (parsed.port < 1 || parsed.port > 65535)) return null
        return try {
            URI(
                "https",
                null,
                parsed.host.lowercase(),
                parsed.port,
                parsed.path?.takeIf { it.isNotEmpty() } ?: "/",
                parsed.query,
                null,
            ).toString()
        } catch (_: Exception) {
            null
        }
    }

    private fun openExternally(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    // ---- menu and lifecycle ----------------------------------------------------

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.main, menu)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        return when (item.itemId) {
            R.id.action_reload -> {
                retry()
                true
            }
            R.id.action_certificate -> {
                pickCertificate(thenRetry = false)
                true
            }
            R.id.action_address -> {
                showSetup()
                true
            }
            R.id.action_browser -> {
                val url = webView.url ?: savedUrl()
                if (url != null) openExternally(Uri.parse(url))
                true
            }
            else -> super.onOptionsItemSelected(item)
        }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (setupView.visibility == View.VISIBLE) {
            val saved = savedUrl()
            if (saved != null && webView.url != null) load(saved) else super.onBackPressed()
            return
        }
        if (errorView.visibility == View.VISIBLE) {
            retry()
            return
        }
        if (webView.canGoBack()) {
            webView.goBack()
            return
        }
        super.onBackPressed()
    }

    override fun onPause() {
        super.onPause()
        webView.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        updateCertStatus()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private companion object {
        const val PREFS_NAME = "burrow"
        const val PREF_URL = "burrow_url"
        const val PREF_ALIAS = "client_cert_alias"
    }
}
