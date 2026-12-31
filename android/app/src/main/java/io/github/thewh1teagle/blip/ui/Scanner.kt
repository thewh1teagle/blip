package io.github.thewh1teagle.blip.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import io.github.thewh1teagle.blip.BuildConfig
import io.github.thewh1teagle.blip.PairingLink
import io.github.thewh1teagle.blip.R

/** Reads the pairing code with the camera. The normal way is the camera app of the phone; this is the way around it. */
@Composable
fun Scanner(onLink: (PairingLink) -> Unit) {
    val context = LocalContext.current
    fun granted() = context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    var allowed by remember { mutableStateOf(granted()) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = it }
    LaunchedEffect(Unit) { if (!allowed) permission.launch(Manifest.permission.CAMERA) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { allowed = granted() }

    if (!allowed) return Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(28.dp), Arrangement.spacedBy(20.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
    ) {
        Text(stringResource(R.string.scan_no_camera), style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
        MainButton(stringResource(R.string.allow_camera)) { permission.launch(Manifest.permission.CAMERA) }
    }

    var wrong by remember { mutableStateOf(false) }
    val view = remember {
        BarcodeView(context).apply {
            decoderFactory = DefaultDecoderFactory(listOf(BarcodeFormat.QR_CODE))
            decodeContinuous { result ->
                val link = PairingLink.parse(result.text, allowHttp = BuildConfig.DEBUG)
                wrong = link == null
                if (link != null) {
                    stopDecoding()
                    onLink(link)
                }
            }
        }
    }
    LifecycleResumeEffect(view) {
        view.resume()
        onPauseOrDispose { view.pause() }
    }
    Box(Modifier.fillMaxSize().background(Color.Black), Alignment.Center) {
        AndroidView({ view }, Modifier.fillMaxSize())
        Box(Modifier.size(260.dp).border(4.dp, Yellow, RoundedCornerShape(32.dp)))
        Text(
            stringResource(if (wrong) R.string.scan_wrong else R.string.scan_title),
            Modifier.align(Alignment.TopCenter).safeDrawingPadding().padding(24.dp).background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(14.dp)).padding(16.dp, 10.dp),
            color = Color.White, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center,
        )
    }
}
