package io.github.thewh1teagle.blip

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** The wire format of docs/protocol.md, without anything from Android, so that plain unit tests cover it. */
object Protocol {
    const val DAY = 24 * 3600 * 1000L
    const val MAX_AGE = 7 * DAY
    const val MAX_BLOB = 10 * 1024 * 1024
    private const val NONCE = 12
    private const val TAG = 16
    private val ID = Regex("[A-Za-z0-9_-]{8,64}")

    enum class Direction(val tag: String) { HostToPhone("h2p"), PhoneToHost("p2h") }

    class Keys(val token: String, private val h2p: ByteArray, private val p2h: ByteArray) {
        operator fun get(direction: Direction) = if (direction == Direction.HostToPhone) h2p else p2h

        fun encode(): ByteArray = unb64(token) + h2p + p2h

        companion object {
            fun decode(data: ByteArray) = Keys(b64(data.copyOf(32)), data.copyOfRange(32, 64), data.copyOfRange(64, 96))
        }
    }

    fun b64(data: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(data)
    fun unb64(text: String): ByteArray = Base64.getUrlDecoder().decode(text)
    fun sha256(data: ByteArray): String = b64(MessageDigest.getInstance("SHA-256").digest(data))
    fun random(size: Int) = ByteArray(size).also { SecureRandom().nextBytes(it) }
    fun newId(): String = b64(random(16))
    fun isId(id: String) = ID.matches(id)

    /** The keys that only protect the pairing itself. Whoever saw the QR has them too. */
    fun pairingKeys(key: ByteArray) = derive(key, ByteArray(32))

    /** The keys for everything after it. [shared] is the secret of ECDH, [key] the one from the QR. */
    fun sessionKeys(shared: ByteArray, key: ByteArray) = derive(shared, key)

    /** HKDF-SHA256 with 32 bytes of output, which is a single round. */
    private fun derive(input: ByteArray, salt: ByteArray): Keys {
        require(input.size == 32 && salt.size == 32)
        fun hmac(k: ByteArray, data: ByteArray) =
            Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(k, "HmacSHA256")); doFinal(data) }
        val prk = hmac(salt, input)
        fun expand(info: String) = hmac(prk, info.toByteArray() + 1)
        return Keys(b64(expand("blip/auth")), expand("blip/h2p"), expand("blip/p2h"))
    }

    /** Nonce, ciphertext and tag. The nonce is a parameter only for the test vectors. */
    fun seal(keys: Keys, direction: Direction, room: String, id: String, plain: ByteArray, nonce: ByteArray = random(NONCE)): ByteArray =
        nonce + cipher(Cipher.ENCRYPT_MODE, keys, direction, room, id, nonce).doFinal(plain)

    /** Throws if the data was not sealed with this key for this room, id and direction. */
    fun open(keys: Keys, direction: Direction, room: String, id: String, sealed: ByteArray): ByteArray {
        require(sealed.size >= NONCE + TAG)
        val nonce = sealed.copyOf(NONCE)
        return cipher(Cipher.DECRYPT_MODE, keys, direction, room, id, nonce).doFinal(sealed, NONCE, sealed.size - NONCE)
    }

    private fun cipher(mode: Int, keys: Keys, direction: Direction, room: String, id: String, nonce: ByteArray): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(keys[direction], "AES"), GCMParameterSpec(TAG * 8, nonce))
            updateAAD("$room|$id|${direction.tag}".toByteArray())
        }

    fun paired(name: String, ecdh: ByteArray, key: ByteArray, confirmKey: ByteArray): ByteArray = JSONObject()
        .put("kind", "paired").put("name", name).put("ecdh", b64(ecdh)).put("key", b64(key)).put("confirmKey", b64(confirmKey))
        .toString().toByteArray()

    fun answer(signed: String, signature: ByteArray): ByteArray = JSONObject()
        .put("kind", "answer").put("signed", signed).put("sig", b64(signature))
        .toString().toByteArray()

    /** The string that is signed exactly as it is. [question] is the decrypted question, byte for byte. */
    fun signed(req: String, question: ByteArray, ask: Ask, reply: Reply, voice: VoiceRef?, now: Long): String = JSONObject()
        .put("req", req)
        .put("reqHash", sha256(question))
        .put("choice", if (ask.multi) JSONArray(reply.choices) else reply.choices.firstOrNull() ?: "")
        .put("text", reply.text)
        .apply {
            if (voice != null) put("audio", JSONObject().put("blob", voice.blob).put("type", voice.type).put("sha256", voice.sha256))
        }
        .put("ts", now)
        .toString()
}

