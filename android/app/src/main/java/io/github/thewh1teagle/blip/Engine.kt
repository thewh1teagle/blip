package io.github.thewh1teagle.blip

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

const val TAG = "Blip"

/**
 * How often a quiet connection is checked. Too long, and a NAT or the mobile network drops the connection unnoticed;
 * too short, and it costs battery.
 */
const val PING_INTERVAL_MS = 4 * 60_000L

/**
 * Holds the connections, and everything that has to happen at a time: pings, retries and deadlines. All of it runs on
 * one thread, so nothing in here or in [Connection] needs a lock.
 */
class Engine(private val app: App) {
    private val thread = HandlerThread("link").apply { start() }
    val handler = Handler(thread.looper)
    private val alarms = app.getSystemService(AlarmManager::class.java)
    private val network = app.getSystemService(ConnectivityManager::class.java)
    private val connections = LinkedHashMap<String, Connection>()
    private val states = MutableStateFlow(emptyMap<String, LinkState>())
    private var running = false
    private var current: Network? = null
    private var alarmAt = Long.MAX_VALUE
    private var lastClean = 0L
    val files = Files(app)

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .followRedirects(false) // the token is for the relay only
        .followSslRedirects(false)
        .build()

    /** The state of every pairing's connection, by room. */
    val state: StateFlow<Map<String, LinkState>> get() = states
    val online get() = current != null

    private val wake = app.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "blip:link").apply { setReferenceCounted(false) }

    /** Keeps the processor on until the work at hand is done, and never longer than [ms]. */
    fun hold(ms: Long) = wake.acquire(ms)

    private val posted = AtomicInteger()

    /** Runs [block] on the thread of the engine, and lets the processor sleep only after that. */
    fun post(block: () -> Unit) {
        posted.incrementAndGet()
        hold(10_000)
        handler.post {
            block()
            posted.decrementAndGet()
            tick()
        }
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (network == current) return
            current = network
            http.connectionPool.evictAll()
            connections.values.forEach { it.reconnectNow() }
            tick()
        }

        override fun onLost(network: Network) {
            if (network != current) return
            current = null
            connections.values.forEach { it.offline() }
            tick()
        }

        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
            if (!blocked) connections.values.forEach { it.retryNow() }
            tick()
        }
    }

    fun start() = handler.post {
        if (running) return@post
        running = true
        load()
        app.store.active().forEach { app.notifier.restore(it) }
        network.registerDefaultNetworkCallback(networkCallback, handler)
        tick()
    }

    fun stop() = handler.post {
        if (!running) return@post
        running = false
        network.unregisterNetworkCallback(networkCallback)
        current = null
        connections.values.forEach { it.close() }
        connections.clear()
        tick()
    }

    /** Call after a pairing was added, removed or revived. */
    fun sync() = handler.post {
        if (running) load()
        tick()
    }

    /** Shows the open questions again, for example once notifications are allowed. */
    fun showOpen() = post { app.store.active().forEach { app.notifier.restore(it) } }

    /** Tries again at once, for example after a permission was given. */
    fun reconnect() = post { connections.values.forEach { it.reconnectNow() } }

    fun flush(room: String) = post { connections[room]?.flush() }

    private fun load() {
        val pairings = app.store.pairings().associateBy { it.room }
        val stale = connections.filter { (room, c) -> pairings[room]?.replaced != (c.state == LinkState.Replaced) }.keys
        stale.forEach { connections.remove(it)?.close() }
        for ((room, pairing) in pairings) {
            if (room !in connections) connections[room] = Connection(app, this, pairing).also { if (online) it.reconnectNow() }
        }
    }

    /** Does whatever is due, and sets the clock for the next thing. */
    fun tick() {
        val now = SystemClock.elapsedRealtime()
        connections.values.forEach { it.tick(now) }
        val wall = System.currentTimeMillis()
        guarded("the deadlines") {
            app.store.expire(wall).forEach { app.notifier.update(it) }
            if (wall - lastClean > Protocol.DAY) {
                lastClean = wall
                app.store.clean(wall)
            }
        }
        val state = connections.mapValues { it.value.state }
        if (state != states.value) {
            states.value = state
            if (running) app.notifier.updateService(state.values)
        }
        val deadline = app.store.nextDeadline()?.let { now + maxOf(0, it - wall) + 50 } ?: Long.MAX_VALUE
        schedule(now, minOf(deadline, connections.values.minOfOrNull { it.nextEvent } ?: Long.MAX_VALUE))
        if (wake.isHeld && posted.get() == 0 && !files.busy && connections.values.none { it.busy }) wake.release()
    }

    private val timer = Runnable { tick() }
    private val alarm = AlarmManager.OnAlarmListener { onAlarm() }

    fun onAlarm() = post { alarmAt = Long.MAX_VALUE }

    private fun schedule(now: Long, at: Long) {
        handler.removeCallbacks(timer)
        if (at == Long.MAX_VALUE) return cancelAlarm()
        // The timer is exact while the phone is awake, but stands still while it sleeps. The alarm wakes it up.
        handler.postDelayed(timer, maxOf(0, at - now))
        if (at == alarmAt) return
        cancelAlarm()
        alarmAt = at
        val type = AlarmManager.ELAPSED_REALTIME_WAKEUP
        when {
            Build.VERSION.SDK_INT >= 37 -> alarms.setExactAndAllowWhileIdle(type, at, "blip:tick", Runnable::run, alarm)
            // Allowed without a permission once the app is exempt from battery optimization.
            alarms.canScheduleExactAlarms() -> alarms.setExactAndAllowWhileIdle(type, at, tickIntent)
            else -> alarms.setAndAllowWhileIdle(type, at, tickIntent)
        }
    }

    private fun cancelAlarm() {
        if (alarmAt == Long.MAX_VALUE) return
        alarmAt = Long.MAX_VALUE
        if (Build.VERSION.SDK_INT >= 37) alarms.cancel(alarm) else alarms.cancel(tickIntent)
    }

    private val tickIntent by lazy {
        PendingIntent.getBroadcast(app, 0, Intent(app, TickReceiver::class.java), PendingIntent.FLAG_IMMUTABLE)
    }
}

/** Runs [block], and keeps one broken message or a full disk from ending the app. Never logs content. */
inline fun guarded(what: String, block: () -> Unit) {
    try {
        block()
    } catch (e: Exception) {
        Log.w(TAG, "$what failed: ${e.javaClass.simpleName}")
    }
}
