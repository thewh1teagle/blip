package io.github.thewh1teagle.blip.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.thewh1teagle.blip.App
import io.github.thewh1teagle.blip.Keys
import io.github.thewh1teagle.blip.LinkState
import io.github.thewh1teagle.blip.LocalNetwork
import io.github.thewh1teagle.blip.Message
import io.github.thewh1teagle.blip.Notifier
import io.github.thewh1teagle.blip.Pairing
import io.github.thewh1teagle.blip.PairingLink
import io.github.thewh1teagle.blip.PendingLink
import io.github.thewh1teagle.blip.R
import io.github.thewh1teagle.blip.Status
import io.github.thewh1teagle.blip.app
import io.github.thewh1teagle.blip.update.Updater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

fun canNotify(context: Context) = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
fun canStayConnected(context: Context) = context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

@SuppressLint("BatteryLife") // holding a connection is what this app is for
fun askToStayConnected(context: Context) =
    context.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", context.packageName, null)))

fun openNotificationSettings(context: Context) =
    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))

/** Android's page of the channel, with its switch "Override Do Not Disturb". */
fun openUrgentSettings(context: Context) = context.startActivity(
    Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, Notifier.URGENT),
)

class Content(val pairings: List<Pairing>, val messages: List<Message>)

private sealed interface Stage {
    class Hello : Stage
    class HowToPair : Stage
    class Broken : Stage
    class Confirm(val link: PairingLink) : Stage
    class Known(val name: String) : Stage
    class Scan : Stage
    class Connect(val pairing: Pairing) : Stage
    class Permissions(val messages: List<Message>) : Stage
    class Ready(val content: Content) : Stage
}

/** Decides which screen is on. The first launch asks one thing per screen. */
@Composable
fun Main(activity: ComponentActivity, resumed: Int) = Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
    val app = activity.app
    val revision by app.store.revision.collectAsState()
    val states by app.engine.state.collectAsState()
    val pending by app.pendingLink.collectAsState()
    var greeted by rememberSaveable { mutableStateOf(false) }
    var scanning by rememberSaveable { mutableStateOf(false) }
    var connecting by rememberSaveable { mutableStateOf<String?>(null) } // the room that is being paired
    var ready by remember { mutableStateOf(app.prefs.ready) }
    val content by produceState<Content?>(null, revision) {
        value = withContext(Dispatchers.IO) { Content(app.store.pairings(), app.store.recent(100)) }
    }
    val now = content ?: return@Surface
    val current = now.pairings.find { it.room == connecting } ?: now.pairings.find { !it.complete }.takeIf { !ready }

    val link = pending
    val known = link?.link?.let { l -> now.pairings.find { it.room == l.room } }
    val close = { app.pendingLink.value = null; scanning = false }
    if (link != null && known?.complete == false) LaunchedEffect(link) { connecting = known.room; close() } // a second tap on the same link
    val stage = when {
        link != null && link.link == null -> Stage.Broken()
        link?.link != null && known == null -> Stage.Confirm(link.link)
        link != null && known?.complete == true -> Stage.Known(known.name)
        scanning -> Stage.Scan()
        current != null -> Stage.Connect(current)
        now.pairings.isEmpty() -> if (greeted) Stage.HowToPair() else Stage.Hello()
        !ready -> Stage.Permissions(now.messages)
        else -> Stage.Ready(now)
    }
    BackHandler(link != null || scanning || stage is Stage.HowToPair) { if (link != null || scanning) close() else greeted = false }
    AnimatedContent(stage, transitionSpec = { fadeIn(tween(350, 100)) togetherWith fadeOut(tween(150)) }, contentKey = { it::class }, label = "stage") { at ->
        when (at) {
            is Stage.Hello -> Hello(activity) { greeted = true }
            is Stage.HowToPair -> HowToPair { scanning = true }
            is Stage.Broken -> Step(stringResource(R.string.pair_broken_title), stringResource(R.string.pair_broken_text)) { MainButton(stringResource(R.string.close), onClick = close) }
            is Stage.Known -> Step(stringResource(R.string.pair_again_title), stringResource(R.string.pair_again_text, at.name)) { MainButton(stringResource(R.string.close), onClick = close) }
            is Stage.Confirm -> ConfirmPairing(app, at.link, resumed, close) { connecting = at.link.room; close() }
            is Stage.Scan -> Scanner { app.pendingLink.value = PendingLink(it) }
            is Stage.Connect -> Connecting(at.pairing, states[at.pairing.room], onCancel = { app.unpair(at.pairing.room); connecting = null }) { connecting = null }
            is Stage.Permissions -> Setup(app, resumed, at.messages) { app.prefs.ready = true; ready = true }
            is Stage.Ready -> Home(activity, at.content, states, resumed) { scanning = true }
        }
    }
}