class VoiceRef(val blob: String, val type: String, val sha256: String)

/** What the user answered. A free answer next to choices carries the choice "other". */
class Reply(val choices: List<String>, val text: String = "")

/** The content of the pairing QR. Not a data class, so that no log can print the key by accident. */
class PairingLink private constructor(val relay: String, val room: String, val key: ByteArray, val ecdh: ByteArray, val name: String) {
    val relayHost: String get() = URI(relay).run { if (port == -1) host else "$host:$port" }

    companion object {
        /** Accepts `https://<relay>/p#…` and `blip://pair#…`. Null for anything else. */
        fun parse(link: String, allowHttp: Boolean): PairingLink? = try {
            val uri = URI(link.trim())
            val json = JSONObject(String(Protocol.unb64(uri.rawFragment)))
            val relay = json.getString("relay").trimEnd('/')
            val relayUri = URI(relay)
            require(json.getInt("v") == 1)
            require(relayUri.scheme == "https" || (allowHttp && relayUri.scheme == "http"))
            require(!relayUri.host.isNullOrEmpty() && relayUri.rawUserInfo == null)
            require(relayUri.rawPath.isNullOrEmpty() && relayUri.rawQuery == null && relayUri.rawFragment == null)
            val ours = uri.scheme == "blip" && uri.host == "pair"
            require(ours || (uri.scheme == relayUri.scheme && uri.rawAuthority == relayUri.rawAuthority && uri.path == "/p"))
            val room = json.getString("room")
            val key = Protocol.unb64(json.getString("key"))
            val ecdh = Protocol.unb64(json.getString("ecdh"))
            require(Protocol.unb64(room).size == 16 && key.size == 32)
            Ecdh.publicKey(ecdh) // throws if it is not a point of the curve
            PairingLink(relay, room, key, ecdh, printable(json.getString("name")).trim().take(60).ifEmpty { relayUri.host })
        } catch (_: Exception) {
            null
        }

        private fun printable(text: String) = text.filterNot { it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() }
    }
}

class FileRef(val blob: String, val type: String)

/** A link of a message. A [label] is only what the computer calls it: [host] is where it goes. */
class Link(val url: String, val label: String? = null) {
    /** Null for a link to another app. */
    val host: String? get() = if (isWebLink(url)) URI(url).host else null
}

/** What happened. Each has a notification channel, where the person decides how it sounds. */
enum class Sound { Done, Failed, Question }

