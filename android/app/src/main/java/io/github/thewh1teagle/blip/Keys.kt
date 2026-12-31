package io.github.thewh1teagle.blip

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The keys in the Android Keystore: two signing keys per pairing, and one that encrypts the pairing keys on disk. */
object Keys {
    private const val WRAP = "wrap"
    private val store: KeyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private fun biometrics(context: Context) = context.getSystemService(BiometricManager::class.java).canAuthenticate(BIOMETRIC_STRONG)
    fun canUseFingerprint(context: Context) = biometrics(context) == BiometricManager.BIOMETRIC_SUCCESS
    fun canEnrollFingerprint(context: Context) = biometrics(context) == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED

    /** Returns the public key. */
    fun createSigningKey(room: String): ByteArray = create("sign-$room") {}

    /**
     * A key that needs a biometric check for every signature. Without an enrolled biometric Android cannot make one. The
     * protocol still wants a key, so the computer then gets one whose private half is thrown away: nothing can answer a
     * `confirm` question, which counts as no.
     */
    fun createConfirmKey(context: Context, room: String): ByteArray {
        if (!canUseFingerprint(context)) {
            return KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair().public.encoded
        }
        return create("confirm-$room") {
            setUserAuthenticationRequired(true)
            setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
    }

    private fun create(alias: String, more: KeyGenParameterSpec.Builder.() -> Unit): ByteArray {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .apply(more)
            .build()
        return KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec) }.generateKeyPair().public.encoded
    }

    fun sign(room: String, text: String): ByteArray = signature("sign-$room")!!.run { update(text.toByteArray()); sign() }

    /** For BiometricPrompt. Null if there is no such key, or if it died because the enrolled fingerprints changed. */
    fun confirmSignature(room: String): Signature? = runCatching { signature("confirm-$room") }.getOrNull()

    private fun signature(alias: String): Signature? {
        val key = store.getKey(alias, null) as PrivateKey? ?: return null
        return Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
    }

    fun delete(room: String) {
        for (alias in listOf("sign-$room", "confirm-$room")) if (store.containsAlias(alias)) store.deleteEntry(alias)
    }

    fun wrap(secret: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.ENCRYPT_MODE, wrapKey())
        iv + doFinal(secret)
    }

    fun unwrap(data: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, wrapKey(), GCMParameterSpec(128, data, 0, 12))
        doFinal(data, 12, data.size - 12)
    }

    @Synchronized
    private fun wrapKey(): SecretKey {
        (store.getKey(WRAP, null) as SecretKey?)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(WRAP, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }
}
