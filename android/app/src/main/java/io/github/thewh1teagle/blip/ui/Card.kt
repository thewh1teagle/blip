package io.github.thewh1teagle.blip.ui

import io.github.thewh1teagle.blip.webLinks
import io.github.thewh1teagle.blip.runsRtl
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.thewh1teagle.blip.Ask
import io.github.thewh1teagle.blip.CardActivity
import io.github.thewh1teagle.blip.FileRef
import io.github.thewh1teagle.blip.Message
import io.github.thewh1teagle.blip.Notifier
import io.github.thewh1teagle.blip.R
import io.github.thewh1teagle.blip.Recorder
import io.github.thewh1teagle.blip.Recording
import io.github.thewh1teagle.blip.Reply
import io.github.thewh1teagle.blip.Status
import io.github.thewh1teagle.blip.app
import io.github.thewh1teagle.blip.choiceLabel
import io.github.thewh1teagle.blip.decodeImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.Date

@Composable
fun Card(m: Message, activity: CardActivity, problem: String?, sending: Boolean) = Box(Modifier.fillMaxSize(), Alignment.BottomCenter) {
    Box(Modifier.fillMaxSize().clickable(remember { MutableInteractionSource() }, null) { activity.finish() })
    Surface(
        Modifier.statusBarsPadding().padding(top = 24.dp).widthIn(max = 560.dp).fillMaxWidth()
            .clickable(remember { MutableInteractionSource() }, null) {},
        RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    ) {
        Column(Modifier.navigationBarsPadding().imePadding()) {
            Header(m, activity)
            // The buttons come after the text, inside the same scroll, so nobody reaches them past a text they have not seen.
            Column(Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 20.dp), Arrangement.spacedBy(12.dp)) {
                MessageText(m, activity)
                m.ask.images.forEach { Picture(m, it) }
                m.ask.audio.forEachIndexed { n, ref -> Sound(m, ref, stringResource(R.string.recording_n, n + 1)) }
                m.ask.open?.let { link -> ChoiceButton(link, icon = R.drawable.ic_open) { activity.openLink(link) } }
                for (link in m.ask.links) {
                    val host = link.host ?: continue
                    LinkButton(link.label ?: stringResource(R.string.open_host, host), host.takeIf { link.label != null }) { activity.openLink(link.url) }
                }
                Spacer(Modifier.height(4.dp))
                when {
                    m.status == Status.Info -> {}
                    m.status == Status.Open -> Answers(m, activity, sending)
                    else -> Note(statusText(m))
                }
                if (problem != null) Text(problem, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

/** The whole text. It can be copied exactly as it was sent, so the direction is a style here and not a hidden character. */
@Composable
private fun MessageText(m: Message, activity: CardActivity) {
    val ask = m.ask
    val style = if (ask.text.length < 120) MaterialTheme.typography.titleLarge else MaterialTheme.typography.bodyLarge
    val direction = when (if (ask.confirm) null else runsRtl(ask.text)) {
        true -> TextDirection.Rtl
        false -> TextDirection.Ltr
        null -> TextDirection.Content
    }
    // The text of a link is always its real address. A `confirm` question stays plain.
    val text = remember(ask.text) {
        buildAnnotatedString {
            append(ask.text)
            if (!ask.confirm) for (found in webLinks(ask.text)) {
                val link = LinkAnnotation.Clickable(found.value, TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))) { activity.openLink(found.value) }
                addLink(link, found.range.first, found.range.last + 1)
            }
        }
    }
    SelectionContainer { Text(text, Modifier.fillMaxWidth(), style = style.copy(textDirection = direction)) }
}

@Composable
fun statusText(m: Message) = when (m.status) {
    Status.Answered -> stringResource(Notifier.answerState(m.delivery), m.answer ?: "")
    Status.Expired -> stringResource(R.string.expired)
    Status.Cancelled -> stringResource(R.string.cancelled)
    Status.Info, Status.Open -> ""
}

@Composable
private fun Header(m: Message, activity: CardActivity) = Row(Modifier.padding(start = 24.dp, end = 12.dp, top = 16.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
    Logo(36.dp)
    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
        Text(m.ask.sender ?: m.computer, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val time = remember(m.exp) { DateFormat.getTimeFormat(activity).format(Date(m.exp)) }
        val from = m.computer.takeIf { m.ask.sender != null }
        // A deadline on another day would need a date, and is not worth a word.
        val until = if (m.status == Status.Open && DateUtils.isToday(m.exp)) stringResource(R.string.until, time) else null
        val line = listOfNotNull(from, until).joinToString(" · ")
        if (line.isNotEmpty()) Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    IconButton({ activity.finish() }) { Icon(painterResource(R.drawable.ic_close), stringResource(R.string.close)) }
}

@Composable
private fun Note(text: String) = Text(
    text, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(16.dp),
    style = MaterialTheme.typography.bodyMedium,
)

@Composable
private fun Picture(m: Message, ref: FileRef) {
    val app = LocalContext.current.app
    val revision by app.store.revision.collectAsState()
    val bitmap by produceState<android.graphics.Bitmap?>(null, ref.blob, revision) {
        if (value == null) value = withContext(Dispatchers.IO) { decodeImage(app.store.file(m.room, ref), 1600) }
    }
    val image = bitmap
    if (image == null) return Note(stringResource(R.string.loading_file))
    Image(image.asImageBitmap(), stringResource(R.string.image), Modifier.fillMaxWidth().heightIn(max = 420.dp).clip(MaterialTheme.shapes.medium), contentScale = ContentScale.Fit)
}

@Composable
private fun Sound(m: Message, ref: FileRef, name: String) {
    val app = LocalContext.current.app
    app.store.revision.collectAsState().value // the file may arrive later
    val file = app.store.file(m.room, ref)
    if (file.exists()) PlayRow(ref.blob, name) { app.player.toggle(ref.blob, file) } else Note(stringResource(R.string.loading_file))
}

@Composable
private fun PlayRow(id: String, name: String, onDelete: (() -> Unit)? = null, onToggle: () -> Unit) {
    val playing = LocalContext.current.app.player.playing.collectAsState().value == id
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.medium).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onToggle, Modifier.background(Yellow, CircleShape)) {
            Icon(painterResource(if (playing) R.drawable.ic_stop else R.drawable.ic_play), stringResource(if (playing) R.string.stop else R.string.play), tint = Ink)
        }
        Text(name, Modifier.weight(1f).padding(horizontal = 12.dp), style = MaterialTheme.typography.bodyMedium)
        if (onDelete != null) IconButton(onDelete) { Icon(painterResource(R.drawable.ic_delete), stringResource(R.string.delete)) }
    }
}

@Composable
private fun Answers(m: Message, activity: CardActivity, sending: Boolean) {
    val ask = m.ask
    val lock = if (ask.confirm) R.drawable.ic_fingerprint else null
    var checked by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var text by rememberSaveable { mutableStateOf("") }
    var voice by remember { mutableStateOf<Recording?>(null) }

    if (ask.confirm) Text(stringResource(R.string.confirm_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    for (choice in ask.buttons) {
        if (ask.multi) CheckRow(activity.choiceLabel(choice), choice in checked) { on -> checked = ask.buttons.filter { if (it == choice) on else it in checked } }
        else activity.choiceLabel(choice).let { label -> ChoiceButton(label, enabled = !sending, icon = lock) { activity.submit(m, label, Reply(listOf(choice))) } }
    }
    val free = text.isNotBlank() || voice != null
    val send = {
        val label = (checked.map(activity::choiceLabel) + listOfNotNull(text.trim().ifEmpty { null })).joinToString(", ").ifEmpty { activity.getString(R.string.voice_reply) }
        activity.submit(m, label, if (free) ask.freeReply(text.trim(), checked) else Reply(checked), voice)
    }
    if (ask.free) FreeAnswer(activity, text, { text = it }, { if (!sending && text.isNotBlank()) send() }, voice) { voice = it }
    if (ask.free || ask.multi) MainButton(stringResource(R.string.send), enabled = !sending && (free || checked.isNotEmpty()), icon = lock, onClick = send)
    if (ask.multi && !free && checked.isEmpty()) {
        val none = stringResource(R.string.none_of_these)
        QuietButton(none, Modifier.fillMaxWidth()) { activity.submit(m, none, Reply(emptyList())) }
    }
}

@Composable
private fun CheckRow(text: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium)
        .background(if (on) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceVariant)
        .toggleable(on, role = Role.Checkbox, onValueChange = onChange).padding(16.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Text(text, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
    Spacer(Modifier.width(12.dp))
    Box(Modifier.size(24.dp).background(if (on) Yellow else MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(7.dp)), Alignment.Center) {
        if (on) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = Ink)
    }
}

@Composable
private fun FreeAnswer(activity: CardActivity, text: String, onText: (String) -> Unit, onSend: () -> Unit, voice: Recording?, onVoice: (Recording?) -> Unit) {
    var startedAt by remember { mutableLongStateOf(0L) }
    var seconds by remember { mutableLongStateOf(0L) }
    var refused by remember { mutableStateOf(false) }
    val stop = {
        startedAt = 0
        onVoice(activity.recorder.finish())
    }
    val start = {
        activity.app.player.stop()
        if (activity.recorder.start()) startedAt = System.currentTimeMillis()
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { if (it) start() else refused = true }
    LaunchedEffect(startedAt) {
        while (startedAt != 0L) {
            seconds = (System.currentTimeMillis() - startedAt) / 1000
            if (seconds * 1000 >= Recorder.MAX_MS) stop()
            delay(250)
        }
    }

    when {
        startedAt != 0L -> Row(
            Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.shapes.medium).padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(stop, Modifier.background(Yellow, CircleShape)) { Icon(painterResource(R.drawable.ic_stop), stringResource(R.string.stop), tint = Ink) }
            Text(DateUtils.formatElapsedTime(seconds), Modifier.padding(horizontal = 12.dp), style = MaterialTheme.typography.labelLarge)
        }
        voice != null -> PlayRow(voice.ref.blob, stringResource(R.string.voice_reply), onDelete = { activity.app.player.stop(); voice.file.delete(); onVoice(null) }) {
            activity.app.player.toggle(voice.ref.blob, voice.file)
        }
        else -> OutlinedTextField(
            text, onText,
            Modifier.fillMaxWidth().onPreviewKeyEvent { key -> // a real keyboard: Enter sends, Shift+Enter makes a new line
                (key.key == Key.Enter && !key.isShiftPressed).also { if (it && key.type == KeyEventType.KeyDown) onSend() }
            },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { onSend() }),
            placeholder = { Text(stringResource(R.string.reply_hint)) }, shape = MaterialTheme.shapes.medium, maxLines = 6,
            textStyle = MaterialTheme.typography.bodyLarge,
            trailingIcon = if (text.isNotEmpty()) null else {
                { IconButton({ permission.launch(CardActivity.MICROPHONE) }) { Icon(painterResource(R.drawable.ic_mic), stringResource(R.string.record)) } }
            },
        )
    }
    if (refused) Text(stringResource(R.string.mic_refused), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
}
