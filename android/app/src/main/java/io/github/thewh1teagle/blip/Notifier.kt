package io.github.thewh1teagle.blip

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.res.Resources
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.view.Gravity
import android.view.View
import android.widget.RemoteViews
import java.util.Locale

/**
 * Shows messages as notifications. The rules:
 * - A notification has answer buttons only if it also shows everything that is being asked. Otherwise one button opens the card.
 * - A tap on the text always opens the card. Only the button of a link opens a link.
 * - Links come after the answers, while there is room. The card has all of them.
 * - `confirm` never has answers or links here.
 * - Every button needs an unlocked phone, and a locked one shows the text only if the user lets it show private content.
 */
class Notifier(private val app: App) {
    private val manager = app.getSystemService(NotificationManager::class.java)

    private val soundAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    init { createChannels() }

    /** Again after a change of the language: that renames them. */
    fun createChannels() {
        fun channel(id: String, name: Int, importance: Int) = NotificationChannel(id, app.local.getString(name), importance)
        // Whoever made the messages of an older version quieter does not want them loud again.
        val importance = manager.getNotificationChannel(MESSAGES)?.takeIf { it.hasUserSetImportance() }?.importance ?: NotificationManager.IMPORTANCE_HIGH
        manager.createNotificationChannels(
            Sound.entries.map { channel(channelId(it), nameOf(it), importance).apply { setSound(fileOf(it), soundAttributes) } } + listOf(
                channel(URGENT, R.string.channel_urgent, NotificationManager.IMPORTANCE_HIGH),
                channel(SERVICE, R.string.channel_service, NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) },
            ),
        )
        manager.deleteNotificationChannel("silent") // of version 0.1.0
        manager.deleteNotificationChannel(MESSAGES) // until version 0.1.5
    }

    /** By name: Android keeps this address for as long as the channel exists, and the numbers of resources change with every build. */
    private fun fileOf(sound: Sound) = Uri.parse("android.resource://${app.packageName}/raw/${sound.name.lowercase(Locale.ROOT)}")

    /**
     * Android takes the sound from the channel alone, and only the one channel "urgent" may pass Do Not Disturb. So an urgent
     * message uses it only when it makes a difference, and otherwise sounds like what happened. A person who has changed the
     * sound or the importance of "urgent" gets what they chose.
     */
    private fun channelOf(ask: Ask): String {
        val own = channelId(ask.sound)
        if (!ask.urgent) return own
        val disturb = manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
        val changed = manager.getNotificationChannel(URGENT)?.let { it.hasUserSetSound() || it.hasUserSetImportance() } == true
        val blocked = manager.getNotificationChannel(own)?.importance == NotificationManager.IMPORTANCE_NONE
        return if (disturb && !changed && !blocked) own else URGENT
    }

    private var preview: Ringtone? = null

    /** Plays what the person hears for [sound] now, which may be a sound of their own. False if that is nothing. */
    fun play(sound: Sound): Boolean {
        preview?.stop()
        val channel = manager.getNotificationChannel(channelId(sound))?.takeIf { it.importance >= NotificationManager.IMPORTANCE_DEFAULT }
        preview = channel?.sound?.let { RingtoneManager.getRingtone(app, it) }?.apply { audioAttributes = soundAttributes; play() }
        return preview != null
    }

    /**
     * Whether urgent messages get through Do Not Disturb. The person allows that on Android's page of the channel: an app could
     * do it itself only with access to the whole Do Not Disturb policy.
     */
    val urgentPassesDnd get() = manager.getNotificationChannel(URGENT)?.canBypassDnd() == true

    /** A new message. Do Not Disturb decides about its sound. */
    fun show(m: Message) = manager.notify(TAG_MESSAGE, m.row, build(m))

    /** Shows it again if it is gone, for example after a reboot. A message without a question is not worth that. */
    fun restore(m: Message) {
        if (m.status == Status.Open && !isShown(m)) show(m)
    }

    /** New content for a notification that is still there. */
    fun refresh(m: Message) {
        if (isShown(m)) show(m)
    }

    /** The message was answered, cancelled or is too late. A message without a question just goes away. */
    fun update(m: Message) = if (m.ask.isQuestion) refresh(m) else remove(m)

    fun remove(m: Message) = manager.cancel(TAG_MESSAGE, m.row)

    private fun isShown(m: Message) = manager.activeNotifications.any {
        it.tag == TAG_MESSAGE && it.id == m.row && it.notification.channelId != MESSAGES // those go away with their channel
    }

    private fun build(m: Message): Notification {
        val ask = m.ask
        val channel = channelOf(ask)
        val title = ask.sender ?: m.computer
        val rtl = runsRtl(ask.text) ?: app.local.isRtl
        val turned = rtl != (Resources.getSystem().configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL)
        val builder = Notification.Builder(app, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(app.getColor(R.color.brand))
            .setContentTitle(if (rtl) "\u200F$title" else title)
            .setContentText(ask.shown)
            .setSubText(m.computer.takeIf { it != title })
            .setWhen(m.received).setShowWhen(true)
            .setOnlyAlertOnce(true)
            .setLocalOnly(true) // a watch could answer while the phone is locked
            .setAllowSystemGeneratedContextualActions(false)
            .setCategory(if (ask.isQuestion) Notification.CATEGORY_MESSAGE else Notification.CATEGORY_STATUS)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(card(m))

        val done = when (m.status) {
            Status.Open, Status.Info -> null
            Status.Answered -> app.local.getString(answerState(m.delivery), m.answer)
            Status.Expired -> app.local.getString(R.string.expired)
            Status.Cancelled -> app.local.getString(R.string.cancelled)
        }
        if (done != null) {
            builder.setContentText(done).setStyle(Notification.BigTextStyle().bigText("$done\n${ask.shown}")).setAutoCancel(true)
            if (turned) builder.turn(title, done, "$done\n${ask.shown}", rtl)
            if (m.status == Status.Answered && (m.delivery == Delivery.Sent || m.delivery == Delivery.Delivered)) builder.setTimeoutAfter(6_000)
            return builder.build()
        }

        builder.setPublicVersion(
            Notification.Builder(app, channel).setSmallIcon(R.drawable.ic_notification).setColor(app.getColor(R.color.brand))
                .setContentTitle(m.computer).setContentText(app.local.getString(if (ask.isQuestion) R.string.hidden_question else R.string.hidden_message)).build(),
        )
        val image = ask.images.singleOrNull()?.let { decodeImage(app.store.file(m.room, it), 1024) }
        builder.setStyle(
            if (image != null) Notification.BigPictureStyle().bigPicture(image).setSummaryText(ask.shown) else Notification.BigTextStyle().bigText(ask.shown),
        )
        if (image != null) builder.setLargeIcon(image)
        if (turned && image == null) builder.turn(title, ask.shown.replace('\n', ' '), ask.shown, rtl)

        val play = ask.audio.singleOrNull()?.takeIf { app.store.file(m.room, it).exists() }?.let { ref ->
            val playing = app.player.playing.value == ref.blob
            action(if (playing) R.drawable.ic_stop else R.drawable.ic_play, app.local.getString(if (playing) R.string.stop else R.string.play), playIntent(m))
        }
        val answers = if (fitsNotification(ask, slots = MAX_ACTIONS - listOfNotNull(play).size)) answers(m) else emptyList()
        val main = listOfNotNull(play) + when {
            !ask.isQuestion -> emptyList()
            else -> answers.ifEmpty { listOf(action(null, app.local.getString(if (ask.confirm) R.string.review else R.string.answer), card(m))) }
        }
        val links = when {
            ask.confirm -> emptyList()
            ask.isQuestion -> ask.links
            else -> ask.allLinks
        }
        val buttons = main + links.take(MAX_ACTIONS - main.size).mapIndexed { n, link -> action(R.drawable.ic_open, linkLabel(link), card(m, n)) }
        // Android orders the buttons by the language of the phone, which may run the other way than the message.
        for (button in if (turned) buttons.reversed() else buttons) builder.addAction(button.build())
        if (ask.isQuestion) builder.setOngoing(false) else builder.setAutoCancel(true)
        return builder.build()
    }

    /** Android puts all text on the side where the language of the phone starts. Only an own layout can put it on the other side. */
    private fun Notification.Builder.turn(title: String, line: String, text: String, rtl: Boolean) =
        setStyle(Notification.DecoratedCustomViewStyle())
            .setCustomContentView(turnedText(R.layout.notification_text, title, line, rtl))
            .setCustomBigContentView(turnedText(R.layout.notification_text_big, title, text, rtl))

    private fun turnedText(layout: Int, title: String, text: String, rtl: Boolean) = RemoteViews(app.packageName, layout).apply {
        for ((id, value) in listOf(R.id.title to title, R.id.text to text)) {
            setTextViewText(id, (if (rtl) "\u200F" else "\u200E") + value)
            setInt(id, "setGravity", if (rtl) Gravity.RIGHT else Gravity.LEFT)
        }
    }

    private fun answers(m: Message): List<Notification.Action.Builder> {
        val choices = m.ask.buttons.map { choice -> action(null, app.local.choiceLabel(choice), answerIntent(m, m.ask.choices.indexOf(choice))) }
        if (!m.ask.free) return choices
        val label = app.local.getString(if (m.ask.choices.isEmpty()) R.string.reply else R.string.other)
        val input = RemoteInput.Builder(KEY_TEXT).setLabel(app.local.getString(R.string.reply_hint)).build()
        return choices + action(null, label, answerIntent(m, FREE)).addRemoteInput(input).setAllowGeneratedReplies(false)
    }

    /**
     * Works from the lock screen without unlocking. Only questions without `confirm` have answer buttons here, so what matters
     * still needs a fingerprint. Everything that opens a screen makes Android ask for the unlock by itself.
     */
    private fun action(icon: Int?, title: String, intent: PendingIntent) =
        Notification.Action.Builder(icon?.let { Icon.createWithResource(app, it) }, title, intent).setAuthenticationRequired(false)

    private fun linkLabel(link: Link) = link.label ?: link.host?.let { app.local.getString(R.string.open_host, it) } ?: app.local.getString(R.string.open)

    // The data makes the intents of different messages and buttons different for Android.
    private fun data(m: Message, what: Any) = Uri.fromParts("blip-message", "${m.row}/$what", null)

    /** Opens the card, or directly the link with the number [link]. */
    private fun card(m: Message, link: Int? = null): PendingIntent {
        val intent = CardActivity.intent(app, m, link).setData(data(m, if (link != null) "link$link" else "card"))
        return PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun answerIntent(m: Message, choice: Int): PendingIntent {
        val intent = Intent(app, AnswerReceiver::class.java).setData(data(m, choice))
            .putExtra(LinkService.EXTRA_ROOM, m.room).putExtra(LinkService.EXTRA_ID, m.id).putExtra(EXTRA_CHOICE, choice)
            .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
        // Android writes the typed text into the intent, so that one has to be mutable. It names our receiver explicitly.
        val mutable = if (choice == FREE) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(app, 0, intent, mutable or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun playIntent(m: Message): PendingIntent {
        val intent = Intent(app, LinkService::class.java).setAction(LinkService.ACTION_PLAY).setData(data(m, "play"))
            .putExtra(LinkService.EXTRA_ROOM, m.room).putExtra(LinkService.EXTRA_ID, m.id)
        return PendingIntent.getForegroundService(app, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    // The permanent notification of the service

    fun service(states: Collection<LinkState>): Notification {
        val text = when {
            states.isNotEmpty() && states.all { it == LinkState.Connected } -> R.string.service_connected
            states.any { it == LinkState.Refused || it == LinkState.Replaced || it == LinkState.Outdated } -> R.string.service_problem
            states.isNotEmpty() && states.all { it == LinkState.Offline } -> R.string.service_offline
            else -> R.string.service_connecting
        }
        val open = PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(app, SERVICE).setSmallIcon(R.drawable.ic_notification).setContentTitle(app.local.getString(text))
            .setContentIntent(open).setOngoing(true).setShowWhen(false).setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_DEFERRED).build()
    }

    fun updateService(states: Collection<LinkState>) = manager.notify(SERVICE_ID, service(states))

    companion object {
        const val SERVICE_ID = 1
        const val KEY_TEXT = "text"
        const val EXTRA_CHOICE = "choice"
        const val FREE = -1
        private const val TAG_MESSAGE = "message"
        private const val MESSAGES = "messages"
        const val URGENT = "urgent"
        private const val SERVICE = "service"
        private const val MAX_ACTIONS = 3 // Android shows no more

        /** A channel never changes its sound, so another file needs another id. */
        fun channelId(sound: Sound) = "sound-${sound.name.lowercase(Locale.ROOT)}"

        fun nameOf(sound: Sound) = when (sound) {
            Sound.Done -> R.string.sound_done
            Sound.Failed -> R.string.sound_failed
            Sound.Question -> R.string.sound_question
        }

        /** An expanded notification cuts a longer text, and next to an image there is only one line. */
        private fun isLong(ask: Ask) = ask.text.length > (if (ask.images.isEmpty()) 350 else 60) || ask.text.count { it == '\n' } > (if (ask.images.isEmpty()) 7 else 0)

        fun fitsNotification(ask: Ask, slots: Int) = !ask.confirm && !ask.multi && ask.images.size <= 1 && ask.audio.size <= 1 && !isLong(ask) &&
            ask.buttons.size + (if (ask.free) 1 else 0) <= slots && ask.buttons.all { it.length <= 25 }

        fun answerState(delivery: Delivery) = when (delivery) {
            Delivery.Waiting -> R.string.answer_waiting
            Delivery.Sent, Delivery.Delivered -> R.string.answer_sent
            Delivery.Failed -> R.string.answer_failed
        }
    }
}

/** The buttons of a notification. */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.app
        val message = app.store.message(intent.getStringExtra(LinkService.EXTRA_ROOM) ?: return, intent.getStringExtra(LinkService.EXTRA_ID) ?: return) ?: return
        val choice = intent.getIntExtra(Notifier.EXTRA_CHOICE, Int.MIN_VALUE)
        val reply = if (choice == Notifier.FREE) {
            val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Notifier.KEY_TEXT)?.toString()?.trim()
            if (text.isNullOrEmpty()) return app.notifier.refresh(message) // nothing was said, so nothing is sent
            message.ask.freeReply(text)
        } else {
            Reply(listOf(message.ask.choices.getOrNull(choice) ?: return))
        }
        if (message.ask.confirm) return // has no such buttons
        val pending = goAsync()
        app.engine.post {
            guarded("an answer") {
                if (!app.answer(message, reply)) {
                    app.store.expire(System.currentTimeMillis())
                    app.store.message(message.room, message.id)?.let { app.notifier.update(it) }
                }
            }
            pending.finish()
        }
    }
}