/** Everything before the main screen: the logo, one large sentence, a short text and one main button. */
@Composable
private fun Step(title: String, text: String, body: @Composable ColumnScope.() -> Unit, buttons: @Composable ColumnScope.() -> Unit) = StepLayout(title, text, 72.dp, body, buttons)

@Composable
private fun Step(title: String, text: String, buttons: @Composable ColumnScope.() -> Unit) = StepLayout(title, text, 148.dp, null, buttons)

@Composable
private fun StepLayout(title: String, text: String, logo: Dp, body: (@Composable ColumnScope.() -> Unit)?, buttons: @Composable ColumnScope.() -> Unit) =
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding(), Alignment.TopCenter) {
        val height = maxHeight
        Column(
            Modifier.verticalScroll(rememberScrollState()).heightIn(min = height).widthIn(max = 520.dp).padding(horizontal = 28.dp).padding(bottom = 20.dp),
            Arrangement.SpaceBetween,
        ) {
            Box(Modifier.fillMaxWidth().padding(top = if (body == null) height * 0.17f else 64.dp, bottom = 32.dp), Alignment.Center) { Logo(logo) }
            Column {
                Text(title, Modifier.fillMaxWidth(), style = MaterialTheme.typography.headlineLarge)
                Text(text, Modifier.padding(top = 14.dp), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (body != null) {
                    Spacer(Modifier.height(24.dp))
                    body()
                }
                Column(Modifier.fillMaxWidth().padding(top = 32.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally, buttons)
            }
        }
    }

@Composable
private fun Hello(activity: ComponentActivity, onNext: () -> Unit) = Box(Modifier.fillMaxSize()) {
    Step(stringResource(R.string.hello_title), stringResource(R.string.hello_text)) { MainButton(stringResource(R.string.hello_action), onClick = onNext) }
    val other = if (LocalLayoutDirection.current == LayoutDirection.Rtl) "en" else "he"
    QuietButton(if (other == "en") "English" else "עברית", Modifier.align(Alignment.TopEnd).safeDrawingPadding().padding(end = 12.dp)) {
        activity.app.setLanguage(other)
        activity.recreate()
    }
}

@Composable
private fun HowToPair(onScan: () -> Unit) = Step(stringResource(R.string.pair_how_title), stringResource(R.string.pair_how_text), {
    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
        listOf(R.string.welcome_step_1, R.string.welcome_step_2, R.string.welcome_step_3).forEachIndexed { n, text ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(32.dp).background(MaterialTheme.colorScheme.secondaryContainer, CircleShape), Alignment.Center) {
                    Text("${n + 1}", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSecondaryContainer)
                }
                Text(styled(text), Modifier.padding(start = 14.dp), style = MaterialTheme.typography.bodyLarge)
            }
        }
    }
}) { MainButton(stringResource(R.string.scan_here), onClick = onScan) }

/** A string resource with its bold parts. */
@Composable
private fun styled(id: Int): AnnotatedString = LocalContext.current.resources.getText(id).let { text ->
    AnnotatedString.Builder().apply {
        append(text.toString())
        (text as? android.text.Spanned)?.getSpans(0, text.length, android.text.style.StyleSpan::class.java)?.forEach {
            addStyle(androidx.compose.ui.text.SpanStyle(fontWeight = androidx.compose.ui.text.font.FontWeight.Bold), text.getSpanStart(it), text.getSpanEnd(it))
        }
    }.toAnnotatedString()
}

