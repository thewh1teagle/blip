package io.github.thewh1teagle.blip

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectionTest {
    @Test fun `the whole message decides, also for a line that starts with a Latin word`() {
        val shown = directed("עדכון 20:22 · הכול תקין\nCoral: 30% מהאימון\n\nBlip: done")
        assertEquals(listOf(true, true, false, true), shown.lines().map { it.startsWith("\u200F") })
        assertTrue(directed("Two lines of English\nעם עברית").lines().all { it.startsWith("\u200E") })
    }

    @Test fun `links do not count, and stay left to right`() {
        val text = "ראו https://example.com/a/long/address/in/latin?x=1"
        assertEquals(true, runsRtl(text))
        assertEquals("\u200Fראו \u2066https://example.com/a/long/address/in/latin?x=1\u2069", directed(text))
        assertEquals("\u200Fהקובץ \u2066src/main.ts\u2069 שונה ונשמר", directed("הקובץ src/main.ts שונה ונשמר"))
        assertEquals(true, runsRtl("למחוק את drafts/old?"))
        assertFalse(directed("כן/לא").contains('\u2066'))
    }

    @Test fun `without letters nothing changes`() {
        assertNull(runsRtl("30% 12:00"))
        assertEquals("30% 12:00", directed("30% 12:00"))
    }

    @Test fun `addresses in a text end before the punctuation and hide nothing`() {
        fun links(text: String) = webLinks(text).onEach { assertEquals(it.value, text.substring(it.range)) }.map { it.value }
        assertEquals(listOf("https://a.example/x?y=1", "http://b.example"), links("ראו https://a.example/x?y=1, ואז (http://b.example)."))
        assertEquals(listOf("https://a.example/w_(z)"), links("https://a.example/w_(z)"))
        assertEquals(listOf("https://a.example/"), links("https://a.example/\u202Egpj.exe"))
        assertTrue(links("javascript:alert(1) file:///etc/hosts https://").isEmpty())
    }
}
