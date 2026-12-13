package com.houmus.lotus_mobile

import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

private const val REPO = "damageboy/lotus-teaching-invoices"
private const val MAX_APK_BYTES = 128L * 1024 * 1024
private val stableVersion = Regex("""\d{1,6}\.\d{1,6}\.\d{1,6}""")

internal data class ApkIdentity(val name: String, val version: String, val code: Long, val signer: String)

internal class SignerMismatch : SecurityException()

internal data class AndroidUpdate(val version: String, val size: Long, val sha256: String) {
    fun download(output: OutputStream) {
        val url = "https://github.com/$REPO/releases/download/v$version/${apkName(version)}"
        github(url) { copyVerified(it, output) }
    }

    fun copyVerified(input: InputStream, output: OutputStream) {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        val started = System.nanoTime()
        var count = 0L
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            if (System.nanoTime() - started > 300_000_000_000L) throw IOException("Download timed out")
            count += read
            require(count <= size)
            digest.update(buffer, 0, read)
            output.write(buffer, 0, read)
        }
        require(count == size && digest.digest().hex() == sha256)
    }

    fun verifyApk(current: ApkIdentity, next: ApkIdentity) {
        require(next.name == current.name)
        if (next.signer != current.signer) throw SignerMismatch()
        require(next.version == version && next.code > current.code)
    }
}

internal fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

private fun apkName(version: String) = "Lotus.Teaching.Invoices_${version}_android-arm64.apk"

internal fun selectUpdate(release: JSONObject, installed: String): AndroidUpdate? {
    if (release.getBoolean("draft") || release.getBoolean("prerelease")) return null
    val tag = release.getString("tag_name")
    val version = tag.removePrefix("v")
    if (!tag.startsWith('v') || !stableVersion.matches(version)) return null
    val parts = version.split('.').map(String::toInt)
    val current = installed.split('.').map(String::toInt)
    val firstDifference = parts.indices.firstOrNull { parts[it] != current[it] } ?: return null
    if (parts[firstDifference] < current[firstDifference]) return null

    val assets = release.getJSONArray("assets")
    val asset = requireNotNull((0 until assets.length()).map { assets.getJSONObject(it) }
        .singleOrNull { it.getString("name") == apkName(version) })
    val size = asset.getLong("size")
    val digest = asset.optString("digest")
    require(asset.getString("state") == "uploaded" && size in 1..MAX_APK_BYTES)
    require(digest.matches(Regex("sha256:[0-9a-f]{64}")))
    return AndroidUpdate(version, size, digest.substringAfter(':'))
}

internal fun latestUpdate(installed: String): AndroidUpdate? =
    github("https://api.github.com/repos/$REPO/releases/latest") { input ->
        val bytes = ByteArray(1024 * 1024)
        var count = 0
        while (count < bytes.size) {
            val read = input.read(bytes, count, bytes.size - count)
            if (read < 0) break
            count += read
        }
        require(count < bytes.size)
        selectUpdate(JSONObject(String(bytes, 0, count, Charsets.UTF_8)), installed)
    }

internal class RateLimited : IOException()

private fun <T> github(address: String, read: (InputStream) -> T): T {
    var url = URL(address)
    repeat(4) {
        val connection = url.openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("User-Agent", "Lotus-Teaching-Invoices")
            when (connection.responseCode) {
                200 -> return connection.inputStream.use(read)
                301, 302, 303, 307, 308 -> {
                    url = URL(connection.getHeaderField("Location"))
                    require(url.protocol == "https" && url.host == "release-assets.githubusercontent.com")
                }
                403, 429 -> throw RateLimited()
                else -> throw IOException("GitHub HTTP ${connection.responseCode}")
            }
        } finally {
            connection.disconnect()
        }
    }
    throw IOException("Too many redirects")
}
