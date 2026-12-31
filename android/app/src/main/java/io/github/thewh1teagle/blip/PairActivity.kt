package io.github.thewh1teagle.blip

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/** Opened by a pairing link. Keeps the link in memory, starts the app without it, and is gone. */
class PairActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = intent?.dataString
        if (savedInstanceState == null && link != null) {
            app.pendingLink.value = PendingLink(PairingLink.parse(link, allowHttp = BuildConfig.DEBUG))
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        intent = Intent()
        finishAndRemoveTask()
    }
}
