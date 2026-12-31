package io.github.thewh1teagle.blip

import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import java.util.Locale

/** The context in the language chosen in the app, or in that of the phone if none was chosen. */
fun Context.inAppLanguage(): Context {
    val locale = Locale.forLanguageTag(Prefs(this).language ?: return this)
    return createConfigurationContext(Configuration(resources.configuration).apply { setLocales(LocaleList(locale)); setLayoutDirection(locale) })
}
