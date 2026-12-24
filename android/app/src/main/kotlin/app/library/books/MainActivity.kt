package app.library.books

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import java.io.File

/**
 * Shows the web app that is packed inside the APK. This class only adds what a web page
 * cannot do by itself here: open the camera and file picker, save a file, and use the back button.
 */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView

    private lateinit var phone: Phone
    private val backups by lazy { Backups(applicationContext) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        phone = Phone(this, savedInstanceState) {
            if (::web.isInitialized) web.evaluateJavascript("window.photoArrived && window.photoArrived()", null)
        }

        web = WebView(this)
        root = FrameLayout(this).apply { addView(web) }
        setContentView(root)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        applyColors()
        setUpWeb()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.goBack ? window.goBack() : false") { handled ->
                    if (handled != "true") moveTaskToBack(true)
                }
            }
        })
        web.loadUrl(HOME)
        warnAboutOldWebView()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        phone.saveState(outState)
    }

    /** Going from light to dark in the evening must not restart the page in the middle of an import. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyColors()
        web.evaluateJavascript("document.documentElement.style.colorScheme = '${if (isDark()) "dark" else "light"}'", null)
    }

    /** The page needs features that phones without updates since early 2023 lack. */
    private fun warnAboutOldWebView() {
        val version = WebViewCompat.getCurrentWebViewPackage(this)?.versionName?.substringBefore('.')?.toIntOrNull() ?: return
        if (version >= OLDEST_WEB_VIEW) return
        AlertDialog.Builder(this)
            .setMessage("This phone has an old version of Android System WebView, so parts of My Library may not work. Update it in the Play Store.")
            .setPositiveButton("Open Play Store") { _, _ -> open(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview"))) }
            .setNegativeButton("Not now", null)
            .show()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setUpWeb() {
        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/${Phone.PHOTOS}/", WebViewAssetLoader.InternalStoragePathHandler(this, File(cacheDir, Phone.PHOTOS).apply { mkdirs() }))
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        web.addJavascriptInterface(Bridge(), "AndroidApp")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                assets.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == Uri.parse(HOME).host) return false
                // Only this app's own pages may run in here. Links open in the browser.
                open(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // Android may stop the page to free memory, for example while the camera is open. Start it again
                // instead of letting the whole app close. The library is already saved.
                phone.forget()
                val now = SystemClock.elapsedRealtime()
                val again = now - lastStop < 20_000
                lastStop = now
                if (again) phone.say("My Library keeps stopping. Close other apps, or update Android System WebView, and open it again.")
                if (again) finish() else if (!isFinishing) recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                val images = params.acceptTypes.any { it.startsWith("image/") }
                phone.choose(images, params.isCaptureEnabled) { uri -> callback.onReceiveValue(uri?.let { arrayOf(it) }) }
                return true
            }
        }
    }

    private fun open(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            phone.say("No app was found to open this link.")
        }
    }

    private fun isDark() = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    private fun applyColors() {
        val paper = getColor(R.color.paper)
        root.setBackgroundColor(paper)
        web.setBackgroundColor(paper)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !isDark()
            isAppearanceLightNavigationBars = !isDark()
        }
    }

    override fun onDestroy() {
        root.removeAllViews()
        web.destroy()
        super.onDestroy()
    }

    /** Called from the web app. Runs on a background thread. */
    private inner class Bridge {
        @JavascriptInterface
        fun saveCsv(name: String, text: String) = runOnUiThread { phone.saveCsv(name, text) }

        @JavascriptInterface
        fun autoBackup(text: String): Boolean = backups.save(text)

        @JavascriptInterface
        fun lastBackup(): Double = backups.last().toDouble()

        @JavascriptInterface
        fun lostPhoto(): String = phone.takeLostPhoto().let { if (it.isEmpty()) "" else "$ORIGIN/${Phone.PHOTOS}/$it" }

        @JavascriptInterface
        fun version(): String = packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()
    }

    private companion object {
        const val ORIGIN = "https://appassets.androidplatform.net"
        const val HOME = "$ORIGIN/index.html"

        /** The first version with everything that the page uses. */
        const val OLDEST_WEB_VIEW = 111

        /** When the page last stopped, to notice when it does so over and over. */
        var lastStop = -60_000L
    }
}
