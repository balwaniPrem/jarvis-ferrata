package com.ferratalabs.jarvis.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandsTest {
    private fun one(line: String) = Commands.parseLine(line)

    @Test fun readsEveryCommand() {
        assertEquals(Command.Open("Settings"), one("open \"Settings\""))
        assertEquals(Command.Open("Google Maps"), one("open Google Maps"))
        assertEquals(Command.Tap(Target.Element(3)), one("tap #3"))
        assertEquals(Command.Tap(Target.Point(120f, 480f)), one("tap 120 480"))
        assertEquals(Command.Tap(Target.Element(3)), one("click #3"))
        assertEquals(Command.Tap(Target.Element(4), long = true), one("longpress #4"))
        assertEquals(Command.Tap(Target.Element(4), long = true), one("long press #4"))
        assertEquals(Command.Tap(Target.Point(5f, 6f), long = true), one("long-press 5 6"))
        assertEquals(Command.Type("hello \"you\"\n"), one("type \"hello \\\"you\\\"\\n\""))
        assertEquals(Command.Type("hi", into = 7), one("type \"hi\" in #7"))
        assertEquals(Command.Press("enter"), one("press enter"))
        assertEquals(Command.Press("enter"), one("press return"))
        assertEquals(Command.Press("send"), one("press send"))
        assertEquals(Command.Scroll(Direction.DOWN), one("scroll down"))
        assertEquals(Command.Scroll(Direction.UP, within = 2), one("scroll up #2"))
        assertEquals(Command.Swipe(1f, 2f, 3f, 4f), one("swipe 1 2 3 4"))
        assertEquals(Command.Global(GlobalKey.BACK), one("back"))
        assertEquals(Command.Global(GlobalKey.HOME), one("home"))
        assertEquals(Command.Global(GlobalKey.RECENTS), one("recents"))
        assertEquals(Command.Global(GlobalKey.NOTIFICATIONS), one("notifications"))
        assertEquals(Command.Wait(10.0), one("wait 30"))
        assertEquals(Command.Say("Opening it"), one("say \"Opening it\""))
        assertEquals(Command.Ask("Which one?"), one("ask \"Which one?\""))
        assertEquals(Command.Done("Turned it on"), one("done \"Turned it on\""))
    }

    @Test fun refusesWhatIsNotACommand() {
        for (line in listOf("tap", "tap #0", "tap -1 5", "press cmd+s", "press", "scroll sideways", "swipe 1 2 3", "jump #2", "type", "type \"unclosed")) {
            assertTrue(line, one(line) is Ignored)
        }
    }

    @Test fun listMarkersAndBackticksAreTolerated() {
        assertEquals(Command.Tap(Target.Element(2)), one("1. tap #2"))
        assertEquals(Command.Tap(Target.Element(2)), one("- `tap #2`"))
    }

    @Test fun parseStopsAtDoneOrAsk() {
        val p = Commands.parse("```\nopen \"Settings\"\nI will now tap.\ntap #4\ndone \"ok\"\ntap #5\n```")
        assertEquals(listOf(Command.Open("Settings"), Command.Tap(Target.Element(4)), Command.Done("ok")), p.commands)
        assertEquals(1, p.ignored.size)
        val q = Commands.parse("ask \"Which account?\"\ntap #1")
        assertEquals(listOf(Command.Ask("Which account?")), q.commands)
    }

    @Test fun describeHidesTypedText() {
        assertEquals("type 6 characters in #2", Commands.describe(Command.Type("secret", 2)))
        assertEquals("type \"secret\"", Commands.describe(Command.Type("secret"), showText = true))
        assertTrue(Command.Tap(Target.Element(1)).acting)
        assertTrue(!Command.Say("x").acting)
    }
}
