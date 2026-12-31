package io.github.thewh1teagle.blip.ui

import android.icu.text.DisplayContext
import android.icu.text.RelativeDateTimeFormatter
import android.icu.text.RelativeDateTimeFormatter.AbsoluteUnit
import android.icu.text.RelativeDateTimeFormatter.Direction
import android.icu.text.RelativeDateTimeFormatter.RelativeUnit
import android.icu.text.RelativeDateTimeFormatter.Style
import android.icu.util.ULocale
import android.text.format.DateFormat
import androidx.activity.ComponentActivity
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
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.thewh1teagle.blip.App
import io.github.thewh1teagle.blip.BuildConfig
import io.github.thewh1teagle.blip.CardActivity
import io.github.thewh1teagle.blip.Delivery
import io.github.thewh1teagle.blip.LinkState
import io.github.thewh1teagle.blip.LocalNetwork
import io.github.thewh1teagle.blip.Message
import io.github.thewh1teagle.blip.Notifier
import io.github.thewh1teagle.blip.Pairing
import io.github.thewh1teagle.blip.R
import io.github.thewh1teagle.blip.Sound
import io.github.thewh1teagle.blip.Status
import io.github.thewh1teagle.blip.app
import io.github.thewh1teagle.blip.choiceLabel
import io.github.thewh1teagle.blip.shown
import io.github.thewh1teagle.blip.update.Step
import io.github.thewh1teagle.blip.update.UpdateState
import io.github.thewh1teagle.blip.update.Updater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date

/** How many finished messages the main screen shows. The rest is in the sheet. */
private const val SHORT = 2

// Rows that can be tapped reach a little further out than the text, so that their ripple does not cut it off.
private val EDGE = 8.dp
private val INSET = 12.dp
private val inset = Modifier.padding(horizontal = INSET)

/** A row that reacts to a tap over its whole width. */
@Composable
private fun Modifier.tappable(onClick: () -> Unit) = fillMaxWidth().clip(MaterialTheme.shapes.small).clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp).then(inset)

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
            contentPadding = PaddingValues(EDGE, insets.calculateTopPadding() + 16.dp, EDGE, insets.calculateBottomPadding() + 32.dp),
        ) {
            item {
                Row(inset.padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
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
            items(old.take(SHORT), { it.row }) { Recent(it) }
            if (old.size > SHORT) item {
                Row(Modifier.tappable { all = true }, Arrangement.SpaceBetween, Alignment.CenterVertically) {
                    Text(stringResource(R.string.all_messages), style = MaterialTheme.typography.titleSmall)
                    Chevron()
                }
            }
            item { Heading(stringResource(R.string.computers)) }
            items(content.pairings, { it.room }) { Computer(app, it, states[it.room] ?: LinkState.Offline) }
            item {
                Spacer(Modifier.height(4.dp))
                ChoiceButton(stringResource(R.string.add_computer), inset, onClick = onAdd)
                Sounds(app)
                Spacer(Modifier.height(16.dp))
                Urgent(app, resumed)
                Language(activity)
                Updates(app, updates)
            }
        }
    }
    if (all && old.size > SHORT) AllMessages(old) { all = false }
}

@Composable
private fun Heading(text: String, action: @Composable () -> Unit = {}) = Row(
    Modifier.padding(start = INSET, top = 16.dp).fillMaxWidth().height(48.dp), Arrangement.SpaceBetween, Alignment.CenterVertically,
) {
    Text(text, style = MaterialTheme.typography.titleMedium)
    action()
}

@Composable
private fun Empty() = Column(inset.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(20.dp)) {
    Text(stringResource(R.string.nothing_yet), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Spacer(Modifier.height(10.dp))
    SelectionContainer { Text("blip \"Lunch?\" --choices yes,no", style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)) }
}

