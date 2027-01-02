package net.theburrow.panel

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.RadioGroup
import android.widget.TextView
import android.widget.Toast
import java.net.URI

/**
 * Full-screen kiosk WebView for The Burrow's kitchen wall (/panel).
 *
 * The app is for the local network, so it allows both HTTP and HTTPS and does
 * not use client certificates. It locks to landscape and reverse landscape,
 * hides the system bars, and keeps the screen on while the panel is shown.
 */
class MainActivity : Activity() {

    private lateinit var setupView: View
    private lateinit var webContainer: View
    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var errorView: View
    private lateinit var errorDetail: TextView
    private lateinit var urlInput: EditText
    private lateinit var sizeGroup: RadioGroup

    /** Host and port of the configured Burrow address. Only this server loads inside the WebView. */
    private var panelHost: String? = null
    private var panelPort: Int = -1

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        setupView = findViewById(R.id.setupView)
        webContainer = findViewById(R.id.webContainer)
        webView = findViewById(R.id.webView)
        progress = findViewById(R.id.progress)
        errorView = findViewById(R.id.errorView)
        errorDetail = findViewById(R.id.errorDetail)
        urlInput = findViewById(R.id.urlInput)
        sizeGroup = findViewById(R.id.sizeGroup)

        findViewById<Button>(R.id.openButton).setOnClickListener { saveAndOpen() }
        findViewById<Button>(R.id.retryButton).setOnClickListener { retry() }
        findViewById<Button>(R.id.errorAddressButton).setOnClickListener { showSetup() }

        configureWebView()

