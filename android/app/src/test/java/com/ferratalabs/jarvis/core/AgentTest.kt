package com.ferratalabs.jarvis.core

import com.ferratalabs.jarvis.core.Fixtures.el
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentTest {
    /** A model that answers from a script, and keeps every request it saw. */
    class ScriptedModel(private val answers: List<String>) : Model {
        override val provider = Provider.COMPATIBLE
        override val model = "scripted"
        override val host = "127.0.0.1"
        val requests = mutableListOf<ChatRequest>()
        override fun complete(req: ChatRequest): String {
            requests.add(req)
            return answers.getOrElse(requests.size - 1) { "done \"out of script\"" }
        }
        fun lastText(i: Int) = requests[i].messages.last { it.role == "user" }.parts.filterIsInstance<Part.Text>().joinToString { it.text }
    }

    /** A phone with two screens: home, and Settings once it is opened; Display once #2 is tapped. */
    class FakePhone : Device {
        var screen = "home"
        val done = mutableListOf<Command>()
        var looks = 0
        override fun observe(): Screen {
            looks++
            return when (screen) {
                "home" -> Screen("com.android.launcher", "Home", null, 1080, 2400, listOf(el(1, "Settings")), Picture(byteArrayOf(1, 2, 3), 540, 1200))
                "settings" -> Screen("com.android.settings", "Settings", null, 1080, 2400, listOf(el(1, "Network & internet"), el(2, "Display"), el(3, "Send feedback")), Picture(byteArrayOf(4), 540, 1200))
                "display" -> Screen("com.android.settings", "Settings", null, 1080, 2400, listOf(el(1, "Dark theme")), Picture(byteArrayOf(5), 540, 1200))
                else -> Screen("com.chase.sig.android", "Chase", null, 1080, 2400, emptyList(), null, withheld = true)
            }
        }
        override fun resolveApp(name: String) = if (name.equals("settings", true)) AppRef("Settings", "com.android.settings") else null
        override fun perform(c: Command, screen: Screen, app: AppRef?): Outcome {
            done.add(c)
            if (c is Command.Open) this.screen = "settings"
            if (c == Command.Tap(Target.Element(2)) && this.screen == "settings") this.screen = "display"
            return Outcome(true, "ok")
        }
    }

    class FakePerson(var allow: Boolean = false, var reply: String? = null) : Person {
        val said = mutableListOf<String>()
        val confirmations = mutableListOf<Confirmation>()
        val questions = mutableListOf<String>()
        override fun say(text: String) { said.add(text) }
        override fun answer(question: String): String? { questions.add(question); return reply }
        override fun confirm(c: Confirmation): Boolean { confirmations.add(c); return allow }
        override fun resume(why: String) = true
    }

    private fun agent(m: Model, d: Device, p: Person, policy: Policy = Policy(), control: Control = Control()) = Agent(m, d, p, policy, control, sleep = {})

    @Test fun observeDecideActObserveUntilDone() {
        val m = ScriptedModel(listOf("open \"Settings\"", "tap #2", "done \"Opened Display\""))
        val phone = FakePhone()
        val person = FakePerson()
        val r = agent(m, phone, person).run("open display settings")
        assertEquals(Status.FINISHED, r.status)
        assertEquals("Opened Display", r.summary)
        assertEquals(3, m.requests.size)
        assertEquals(3, phone.looks)
        assertEquals(listOf(Command.Open("Settings"), Command.Tap(Target.Element(2))), phone.done)
        // Every request carries the full context of a fresh look: the task, the app, the elements and the picture.
        assertTrue(m.lastText(1).contains("App in front: Settings (com.android.settings)"))
        assertTrue(m.lastText(1).contains("#2 Button \"Display\""))
        assertTrue(m.lastText(1).contains("Note: \"open Settings\" ran."))
        assertTrue(m.lastText(2).contains("#1 Button \"Dark theme\""))
        // Only the newest look keeps its picture.
        val last = m.requests[2].messages
        assertEquals(1, last.sumOf { msg -> msg.parts.count { it is Part.Image } })
        assertTrue(last.last().parts.any { it is Part.Image })
        assertEquals(listOf("Opening Settings", "Tapping Display"), person.said)
    }

    @Test fun oneActionPerTurnEvenWhenTheModelPlansMore() {
        val m = ScriptedModel(listOf("open \"Settings\"\ntap #2\ntap #1", "done \"ok\""))
        val phone = FakePhone()
        agent(m, phone, FakePerson()).run("x")
        assertEquals(listOf(Command.Open("Settings")), phone.done)
    }

    @Test fun aGatedStepStopsAndWaitsAndADeclineEndsTheTask() {
        val m = ScriptedModel(listOf("open \"Settings\"", "tap #3"))
        val phone = FakePhone()
        val person = FakePerson(allow = false)
        val r = agent(m, phone, person).run("send feedback")
        assertEquals(Status.DECLINED, r.status)
        assertEquals(1, person.confirmations.size)
        assertTrue(person.confirmations[0].spoken.contains("Say confirm to allow it"))
        assertEquals(listOf<Command>(Command.Open("Settings")), phone.done)
    }

    @Test fun anAllowedGatedStepRuns() {
        val m = ScriptedModel(listOf("open \"Settings\"", "tap #3", "done \"sent\""))
        val phone = FakePhone()
        val r = agent(m, phone, FakePerson(allow = true)).run("send feedback")
        assertEquals(Status.FINISHED, r.status)
        assertEquals(Command.Tap(Target.Element(3)), phone.done.last())
    }

    @Test fun refusalsGoBackToTheModelAndNothingRuns() {
        val m = ScriptedModel(listOf("open \"Bank\"", "tap #9", "done \"gave up\""))
        val phone = FakePhone()
        val r = agent(m, phone, FakePerson()).run("x")
        assertEquals(Status.FINISHED, r.status)
        assertTrue(phone.done.isEmpty())
        assertTrue(m.lastText(1).contains("\"open Bank\" was refused"))
        assertTrue(m.lastText(2).contains("\"tap #9\" was refused"))
    }

    @Test fun questionsAreAnsweredByThePerson() {
        val m = ScriptedModel(listOf("ask \"Which setting?\"", "done \"ok\""))
        val person = FakePerson(reply = "display")
        agent(m, FakePhone(), person).run("change a setting")
        assertEquals(listOf("Which setting?"), person.questions)
        assertTrue(m.lastText(1).contains("The person answered: display"))
        val silent = agent(ScriptedModel(listOf("ask \"Which?\"")), FakePhone(), FakePerson(reply = null)).run("x")
        assertEquals(Status.ASKED, silent.status)
    }

    @Test fun theStepBudgetAndStopHold() {
        val m = ScriptedModel(List(10) { "scroll down" })
        val r = agent(m, FakePhone(), FakePerson(), Policy(maxSteps = 3)).run("x")
        assertEquals(Status.STEPS, r.status)
        assertEquals(3, m.requests.size)
        val c = Control()
        val stopping = object : Model by ScriptedModel(List(5) { "scroll down" }) {
            override fun complete(req: ChatRequest): String { c.stop(); return "scroll down" }
        }
        val phone = FakePhone()
        val s = agent(stopping, phone, FakePerson(), control = c).run("x")
        assertEquals(Status.STOPPED, s.status)
        assertTrue(phone.done.isEmpty())
    }

    @Test fun aTouchPausesAndTheModelErrorsEndTheTask() {
        val c = Control().apply { paused = "you touched the screen" }
        var asked = ""
        val p = object : Person by FakePerson() { override fun resume(why: String): Boolean { asked = why; return false } }
        val r = agent(ScriptedModel(listOf("home")), FakePhone(), p, control = c).run("x")
        assertEquals("you touched the screen", asked)
        assertEquals(Status.STOPPED, r.status)
        val failing = object : Model by ScriptedModel(emptyList()) { override fun complete(req: ChatRequest): String = throw ModelError("openai answered 500: down") }
        val f = agent(failing, FakePhone(), FakePerson()).run("x")
        assertEquals(Status.FAILED, f.status)
        assertTrue(f.summary.contains("openai answered 500"))
    }

    @Test fun theDemoRunsTheSameLoopWithNoNetwork() {
        val phone = FakePhone()
        val r = agent(Demo(), phone, FakePerson()).run("open Settings, then tap Display")
        assertEquals(Status.FINISHED, r.status)
        assertEquals(listOf(Command.Open("Settings"), Command.Tap(Target.Element(2))), phone.done)
        assertFalse(Demo().host != null)
    }

    @Test fun disclosureSaysWhatGoesWhere() {
        val cloud = Disclosure.lines(Provider.ANTHROPIC, "api.anthropic.com").joinToString("\n")
        assertTrue(cloud.contains("Anthropic at api.anthropic.com"))
        assertTrue(cloud.contains("a picture of the screen"))
        assertTrue(cloud.contains("no network call to Ferrata Labs"))
        assertTrue(Disclosure.lines(Provider.COMPATIBLE, "192.168.1.20:11434").joinToString().contains("on your own network"))
        assertTrue(Disclosure.lines(Provider.COMPATIBLE, "127.0.0.1:11434").joinToString().contains("on this phone"))
        assertTrue(Disclosure.lines(Provider.DEMO, null).joinToString().contains("Nothing leaves this phone"))
    }
}
