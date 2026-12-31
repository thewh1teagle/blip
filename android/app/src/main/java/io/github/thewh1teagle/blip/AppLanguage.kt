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

private const val RLM = "\u200F"

/** [text] with every mostly right-to-left line running that way, also if it starts with a Latin word, as in "Blip עודכן". */
fun directed(text: String): String = text.lineSequence().joinToString("\n") { line ->
    val rtl = line.count { Character.getDirectionality(it) in listOf(Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC) }
    if (rtl > 0 && rtl * 2 > line.count(Char::isLetter)) RLM + line else line
}

/** The text to show. A `confirm` question stays exactly as it was sent. */
val Ask.shown get() = if (confirm) text else directed(text)