        val saved = savedUrl()
        if (saved == null) {
            showSetup()
        } else {
            rememberOrigin(saved)
            load(panelUrl(saved))
        }
    }

    private fun prefs() = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun savedUrl(): String? = prefs().getString(PREF_URL, null)?.takeIf { it.isNotBlank() }

    private fun savedSize(): String = prefs().getString(PREF_SIZE, SIZE_AUTO) ?: SIZE_AUTO

    private fun rememberOrigin(url: String) {
        val uri = Uri.parse(url)
        panelHost = uri.host?.lowercase()
        panelPort = uri.port
    }

    /** Build the panel URL for the current address and size choice. */
    private fun panelUrl(base: String): String {
        val uri = Uri.parse(base)
        val builder = uri.buildUpon().query(null).fragment(null)
        when (savedSize()) {
            SIZE_SMALL -> builder.appendQueryParameter("size", "small")
            SIZE_TV -> builder.appendQueryParameter("size", "tv")
            SIZE_IPAD -> builder.appendQueryParameter("size", "ipad")
        }
        return builder.build().toString()
    }

    private fun selectedSize(): String = when (sizeGroup.checkedRadioButtonId) {
        R.id.sizeSmall -> SIZE_SMALL
        R.id.sizeTv -> SIZE_TV
        R.id.sizeIpad -> SIZE_IPAD
        else -> SIZE_AUTO
    }

    private fun selectSize(size: String) {
        val id = when (size) {
            SIZE_SMALL -> R.id.sizeSmall
            SIZE_TV -> R.id.sizeTv
            SIZE_IPAD -> R.id.sizeIpad
            else -> R.id.sizeAuto
        }
        sizeGroup.check(id)
    }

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
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, false)
        }
        webView.setBackgroundColor(getColor(R.color.bg_panel))
        webView.webViewClient = PanelWebViewClient()
    }

    private inner class PanelWebViewClient : WebViewClient() {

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
            // The panel itself stays in the WebView (same server, HTTP or HTTPS).
            if ((scheme == "http" || scheme == "https") &&
                host == panelHost &&
                uri.port == panelPort
            ) {
                return false
            }
            // Everything else opens in the device's browser or another app.
            if (scheme == "https" || scheme == "http" || scheme == "mailto" || scheme == "tel") {
                openExternally(uri)
            }
            return true
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            // Never continue past a bad server certificate.
            handler.cancel()
            showError(getString(R.string.error_tls_detail))
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            progress.visibility = View.GONE
            showError(
                error.description?.toString()?.takeIf { it.isNotBlank() }
                    ?: getString(R.string.error_detail),
            )
        }

        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            errorResponse: WebResourceResponse,
        ) {
            if (!request.isForMainFrame) return
            if (errorResponse.statusCode >= 400) {
                progress.visibility = View.GONE
                showError(getString(R.string.error_http, errorResponse.statusCode))
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // The WebView renderer died. Rebuild the WebView instead of letting the app crash.
            recreateWebView()
            return true
        }
    }

    /** Replace a dead WebView with a fresh one and reload the panel. */
    private fun recreateWebView() {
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
        if (wasSetup) showSetup() else savedUrl()?.let { load(panelUrl(it)) } ?: showSetup()
    }

    // ---- full screen ----------------------------------------------------------

    /** Hide or show the status and navigation bars. The panel runs without them. */
    @Suppress("DEPRECATION")
    private fun setFullScreen(full: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val controller = window.insetsController ?: return
            if (full) {
                window.setDecorFitsSystemWindows(false)
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            } else {
                window.setDecorFitsSystemWindows(true)
                controller.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
            }
        } else {
            window.decorView.systemUiVisibility = if (full) {
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            } else {
                View.SYSTEM_UI_FLAG_VISIBLE
            }
        }
    }

    // ---- navigation and screens ------------------------------------------------

    private fun showSetup() {
        webContainer.visibility = View.GONE
        setupView.visibility = View.VISIBLE
        setFullScreen(false)
        urlInput.setText(savedUrl() ?: "http://")
        urlInput.setSelection(urlInput.text.length)
        selectSize(savedSize())
    }

    private fun saveAndOpen() {
        val normalized = normalizeBaseUrl(urlInput.text?.toString().orEmpty())
        if (normalized == null) {
            Toast.makeText(this, R.string.error_bad_url, Toast.LENGTH_LONG).show()
            return
        }
        prefs().edit()
            .putString(PREF_URL, normalized)
            .putString(PREF_SIZE, selectedSize())
            .apply()
        rememberOrigin(normalized)
        load(panelUrl(normalized))
    }

    private fun load(url: String) {
        setupView.visibility = View.GONE
        webContainer.visibility = View.VISIBLE
        errorView.visibility = View.GONE
        webView.visibility = View.VISIBLE
        progress.visibility = View.VISIBLE
        setFullScreen(true)
        webView.loadUrl(url)
    }

    private fun retry() {
        val saved = savedUrl()
        if (saved == null) showSetup() else load(panelUrl(saved))
    }

    private fun showError(detail: String) {
        errorDetail.text = detail
        errorView.visibility = View.VISIBLE
        webView.visibility = View.INVISIBLE
    }

    /**
     * Accept an http:// or https:// address and turn it into the panel address.
     * A bare host gets http:// added. The URL must have a host, no user name or
     * password, and a valid port. An empty path becomes /panel.
     */
    private fun normalizeBaseUrl(raw: String): String? {
        var text = raw.trim()
        if (text.isEmpty()) return null
        if (!text.contains("://")) text = "http://$text"
        val parsed = try {
            URI(text)
        } catch (_: Exception) {
            return null
        }
        val scheme = parsed.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return null
        if (parsed.host.isNullOrBlank() || parsed.userInfo != null) return null
        if (parsed.port != -1 && (parsed.port < 1 || parsed.port > 65535)) return null
        var path = parsed.path ?: ""
        while (path.length > 1 && path.endsWith("/")) path = path.dropLast(1)
        if (path.isEmpty() || path == "/") path = "/panel"
        return try {
            URI(scheme, null, parsed.host.lowercase(), parsed.port, path, null, null).toString()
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

    // ---- lifecycle -------------------------------------------------------------

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (setupView.visibility == View.VISIBLE) {
            super.onBackPressed()
            return
        }
        // Back leaves the panel and returns to the address and size screen.
        showSetup()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && webContainer.visibility == View.VISIBLE) setFullScreen(true)
    }

    override fun onPause() {
        super.onPause()
        webView.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        if (webContainer.visibility == View.VISIBLE) setFullScreen(true)
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private companion object {
        const val PREFS_NAME = "burrow_panel"
        const val PREF_URL = "panel_url"
        const val PREF_SIZE = "panel_size"
        const val SIZE_AUTO = "auto"
        const val SIZE_SMALL = "small"
        const val SIZE_TV = "tv"
        const val SIZE_IPAD = "ipad"
    }
}