/** A decrypted `ask`. Everything in it comes from the computer and is only shown, never trusted. */
class Ask(
    val text: String,
    val choices: List<String>,
    val multi: Boolean,
    val reply: Boolean,
    val images: List<FileRef>,
    val audio: List<FileRef>,
    val links: List<Link>,
    /** The single link of older computers, which may also lead to another app. Null if there are [links]. */
    val open: String?,
    val urgent: Boolean,
    val confirm: Boolean,
    private val said: Sound?,
    val sender: String?,
    val ts: Long?,
) {
    /** The choices that are plain buttons. "other" stands for a free answer. */
    val buttons get() = choices.filter { it != OTHER }
    val free get() = reply || OTHER in choices
    val isQuestion get() = choices.isNotEmpty() || reply
    val allLinks get() = links.ifEmpty { listOfNotNull(open?.let(::Link)) }
    val sound get() = said ?: if (isQuestion) Sound.Question else Sound.Done

    fun freeReply(text: String, checked: List<String> = emptyList()) =
        Reply(checked + (if (choices.isEmpty()) emptyList() else listOf(OTHER)), text)

    companion object {
        const val OTHER = "other"
        private const val MAX_FILES = 10
        private const val MAX_CHOICES = 50
        private const val MAX_LINKS = 3
        private const val MAX_LABEL = 25

        fun parse(json: JSONObject) = parse(json, links(json.optJSONArray("links")))

        private fun parse(json: JSONObject, links: List<Link>) = Ask(
            text = json.getString("text").replace("\u202D", "[LRO]").replace("\u202E", "[RLO]"), // these can make a text read as another one
            choices = json.optJSONArray("choices").strings().filter { it.isNotBlank() }.distinct().take(MAX_CHOICES),
            multi = json.optBoolean("multi"),
            reply = json.optBoolean("reply"),
            images = files(json.optJSONArray("images"), "image/"),
            audio = files(json.optJSONArray("audio"), "audio/"),
            links = links,
            open = if (links.isEmpty()) json.string("open")?.takeIf(::isSafeLink) else null,
            urgent = json.optBoolean("urgent"),
            confirm = json.optBoolean("confirm"),
            said = Sound.entries.find { it.name.lowercase(Locale.ROOT) == json.string("sound") },
            sender = json.string("sender")?.take(80),
            ts = json.optLong("ts").takeIf { it > 0 },
        )

        private fun files(array: JSONArray?, type: String) = (0 until (array?.length() ?: 0))
            .mapNotNull { array?.optJSONObject(it) }
            .mapNotNull { FileRef(it.string("blob") ?: return@mapNotNull null, it.string("type") ?: "") }
            .filter { Protocol.isId(it.blob) && it.type.startsWith(type) }
            .take(MAX_FILES)

        /** All of them, or none if anything is wrong with one. */
        private fun links(array: JSONArray?): List<Link> {
            if (array == null || array.length() > MAX_LINKS) return emptyList()
            return (0 until array.length()).map { link(array.optJSONObject(it)) ?: return emptyList() }
        }

        private fun link(json: JSONObject?): Link? {
            val url = json?.string("url")?.takeIf(::isWebLink) ?: return null
            if (json.isNull("label")) return Link(url)
            val label = json.opt("label") as? String ?: return null
            if (label.length > MAX_LABEL || label.any { it.isISOControl() || it in "\u2028\u2029" || it in DIRECTION }) return null
            return Link(url, label.ifBlank { null })
        }

        private const val DIRECTION = "\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069"

        private fun JSONArray?.strings() = (0 until (this?.length() ?: 0)).mapNotNull { this?.opt(it) as? String }
        private fun JSONObject.string(name: String) = (opt(name) as? String)?.takeIf { it.isNotBlank() }
    }
}

/** What a message from the computer says. Unknown kinds and broken content give null. */
sealed interface Incoming {
    class Question(val ask: Ask) : Incoming
    class Cancel(val req: String) : Incoming

    companion object {
        fun parse(plain: ByteArray): Incoming? = try {
            val json = JSONObject(String(plain))
            when (json.optString("kind")) {
                "ask" -> Question(Ask.parse(json))
                "cancel" -> Cancel(json.getString("req"))
                else -> null
            }
        } catch (_: JSONException) {
            null
        }
    }
}

private val SCHEME = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):.+")
private val BLOCKED = setOf(
    "file", "content", "javascript", "intent", "android-app", "android.resource", "data", "blob", "about", "filesystem", "view-source", "jar", "blip",
)

/** Web links and links to other apps. Never one that reaches files, runs code or names a component. */
fun isSafeLink(link: String): Boolean {
    val scheme = SCHEME.find(link)?.groupValues?.get(1)?.lowercase() ?: return false
    if (link.any { it.isISOControl() || it.isWhitespace() }) return false
    if (scheme == "http" || scheme == "https") return runCatching { !URI(link).host.isNullOrEmpty() }.getOrDefault(false)
    return scheme !in BLOCKED
}

/** A link for the browser. */
fun isWebLink(link: String) = isSafeLink(link) && link.substringBefore(':').lowercase(Locale.ROOT) in setOf("http", "https")
