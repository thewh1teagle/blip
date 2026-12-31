package io.github.thewh1teagle.blip

import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import io.github.thewh1teagle.blip.ui.BlipTheme
import io.github.thewh1teagle.blip.ui.Main
import io.github.thewh1teagle.blip.update.Updater

class MainActivity : ComponentActivity() {
    /** Counts returns to this screen: permissions may have changed in the settings. */
    private var resumed by mutableIntStateOf(0)

    override fun attachBaseContext(base: Context) = super.attachBaseContext(base.inAppLanguage())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.setHideOverlayWindows(true) // nothing may cover the question whether to pair
        setContent { BlipTheme { Main(this, resumed) } }
    }

    override fun onResume() {
        super.onResume()
        resumed++
        LinkService.start(this)
    }

    override fun onStart() {
        super.onStart()
        Updater.get(this).shown()
    }

    override fun onStop() {
        super.onStop()
        Updater.get(this).hidden()
    }
}
