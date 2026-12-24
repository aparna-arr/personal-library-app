package app.library.books

import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.widget.Button
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import java.security.MessageDigest

/**
 * Debug builds only. Drives `Phone` with plain buttons, for emulators that cannot show a web view:
 * `adb shell am start -n app.library.books/.PhoneTestActivity`, results with `adb logcat -s PhoneTest`.
 */
class PhoneTestActivity : ComponentActivity() {
    private lateinit var phone: Phone

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        log("created, restored=${savedInstanceState != null}")
        phone = Phone(this, savedInstanceState) { log("lost photo ${phone.takeLostPhoto()}") }
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(40, 300, 40, 40) }
        fun button(name: String, onTap: () -> Unit) = list.addView(Button(this).apply { text = name; setOnClickListener { onTap() } })
        button("File") { phone.choose(images = false, camera = false) { show("file", it) } }
        button("Photo") { phone.choose(images = true, camera = false) { show("photo", it) } }
        button("Camera") { phone.choose(images = true, camera = true) { show("camera", it) } }
        button("Save") { phone.saveCsv("my-library-test.csv", "\uFEFFTitle,Author\r\nÉmile,Zola\r\n") }
        val backups = Backups(applicationContext)
        fun backUp() = log("backup ${backups.save("Title,Author\r\nÉmile,Zola\r\n")} last=${backups.last()}")
        button("Automatic backup") { backUp() }
        // For trying many dates in a row: adb shell am start -S -n app.library.books/.PhoneTestActivity --ez backup true
        if (intent.getBooleanExtra("backup", false)) backUp()
        setContentView(list)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        phone.saveState(outState)
    }

    private fun show(what: String, uri: Uri?) {
        val bytes = uri?.let { contentResolver.openInputStream(it)!!.use { s -> s.readBytes() } }
        val hash = bytes?.let { MessageDigest.getInstance("SHA-256").digest(it).joinToString("") { b -> "%02x".format(b) } }
        log("$what $uri ${uri?.let(contentResolver::getType)} ${bytes?.size} bytes $hash")
    }

    private fun log(text: String) = Log.i("PhoneTest", text)
}
