package io.github.thewh1teagle.blip.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Shapes
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.thewh1teagle.blip.R

val Yellow = Color(0xFFFFC422)
val Ink = Color(0xFF16181D)
val Green = Color(0xFF2FA866)

private val light = lightColorScheme(
    primary = Ink, onPrimary = Color.White, primaryContainer = Yellow, onPrimaryContainer = Ink,
    secondary = Ink, onSecondary = Color.White, secondaryContainer = Color(0xFFFFEDBD), onSecondaryContainer = Ink,
    background = Color.White, onBackground = Ink, surface = Color.White, onSurface = Ink,
    surfaceVariant = Color(0xFFF3F3F1), onSurfaceVariant = Color(0xFF5F636D), surfaceContainerHigh = Color(0xFFF3F3F1),
    surfaceContainerHighest = Color(0xFFE9E9E6), outline = Color(0xFFC9CBD0), outlineVariant = Color(0xFFE6E7EA), error = Color(0xFFB3261E),
)
private val dark = darkColorScheme(
    primary = Yellow, onPrimary = Ink, primaryContainer = Yellow, onPrimaryContainer = Ink,
    secondary = Yellow, onSecondary = Ink, secondaryContainer = Color(0xFF3A3220), onSecondaryContainer = Color(0xFFFFE7A6),
    background = Color(0xFF101216), onBackground = Color(0xFFECEEF2), surface = Color(0xFF181A20), onSurface = Color(0xFFECEEF2),
    surfaceVariant = Color(0xFF1E2128), onSurfaceVariant = Color(0xFFA2A7B3), surfaceContainerHigh = Color(0xFF1E2128),
    surfaceContainerHighest = Color(0xFF2A2E37), outline = Color(0xFF4A4F5B), outlineVariant = Color(0xFF2A2E37), error = Color(0xFFFFB4AB),
)

// Text follows its own direction: a Hebrew phone shows an English question from left to right.
private fun style(size: Int, line: Int, weight: FontWeight = FontWeight.Normal) =
    TextStyle(fontSize = size.sp, lineHeight = line.sp, fontWeight = weight, textDirection = TextDirection.Content)

private val type = Typography(
    headlineLarge = style(32, 38, FontWeight.Bold), headlineMedium = style(26, 32, FontWeight.Bold), titleLarge = style(21, 28, FontWeight.SemiBold),
    titleMedium = style(17, 24, FontWeight.SemiBold), titleSmall = style(14, 20, FontWeight.SemiBold), bodyLarge = style(17, 25),
    bodyMedium = style(15, 22), bodySmall = style(13, 18), labelLarge = style(16, 22, FontWeight.SemiBold),
)

@Composable
fun BlipTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = if (isSystemInDarkTheme()) dark else light,
    typography = type,
    shapes = Shapes(small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(16.dp), large = RoundedCornerShape(24.dp)),
    content = content,
)

/** The logo: the mark on its yellow tile. */
@Composable
fun Logo(size: Dp, modifier: Modifier = Modifier) = Box(modifier.size(size).background(Yellow, RoundedCornerShape(size * 0.23f)), Alignment.Center) {
    Icon(painterResource(R.drawable.ic_notification), null, Modifier.size(size * 0.68f), tint = Ink)
}

private val inside = PaddingValues(horizontal = 20.dp, vertical = 14.dp)

@Composable
fun MainButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, icon: Int? = null, onClick: () -> Unit) = Button(
    onClick, modifier.fillMaxWidth().heightIn(min = 54.dp), enabled, MaterialTheme.shapes.medium,
    ButtonDefaults.buttonColors(containerColor = Yellow, contentColor = Ink), contentPadding = inside,
) { ButtonContent(text, icon) }

@Composable
fun ChoiceButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, icon: Int? = null, onClick: () -> Unit) =
    LinedButton(modifier, enabled, onClick) { ButtonContent(text, icon) }

/** [host] is where a link with a label goes. It is never cut, because its end is what counts. */
@Composable
fun LinkButton(text: String, host: String?, onClick: () -> Unit) = LinedButton(Modifier, true, onClick) {
    Icon(painterResource(R.drawable.ic_open), null, Modifier.padding(end = 10.dp).size(22.dp))
    Column(Modifier.weight(1f, fill = false), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
        if (host != null) Text(
            host, style = MaterialTheme.typography.bodySmall.copy(textDirection = TextDirection.Ltr),
            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun LinedButton(modifier: Modifier, enabled: Boolean, onClick: () -> Unit, content: @Composable RowScope.() -> Unit) = OutlinedButton(
    onClick, modifier.fillMaxWidth().heightIn(min = 54.dp), enabled, MaterialTheme.shapes.medium,
    ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
    border = BorderStroke(1.5.dp, MaterialTheme.colorScheme.outline), contentPadding = inside, content = content,
)

@Composable
fun QuietButton(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) =
    TextButton(onClick, modifier, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface)) {
        Text(text, style = MaterialTheme.typography.labelLarge)
    }

@Composable
private fun RowScope.ButtonContent(text: String, icon: Int?) {
    if (icon != null) Icon(painterResource(icon), null, Modifier.padding(end = 10.dp).size(22.dp))
    Text(text, Modifier.weight(1f, fill = icon == null), style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
}
