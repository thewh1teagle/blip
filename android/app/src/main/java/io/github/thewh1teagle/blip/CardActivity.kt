package io.github.thewh1teagle.blip

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import io.github.thewh1teagle.blip.ui.BlipTheme
import io.github.thewh1teagle.blip.ui.Card
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One message over whatever is on the screen. It closes after the answer. */
class CardActivity : ComponentActivity() {
    private var target by mutableStateOf<Pair<String, String>?>(null)
    private var problem by mutableStateOf<String?>(null)
    private var sending by mutableStateOf(false)
    private var cancelPrompt: CancellationSignal? = null
    val recorder by lazy { Recorder(this) }

    override fun attachBaseContext(base: Context) = super.attachBaseContext(base.inAppLanguage())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.setHideOverlayWindows(true) // nothing may cover the text that is being answered
        read(intent, fresh = savedInstanceState == null)
        setContent {
            BlipTheme {
                val revision by app.store.revision.collectAsState()
                val now = target
                key(now) {
                    val message by produceState<Message?>(null, revision) {
                        value = withContext(Dispatchers.IO) { now?.let { (room, id) -> app.store.message(room, id) } }
                    }
                    message?.let { Card(it, this, problem, sending) }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        cancelPrompt?.cancel()
        read(intent, fresh = true)
    }

    private fun read(intent: Intent, fresh: Boolean) {
        val room = intent.getStringExtra(LinkService.EXTRA_ROOM)
        val id = intent.getStringExtra(LinkService.EXTRA_ID)
        val message = if (room != null && id != null) app.store.message(room, id) else null
        if (message == null) return finish()
        problem = null
        sending = false
        target = room!! to id!!
        if (fresh) message.ask.allLinks.getOrNull(intent.getIntExtra(EXTRA_LINK, -1))?.let {
            // A question still waits for its answer, and other links may still be wanted.
            if (!message.ask.isQuestion && message.ask.allLinks.size == 1) app.notifier.remove(message)
            openLink(it.url)
            finish()
        }
    }

    /** Only ever called from a tap. */
    fun openLink(link: String) {
        if (!isSafeLink(link)) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.cannot_open, Toast.LENGTH_LONG).show()
        } catch (_: SecurityException) {
            Toast.makeText(this, R.string.cannot_open, Toast.LENGTH_LONG).show()
        }
    }

    fun submit(m: Message, label: String, reply: Reply, voice: Recording? = null) {
        if (sending) return
        problem = null
        if (!m.ask.confirm) return send(m, reply, voice) { Keys.sign(m.room, it) }

        val signature = Keys.confirmSignature(m.room)
        if (signature == null) {
            problem = getString(R.string.confirm_no_key)
            return
        }
        sending = true
        val prompt = BiometricPrompt.Builder(this)
            .setTitle(getString(R.string.confirm_title, label))
            .setSubtitle(m.computer)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButton(getString(R.string.cancel), mainExecutor) { _, _ -> notConfirmed() }
            .build()
        val cancel = CancellationSignal().also { cancelPrompt = it }
        prompt.authenticate(BiometricPrompt.CryptoObject(signature), cancel, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                if (target != m.room to m.id) return
                val unlocked = result.cryptoObject?.signature ?: return notConfirmed()
                send(m, reply, voice) { text -> unlocked.update(text.toByteArray()); unlocked.sign() }
            }

            override fun onAuthenticationError(code: Int, message: CharSequence?) = notConfirmed()
        })
    }

    private fun notConfirmed() {
        sending = false
        problem = getString(R.string.confirm_failed)
    }

    private fun send(m: Message, reply: Reply, voice: Recording?, sign: (String) -> ByteArray) {
        sending = true
        lifecycleScope.launch {
            val done = withContext(Dispatchers.IO) { runCatching { app.answer(m, reply, voice, sign) } }
            sending = false
            if (done.getOrDefault(false)) finish()
            else if (done.isFailure) problem = getString(R.string.confirm_failed)
            else app.engine.sync() // too late: the card shows that the question is closed
        }
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) app.player.stop()
    }

    override fun onDestroy() {
        recorder.cancel()
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_LINK = "link"
        const val MICROPHONE = Manifest.permission.RECORD_AUDIO

        /** With [link], the number of a link, it opens that one instead of the card. */
        fun intent(context: Context, m: Message, link: Int? = null): Intent = Intent(context, CardActivity::class.java)
            .putExtra(LinkService.EXTRA_ROOM, m.room).putExtra(LinkService.EXTRA_ID, m.id).putExtra(EXTRA_LINK, link ?: -1)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
