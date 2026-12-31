package io.github.thewh1teagle.blip

import android.os.SystemClock
import android.util.Log
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import kotlin.random.Random

enum class LinkState { Connecting, Connected, Offline, Refused, Replaced, Outdated }

/** The WebSocket of one pairing. Runs on the thread of [Engine], which calls [tick] at [nextEvent] or earlier. */
class Connection(private val app: App, private val engine: Engine, private val pairing: Pairing) {
    private val room = pairing.room
    private val store = app.store
    private var socket: WebSocket? = null
    private var ready = false
    private var readySince = 0L
    private var failures = 0
    private var refusals = 0

    /**
     * Until the relay has accepted the session token once, the token from the QR is the other candidate: the computer
     * switches the room over at a moment that we may miss, for example because the app was killed.
     */
    private var pairingToken = pairing.pairingToken
    private var useSession = pairingToken == null || store.outgoing(room).isEmpty()

    // Times of elapsedRealtime. NEVER: nothing is due.
    private var retryAt = NEVER
    private var helloBy = NEVER
    private var pingAt = NEVER
    private var pongBy = NEVER
    private var okBy = NEVER
    private var resendAt = NEVER
    private val sent = HashSet<String>() // on this connection, without an ok so far
    private val uploading = HashSet<String>()

    var state = if (pairing.replaced) LinkState.Replaced else LinkState.Offline
        private set
    val nextEvent get() = minOf(minOf(retryAt, helloBy, pingAt), minOf(pongBy, okBy, resendAt))
    val busy get() = helloBy != NEVER || pongBy != NEVER || okBy != NEVER || uploading.isNotEmpty()

    fun tick(now: Long) {
        when {
            now >= helloBy || now >= pongBy || now >= okBy -> lost(now, "no answer")
            now >= pingAt -> {
                engine.hold(PONG_MS + 2_000)
                pingAt = NEVER
                pongBy = now + PONG_MS
                socket?.send("ping")
            }
            now >= resendAt -> {
                resendAt = NEVER
                flush()
            }
        }
        if (now >= retryAt) connect(now)
    }

    /** The network changed: the old connection is dead, whether it knows it or not. */
    fun reconnectNow() {
        if (state == LinkState.Replaced) return
        failures = 0
        drop()
        connect(SystemClock.elapsedRealtime())
    }

    fun retryNow() {
        if (retryAt != NEVER) reconnectNow()
    }

    fun offline() {
        if (state == LinkState.Replaced) return
        drop()
        state = LinkState.Offline
    }

    fun close() = drop()

    private fun connect(now: Long) {
        retryAt = NEVER
        if (!engine.online) return
        engine.hold(HELLO_MS)
        helloBy = now + HELLO_MS
        if (state != LinkState.Refused) state = LinkState.Connecting
        val token = pairingToken.takeUnless { useSession } ?: pairing.keys.token
        val request = Request.Builder().url("${pairing.relay}/v1/ws?room=$room&role=phone").header("Authorization", "Bearer $token").build()
        socket = engine.http.newWebSocket(request, Listener())
    }

    private fun drop() {
        socket?.cancel()
        socket = null
        ready = false
        retryAt = NEVER
        helloBy = NEVER
        pingAt = NEVER
        pongBy = NEVER
        okBy = NEVER
        resendAt = NEVER
        sent.clear()
    }

    private fun lost(now: Long, why: String, slow: Boolean = false) {
        Log.i(TAG, "connection lost: $why")
        // A relay that accepts and then closes at once must not be called again every second.
        if (ready && now - readySince > 30_000) failures = 0
        drop()
        state = LinkState.Connecting
        val wait = if (slow) SLOW_RETRY_MS else minOf(1000L shl minOf(failures, 9), MAX_RETRY_MS)
        failures++
        retryAt = now + (wait * Random.nextDouble(0.75, 1.25)).toLong()
    }

    private fun refused(now: Long, code: Int) {
        refusals++
        if (pairingToken != null) useSession = !useSession
        if (code == 403 && pairingToken != null && refusals < MAX_REFUSALS) {
            // The other token at once; after both were refused, wait for the computer to switch the room over.
            if (refusals % 2 == 1) reconnectNow() else lost(now, "neither token is accepted yet")
            return
        }
        lost(now, "HTTP $code", slow = true)
        state = LinkState.Refused
    }

    /** Callbacks of a socket that is no longer the current one are ignored, also its 4000. */
    private inner class Listener : WebSocketListener() {
        private fun run(webSocket: WebSocket, block: (Long) -> Unit) = engine.post {
            if (webSocket === socket) guarded("a frame") { block(SystemClock.elapsedRealtime()) }
        }

        override fun onMessage(webSocket: WebSocket, text: String) = run(webSocket) { onFrame(it, text) }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            run(webSocket) { closed(it, code) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val code = response?.code ?: 0
            run(webSocket) { if (code in REFUSED) refused(it, code) else lost(it, if (code > 0) "HTTP $code" else t.javaClass.simpleName) }
        }
    }

