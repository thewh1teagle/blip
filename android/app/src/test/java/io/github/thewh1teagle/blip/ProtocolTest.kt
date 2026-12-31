package io.github.thewh1teagle.blip

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPrivateKeySpec

class ProtocolTest {
    // docs/protocol.md, "Test vectors"
    private val key = Protocol.unb64("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
    private val room = "ZGVmZ2hpamtsbW5vcHFycw"
    private val id = "01JGTESTMESSAGE0000000001"
    private val plain = "{\"kind\":\"ask\",\"text\":\"Deploy? שלום\"}"
    private val body = "yMnKy8zNzs_Q0dLTs5gQRMuTODT2i9hPiWOFk1IJWLzjTMbfyfPhXd-CLXki9PPZ7uXItKlFxjyE_gqeQdCJ4E-adNk"
    private val hostPublic = "BFFcPW6545a5BNP-yn9U_c0MwemXvzddylFa0KbDtANfRTa-OlDzGPv5pUdZAqIhUCvvDVfgjFOyzApW8X2fk1Q"
    private val phonePublic = "BB8UAUa_sbJR-E9N2-DUzc_Xev2YSpUg41eUAh-DErue7JlaCLH6dwTfPcwLUKlmUmP7dxH5X5-KRJxQluR8iSs"
    private val shared = "T-JDkI83iqHCppU4gi5u2QjDIl2GkldVB8ZJkBJFFQo"
    private val keys = Protocol.pairingKeys(key)
    private val h2p = Protocol.Direction.HostToPhone
    private val p2h = Protocol.Direction.PhoneToHost

    @Test fun `pairing keys match the vectors`() {
        assertEquals("xXkx_v3JDsLNrBvCYkCTdme_Y5eS_-QMOwgKqbxO2e0", keys.token)
        assertEquals("GejY6V5r5buivvLpGZam_Uz7e3uglZZuuI9sF9XzqPw", Protocol.b64(keys[h2p]))
        assertEquals("ZyfpBKSxsd98IGd28YkWblGPQPqIetV20dJQwLRLtRs", Protocol.b64(keys[p2h]))
    }

    @Test fun `session keys match the vectors`() {
        val session = Protocol.sessionKeys(Protocol.unb64(shared), key)
        assertEquals("qztJd-HDGKqiD21RfoKKs9WNQ8rsLP_XQDtGkhbtl2c", session.token)
        assertEquals("BzNdqgUtEvINVDEnH7NcQ2QtrAIF103EEm65Mygjfow", Protocol.b64(session[h2p]))
        assertEquals("m5kBcfyUBlN7_DfPcV4OK_VP_uAeIbhdza5b64b1L9Q", Protocol.b64(session[p2h]))
        assertArrayEquals(session.encode(), Protocol.Keys.decode(session.encode()).encode())
    }

    @Test fun `ECDH matches the vectors from both sides`() {
        val phone = privateKey("ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A")
        val host = privateKey("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
        assertEquals(shared, Protocol.b64(Ecdh.shared(phone, Protocol.unb64(hostPublic))))
        assertEquals(shared, Protocol.b64(Ecdh.shared(host, Protocol.unb64(phonePublic))))
        assertEquals(hostPublic, Protocol.b64(Ecdh.encode(Ecdh.publicKey(Protocol.unb64(hostPublic)))))
        repeat(300) { // some have a coordinate that starts with a zero byte
            val own = Ecdh.newKeyPair().public as ECPublicKey
            assertEquals(own.w, Ecdh.publicKey(Ecdh.encode(own)).w)
        }
    }

    @Test fun `a point that is not on the curve is refused`() {
        val good = Protocol.unb64(hostPublic)
        fun bad(change: (ByteArray) -> ByteArray) = assertThrows(IllegalArgumentException::class.java) { Ecdh.publicKey(change(good.copyOf())) }
        bad { it.also { b -> b[64] = (b[64] + 1).toByte() } }
        bad { it.also { b -> b[0] = 2 } }
        bad { it.copyOf(64) }
        bad { it + 0 }
        bad { ByteArray(65).also { b -> b[0] = 4 } }
        bad { ByteArray(65) { -1 }.also { b -> b[0] = 4 } } // larger than the field
    }

    private fun privateKey(scalar: String): PrivateKey = KeyFactory.getInstance("EC").generatePrivate(
        ECPrivateKeySpec(BigInteger(1, Protocol.unb64(scalar)), Ecdh.publicKey(Protocol.unb64(hostPublic)).params),
    )

    @Test fun `sealing and opening match the vectors`() {
        val sealed = Protocol.seal(keys, h2p, room, id, plain.toByteArray(), Protocol.unb64("yMnKy8zNzs_Q0dLT"))
        assertEquals(body, Protocol.b64(sealed))
        assertEquals(plain, String(Protocol.open(keys, h2p, room, id, sealed)))
        assertEquals("mz4s8awau4D-BEFhsIKcAOvvrnLQ78e9GnD2L3_9q3o", Protocol.sha256(plain.toByteArray()))
    }

    @Test fun `a body opens only for its own id, room and direction`() {
        val sealed = Protocol.unb64(body)
        fun fails(block: () -> Unit) = assertThrows(Exception::class.java, block)
        fails { Protocol.open(keys, p2h, room, id, sealed) }
        fails { Protocol.open(keys, h2p, room, id + "2", sealed) }
        fails { Protocol.open(keys, h2p, "x$room", id, sealed) }
        fails { Protocol.open(keys, h2p, room, id, sealed.also { it[20] = (it[20] + 1).toByte() }) }
        fails { Protocol.open(keys, h2p, room, id, ByteArray(10)) }
    }

    private fun ask(json: String) = (Incoming.parse(json.toByteArray()) as Incoming.Question).ask

    @Test fun `an answer is signed exactly as written and names the question`() {
        val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val signed = Protocol.signed(id, plain.toByteArray(), ask("""{"kind":"ask","text":"?","choices":["כן","no"]}"""), Reply(listOf("כן")), null, 7)
        val sig = Signature.getInstance("SHA256withECDSA").run { initSign(pair.private); update(signed.toByteArray()); sign() }
        val sent = JSONObject(String(Protocol.answer(signed, sig)))
        assertTrue(Signature.getInstance("SHA256withECDSA").run {
            initVerify(pair.public); update(sent.getString("signed").toByteArray()); verify(Protocol.unb64(sent.getString("sig")))
        })
        val content = JSONObject(sent.getString("signed"))
        assertEquals("mz4s8awau4D-BEFhsIKcAOvvrnLQ78e9GnD2L3_9q3o", content.getString("reqHash"))
        assertEquals("כן", content.getString("choice"))
        assertEquals(id, content.getString("req"))
        assertFalse(content.has("audio"))
    }

    @Test fun `multi answers are a list and a voice reply carries its hash`() {
        val ask = ask("""{"kind":"ask","text":"?","choices":["a","b","other"],"multi":true}""")
        val content = JSONObject(Protocol.signed(id, plain.toByteArray(), ask, ask.freeReply("more", listOf("a")), VoiceRef("blob-0001", "audio/mp4", "hash"), 7))
        assertEquals(listOf("a", "other"), content.getJSONArray("choice").let { c -> List(c.length()) { c.get(it) } })
        assertEquals("hash", content.getJSONObject("audio").getString("sha256"))
        val none = JSONObject(Protocol.signed(id, plain.toByteArray(), ask, Reply(emptyList()), null, 7))
        assertEquals(0, (none.get("choice") as JSONArray).length())
    }

    @Test fun `a free reply is other only next to choices`() {
        assertEquals(listOf("other"), ask("""{"kind":"ask","text":"?","choices":["a"],"reply":true}""").freeReply("x").choices)
        assertEquals(emptyList<String>(), ask("""{"kind":"ask","text":"?","reply":true}""").freeReply("x").choices)
    }

    @Test fun `broken or unknown content is dropped, and file names cannot leave their folder`() {
        for (bad in listOf("", "[]", "{", """{"kind":"ask"}""", """{"kind":"later","text":"x"}""", """{"kind":"cancel"}""")) assertNull(bad, Incoming.parse(bad.toByteArray()))
        val ask = ask("""{"kind":"ask","text":"x","choices":["a","a",3,""],"open":null,"sender":null,
            "images":[{"blob":"../../secret","type":"image/png"},{"blob":"blob-0001","type":"image/png"},{"blob":"blob-0002","type":"text/html"},7]}""")
        assertEquals(listOf("blob-0001"), ask.images.map { it.blob })
        assertEquals(listOf("a"), ask.choices)
        assertNull(ask.open)
        assertNull(ask.sender)
    }

    @Test fun `the sound says what happened, and an unknown one is the default`() {
        fun sound(json: String) = ask("""{"kind":"ask","text":"x"$json}""").sound
        assertEquals(Sound.Failed, sound(""","sound":"failed""""))
        assertEquals(Sound.Done, sound(""","sound":"done","reply":true"""))
        for (other in listOf("", ""","sound":"loud"""", ""","sound":"Failed"""", ""","sound":7""")) {
            assertEquals(Sound.Done, sound(other))
            assertEquals(Sound.Question, sound("""$other,"choices":["a"]"""))
        }
    }

    @Test fun `only links that cannot reach files or components are safe`() {
        for (good in listOf("https://example.com/a?b#c", "http://example.com", "claude://chat/1", "HTTPS://example.com")) assertTrue(good, isSafeLink(good))
        for (bad in listOf(
            "file:///sdcard/a", "content://x/1", "javascript:alert(1)", "JavaScript:alert(1)", "intent://x#Intent;end", " file:///a", "java\nscript:x",
            "data:text/html,x", "android-app://a", "blip://pair#x", "https://", "https:/x", "example.com", "", "//example.com",
        )) assertFalse(bad, isSafeLink(bad))
    }

    @Test fun `links win over open if all of them are right`() {
        fun parsed(links: String) = ask("""{"kind":"ask","text":"x","open":"claude://chat/1","links":$links}""")
        val good = parsed("""[{"url":"https://a.example/x","label":"דוח"},{"url":"HTTP://b.example:81"},{"url":"https://good.example@evil.example/","label":"good.example"}]""")
        assertEquals(listOf("דוח", null, "good.example"), good.links.map { it.label })
        assertEquals(listOf("a.example", "b.example", "evil.example"), good.links.map { it.host })
        assertNull(good.open)
        assertEquals(listOf("x".repeat(25), null, null), parsed("""[{"url":"https://a.example","label":"${"x".repeat(25)}"},{"url":"https://a.example","label":null},{"url":"https://a.example","label":" "}]""").links.map { it.label })

        val fine = """{"url":"https://a.example"}"""
        val bad = listOf("claude://chat/1", "javascript:alert(1)", "file:///a", "intent://x#Intent;end", "blip://pair#x", "https://", "https://a b", "a.example", "").map { """[$fine,{"url":"$it"}]""" } +
            listOf("x".repeat(26), "a\\nb", "a\\u0000b", "a\\u2028b", "a\u202Eb", "a\u2066b", "\u200Fa", "a\u061Cb").map { """[$fine,{"url":"https://a.example","label":"$it"}]""" } +
            listOf("[]", "[$fine,$fine,$fine,$fine]", "[$fine,null]", "[$fine,7]", """[{"label":"a"}]""", """[{"url":7}]""", """[{"url":"https://a.example","label":7}]""", "7", "null", "{}", "\"https://a.example\"")
        for (links in bad) {
            assertTrue(links, parsed(links).links.isEmpty())
            assertEquals(links, "claude://chat/1", parsed(links).open)
        }
    }

    @Test fun `a message of an older computer keeps its single link`() {
        val old = ask("""{"kind":"ask","text":"x","open":"claude://chat/1","ts":1}""")
        assertTrue(old.links.isEmpty())
        assertEquals("claude://chat/1", old.allLinks.single().url)
        assertNull(old.allLinks.single().host)
        assertEquals("a.example", ask("""{"kind":"ask","text":"x","open":"https://a.example/b"}""").allLinks.single().host)
        assertTrue(ask("""{"kind":"ask","text":"x"}""").allLinks.isEmpty())
    }

    private fun link(relay: String = "https://relay.example", ecdh: String = hostPublic, name: String = "laptop", v: Int = 1): String {
        val json = JSONObject().put("v", v).put("relay", relay).put("room", room).put("key", Protocol.b64(key)).put("ecdh", ecdh).put("name", name)
        return Protocol.b64(json.toString().toByteArray())
    }

    @Test fun `a pairing link is read from both forms`() {
        for (form in listOf("https://relay.example/p#", "blip://pair#")) {
            val parsed = PairingLink.parse(form + link(), allowHttp = false)!!
            assertEquals("relay.example", parsed.relayHost)
            assertEquals("laptop", parsed.name)
            assertArrayEquals(key, parsed.key)
        }
        assertEquals("ab", PairingLink.parse("blip://pair#" + link(name = "a\u202E\nb"), false)!!.name)
    }

    @Test fun `a wrong pairing link is refused`() {
        fun parse(text: String, http: Boolean = false) = PairingLink.parse(text, http)
        assertNull(parse("https://evil.example/p#" + link()))
        assertNull(parse("https://relay.example/other#" + link()))
        assertNull(parse("blip://pair#" + link(relay = "http://10.0.2.2:8787")))
        assertNotNull(parse("blip://pair#" + link(relay = "http://10.0.2.2:8787"), http = true))
        assertNull(parse("blip://pair#" + link(relay = "https://user@relay.example")))
        assertNull(parse("blip://pair#" + link(relay = "https://relay.example/path")))
        assertNull(parse("blip://pair#" + link(v = 2)))
        assertNull(parse("blip://pair#" + link(ecdh = hostPublic.dropLast(2) + "AA")))
        assertNull(parse("blip://pair"))
        assertNull(parse("blip://pair#!!"))
        assertNull(parse("hello"))
    }

    @Test fun `a notification has answer buttons only if it shows everything`() {
        fun fits(json: String, slots: Int = 3) = Notifier.fitsNotification(ask("""{"kind":"ask","text":"Deploy?",$json}"""), slots)
        assertTrue(fits(""""choices":["yes","no","other"]"""))
        assertTrue(fits(""""reply":true"""))
        assertFalse(fits(""""choices":["a","b","c","d"]"""))
        assertFalse(fits(""""choices":["a","b","c"],"reply":true"""))
        assertFalse(fits(""""choices":["a","b","c"]""", slots = 2))
        assertFalse(fits(""""choices":["a"],"multi":true"""))
        assertFalse(fits(""""choices":["yes","no"],"confirm":true"""))
        assertFalse(Notifier.fitsNotification(ask("""{"kind":"ask","text":"${"long ".repeat(200)}","choices":["yes"]}"""), 3))
    }
}
