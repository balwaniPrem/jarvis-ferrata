package com.ferratalabs.jarvis

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.ferratalabs.jarvis.core.Disclosure
import com.ferratalabs.jarvis.core.Model
import com.ferratalabs.jarvis.core.Models
import com.ferratalabs.jarvis.core.Policy
import com.ferratalabs.jarvis.core.Provider
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Jarvis's settings on this phone. API keys are encrypted with an AES key that lives in the Android Keystore and never
 * leaves it; only the ciphertext is stored. Keys are never logged and never shown again once saved.
 */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

    var provider: Provider
        get() = Provider.of(p.getString("provider", Provider.DEMO.id))
        set(v) = p.edit().putString("provider", v.id).apply()

    fun model(pr: Provider): String = p.getString("model.${pr.id}", null) ?: pr.defaultModel
    fun setModel(pr: Provider, v: String) = p.edit().putString("model.${pr.id}", v.trim()).apply()
    fun url(pr: Provider): String? = p.getString("url.${pr.id}", null) ?: pr.defaultUrl
    fun setUrl(pr: Provider, v: String) = p.edit().putString("url.${pr.id}", v.trim()).apply()

    fun hasKey(pr: Provider) = p.contains("key.${pr.id}")
    fun key(pr: Provider): String? = p.getString("key.${pr.id}", null)?.let { KeyVault.decrypt(it) }
    fun setKey(pr: Provider, v: String) {
        if (v.isBlank()) p.edit().remove("key.${pr.id}").apply() else p.edit().putString("key.${pr.id}", KeyVault.encrypt(v.trim())).apply()
    }

    fun host(pr: Provider): String? = if (pr == Provider.DEMO) null else Models.build(pr, model(pr), url(pr), null).host
    fun disclosed(pr: Provider): Boolean = pr == Provider.DEMO || p.contains("disclosed.${Disclosure.key(pr, host(pr))}")
    fun acceptDisclosure(pr: Provider) = p.edit().putLong("disclosed.${Disclosure.key(pr, host(pr))}", System.currentTimeMillis()).apply()

    /** Packages the person added to the blocklist, one per line. The built-in categories always apply. */
    var extraBlocked: String
        get() = p.getString("blocked", "") ?: ""
        set(v) = p.edit().putString("blocked", v).apply()

    var maxSteps: Int
        get() = p.getInt("maxSteps", 20)
        set(v) = p.edit().putInt("maxSteps", v.coerceIn(1, 60)).apply()

    var speak: Boolean
        get() = p.getBoolean("speak", true)
        set(v) = p.edit().putBoolean("speak", v).apply()

    var setupDone: Boolean
        get() = p.getBoolean("setupDone", false)
        set(v) = p.edit().putBoolean("setupDone", v).apply()

    fun policy(): Policy = Policy(
        blockedPackages = Policy.DEFAULT_BLOCKED + extraBlocked.lines().map { it.trim() }.filter { it.isNotEmpty() },
        maxSteps = maxSteps,
    )

    fun buildModel(): Model {
        val pr = provider
        return Models.build(pr, model(pr), url(pr), key(pr))
    }
}

object KeyVault {
    private const val ALIAS = "jarvis-api-keys"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val out = c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(c.iv) + ":" + Base64.getEncoder().encodeToString(out)
    }

    fun decrypt(stored: String): String? = try {
        val (iv, data) = stored.split(":", limit = 2)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.getDecoder().decode(iv)))
        String(c.doFinal(Base64.getDecoder().decode(data)), Charsets.UTF_8)
    } catch (e: Exception) { null }
}
