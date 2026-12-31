package io.github.thewh1teagle.blip

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.Log
import kotlinx.coroutines.flow.update
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File
import java.util.Collections
import java.util.concurrent.Executors

/** Images and recordings. They travel beside the messages, sealed the same way. */
class Files(private val app: App) {
    private val pool = Executors.newFixedThreadPool(2)
    private val loading: MutableSet<String> = Collections.synchronizedSet(HashSet())

    /** Something is downloading. An upload counts as work of its connection. */
    val busy get() = loading.isNotEmpty()

    fun fetchMissing(pairing: Pairing) = app.store.active().filter { it.room == pairing.room }.forEach { fetch(pairing, it) }

    fun fetch(pairing: Pairing, m: Message) {
        for (ref in m.ask.images + m.ask.audio) {
            val file = app.store.file(m.room, ref)
            if (file.exists() || !loading.add(ref.blob)) continue
            pool.execute {
                val ok = attempt { download(pairing, ref, file) }
                loading -= ref.blob
                app.engine.post {
                    if (!ok) return@post
                    app.store.revision.update { it + 1 }
                    app.store.message(m.room, m.id)?.let { app.notifier.refresh(it) }
                }
            }
        }
    }

    /** [done] runs on the thread of the engine. */
    fun upload(pairing: Pairing, out: Outgoing, done: (Boolean) -> Unit) = pool.execute {
        val ok = attempt {
            val request = request(pairing, out.blob!!).put(out.file!!.asRequestBody()).build()
            app.engine.http.newCall(request).execute().use {
                // 409: an earlier attempt arrived although its answer was lost.
                check(it.isSuccessful || it.code == 409) { "HTTP ${it.code}" }
            }
            out.file.delete()
        }
        app.engine.post { done(ok) }
    }

    private fun download(pairing: Pairing, ref: FileRef, file: File) {
        val sealed = app.engine.http.newCall(request(pairing, ref.blob).build()).execute().use {
            check(it.isSuccessful) { "HTTP ${it.code}" }
            val source = it.body.source()
            check(!source.request(Protocol.MAX_BLOB + 1L)) { "too big" }
            source.readByteArray()
        }
        val part = File(file.path + ".part")
        part.writeBytes(Protocol.open(pairing.keys, Protocol.Direction.HostToPhone, pairing.room, ref.blob, sealed))
        check(part.renameTo(file))
    }

    private fun request(pairing: Pairing, blob: String) =
        Request.Builder().url("${pairing.relay}/v1/blob/${pairing.room}/$blob").header("Authorization", "Bearer ${pairing.keys.token}")

    private fun attempt(block: () -> Unit): Boolean {
        repeat(3) { n ->
            try {
                app.engine.hold(45_000)
                block()
                return true
            } catch (e: Exception) {
                Log.w(TAG, "a file failed: ${e.javaClass.simpleName}")
                if (n < 2) Thread.sleep(1000L shl n)
            }
        }
        return false
    }
}

/** Decodes an image at most [max] pixels wide and high. Null if it is not there yet or broken. */
fun decodeImage(file: File, max: Int): Bitmap? = if (!file.exists()) null else runCatching {
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val scale = max.toFloat() / maxOf(info.size.width, info.size.height)
        if (scale < 1) decoder.setTargetSize(maxOf(1, (info.size.width * scale).toInt()), maxOf(1, (info.size.height * scale).toInt()))
    }
}.getOrNull()
