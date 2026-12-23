package app.library.books

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.util.Log
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.GetContent
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Opens the camera, the file picker and the "save as" screen. Android may close the app while one of those is
 * open, so everything needed to go on afterwards is kept in files and in the saved state, not only in memory.
 * Create it in `onCreate`.
 */
class Phone(private val activity: ComponentActivity, saved: Bundle?, private val onLostPhoto: () -> Unit) {
    /** Gets exactly one answer to each request, including "nothing chosen". */
    private var waiting: ((Uri?) -> Unit)? = null
    private val photos = File(activity.cacheDir, PHOTOS)
    private val backup = File(activity.cacheDir, "backup.csv")
    private var photo: File? = saved?.getString(PHOTO)?.let(::File)
    private val lost = AtomicReference<File?>(saved?.getString(LOST)?.let(::File))

    private val takePicture = activity.registerForActivityResult(TakePicture()) { taken -> photoTaken(taken) }
    private val pickFile = activity.registerForActivityResult(GetContent()) { picked(it) }
    private val createCsv = activity.registerForActivityResult(CreateDocument("text/csv")) { save(it) }

    init {
        // Photos left from last time are no longer needed.
        if (saved == null) photos.deleteRecursively()
    }

    fun saveState(out: Bundle) {
        out.putString(PHOTO, photo?.path)
        out.putString(LOST, lost.get()?.path)
    }

    fun choose(images: Boolean, camera: Boolean, onAnswer: (Uri?) -> Unit) {
        answer(null)
        waiting = onAnswer
        try {
            // File managers label CSV files in many ways, so do not filter other files.
            if (images && camera) photograph() else pickFile.launch(if (images) "image/*" else "*/*")
        } catch (_: ActivityNotFoundException) {
            answer(null)
            say(if (images) "No camera or photo app was found." else "No file app was found.")
        }
    }

    /** The page that asked is gone, so nobody waits for an answer any more. */
    fun forget() {
        waiting = null
    }

    /** The name of a photo that arrived while no page was waiting for it. Gives each photo once. */
    fun takeLostPhoto(): String = lost.getAndSet(null)?.name.orEmpty()

    fun saveCsv(name: String, text: String) {
        try {
            backup.writeText(text)
            createCsv.launch(name)
        } catch (_: ActivityNotFoundException) {
            say("No file app was found.")
        } catch (_: IOException) {
            say("The backup could not be saved. The phone may be full.")
        }
    }

    private fun photograph() {
        if (Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(activity.packageManager) == null) {
            pickFile.launch("image/*")
            return
        }
        photos.mkdirs()
        // The one before may still be read.
        photos.listFiles()?.sortedByDescending { it.name }?.drop(1)?.forEach { it.delete() }
        val file = File(photos, "${System.currentTimeMillis()}.jpg")
        photo = file
        takePicture.launch(share(file))
    }

    private fun share(file: File): Uri = FileProvider.getUriForFile(activity, "${activity.packageName}.photos", file)

    private fun photoTaken(taken: Boolean) {
        val file = photo?.takeIf { taken && it.length() > 0 }
        photo = null
        if (waiting != null) {
            answer(file?.let(::share))
            if (taken && file == null) say("The camera did not save the photo. Take it again.")
        } else if (file != null) {
            lost.set(file)
            onLostPhoto()
        } else if (taken) {
            say("The photo was lost. Take it again.")
        }
    }

    private fun picked(uri: Uri?) {
        if (uri == null) return answer(null)
        if (waiting == null) return say("Android closed the app while you were choosing. Choose the file again.")
        val type = activity.contentResolver.getType(uri).orEmpty()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P || !type.matches(Regex("image/hei[cf].*"))) return answer(uri)
        // Web pages cannot open the format that many phones use for photos.
        thread {
            val copy = runCatching { toJpeg(uri) }.onFailure { Log.w("Phone", "Photo could not be converted", it) }.getOrNull()
            activity.runOnUiThread { answer(copy ?: uri) }
        }
    }

    private fun toJpeg(uri: Uri): Uri {
        val source = ImageDecoder.createSource(activity.contentResolver, uri)
        val picture = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val scale = LONGEST_SIDE.toFloat() / maxOf(info.size.width, info.size.height)
            if (scale < 1) decoder.setTargetSize((info.size.width * scale).toInt(), (info.size.height * scale).toInt())
        }
        photos.mkdirs()
        val file = File(photos, "${System.currentTimeMillis()}.jpg")
        file.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, 92, it) }
        return share(file)
    }

    private fun answer(uri: Uri?) {
        val to = waiting
        waiting = null
        to?.invoke(uri)
    }

    private fun save(uri: Uri?) {
        if (uri != null) {
            val saved = runCatching {
                check(backup.length() > 0)
                activity.contentResolver.openOutputStream(uri, "wt")!!.use { out -> backup.inputStream().use { it.copyTo(out) } }
            }.isSuccess
            say(if (saved) "Backup saved." else "The backup could not be saved. Try again, in another folder.")
        }
        backup.delete()
    }

    fun say(text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    companion object {
        const val PHOTOS = "photos"
        private const val PHOTO = "photo"
        private const val LOST = "lost"
        private const val LONGEST_SIDE = 4000
    }
}
