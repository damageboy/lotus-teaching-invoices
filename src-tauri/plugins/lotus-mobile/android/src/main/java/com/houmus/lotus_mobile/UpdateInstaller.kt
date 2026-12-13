package com.houmus.lotus_mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@Suppress("DEPRECATION")
private fun PackageInfo.identity(): ApkIdentity {
    val signer = if (Build.VERSION.SDK_INT >= 28) {
        requireNotNull(signingInfo).apkContentsSigners.single()
    } else {
        requireNotNull(signatures).single()
    }
    return ApkIdentity(
        packageName,
        requireNotNull(versionName),
        if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong(),
        MessageDigest.getInstance("SHA-256").digest(signer.toByteArray()).hex(),
    )
}

@Suppress("DEPRECATION")
internal fun Activity.installVerified(update: AndroidUpdate): String {
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val current = packageManager.getPackageInfo(packageName, flags).identity()
    require(latestUpdate(current.version) == update)
    val apk = File(cacheDir, "lotus-update.apk")
    // Both the private download and the installer session need space.
    if (cacheDir.usableSpace < 2 * update.size) return "storage"
    try {
        apk.outputStream().use(update::download)
        val next = requireNotNull(packageManager.getPackageArchiveInfo(apk.path, flags)).identity()
        update.verifyApk(current, next)
        val installer = packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(packageName)
            setSize(update.size)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
        }
        val id = installer.createSession(params)
        val install = PendingInstall(id, WeakReference(this))
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, update.size).use { output ->
                    apk.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                val callback = PendingIntent.getBroadcast(
                    this, id, Intent(this, UpdateReceiver::class.java),
                    if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0,
                )
                check(pending.compareAndSet(null, install))
                session.commit(callback.intentSender)
            }
            apk.delete()
            // Relaunching the singleTask activity can dismiss confirmation without a callback.
            return install.result.get(5, TimeUnit.MINUTES)
        } catch (error: Exception) {
            runCatching { installer.abandonSession(id) }
            return "failed"
        } finally {
            pending.compareAndSet(install, null)
        }
    } finally {
        apk.delete()
    }
}

private class PendingInstall(val id: Int, val activity: WeakReference<Activity>) {
    val result = CompletableFuture<String>()
}

private val pending = AtomicReference<PendingInstall>()

class UpdateReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val install = pending.get() ?: return // Successful self-replacement normally restarts the process.
        if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != install.id) return
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            try {
                val activity = checkNotNull(install.activity.get())
                check(activity.hasWindowFocus())
                activity.startActivity(requireNotNull(intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)))
            } catch (error: RuntimeException) {
                install.result.completeExceptionally(error)
            }
            return
        }
        install.result.complete(when (status) {
            PackageInstaller.STATUS_SUCCESS -> "installed"
            PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
            PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
            else -> "failed"
        })
    }
}
