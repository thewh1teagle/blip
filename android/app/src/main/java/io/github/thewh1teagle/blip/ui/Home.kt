package io.github.thewh1teagle.blip.ui

import androidx.activity.ComponentActivity
import android.icu.text.RelativeDateTimeFormatter
import android.icu.text.RelativeDateTimeFormatter.AbsoluteUnit
import android.icu.text.RelativeDateTimeFormatter.Direction
import android.icu.text.RelativeDateTimeFormatter.RelativeUnit
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.thewh1teagle.blip.App
import io.github.thewh1teagle.blip.BuildConfig
import io.github.thewh1teagle.blip.CardActivity
import io.github.thewh1teagle.blip.LinkState
import io.github.thewh1teagle.blip.LocalNetwork
import io.github.thewh1teagle.blip.Message
import io.github.thewh1teagle.blip.Notifier
import io.github.thewh1teagle.blip.Pairing
import io.github.thewh1teagle.blip.R
import io.github.thewh1teagle.blip.Sound
import io.github.thewh1teagle.blip.Status
import io.github.thewh1teagle.blip.app
import io.github.thewh1teagle.blip.shown
import io.github.thewh1teagle.blip.update.Step
import io.github.thewh1teagle.blip.update.UpdateState
import io.github.thewh1teagle.blip.update.Updater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val SHORT = 6

@Composable
fun Home(activity: ComponentActivity, content: Content, states: Map<String, LinkState>, resumed: Int, onAdd: () -> Unit) {
    val app = activity.app
    val updates by Updater.get(app).state.collectAsState()
    val scope = rememberCoroutineScope()
    var all by rememberSaveable { mutableStateOf(false) }
    val open = content.messages.filter { it.status == Status.Open }
    val old = content.messages.filter { it.status != Status.Open }
    val insets = WindowInsets.safeDrawing.asPaddingValues()

    Box(Modifier.fillMaxSize(), Alignment.TopCenter) {
        LazyColumn(
            Modifier.widthIn(max = 640.dp).fillMaxSize(),
            contentPadding = PaddingValues(20.dp, insets.calculateTopPadding() + 16.dp, 20.dp, insets.calculateBottomPadding() + 32.dp),
        ) {
            item {
                Row(Modifier.padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Logo(44.dp)
                    Text(stringResource(R.string.app_name), Modifier.padding(start = 14.dp), style = MaterialTheme.typography.headlineMedium)
                }
                Warnings(app, content.pairings, resumed)
                if (updates.step == Step.Ready || updates.step == Step.Installing) UpdateReady(app, updates, waiting = open.isNotEmpty())
            }
            if (open.isNotEmpty()) {
                item { Heading(stringResource(R.string.waiting)) }
                items(open, { "open-${it.row}" }) { OpenQuestion(it) }
            }
            item {
                Heading(stringResource(R.string.recent)) {
                    if (old.isNotEmpty()) QuietButton(stringResource(R.string.clear)) { scope.launch(Dispatchers.IO) { app.store.clearHistory() } }
                }
                if (content.messages.isEmpty()) Empty()
            }
            items(if (all) old else old.take(SHORT), { it.row }) { Past(it) }
            if (!all && old.size > SHORT) item { QuietButton(stringResource(R.string.show_more), Modifier.fillMaxWidth()) { all = true } }
            item { Heading(stringResource(R.string.computers)) }
            items(content.pairings, { it.room }) { Computer(app, it, states[it.room] ?: LinkState.Offline) }
            item {
                Spacer(Modifier.height(4.dp))
                ChoiceButton(stringResource(R.string.add_computer), onClick = onAdd)
                Sounds(app)
                Urgent(app, resumed)
                Language(activity)
                Updates(app, updates)
            }
        }
    }
}

@Composable
private fun Heading(text: String, action: @Composable () -> Unit = {}) = Row(
    Modifier.fillMaxWidth().padding(top = 24.dp).height(48.dp), Arrangement.SpaceBetween, Alignment.CenterVertically,
) {
    Text(text, style = MaterialTheme.typography.titleMedium)
    action()
}

@Composable
private fun Empty() = Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(20.dp)) {
    Text(stringResource(R.string.nothing_yet), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Spacer(Modifier.height(10.dp))
    SelectionContainer { Text("blip \"Lunch?\" --choices yes,no", style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)) }
}

