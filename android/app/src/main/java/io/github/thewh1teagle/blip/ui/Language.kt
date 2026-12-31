package io.github.thewh1teagle.blip.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import io.github.thewh1teagle.blip.LANGUAGES
import io.github.thewh1teagle.blip.app
import io.github.thewh1teagle.blip.languageNow

/** A button with the name of the current language, or [button]. It opens a list of all of them, each in its own language. */
@Composable
fun LanguageMenu(
    activity: ComponentActivity, modifier: Modifier = Modifier,
    button: @Composable (name: String, open: () -> Unit) -> Unit = { name, open -> QuietButton("$name  ▾", onClick = open) },
) = Box(modifier) {
    var open by remember { mutableStateOf(false) }
    val now = remember { activity.languageNow() }
    button(LANGUAGES.getValue(now)) { open = true }
    DropdownMenu(open, { open = false }) {
        for ((code, name) in LANGUAGES) DropdownMenuItem({ Text(if (code == now) "$name  ✓" else name, style = MaterialTheme.typography.bodyLarge) }, {
            open = false
            if (code != now) {
                activity.app.setLanguage(code)
                activity.recreate()
            }
        })
    }
}