@Composable
private fun OpenQuestion(m: Message) {
    val context = LocalContext.current
    Column(
        inset.padding(bottom = 10.dp).fillMaxWidth().clip(MaterialTheme.shapes.large).background(Yellow)
            .clickable(role = Role.Button) { context.startActivity(CardActivity.intent(context, m)) }.padding(20.dp),
    ) {
        Origin(m, ago(m), Ink.copy(alpha = 0.75f))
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
private fun Chevron() = Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)

/** Who sent it, when, and how it ended. Separate texts, because a name and a time in different scripts would change places in one. */
@Composable
private fun Origin(m: Message, time: String, color: Color, outcome: String? = null) = Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
    val style = MaterialTheme.typography.bodySmall
    Text(m.ask.sender ?: m.computer, Modifier.weight(1f, fill = false), color, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text("·", color = color, style = style)
    Text(time, color = color, style = style, maxLines = 1)
    if (outcome != null) {
        Text("·", color = color, style = style)
        Outcome(m, outcome, Modifier.weight(1f, fill = false))
    }
}

@Composable
private fun Outcome(m: Message, text: String, modifier: Modifier = Modifier) = Text(
    text, modifier, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
    color = when {
        m.status != Status.Answered -> MaterialTheme.colorScheme.onSurfaceVariant
        m.delivery == Delivery.Failed -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.onSurface
    },
)

/** How a question ended, in a word or two. The card says it in full. */
@Composable
private fun outcome(m: Message): String? = when (m.status) {
    Status.Info, Status.Open -> null
    Status.Expired -> stringResource(R.string.expired_short)
    Status.Cancelled -> stringResource(R.string.cancelled_short)
    Status.Answered -> if (m.delivery == Delivery.Failed) stringResource(R.string.late_short) else LocalContext.current.choiceLabel(m.answer ?: "").line()
}

private fun String.line() = replace('\n', ' ')

/** A finished message on the main screen: one line. The box keeps a text of the other direction at the start of the row. */
@Composable
private fun Recent(m: Message) {
    val context = LocalContext.current
    Row(Modifier.tappable { context.startActivity(CardActivity.intent(context, m)) }, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { Text(m.ask.shown.line(), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        outcome(m)?.let { Outcome(m, it, Modifier.widthIn(max = 96.dp)) }
        Text(ago(m, Style.SHORT), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

/** Every finished message, by day. Back, a swipe or a tap beside it closes the sheet. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AllMessages(messages: List<Message>, onClose: () -> Unit) = ModalBottomSheet(
    onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = MaterialTheme.colorScheme.background,
) {
    val context = LocalContext.current
    val today = LocalDate.now()
    val days = remember(messages, today) { messages.groupBy { Instant.ofEpochMilli(it.received).atZone(ZoneId.systemDefault()).toLocalDate() } }
    val clock = remember { DateFormat.getTimeFormat(context) }
    Text(stringResource(R.string.all_messages), Modifier.padding(horizontal = EDGE + INSET).padding(bottom = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(EDGE, 0.dp, EDGE, 24.dp)) {
        for ((day, ofDay) in days) {
            stickyHeader(day.toEpochDay()) {
                Text(
                    dayName(day, today), Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).then(inset).padding(top = 14.dp, bottom = 6.dp).semantics { heading() },
                    style = MaterialTheme.typography.titleSmall.copy(textAlign = TextAlign.Start), color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            items(ofDay, { "m-${it.row}" }) { m ->
                Column(Modifier.tappable { context.startActivity(CardActivity.intent(context, m)) }.padding(vertical = 10.dp), Arrangement.spacedBy(2.dp)) {
                    Text(m.ask.shown, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Origin(m, clock.format(Date(m.received)), MaterialTheme.colorScheme.onSurfaceVariant, outcome(m))
                }
            }
        }
    }
}

/** Today, yesterday, or the date, in the language of the app. */
@Composable
private fun dayName(day: LocalDate, today: LocalDate): String {
    val locale = LocalConfiguration.current.locales[0]
    val relative = RelativeDateTimeFormatter.getInstance(ULocale.forLocale(locale), null, Style.LONG, DisplayContext.CAPITALIZATION_NONE)
    return when (day) {
        today -> relative.format(Direction.THIS, AbsoluteUnit.DAY).replaceFirstChar { it.titlecase(locale) }
        today.minusDays(1) -> relative.format(Direction.LAST, AbsoluteUnit.DAY).replaceFirstChar { it.titlecase(locale) }
        else -> DateFormat.getBestDateTimePattern(locale, if (day.year == today.year) "EEEEdMMMM" else "dMMMMyyyy").let { DateTimeFormatter.ofPattern(it, locale).format(day) }
    }
}

/** In the language of the app, which may not be that of the phone. */
@Composable
private fun ago(m: Message, style: Style = Style.LONG): String {
    val format = RelativeDateTimeFormatter.getInstance(ULocale.forLocale(LocalConfiguration.current.locales[0]), null, style, DisplayContext.CAPITALIZATION_NONE)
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
    var open by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    val text = stringResource(
        when (state) {
            LinkState.Connected -> R.string.state_connected
            LinkState.Connecting -> R.string.state_connecting
            LinkState.Offline -> R.string.state_offline
            LinkState.Refused -> R.string.state_refused
            LinkState.Replaced -> R.string.state_replaced
            LinkState.Outdated -> R.string.state_outdated
        },
    )
    Row(Modifier.tappable { open = true }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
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
        Column(Modifier.weight(1f).padding(start = 14.dp)) {
            Text(pairing.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Chevron()
    }
    if (open) AlertDialog(
        { open = false },
        {
            if (state == LinkState.Replaced) QuietButton(stringResource(R.string.reconnect)) {
                open = false
                scope.launch(Dispatchers.IO) { app.store.setReplaced(pairing.room, false); app.engine.sync() }
            } else QuietButton(stringResource(R.string.close)) { open = false }
        },
        dismissButton = { QuietButton(stringResource(R.string.unpair)) { open = false; asking = true } },
        title = { Text(pairing.name, style = MaterialTheme.typography.titleLarge) },
        text = {
            Column {
                Text(text, style = MaterialTheme.typography.bodyMedium)
                Text("${stringResource(R.string.relay)}: ${pairing.relay.substringAfter("://")}", style = MaterialTheme.typography.bodyMedium)
            }
        },
    )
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
                .heightIn(min = 48.dp).then(inset),
            Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_play), null, Modifier.size(22.dp))
            Text(stringResource(Notifier.nameOf(sound)), style = MaterialTheme.typography.bodyLarge)
        }
        QuietButton(stringResource(R.string.change), onClick = change)
    }
}

/** A setting: its name, and what it is now at the other end. */
@Composable
private fun Setting(title: String, modifier: Modifier, value: @Composable () -> Unit) = Row(modifier.heightIn(min = 56.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium.copy(textAlign = TextAlign.Start))
    value()
}

@Composable
private fun Value(text: String) = Text(text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Urgent(app: App, resumed: Int) {
    val context = LocalContext.current
    val on = remember(resumed) { app.notifier.urgentPassesDnd }
    Setting(stringResource(R.string.urgent_dnd), Modifier.tappable { openChannelSettings(context, Notifier.URGENT) }) {
        Value(stringResource(if (on) R.string.on else R.string.off))
        Chevron()
    }
}

@Composable
private fun Language(activity: ComponentActivity) = LanguageMenu(activity, Modifier.fillMaxWidth()) { name, open ->
    Setting(stringResource(R.string.app_language), Modifier.tappable(open)) { Value("$name  ▾") }
}

@Composable
private fun Updates(app: App, u: UpdateState) {
    val context = LocalContext.current
    val on = u.on == true && u.allowed
    Setting(stringResource(R.string.updates), Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).toggleable(on, role = Role.Switch) { setUpdates(context, it) }.then(inset)) {
        Switch(on, null, colors = SwitchDefaults.colors(checkedTrackColor = Yellow, checkedThumbColor = Ink))
    }
    val news = u.on == true && u.step != Step.Current
    val text = when {
        !news -> stringResource(R.string.version, BuildConfig.VERSION_NAME)
        u.step == Step.Downloading -> stringResource(R.string.update_downloading, u.version, (u.progress * 100).toInt())
        u.step == Step.Installing -> stringResource(R.string.update_installing, u.version)
        else -> stringResource(R.string.update_tap, u.version)
    }
    val act = news && u.step != Step.Downloading && u.step != Step.Installing
    Row(if (act) Modifier.tappable { update(app, u) } else inset.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodyMedium, color = if (news) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun update(app: App, u: UpdateState) = Updater.get(app).run { if (u.step == Step.Ready) install() else look(anyNetwork = true) }

@Composable
private fun UpdateReady(app: App, u: UpdateState, waiting: Boolean) {
    val text = if (u.step == Step.Installing) R.string.update_installing else if (waiting) R.string.update_waits else R.string.update_ready
    val act = { update(app, u) }.takeIf { u.step == Step.Ready && !waiting }
    Banner(stringResource(text, u.version), MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.colorScheme.onSurface, stringResource(R.string.update_now), act)
}

/** A line that wants something. A tap anywhere on it does that. */
@Composable
private fun Banner(text: String, color: Color, onColor: Color, action: String, onClick: (() -> Unit)?) = Row(
    inset.padding(top = 12.dp).fillMaxWidth().clip(MaterialTheme.shapes.medium).background(color).clickable(onClick != null, role = Role.Button) { onClick?.invoke() }
        .heightIn(min = 56.dp).padding(16.dp, 10.dp),
    Arrangement.spacedBy(16.dp), Alignment.CenterVertically,
) {
    Text(text, Modifier.weight(1f), color = onColor, style = MaterialTheme.typography.bodyMedium)
    if (onClick != null) Text(action, color = onColor, style = MaterialTheme.typography.labelLarge)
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
private fun Warning(text: String, onFix: () -> Unit) =
    Banner(text, MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer, stringResource(R.string.fix), onFix)
