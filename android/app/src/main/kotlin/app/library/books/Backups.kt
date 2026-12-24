package app.library.books

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore.Downloads
import android.util.Log
import androidx.annotation.RequiresApi
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** One automatic backup. `time` is in milliseconds. */
data class Copy<T>(val file: T, val time: Long)

private const val WEEK = 7L * 24 * 60 * 60 * 1000

/**
 * Which copies to remove once a new one is written. The new one takes the place of the newest, unless that is a
 * week or more newer than the one before it. So at most three stay, and a mistake can be undone from an older one.
 */
fun <T> outdated(copies: List<Copy<T>>): List<Copy<T>> {
    val byAge = copies.sortedByDescending { it.time }
    val replaced = if (byAge.size > 1 && byAge[0].time - byAge[1].time < WEEK) byAge.take(1) else emptyList()
    return replaced + (byAge - replaced.toSet()).drop(2)
}

/**
 * Backups made without asking. They go to the Download folder, where they stay when the app is removed.
 * Before Android 10 that needs a permission, so there they go to the folder of the app itself.
 */
class Backups(private val context: Context) {
    fun last(): Long = runCatching { if (shared) sharedCopies().maxOfOrNull { it.time } else ownCopies().maxOfOrNull { it.time } }.getOrNull() ?: 0

    @Synchronized
    fun save(text: String): Boolean = runCatching {
        val name = PREFIX + SimpleDateFormat("yyyy-MM-dd-HHmmss", Locale.US).format(Date()) + ".csv"
        if (shared) saveShared(name, text) else saveOwn(name, text)
    }.onFailure { Log.w("Backups", "Backup failed", it) }.isSuccess

    private val shared = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** Only copies that this app made are listed, so other files in the folder are never removed. */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun sharedCopies(): List<Copy<Uri>> {
        val columns = arrayOf(Downloads._ID, Downloads.DATE_MODIFIED)
        val where = "${Downloads.RELATIVE_PATH} = ? AND ${Downloads.DISPLAY_NAME} LIKE ?"
        return context.contentResolver.query(Downloads.EXTERNAL_CONTENT_URI, columns, where, arrayOf(FOLDER, "$PREFIX%"), null)!!.use { rows ->
            generateSequence { rows.takeIf { it.moveToNext() } }
                .map { Copy(ContentUris.withAppendedId(Downloads.EXTERNAL_CONTENT_URI, it.getLong(0)), it.getLong(1) * 1000) }
                .toList()
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveShared(name: String, text: String) {
        val files = context.contentResolver
        val old = sharedCopies()
        val values = ContentValues().apply {
            put(Downloads.DISPLAY_NAME, name)
            put(Downloads.MIME_TYPE, "text/csv")
            put(Downloads.RELATIVE_PATH, FOLDER)
            put(Downloads.IS_PENDING, 1)
        }
        val uri = files.insert(Downloads.EXTERNAL_CONTENT_URI, values)!!
        try {
            files.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) }
            files.update(uri, ContentValues().apply { put(Downloads.IS_PENDING, 0) }, null, null)
        } catch (error: Exception) {
            files.delete(uri, null, null)
            throw error
        }
        // Old copies go only once the new one is safely there.
        for (copy in outdated(old)) files.delete(copy.file, null, null)
    }

    private fun folder() = File(context.getExternalFilesDir(null) ?: context.filesDir, "Backups").apply { mkdirs() }

    private fun ownCopies() = folder().listFiles { f -> f.name.startsWith(PREFIX) }.orEmpty().map { Copy(it, it.lastModified()) }

    private fun saveOwn(name: String, text: String) {
        val old = ownCopies()
        val part = File(folder(), "part")
        part.writeText(text)
        check(part.renameTo(File(folder(), name)))
        for (copy in outdated(old)) copy.file.delete()
    }

    private companion object {
        val FOLDER = "${Environment.DIRECTORY_DOWNLOADS}/My Library/"
        const val PREFIX = "my-library-auto-"
    }
}
