package com.ferratalabs.jarvis.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SummarizerTest {
    private val tree = UiNode(
        className = "android.widget.FrameLayout", bounds = Box(0, 0, 1080, 2400),
        children = listOf(
            UiNode(className = "android.widget.TextView", text = "Settings", bounds = Box(40, 100, 600, 180)),
            UiNode(
                className = "android.widget.LinearLayout", clickable = true, bounds = Box(0, 300, 1080, 450),
                children = listOf(
                    UiNode(className = "android.widget.TextView", text = "Network & internet", bounds = Box(120, 320, 800, 380)),
                    UiNode(className = "android.widget.TextView", text = "Mobile, Wi-Fi, hotspot", bounds = Box(120, 380, 800, 430)),
                ),
            ),
            UiNode(className = "android.widget.EditText", text = "hunter2", hint = "Password", password = true, editable = true, focused = true, clickable = true, viewId = "com.example:id/pw", bounds = Box(40, 500, 1040, 600)),
            UiNode(className = "android.widget.EditText", text = "", hint = "Search", editable = true, bounds = Box(40, 650, 1040, 750)),
            UiNode(className = "androidx.recyclerview.widget.RecyclerView", scrollable = true, bounds = Box(0, 800, 1080, 2400)),
            UiNode(className = "android.widget.TextView", text = "Hidden", visible = false, bounds = Box(0, 0, 10, 10)),
            UiNode(className = "android.widget.TextView", text = "Off screen", bounds = Box(0, 3000, 100, 3100)),
            UiNode(className = "android.widget.Switch", text = "Dark theme", clickable = true, checkable = true, checked = true, bounds = Box(0, 900, 1080, 1000)),
        ),
    )

    @Test fun listsWhatHasWordsOrCanBeActedOn() {
        val els = Summarizer.summarize(tree, 1080, 2400)
        val labels = els.map { it.label }
        assertTrue(labels.contains("Settings"))
        assertTrue("a tappable row takes its children's words", labels.contains("Network & internet / Mobile, Wi-Fi, hotspot"))
        assertTrue(labels.contains("Network & internet"))
        assertFalse(labels.contains("Hidden"))
        assertFalse(labels.contains("Off screen"))
        assertTrue(els.any { it.role == "RecyclerView" && it.scrollable })
        assertEquals((1..els.size).toList(), els.map { it.id })
    }

    @Test fun aPasswordFieldsTextIsNeverRead() {
        val els = Summarizer.summarize(tree, 1080, 2400)
        val pw = els.first { it.password }
        assertEquals("Password", pw.label)
        val text = Prompt.observation("log in", Screen("com.example", "Example", null, 1080, 2400, els, null), 1, 20)
        assertFalse(text.contains("hunter2"))
        assertTrue(text.contains("password field"))
        assertTrue(text.contains("Keyboard focus: #${pw.id} \"Password\" (a password field)"))
    }

    @Test fun linesAreInPicturePixelsWithFlagsAndIds() {
        val els = Summarizer.summarize(tree, 1080, 2400)
        val sw = els.first { it.role == "Switch" }
        assertEquals("#${sw.id} Switch \"Dark theme\" 0,450 540x50 tap checked", Summarizer.line(sw, 0.5f))
        val pw = els.first { it.password }
        assertTrue(Summarizer.line(pw, 1f).endsWith("id=pw"))
        val search = els.first { it.label == "Search" }
        assertTrue(Summarizer.line(search, 1f).contains(" edit"))
    }

    @Test fun observationNamesTheAppTheScreenAndThePicture() {
        val els = Summarizer.summarize(tree, 1080, 2400)
        val s = Screen("com.android.settings", "Settings", "SettingsHomepageActivity", 1080, 2400, els, Picture(ByteArray(3), 540, 1200))
        val text = Prompt.observation("open network", s, 2, 20, listOf("\"tap #2\" ran."))
        assertTrue(text.startsWith("Task: open network\nStep: 2 of at most 20\nScreen: the picture is 540x1200 pixels (the screen is 1080x2400)."))
        assertTrue(text.contains("App in front: Settings (com.android.settings), screen SettingsHomepageActivity"))
        assertTrue(text.contains("Note: \"tap #2\" ran."))
        val withheld = Prompt.observation("x", Screen("com.bank", "Bank", null, 1080, 2400, emptyList(), null, withheld = true, notes = listOf("private")), 1, 20)
        assertTrue(withheld.contains("Elements: none sent. This screen is private."))
    }
}