@Composable
private fun OpenQuestion(m: Message) {
    val context = LocalContext.current
    Column(
        Modifier.padding(bottom = 10.dp).fillMaxWidth().clip(MaterialTheme.shapes.large).background(Yellow)
            .clickable { context.startActivity(CardActivity.intent(context, m)) }.padding(20.dp),
    ) {
        Text("${m.ask.sender ?: m.computer} · ${ago(m)}", style = MaterialTheme.typography.bodySmall, color = Ink.copy(alpha = 0.75f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(4.dp))
        Text(m.ask.shown, style = MaterialTheme.typography.titleMedium, color = Ink, maxLines = 4, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(14.dp))
        Text(
            stringResource(if (m.ask.confirm) R.string.review else R.string.answer),
            Modifier.background(Ink, CircleShape).padding(18.dp, 8.dp), style = MaterialTheme.typography.titleSmall, color = Yellow,
        )
    }
}

@Composable
private fun Past(m: Message) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).clickable { context.startActivity(CardActivity.intent(context, m)) }.padding(vertical = 10.dp)) {
        Text("${m.ask.sender ?: m.computer} · ${ago(m)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(m.ask.shown, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (m.status != Status.Info) Text(
            statusText(m), style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
            color = if (m.status == Status.Answered) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** In the language of the app, which may not be that of the phone. */
@Composable
private fun ago(m: Message): String {
    val format = RelativeDateTimeFormatter.getInstance(LocalConfiguration.current.locales[0])
    val minutes = (System.currentTimeMillis() - m.received) / 60_000
    val (count, unit) = when {
        minutes < 1 -> return format.format(Direction.PLAIN, AbsoluteUnit.NOW)
        minutes < 60 -> minutes to RelativeUnit.MINUTES
        minutes < 24 * 60 -> minutes / 60 to RelativeUnit.HOURS
        else -> minutes / (24 * 60) to RelativeUnit.DAYS
    }
    return format.format(count.toDouble(), Direction.LAST, unit)
}

@Composable
private fun Computer(app: App, pairing: Pairing, state: LinkState) {
    val scope = rememberCoroutineScope()
    var asking by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.size(12.dp).background(
                when (state) {
                    LinkState.Connected -> Green
                    LinkState.Connecting -> Yellow
                    LinkState.Offline -> MaterialTheme.colorScheme.outline
                    LinkState.Refused, LinkState.Replaced, LinkState.Outdated -> MaterialTheme.colorScheme.error
                },
                CircleShape,
            ),
        )
        Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
            Text(pairing.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val text = when (state) {
                LinkState.Connected -> R.string.state_connected
                LinkState.Connecting -> R.string.state_connecting
                LinkState.Offline -> R.string.state_offline
                LinkState.Refused -> R.string.state_refused
                LinkState.Replaced -> R.string.state_replaced
                LinkState.Outdated -> R.string.state_outdated
            }
            Text(stringResource(text), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (state == LinkState.Replaced) QuietButton(stringResource(R.string.reconnect)) {
            scope.launch(Dispatchers.IO) { app.store.setReplaced(pairing.room, false); app.engine.sync() }
        }
        QuietButton(stringResource(R.string.unpair)) { asking = true }
    }
    if (asking) AlertDialog(
        { asking = false },
        { QuietButton(stringResource(R.string.unpair)) { asking = false; scope.launch(Dispatchers.IO) { app.unpair(pairing.room) } } },
        dismissButton = { QuietButton(stringResource(R.string.cancel)) { asking = false } },
        title = { Text(stringResource(R.string.unpair_title, pairing.name), style = MaterialTheme.typography.titleLarge) },
        text = { Text(stringResource(R.string.unpair_text), style = MaterialTheme.typography.bodyMedium) },
    )
}

/** A tap plays the sound. Android's own page changes it, because only the person may change a channel. */
@Composable
private fun Sounds(app: App) {
    val context = LocalContext.current
    Heading(stringResource(R.string.sounds))
    for (sound in Sound.entries) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val change = { openChannelSettings(context, Notifier.channelId(sound)) }
        Row(
            Modifier.weight(1f).clip(MaterialTheme.shapes.small).clickable(onClickLabel = stringResource(R.string.play), role = Role.Button) { if (!app.notifier.play(sound)) change() }
                .heightIn(min = 48.dp),
            Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_play), null, Modifier.size(22.dp))
            Text(stringResource(Notifier.nameOf(sound)), style = MaterialTheme.typography.bodyLarge)
        }
        QuietButton(stringResource(R.string.change), onClick = change)
    }
}

