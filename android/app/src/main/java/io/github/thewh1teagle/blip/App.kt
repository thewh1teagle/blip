package io.github.thewh1teagle.blip

import android.app.Application
import android.content.Context
import android.os.Build
import android.provider.Settings
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File
import java.security.interfaces.ECPublicKey

class App : Application() {
    lateinit var store: Store
    lateinit var notifier: Notifier
    lateinit var engine: Engine
    val prefs by lazy { Prefs(this) }
    val player by lazy { Player() }

    /** A pairing link that waits for the user's yes. It stays in memory: it contains the key. */
    val pendingLink = MutableStateFlow<PendingLink?>(null)

    /** For texts outside the screens: notifications follow the language of the app too. */
    lateinit var local: Context
        private set

    override fun onCreate() {
        super.onCreate()
        local = inAppLanguage()
        store = Store(this)
        notifier = Notifier(this)
        engine = Engine(this)
    }

    fun setLanguage(tag: String) {
        prefs.language = tag
        local = inAppLanguage()
        notifier.createChannels()
        if (store.pairings().isNotEmpty()) notifier.updateService(engine.state.value.values)
    }

    /**
     * Makes the keys, and queues the message that gives them to the computer. The session keys can be derived at once, so
     * neither the key from the QR nor our half of the key agreement is ever written to the disk.
     */
    @Synchronized
    fun pair(link: PairingLink) {
        if (store.pairing(link.room) == null) {
            val name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
            val own = Ecdh.newKeyPair()
            val session = Protocol.sessionKeys(Ecdh.shared(own.private, link.ecdh), link.key)
            val pairing = Protocol.pairingKeys(link.key)
            val plain = Protocol.paired(
                name, Ecdh.encode(own.public as ECPublicKey), Keys.createSigningKey(link.room), Keys.createConfirmKey(this, link.room),
            )
            val id = Protocol.newId()
            val body = Protocol.b64(Protocol.seal(pairing, Protocol.Direction.PhoneToHost, link.room, id, plain))
            store.addPairing(link, session, pairing.token, Outgoing(id, System.currentTimeMillis() + Protocol.DAY, body))
        }
        LinkService.start(this)
        engine.sync()
    }

    fun unpair(room: String) {
        store.active().filter { it.room == room }.forEach { notifier.remove(it) }
        store.removePairing(room)
        Keys.delete(room)
        engine.sync()
        if (store.pairings().isEmpty()) LinkService.stop(this)
    }

    /**
     * Answers a question with what the user chose. [sign] gets the exact text to sign.
     * False if the question is closed: then nothing is sent.
     */
    fun answer(m: Message, reply: Reply, voice: Recording? = null, sign: (String) -> ByteArray = { Keys.sign(m.room, it) }): Boolean {
        val pairing = store.pairing(m.room) ?: return false
        if (!m.canAnswer) return false
        val direction = Protocol.Direction.PhoneToHost
        val file = voice?.let {
            val sealed = Protocol.seal(pairing.keys, direction, m.room, it.ref.blob, it.file.readBytes())
            File(filesDir, "out").apply { mkdirs() }.resolve(it.ref.blob).apply { writeBytes(sealed) }
        }
        val signed = Protocol.signed(m.id, m.plain, m.ask, reply, voice?.ref, System.currentTimeMillis())
        val id = Protocol.newId()
        val body = Protocol.seal(pairing.keys, direction, m.room, id, Protocol.answer(signed, sign(signed)))
        val done = store.answer(m, summary(m.ask, reply, voice != null), Outgoing(id, m.exp, Protocol.b64(body), voice?.ref?.blob, file))
        if (done) engine.flush(m.room) else file?.delete()
        store.message(m.room, m.id)?.let { notifier.update(it) }
        return done
    }

    private fun summary(ask: Ask, reply: Reply, voice: Boolean): String {
        val parts = reply.choices.filter { it != Ask.OTHER }.map(local::choiceLabel) + listOfNotNull(reply.text.ifEmpty { null }, local.getString(R.string.voice_reply).takeIf { voice })
        return parts.joinToString(", ").ifEmpty { local.getString(R.string.none_chosen) }
    }
}

/** A new object for every tap, so that a second tap on the same link is noticed too. [link] is null if it is broken. */
class PendingLink(val link: PairingLink?)

val Context.app get() = applicationContext as App

class Prefs(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    /** A code of [LANGUAGES]. Null: that of the phone. */
    var language: String?
        get() = prefs.getString("language", null)
        set(v) = prefs.edit().putString("language", v).apply()

    /** The first-run steps are done. */
    var ready: Boolean
        get() = prefs.getBoolean("ready", false)
        set(v) = prefs.edit().putBoolean("ready", v).apply()
}
