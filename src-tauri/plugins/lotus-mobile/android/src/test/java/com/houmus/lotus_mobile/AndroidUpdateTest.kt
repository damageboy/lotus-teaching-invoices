package com.houmus.lotus_mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException

class AndroidUpdateTest {
    private val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val asset = """{"name":"Lotus.Teaching.Invoices_0.10.0_android-arm64.apk",
        "state":"uploaded","size":3,"digest":"sha256:$hash"}"""

    private fun release(assets: String = asset) = JSONObject(
        """{"tag_name":"v0.10.0","draft":false,"prerelease":false,"assets":[$assets]}""",
    )

    @Test
    fun selectsOnlyNewerStableArm64Release() {
        val update = selectUpdate(release("""{"name":"latest.json"},$asset"""), "0.9.9")!!
        assertEquals("0.10.0", update.version)
        assertEquals(3L, update.size)
        assertEquals(hash, update.sha256)
        assertNull(selectUpdate(release(), "0.10.0"))
        assertNull(selectUpdate(release(), "1.0.0"))
        assertNull(selectUpdate(release().put("draft", true), "0.9.9"))
        assertNull(selectUpdate(release().put("prerelease", true), "0.9.9"))
        assertNull(selectUpdate(release().put("tag_name", "v0.10.0-beta"), "0.9.9"))
        assertNull(selectUpdate(release().put("tag_name", "0.10.0"), "0.9.9"))
    }

    @Test
    fun refusesAmbiguousOrUnverifiableAssets() {
        for (assets in listOf("", "$asset,$asset", asset.replace("arm64", "x86"),
            asset.replace("digest", "missing"), asset.replace(hash, "xyz"),
            asset.replace("uploaded", "new"), asset.replace(":3,", ":999999999,"))) {
            assertThrows(IllegalArgumentException::class.java) { selectUpdate(release(assets), "0.9.9") }
        }
    }

    @Test
    fun checksDigestAndBoundsBytesEvenWithoutContentLength() {
        val update = selectUpdate(release(), "0.9.9")!!
        val output = ByteArrayOutputStream()
        update.copyVerified("abc".byteInputStream(), output)
        assertEquals("abc", output.toString())
        for (input in listOf("ab", "abd", "abcd")) {
            assertThrows(IllegalArgumentException::class.java) {
                update.copyVerified(input.byteInputStream(), ByteArrayOutputStream())
            }
        }
        assertThrows(IOException::class.java) {
            update.copyVerified("abc".byteInputStream(), object : java.io.OutputStream() {
                override fun write(b: Int) = throw IOException("No space left")
            })
        }
    }

    @Test
    fun rejectsWrongPackageSignerVersionAndDowngrades() {
        val update = selectUpdate(release(), "0.9.9")!!
        val current = ApkIdentity("com.houmus.teaching_invoices", "0.9.9", 9009, "release")
        val next = current.copy(version = "0.10.0", code = 10000)
        update.verifyApk(current, next)
        assertThrows(SecurityException::class.java) { update.verifyApk(current, next.copy(signer = "debug")) }
        for (invalid in listOf(next.copy(name = "other"),
            next.copy(version = "0.11.0"), next.copy(code = 9009), next.copy(code = 9008))) {
            assertThrows(IllegalArgumentException::class.java) { update.verifyApk(current, invalid) }
        }
    }
}