@Composable
private fun Urgent(app: App, resumed: Int) {
    val context = LocalContext.current
    val on = remember(resumed) { app.notifier.urgentPassesDnd }
    Row(
        Modifier.padding(top = 24.dp).fillMaxWidth().clip(MaterialTheme.shapes.small).clickable(role = Role.Button) { openChannelSettings(context, Notifier.URGENT) }.padding(vertical = 12.dp),
        Arrangement.spacedBy(16.dp), Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.urgent_dnd), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Text(stringResource(if (on) R.string.on else R.string.off), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun <T> Choice(title: String, options: List<Pair<T, String>>, chosen: T, onPick: (T) -> Unit) {
    Heading(title)
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        for ((value, label) in options) Text(
            label,
            Modifier.clip(CircleShape).background(if (value == chosen) Yellow else MaterialTheme.colorScheme.surfaceVariant)
                .selectable(value == chosen, role = Role.RadioButton) { if (value != chosen) onPick(value) }.padding(20.dp, 12.dp),
            style = MaterialTheme.typography.titleSmall, color = if (value == chosen) Ink else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun Language(activity: ComponentActivity) {
    Heading(stringResource(R.string.app_language))
    LanguageMenu(activity)
}

@Composable
private fun Updates(app: App, u: UpdateState) {
    val context = LocalContext.current
    Choice(stringResource(R.string.updates), listOf(true to stringResource(R.string.on), false to stringResource(R.string.off)), u.on == true && u.allowed) { setUpdates(context, it) }
    val news = u.on == true && u.step != Step.Current
    val text = when {
        !news -> stringResource(R.string.version, BuildConfig.VERSION_NAME)
        u.step == Step.Downloading -> stringResource(R.string.update_downloading, u.version, (u.progress * 100).toInt())
        u.step == Step.Installing -> stringResource(R.string.update_installing, u.version)
        else -> stringResource(R.string.update_tap, u.version)
    }
    Text(
        text, Modifier.padding(top = 8.dp).clickable(news && u.step != Step.Downloading, role = Role.Button) { update(app, u) }.padding(vertical = 10.dp),
        style = MaterialTheme.typography.bodyMedium, color = if (news) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

private fun update(app: App, u: UpdateState) = Updater.get(app).run { if (u.step == Step.Ready) install() else look(anyNetwork = true) }

@Composable
private fun UpdateReady(app: App, u: UpdateState, waiting: Boolean) = Row(
    Modifier.padding(top = 12.dp).fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(16.dp, 6.dp, 6.dp, 6.dp).heightIn(min = 48.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    val text = if (u.step == Step.Installing) R.string.update_installing else if (waiting) R.string.update_waits else R.string.update_ready
    Text(stringResource(text, u.version), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    if (u.step == Step.Ready && !waiting) QuietButton(stringResource(R.string.update_now)) { update(app, u) }
}

@Composable
private fun Warnings(app: App, pairings: List<Pairing>, resumed: Int) {
    val context = LocalContext.current
    var changes by remember { mutableStateOf(0) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        changes++
        app.engine.reconnect()
    }
    val local by produceState(false, resumed, changes, pairings) {
        value = LocalNetwork.isMissing(context) && withContext(Dispatchers.IO) { pairings.any { LocalNetwork.isLocal(it.relay) } }
    }
    if (!remember(resumed) { canNotify(context) }) Warning(stringResource(R.string.warn_notifications)) { openNotificationSettings(context) }
    if (!remember(resumed) { canStayConnected(context) }) Warning(stringResource(R.string.warn_battery)) { askToStayConnected(context) }
    if (local) Warning(stringResource(R.string.warn_local)) { permission.launch(LocalNetwork.PERMISSION) }
}

@Composable
private fun Warning(text: String, onFix: () -> Unit) = Row(
    Modifier.padding(top = 12.dp).fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.shapes.medium).padding(16.dp, 6.dp, 6.dp, 6.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSecondaryContainer)
    QuietButton(stringResource(R.string.fix), onClick = onFix)
}