@Composable
private fun ConfirmPairing(app: App, link: PairingLink, resumed: Int, onCancel: () -> Unit, onPaired: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val fingerprint = remember(resumed) { Keys.canUseFingerprint(app) }
    val pair = {
        scope.launch {
            busy = true
            val ok = withContext(Dispatchers.IO) { runCatching { app.pair(link) }.isSuccess }
            busy = false
            failed = !ok
            if (ok) onPaired()
        }
    }
    val local = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { pair() }
    Step(stringResource(R.string.pair_title), stringResource(R.string.pair_text), {
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(20.dp), Arrangement.spacedBy(16.dp)) {
            Field(stringResource(R.string.computer), link.name)
            Field(stringResource(R.string.relay), link.relayHost)
        }
        if (!fingerprint) {
            Spacer(Modifier.height(20.dp))
            Text(stringResource(R.string.no_fingerprint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (Keys.canEnrollFingerprint(app)) {
                val context = LocalContext.current
                QuietButton(stringResource(R.string.set_up_fingerprint)) { runCatching { context.startActivity(Intent(Settings.ACTION_BIOMETRIC_ENROLL)) } }
            }
        }
        if (failed) Text(stringResource(R.string.pair_failed), color = MaterialTheme.colorScheme.error)
    }) {
        MainButton(stringResource(R.string.connect), enabled = !busy) {
            scope.launch {
                val ask = LocalNetwork.isMissing(app) && withContext(Dispatchers.IO) { LocalNetwork.isLocal(link.relay) }
                if (ask) local.launch(LocalNetwork.PERMISSION) else pair()
            }
        }
        QuietButton(stringResource(R.string.cancel), onClick = onCancel)
    }
}

@Composable
private fun Field(name: String, value: String) = Column {
    Text(name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(value, style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun Connecting(pairing: Pairing, state: LinkState?, onCancel: () -> Unit, onDone: () -> Unit) {
    if (pairing.complete) return Step(stringResource(R.string.connected_title, pairing.name), stringResource(R.string.connected_text)) {
        MainButton(stringResource(R.string.continue_), onClick = onDone)
    }
    val slow by produceState(false) { delay(20_000); value = true }
    val text = when {
        state == LinkState.Refused -> R.string.connecting_refused
        state == LinkState.Offline -> R.string.state_offline
        slow -> R.string.connecting_slow
        else -> R.string.connecting_text
    }
    Step(stringResource(R.string.connecting_title, pairing.name), stringResource(text)) {
        QuietButton(stringResource(if (slow || state == LinkState.Refused) R.string.unpair else R.string.cancel), onClick = onCancel)
    }
}

/** The permissions, one at a time, and then the test from the computer. What is already allowed has no screen. Back returns to what was put off. */
@Composable
private fun Setup(app: App, resumed: Int, messages: List<Message>, onDone: () -> Unit) {
    val context = LocalContext.current
    val updates by Updater.get(app).state.collectAsState()
    var skipped by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var asked by rememberSaveable { mutableStateOf(false) }
    var changes by remember { mutableIntStateOf(0) }
    val notify = remember(resumed, changes) { canNotify(context) }
    val battery = remember(resumed, changes) { canStayConnected(context) }
    val urgent = remember(resumed, changes) { app.notifier.urgentPassesDnd }
    // The test may have come before notifications were allowed.
    LaunchedEffect(notify) { if (notify) app.engine.showOpen() }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { asked = true; changes++ }
    BackHandler(skipped.isNotEmpty()) { skipped = skipped.dropLast(1) }

    val step = when {
        !notify && NOTIFICATIONS !in skipped -> NOTIFICATIONS
        notify && !urgent && URGENT !in skipped -> URGENT
        !battery && BATTERY !in skipped -> BATTERY
        updates.on != true && UPDATES !in skipped -> UPDATES
        else -> TEST
    }
    val later: @Composable () -> Unit = { QuietButton(stringResource(R.string.not_now)) { skipped = skipped + step } }
    AnimatedContent(step, transitionSpec = { fadeIn(tween(350, 100)) togetherWith fadeOut(tween(150)) }, label = "step") { at ->
        when (at) {
            NOTIFICATIONS -> Step(stringResource(R.string.notifications_title), stringResource(R.string.notifications_text)) {
                // Android shows its question at most twice, and then only the settings help.
                if (asked) MainButton(stringResource(R.string.open_settings)) { openNotificationSettings(context) }
                else MainButton(stringResource(R.string.allow)) { permission.launch(Manifest.permission.POST_NOTIFICATIONS) }
                later()
            }
            URGENT -> Step(stringResource(R.string.urgent_title), stringResource(R.string.urgent_text)) {
                MainButton(stringResource(R.string.open_settings)) { openUrgentSettings(context) }
                later()
            }
            BATTERY -> Step(stringResource(R.string.background_title), stringResource(R.string.background_text)) {
                MainButton(stringResource(R.string.allow)) { askToStayConnected(context) }
                later()
            }
            UPDATES -> Step(stringResource(R.string.updates_title), stringResource(if (updates.allowed) R.string.updates_body_allowed else R.string.updates_body)) {
                MainButton(stringResource(R.string.updates_action)) { setUpdates(context, true) }
                QuietButton(stringResource(R.string.not_now)) { setUpdates(context, false); skipped = skipped + UPDATES }
            }
            else -> if (messages.any { it.status == Status.Answered }) Step(stringResource(R.string.test_done_title), stringResource(R.string.test_done_text)) {
                MainButton(stringResource(R.string.done), onClick = onDone)
            } else Step(stringResource(R.string.test_title), stringResource(R.string.test_text)) { QuietButton(stringResource(R.string.not_now), onClick = onDone) }
        }
    }
}

private const val NOTIFICATIONS = "notifications"
private const val URGENT = "urgent"
private const val BATTERY = "battery"
private const val UPDATES = "updates"
private const val TEST = "test"

/** Android wants the user to allow installing on a page of its own. [Updater] goes on when they come back. */
fun setUpdates(context: Context, on: Boolean) {
    val updater = Updater.get(context)
    if (!on || updater.state.value.allowed) return updater.turn(on)
    updater.want()
    context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", context.packageName, null)))
}
