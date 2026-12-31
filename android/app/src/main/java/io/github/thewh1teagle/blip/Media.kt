package io.github.thewh1teagle.blip

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File

/** Plays one recording at a time. Use it from the main thread. */
class Player {
    /** The id of the file that is playing. */
    val playing = MutableStateFlow<String?>(null)
    private var player: MediaPlayer? = null
    private var onStop: (() -> Unit)? = null

    fun toggle(id: String, file: File, stopped: () -> Unit = {}) {
        val same = playing.value == id
        stop()
        if (same) return
        val new = MediaPlayer()
        try {
            new.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            new.setDataSource(file.path)
            new.setOnCompletionListener { stop() }
            new.setOnErrorListener { _, _, _ -> stop(); true }
            new.prepare()
            new.start()
        } catch (e: Exception) {
            Log.w(TAG, "cannot play: ${e.javaClass.simpleName}")
            new.release()
            return stopped()
        }
        player = new
        onStop = stopped
        playing.value = id
    }

    fun stop() {
        player?.release()
        player = null
        playing.value = null
        onStop?.also { onStop = null }?.invoke()
    }
}

/** A finished voice reply, still unsealed. */
class Recording(val file: File, val ref: VoiceRef)

class Recorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var file: File? = null

    fun start(): Boolean {
        cancel()
        val target = File(context.cacheDir, "voice-${Protocol.newId()}.m4a")
        val new = MediaRecorder(context)
        return try {
            new.setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
            new.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            new.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            new.setAudioSamplingRate(44_100)
            new.setAudioEncodingBitRate(64_000)
            new.setMaxDuration(MAX_MS) // about 5 MB, far below the limit of the relay
            new.setOutputFile(target)
            new.prepare()
            new.start()
            recorder = new
            file = target
            true
        } catch (e: Exception) {
            Log.w(TAG, "cannot record: ${e.javaClass.simpleName}")
            new.release()
            target.delete()
            false
        }
    }

    /** Null if there is nothing usable, for example because it was stopped at once. */
    fun finish(): Recording? {
        val target = file ?: return null
        val ok = runCatching { recorder?.stop() }.isSuccess
        recorder?.release()
        recorder = null
        file = null
        if (!ok || target.length() == 0L) return null.also { target.delete() }
        return Recording(target, VoiceRef(Protocol.newId(), "audio/mp4", Protocol.sha256(target.readBytes())))
    }

    fun cancel() {
        finish()?.file?.delete()
    }

    companion object {
        const val MAX_MS = 10 * 60_000
    }
}
