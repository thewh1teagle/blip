package io.github.thewh1teagle.blip.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.util.Log
import io.github.thewh1teagle.blip.BuildConfig
import io.github.thewh1teagle.blip.app
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.DigestInputStream
import java.security.MessageDigest
import kotlin.concurrent.thread
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject

enum class Step { Current, Available, Downloading, Ready, Installing }

/** [on]: null until the user was asked. [allowed]: Android lets the app install updates. [version]: the newer one. */
data class UpdateState(val on: Boolean?, val allowed: Boolean, val step: Step = Step.Current, val version: String = "", val progress: Float = 0f)

/**
 * Keeps the app up to date from its GitHub releases. When the app is opened, on Wi-Fi, it downloads a newer version, and one
 * press installs it. Android itself refuses an update that is not signed with the same key.
 */
class Updater private constructor(private val context: Context) {
    companion object {
        private const val TAG = "BlipUpdate"
        private const val HOUR = 3600_000L
        @android.annotation.SuppressLint("StaticFieldLeak") // the application context
        private var instance: Updater? = null
        @Synchronized fun get(c: Context) = instance ?: Updater(c.applicationContext).also { instance = it }
    }

    private class Release(val version: String, val url: String, val sha256: String, val size: Long)

    private val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val file = File(context.filesDir, "update.apk")
    private val ui = MutableStateFlow(UpdateState(if (prefs.contains("on")) prefs.getBoolean("on", false) else null, allowed()))
    val state: StateFlow<UpdateState> = ui

    /** Debug builds point this at a test server. */
    @Volatile var source = "https://api.github.com/repos/thewh1teagle/blip/releases/latest"
    @Volatile var visible = false
        private set

    private fun allowed() = context.packageManager.canRequestPackageInstalls()

    fun turn(on: Boolean) {
        prefs.edit().putBoolean("on", on).remove("wanted").apply()
        ui.update { it.copy(on = on, allowed = allowed()) }
        if (on) look()
    }

    /** The user goes to Android's page to allow it. Android may close the app there, so this is remembered. */
    fun want() = prefs.edit().putBoolean("wanted", true).commit()

    fun shown() {
        visible = true
        ui.update { it.copy(allowed = allowed()) }
        if (ui.value.allowed && prefs.getBoolean("wanted", false)) turn(true)
        else if (ui.value.on == true && (System.currentTimeMillis() - prefs.getLong("checked", 0) > HOUR || (ui.value.step == Step.Current && file.exists()))) look()
    }

    fun hidden() { visible = false }

    /** [anyNetwork]: the user asked for it, so mobile data is fine too. */
    fun look(anyNetwork: Boolean = false) { thread(name = "update") { fetch(anyNetwork) } }

    /** Finds a newer version and downloads it. Blocks. */
    @Synchronized fun fetch(anyNetwork: Boolean = false) {
        if (ui.value.step == Step.Installing) return
        try {
            val r = latest()
            prefs.edit().putLong("checked", System.currentTimeMillis()).apply()
            if (r == null) { file.delete(); ui.update { it.copy(step = Step.Current) }; return }
            if (!file.exists() || hash(file) != r.sha256) {
                ui.update { it.copy(step = Step.Available, version = r.version) }
                if (!anyNetwork && context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered) return
                ui.update { it.copy(step = Step.Downloading, progress = 0f) }
                download(r)
            }
            check(newer(file)) { "not a newer Blip" }
            ui.update { it.copy(step = Step.Ready, version = r.version) }
        } catch (e: Exception) { // offline, or GitHub is: next time
            Log.w(TAG, "update: $e")
            ui.update { it.copy(step = if (it.step == Step.Downloading) Step.Available else it.step) }
        }
    }

