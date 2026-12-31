package io.github.thewh1teagle.blip

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URI

/** Since Android 17 an app may reach devices on the local network only with a permission. Most relays are not there. */
object LocalNetwork {
    const val PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"

    fun isMissing(context: Context) = Build.VERSION.SDK_INT >= 37 && context.checkSelfPermission(PERMISSION) != PackageManager.PERMISSION_GRANTED

    /** Looks the name up, so not on the main thread. */
    fun isLocal(relay: String): Boolean = runCatching { InetAddress.getAllByName(URI(relay).host).any(::isLocal) }.getOrDefault(false)

    fun isLocal(a: InetAddress): Boolean {
        val first = a.address[0].toInt() and 0xff
        val second = a.address[1].toInt() and 0xff
        val shared = if (a is Inet4Address) first == 100 && second in 64..127 else first and 0xfe == 0xfc
        return !a.isLoopbackAddress && (a.isSiteLocalAddress || a.isLinkLocalAddress || shared)
    }
}
