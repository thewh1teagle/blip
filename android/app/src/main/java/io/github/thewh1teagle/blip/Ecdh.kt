package io.github.thewh1teagle.blip

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.KeyAgreement

/** The key agreement of the pairing, on P-256. Public keys are 65 bytes: 4, X, Y. */
object Ecdh {
    private const val SIZE = 32
    private val curve: ECParameterSpec = AlgorithmParameters.getInstance("EC")
        .apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)

    fun newKeyPair(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

    fun encode(key: ECPublicKey): ByteArray = byteArrayOf(4) + bytes(key.w.affineX) + bytes(key.w.affineY)

    private fun bytes(n: BigInteger): ByteArray = n.toByteArray().let { raw ->
        ByteArray(SIZE).also { raw.copyInto(it, maxOf(0, SIZE - raw.size), maxOf(0, raw.size - SIZE)) }
    }

    /** Throws unless this is a point of the curve. With another point the secret could be guessed. */
    fun publicKey(encoded: ByteArray): ECPublicKey {
        require(encoded.size == 1 + 2 * SIZE && encoded[0] == 4.toByte()) { "not an uncompressed point" }
        val x = BigInteger(1, encoded.copyOfRange(1, 1 + SIZE))
        val y = BigInteger(1, encoded.copyOfRange(1 + SIZE, 1 + 2 * SIZE))
        val p = (curve.curve.field as ECFieldFp).p
        require(x < p && y < p) { "outside the field" }
        require((y * y).mod(p) == (x * x * x + curve.curve.a * x + curve.curve.b).mod(p)) { "not on the curve" }
        return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), curve)) as ECPublicKey
    }

    /** The X coordinate of the shared point. */
    fun shared(own: PrivateKey, other: ByteArray): ByteArray =
        KeyAgreement.getInstance("ECDH").run { init(own); doPhase(publicKey(other), true); generateSecret() }
}