    private fun connect(url: String) = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000; readTimeout = 30_000
        setRequestProperty("User-Agent", "Blip")
        if (responseCode != 200) throw IOException("HTTP $responseCode").also { disconnect() }
    }

    private fun latest(): Release? {
        val o = connect(source).run { try { JSONObject(inputStream.bufferedReader().readText()) } finally { disconnect() } }
        val version = o.getString("tag_name").removePrefix("v")
        fun parts(v: String) = v.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
        val (a, b) = parts(version) to parts(BuildConfig.VERSION_NAME)
        val difference = (0 until maxOf(a.size, b.size)).map { a.getOrElse(it) { 0 } - b.getOrElse(it) { 0 } }.firstOrNull { it != 0 } ?: 0
        if (difference <= 0) return null
        val assets = o.getJSONArray("assets")
        val apk = (0 until assets.length()).map(assets::getJSONObject).firstOrNull { it.getString("name") == "blip.apk" } ?: return null
        return Release(version, apk.getString("browser_download_url"), apk.getString("digest").removePrefix("sha256:"), apk.getLong("size"))
    }

    private fun download(r: Release) {
        val part = File(context.filesDir, "update.part")
        val c = connect(r.url)
        try {
            var at = 0L
            c.inputStream.use { i -> part.outputStream().use { o ->
                val b = ByteArray(1 shl 16)
                while (true) {
                    val n = i.read(b); if (n < 0) break
                    o.write(b, 0, n); at += n
                    if (at > r.size) throw IOException("larger than announced")
                    ui.update { it.copy(progress = at.toFloat() / r.size) }
                }
            } }
        } finally { c.disconnect() }
        if (hash(part) != r.sha256) { part.delete(); throw IOException("checksum mismatch") }
        if (!part.renameTo(file)) throw IOException("cannot save")
    }

    private fun hash(f: File): String {
        val d = MessageDigest.getInstance("SHA-256")
        DigestInputStream(f.inputStream(), d).use { s -> val b = ByteArray(1 shl 18); while (s.read(b) >= 0) Unit }
        return d.digest().joinToString("") { "%02x".format(it) }
    }

    private fun newer(apk: File) = context.packageManager.getPackageArchiveInfo(apk.path, 0)
        ?.let { it.packageName == context.packageName && it.longVersionCode > BuildConfig.VERSION_CODE } == true

    /**
     * Android closes the app while it is replaced, so a notification leads back. [UpdateReceiver] starts the connection again.
     * While a question waits for an answer nothing is installed: its buttons would be dead for a moment.
     */
    fun install() {
        if (ui.value.step != Step.Ready || questionWaits()) return
        ui.update { it.copy(step = Step.Installing) }
        thread(name = "install") {
            try {
                prefs.edit().putBoolean("asked", true).commit()
                val installer = context.packageManager.packageInstaller
                installer.mySessions.forEach { installer.abandonSession(it.sessionId) } // left over from an interrupted try
                val id = installer.createSession(PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                    setSize(file.length())
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                })
                installer.openSession(id).use { s ->
                    s.openWrite("blip.apk", 0, file.length()).use { o -> file.inputStream().use { it.copyTo(o, 1 shl 16) }; s.fsync(o) }
                    if (questionWaits()) { s.abandon(); return@thread failed("a question is waiting") }
                    val result = Intent(context, UpdateReceiver::class.java).setAction(UpdateReceiver.RESULT)
                    s.commit(PendingIntent.getBroadcast(context, id, result, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE).intentSender)
                }
            } catch (e: Exception) { failed(e.toString()) }
        }
    }

    private fun questionWaits() = context.app.store.hasOpenQuestion()

    fun failed(why: String?) {
        Log.w(TAG, "install: $why")
        prefs.edit().remove("asked").apply()
        ui.update { it.copy(step = if (file.exists()) Step.Ready else Step.Available) }
    }

    /** The new version runs for the first time. True: it came from the button here. */
    fun installed(): Boolean {
        file.delete()
        return prefs.getBoolean("asked", false).also { prefs.edit().remove("asked").apply() }
    }
}
