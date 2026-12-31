package io.github.thewh1teagle.blip

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import io.github.thewh1teagle.blip.update.Updater

/** adb shell am broadcast -n io.github.thewh1teagle.blip/.TestSource --es updates <url>: looks for updates on a test server. */
class TestSource : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        Updater.get(c).run { source = i.getStringExtra("updates") ?: return; look() }
    }
}
