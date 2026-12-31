package io.github.thewh1teagle.blip

import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import android.view.View
import java.util.Locale

/** The context in the language chosen in the app, or in that of the phone if none was chosen. */
fun Context.inAppLanguage(): Context {
    val locale = Locale.forLanguageTag(Prefs(this).language ?: return this)
    return createConfigurationContext(Configuration(resources.configuration).apply { setLocales(LocaleList(locale)); setLayoutDirection(locale) })
}

/** The languages of the app, each with its own name for itself. */
val LANGUAGES = linkedMapOf("en" to "English", "he" to "עברית", "es" to "Español", "fr" to "Français", "de" to "Deutsch", "ru" to "Русский", "ar" to "العربية")

/** The chosen language, or the one that Android picks for the phone. */
fun Context.languageNow(): String =
    Prefs(this).language ?: resources.configuration.locales.let { l -> (0 until l.size()).map { l[it].language.replace("iw", "he") } }.firstOrNull { it in LANGUAGES } ?: "en"

/** What a button shows. Yes and no are translated; the computer still gets the choice exactly as it sent it. */
fun Context.choiceLabel(choice: String): String = when (choice.trim().lowercase(Locale.ROOT)) {
    "yes" -> getString(R.string.choice_yes)
    "no" -> getString(R.string.choice_no)
    else -> choice
}

val Context.isRtl get() = resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL

private const val LRM = "\u200E"
private const val RLM = "\u200F"
private val LINK = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
private val LEFT_TO_RIGHT = Regex("""`[^`\n]+`|https?://[^\s<>"]+|(?<![\w\u0590-\u08FF])[~.]{0,2}/?[\w.@-]+(?:/[\w.@-]+)+/?""", RegexOption.IGNORE_CASE)

/** Whether [text] as a whole runs right to left. Null without letters. Links do not count. */
fun runsRtl(text: String): Boolean? {
    var rtl = 0
    var ltr = 0
    for (char in text.replace(LINK, "")) when (Character.getDirectionality(char)) {
        Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> rtl++
        Character.DIRECTIONALITY_LEFT_TO_RIGHT -> ltr++
    }
    return if (rtl + ltr == 0) null else rtl > ltr
}

/** [text] with every line in the direction of the whole text, also a line that starts with a word of the other direction. */
fun directed(text: String): String {
    val rtl = runsRtl(text) ?: return text
    // Links, paths and commands stay left to right inside a line that runs the other way.
    val parts = if (rtl) text.replace(LEFT_TO_RIGHT) { "\u2066${it.value}\u2069" } else text
    return parts.lineSequence().joinToString("\n") { if (it.isEmpty()) it else (if (rtl) RLM else LRM) + it }
}

class Found(val value: String, val range: IntRange)

/** The web addresses in [text], without the punctuation that ends a sentence. */
fun webLinks(text: String): List<Found> = Regex("""https?://[^\s<>"\u0590-\u08FF\u200B-\u200F\u202A-\u202E\u2066-\u2069]+""", RegexOption.IGNORE_CASE).findAll(text).mapNotNull {
    var link = it.value.trimEnd('.', ',', ';', ':', '!', '?', '\'', '*', '`')
    if (link.endsWith(')') && '(' !in link) link = link.dropLast(1)
    if (isSafeLink(link)) Found(link, it.range.first until it.range.first + link.length) else null
}.toList()

/** The text to show. A `confirm` question stays exactly as it was sent. */
val Ask.shown get() = if (confirm) text else directed(text)
