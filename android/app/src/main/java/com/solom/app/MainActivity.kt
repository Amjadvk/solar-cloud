package com.solom.app

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

// Solom for Android: the same Solom web app, full screen, plus what a web page can't do on its own:
// the Android back button, a PDF picker, opening bill PDFs in the phone's PDF app, status-bar icons
// that suit the sky, and the home-screen widget (LiveWidget).
class MainActivity : ComponentActivity() {
    companion object {
        val HOME: String = BuildConfig.HOME
        val HOST: String = Uri.parse(HOME).host ?: ""
    }

    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var filePick: ValueCallback<Array<Uri>>? = null
    private var insetsJs = ""

    private val pickPdf = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        filePick?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        filePick = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        web = WebView(this)
        web.setBackgroundColor(if (isDark()) Color.BLACK else Color.rgb(0xf2, 0xf2, 0xf7))
        // The status bar sits above the page, on a strip painted the page's theme-color (the sky on
        // Today), as on iPhone; the page itself draws down behind the navigation bar.
        root = FrameLayout(this).apply { setBackgroundColor(if (isDark()) Color.BLACK else Color.rgb(0xf2, 0xf2, 0xf7)) }
        root.addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            setSupportZoom(false)
            builtInZoomControls = false
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = "$userAgentString SolomApp/1"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        web.addJavascriptInterface(Bridge(), "SolomNative")

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val u = req.url
                if (u.host == HOST && u.scheme == Uri.parse(HOME).scheme) {
                    if (u.path?.startsWith("/api/bills/pdf") == true) { openPdf(u); return true }
                    return false
                }
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: ActivityNotFoundException) {}
                return true
            }
            override fun onPageFinished(view: WebView, url: String?) {
                if (insetsJs.isNotEmpty()) view.evaluateJavascript(insetsJs, null)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                filePick?.onReceiveValue(null)
                filePick = cb
                return try { pickPdf.launch(arrayOf("application/pdf")); true } catch (_: ActivityNotFoundException) { filePick = null; false }
            }
        }
        web.setDownloadListener { url, _, _, mime, _ ->
            if (mime == "application/pdf" || url.contains("/api/bills/pdf")) openPdf(Uri.parse(url))
        }

        // The page learns the navigation bar's height through CSS variables (--safe-bottom and
        // friends in app.css); the status bar's height is kept off the page by the strip above.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, ins ->
            val i = ins.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val d = resources.displayMetrics.density
            root.setPadding(0, i.top, 0, 0)
            insetsJs = "(()=>{const s=document.documentElement.style;" +
                "s.setProperty('--safe-top','0px');s.setProperty('--safe-bottom','${i.bottom / d}px');" +
                "s.setProperty('--safe-left','${i.left / d}px');s.setProperty('--safe-right','${i.right / d}px')})()"
            web.evaluateJavascript(insetsJs, null)
            ins
        }
        WindowCompat.getInsetsController(window, web).apply {
            isAppearanceLightStatusBars = !isDark()
            isAppearanceLightNavigationBars = !isDark()
        }

        // Back: close what's open, then go to Today, then leave (window.solomBack in app.js)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.solomBack ? solomBack() : null") { r ->
                    when {
                        r == "true" -> {}
                        r == "null" && web.canGoBack() -> web.goBack()
                        else -> { isEnabled = false; onBackPressedDispatcher.onBackPressed(); isEnabled = true }
                    }
                }
            }
        })

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl(HOME)
    }

    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); web.saveState(out) }
    override fun onResume() { super.onResume(); web.onResume() }
    override fun onPause() {
        web.onPause()
        CookieManager.getInstance().flush()
        LiveWidget.refresh(this) // the widget picks up the sign-in and the latest numbers
        super.onPause()
    }

    private fun isDark() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES

    // Android's web view can't show PDFs, so a bill PDF is downloaded (with the app's sign-in) and
    // handed to whichever PDF app the phone has.
    private fun openPdf(u: Uri) {
        Toast.makeText(this, "Opening the bill…", Toast.LENGTH_SHORT).show()
        Thread {
            try {
                val c = URL(u.toString()).openConnection() as HttpURLConnection
                CookieManager.getInstance().getCookie(u.toString())?.let { c.setRequestProperty("Cookie", it) }
                c.setRequestProperty("User-Agent", web.settings.userAgentString)
                if (c.responseCode != 200) throw Exception("HTTP ${c.responseCode}")
                val dir = File(cacheDir, "bills").apply { mkdirs() }
                val name = "kseb-${u.getQueryParameter("month") ?: "bill"}.pdf".replace(Regex("[^A-Za-z0-9._-]"), "")
                val f = File(dir, name)
                c.inputStream.use { inp -> f.outputStream().use { inp.copyTo(it) } }
                val uri = FileProvider.getUriForFile(this, "$packageName.files", f)
                runOnUiThread {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/pdf")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    } catch (_: ActivityNotFoundException) {
                        Toast.makeText(this, "No app on this phone opens PDFs", Toast.LENGTH_LONG).show()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { Toast.makeText(this, "Couldn't open the bill", Toast.LENGTH_LONG).show() }
            }
        }.start()
    }

    // Called from app.js. Only takes a colour string; nothing else is exposed to the page.
    inner class Bridge {
        @JavascriptInterface
        fun statusBar(css: String) {
            val rgb = Regex("\\d+").findAll(css).map { it.value.toInt() }.toList().takeIf { css.startsWith("rgb") && it.size >= 3 }
                ?: css.removePrefix("#").takeIf { it.length == 6 }?.chunked(2)?.map { it.toInt(16) }
                ?: return
            val lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255
            runOnUiThread {
                root.setBackgroundColor(Color.rgb(rgb[0], rgb[1], rgb[2]))
                WindowCompat.getInsetsController(window, web).isAppearanceLightStatusBars = lum > 0.6
            }
        }
    }
}