    private fun closed(now: Long, code: Int) = when (code) {
        REPLACED -> {
            drop()
            state = LinkState.Replaced
            store.setReplaced(room, true)
        }
        REKEYED -> {
            useSession = true
            lost(now, "the keys were changed")
        }
        else -> lost(now, "closed with $code")
    }

    private fun onFrame(now: Long, text: String) {
        if (ready) pingAt = now + PING_INTERVAL_MS
        pongBy = NEVER // any frame proves that the connection is alive
        if (text == "pong") return
        val f = JSONObject(text)
        val id = f.optString("id")
        when (f.optString("t")) {
            "hello" -> hello(now, f.optInt("v"))
            "msg" -> if (Protocol.isId(id)) {
                receive(id, f.getLong("exp"), f.getString("body"))
                // Only here, after the message was saved. If saving threw, the relay sends it again.
                socket?.send(JSONObject().put("t", "ack").put("id", id).toString())
            }
            "ok" -> {
                settled(id)
                finish(id, Delivery.Sent)
            }
            "delivered" -> {
                finish(id, Delivery.Delivered)
                // The only thing we send with the token from the QR is `paired`, and the computer has it now.
                if (!useSession) {
                    useSession = true
                    reconnectNow()
                }
            }
            "err" -> {
                settled(id)
                Log.w(TAG, "relay error ${f.optString("code")}")
                if (f.optString("code") == "full") resendAt = now + 60_000 else if (id.isNotEmpty()) finish(id, Delivery.Failed)
            }
        }
    }

    private fun hello(now: Long, version: Int) {
        if (version != 1) {
            lost(now, "protocol $version", slow = true)
            state = LinkState.Outdated
            return
        }
        helloBy = NEVER
        ready = true
        readySince = now
        pingAt = now + PING_INTERVAL_MS
        if (useSession && pairingToken != null) {
            // Only the computer could make the relay accept this token, so the pairing is done.
            store.setComplete(room)
            pairingToken = null
        }
        // With both tokens in play a refusal may come next, so only the session token clears the count.
        if (pairingToken == null) refusals = 0
        state = if (pairingToken == null) LinkState.Connected else LinkState.Connecting
        flush()
        engine.files.fetchMissing(pairing)
    }

    private fun settled(id: String) {
        sent -= id
        if (sent.isEmpty()) okBy = NEVER
    }

    private fun finish(id: String, delivery: Delivery) {
        store.removeOutgoing(room, id, delivery)
        store.byAnswer(id)?.let { app.notifier.update(it) }
    }

    private fun receive(id: String, frameExp: Long, body: String) {
        if (store.seen(room, id)) return
        val plain = try {
            Protocol.open(pairing.keys, Protocol.Direction.HostToPhone, room, id, Protocol.unb64(body))
        } catch (_: Exception) {
            Log.w(TAG, "dropped a message that cannot be opened")
            return
        }
        when (val m = Incoming.parse(plain)) {
            null -> Log.w(TAG, "dropped a message of an unknown kind")
            is Incoming.Cancel -> store.cancel(room, id, frameExp, m.req)?.let { app.notifier.update(it) }
            is Incoming.Question -> {
                // The relay names the deadline, but only the encrypted time is the computer's own.
                val now = System.currentTimeMillis()
                val exp = minOf(frameExp, (m.ask.ts ?: now) + Protocol.MAX_AGE + 3600_000)
                val message = store.addQuestion(room, id, exp, plain, m.ask)
                guarded("a notification") { app.notifier.show(message) }
                engine.files.fetch(pairing, message)
            }
        }
    }

    /** Sends everything that waits. What gets no ok is sent again, with the same id, on the next connection. */
    fun flush() {
        if (!ready) return
        for (out in store.outgoing(room)) {
            if (out.id in sent || out.id in uploading) continue
            if (out.exp <= System.currentTimeMillis()) {
                finish(out.id, Delivery.Failed)
                continue
            }
            if (out.blob != null && out.file?.exists() == true) {
                uploading += out.id
                engine.files.upload(pairing, out) { ok ->
                    uploading -= out.id
                    if (ok) flush() else if (ready) resendAt = SystemClock.elapsedRealtime() + 10_000
                }
                continue
            }
            engine.hold(OK_MS)
            sent += out.id
            okBy = SystemClock.elapsedRealtime() + OK_MS
            socket?.send(JSONObject().put("t", "msg").put("id", out.id).put("exp", out.exp).put("body", out.body).toString())
        }
    }

    private companion object {
        const val NEVER = Long.MAX_VALUE
        const val REPLACED = 4000
        const val REKEYED = 4001
        const val HELLO_MS = 15_000L
        const val PONG_MS = 8_000L
        const val OK_MS = 15_000L
        const val MAX_RETRY_MS = 5 * 60_000L
        const val SLOW_RETRY_MS = 30 * 60_000L
        const val MAX_REFUSALS = 12
        val REFUSED = setOf(401, 403, 404)
    }
}
