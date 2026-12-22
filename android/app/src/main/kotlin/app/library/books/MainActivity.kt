package app.library.books

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.GetContent
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.File

/**
 * Shows the web app that is packed inside the APK. This class only adds what a web page
 * cannot do by itself here: open the camera and file picker, save a file, and use the back button.
 */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView

    /** The web page waits for exactly one answer to each file request, including "nothing chosen". */
    private var waiting: ValueCallback<Array<Uri>>? = null
    private var photo: Uri? = null
    private var toSave: String? = null

    private val takePicture = registerForActivityResult(TakePicture()) { taken -> answer(photo.takeIf { taken }) }
    private val pickFile = registerForActivityResult(GetContent()) { answer(it) }
    private val createCsv = registerForActivityResult(CreateDocument("text/csv")) { uri -> save(uri) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Photos left from last time are no longer needed.
        if (savedInstanceState == null) File(cacheDir, PHOTOS).deleteRecursively()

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
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setUpWeb() {
        val assets = WebViewAssetLoader.Builder()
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
                waiting = null
                if (!isFinishing) recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                waiting?.onReceiveValue(null)
                waiting = callback
                val images = params.acceptTypes.any { it.startsWith("image/") }
                try {
                    // File managers label CSV files in many ways, so do not filter other files.
                    if (images && params.isCaptureEnabled) photograph() else pickFile.launch(if (images) "image/*" else "*/*")
                } catch (_: ActivityNotFoundException) {
                    answer(null)
                    say(if (images) "No camera or photo app was found." else "No file app was found.")
                }
                return true
            }
        }
    }

    private fun photograph() {
        if (Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(packageManager) == null) {
            pickFile.launch("image/*")
            return
        }
        val folder = File(cacheDir, PHOTOS).apply { mkdirs() }
        val file = File(folder, "${System.currentTimeMillis()}.jpg")
        photo = FileProvider.getUriForFile(this, "$packageName.photos", file)
        takePicture.launch(photo!!)
    }

    private fun answer(uri: Uri?) {
        waiting?.onReceiveValue(if (uri == null) null else arrayOf(uri))
        waiting = null
    }

    private fun save(uri: Uri?) {
        val text = toSave
        toSave = null
        if (uri == null || text == null) return
        val saved = runCatching {
            contentResolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) }
        }.isSuccess
        say(if (saved) "Backup saved." else "The backup could not be saved. Try another folder.")
    }

    private fun open(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            say("No app was found to open this link.")
        }
    }

    private fun say(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun applyColors() {
        val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val paper = getColor(R.color.paper)
        root.setBackgroundColor(paper)
        web.setBackgroundColor(paper)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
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
        fun saveCsv(name: String, text: String) = runOnUiThread {
            toSave = text
            try {
                createCsv.launch(name)
            } catch (_: ActivityNotFoundException) {
                toSave = null
                say("No file app was found.")
            }
        }
    }

    private companion object {
        const val HOME = "https://appassets.androidplatform.net/index.html"
        const val PHOTOS = "photos"
    }
}
