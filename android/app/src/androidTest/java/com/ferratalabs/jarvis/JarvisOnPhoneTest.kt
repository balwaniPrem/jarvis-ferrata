package com.ferratalabs.jarvis

import android.accessibilityservice.AccessibilityService
import android.app.UiAutomation
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.ferratalabs.jarvis.core.Agent
import com.ferratalabs.jarvis.core.Confirmation
import com.ferratalabs.jarvis.core.Control
import com.ferratalabs.jarvis.core.OpenAICompatible
import com.ferratalabs.jarvis.core.Person
import com.ferratalabs.jarvis.core.Policy
import com.ferratalabs.jarvis.core.Provider
import com.ferratalabs.jarvis.core.Result
import com.ferratalabs.jarvis.core.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Jarvis on a real Android system (the CI emulator), with a scripted model served on 127.0.0.1. The model sees the real
 * screen (picture and element tree) and chooses each step from it; Jarvis acts through its Accessibility service.
 */
@RunWith(AndroidJUnit4::class)
class JarvisOnPhoneTest {
    companion object {
        private const val TAG = "JarvisTest"
        private lateinit var ua: UiAutomation

        fun shell(cmd: String): String {
            val pfd = ua.executeShellCommand(cmd)
            return android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).bufferedReader().use { it.readText() }
        }

        @BeforeClass @JvmStatic
        fun enableJarvis() {
            // Keep accessibility services running while the test drives the device.
            ua = InstrumentationRegistry.getInstrumentation().getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
            shell("settings put secure enabled_accessibility_services com.ferratalabs.jarvis/com.ferratalabs.jarvis.JarvisService")
            shell("settings put secure accessibility_enabled 1")
            val until = SystemClock.uptimeMillis() + 60_000
            while (JarvisService.instance == null && SystemClock.uptimeMillis() < until) SystemClock.sleep(250)
            assertNotNull("Jarvis's Accessibility service did not start", JarvisService.instance)
        }
    }

    class RecordingPerson(private val onConfirm: (Confirmation) -> Boolean = { false }) : Person {
        val said = mutableListOf<String>()
        val confirmations = mutableListOf<Confirmation>()
        override fun say(text: String) { said.add(text); Log.i(TAG, "say: $text") }
        override fun answer(question: String): String? { Log.i(TAG, "ask: $question"); return null }
        override fun confirm(c: Confirmation): Boolean { confirmations.add(c); return onConfirm(c) }
        override fun resume(why: String) = true
    }

    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val service get() = JarvisService.instance!!

    private fun home() {
        service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
        SystemClock.sleep(2000)
    }

    private fun model(server: StubModelServer) = OpenAICompatible(Provider.COMPATIBLE, "stub", "http://127.0.0.1:${server.port}/v1", null)

    private fun logDialog(server: StubModelServer) {
        server.observations.forEachIndexed { i, o ->
            Log.i(TAG, "---- look ${i + 1} ----")
            o.lines().forEach { Log.i(TAG, it) }
            Log.i(TAG, "model: ${server.answers.getOrNull(i)}")
        }
    }

    @Test
    fun opensSettingsAndNavigatesToTheScreenTheModelChose() {
        home()
        var tapped: Int? = null
        StubModelServer { obs ->
            when {
                !obs.contains("(com.android.settings)") -> "open \"Settings\""
                obs.contains("\"Airplane mode") -> "done \"Opened Network & internet in Settings.\""
                else -> StubModelServer.elementId(obs, "Network")?.let { tapped = it; "tap #$it" } ?: "scroll down"
            }
        }.use { server ->
            val policy = Policy(maxSteps = 8)
            val device = AndroidDevice(context, service, policy, settleMs = 2500)
            val person = RecordingPerson()
            val result = Agent(model(server), device, person, policy, Control()).run("Open Settings and go to Network & internet")
            logDialog(server)
            shell("screencap -p /data/local/tmp/jarvis-settings-network.png")
            assertEquals("the task ends with the model saying done: ${result.summary}", Status.FINISHED, result.status)

            // It reached the screen: Settings is in front and shows the Network & internet page.
            val now = device.observe()
            assertEquals("com.android.settings", now.packageName)
            assertTrue("the Network & internet page is showing", now.elements.any { it.label.startsWith("Airplane mode") })

            // The tap was chosen by the model from the real screen tree that Jarvis sent.
            assertNotNull(tapped)
            val tapLook = server.observations.first { it.contains("(com.android.settings)") }
            assertTrue(Regex("^#$tapped \\S+ \"Network", RegexOption.MULTILINE).containsMatchIn(tapLook))
            // Every look carried the full context: the app in front, the element list and a picture of the screen.
            assertTrue(server.observations.all { it.contains("App in front:") && it.contains("Task: Open Settings") })
            // org.json writes "/" as "\\/", so look for the image part and its base64 data URL either way.
            assertTrue("each request carries a picture of the screen", server.bodies.all { it.contains("\"image_url\"") && Regex("data:image\\\\?/jpeg;base64,").containsMatchIn(it) })
            assertEquals("open \"Settings\"", server.answers.first())
            assertTrue(server.answers.contains("tap #$tapped"))
            assertTrue(person.said.first().startsWith("Opening Settings"))
        }
        home()
    }

    @Test
    fun aGatedSendStopsAndWaitsForConfirmation() {
        GateFixtureActivity.sends = 0
        context.startActivity(Intent(context, GateFixtureActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        val until = SystemClock.uptimeMillis() + 15_000
        while (SystemClock.uptimeMillis() < until && service.frontRoot()?.findAccessibilityNodeInfosByText("Send")?.isNotEmpty() != true) SystemClock.sleep(250)
        SystemClock.sleep(1000)

        StubModelServer { obs ->
            StubModelServer.elementId(obs, "Send")?.let { "tap #$it" } ?: "done \"No Send button.\""
        }.use { server ->
            // The fixture is in Jarvis's own package, which Jarvis normally never acts in; this test lifts only that.
            val policy = Policy(selfPackages = emptySet(), maxSteps = 4)
            val device = AndroidDevice(context, service, policy, settleMs = 1500)
            val asked = CountDownLatch(1)
            val release = CountDownLatch(1)
            val person = RecordingPerson { asked.countDown(); release.await(60, TimeUnit.SECONDS); false }
            val result = AtomicReference<Result>()
            val run = Thread { result.set(Agent(model(server), device, person, policy, Control()).run("Send the message")) }
            run.start()

            val didAsk = asked.await(90, TimeUnit.SECONDS)
            if (!didAsk) {
                run.join(5_000)
                logDialog(server)
                Log.i(TAG, "gate run ended without asking: ${result.get()}")
            }
            assertTrue("Jarvis asked before the send (result: ${result.get()}, answers: ${server.answers})", didAsk)
            SystemClock.sleep(1500)
            shell("screencap -p /data/local/tmp/jarvis-gate-waiting.png")
            assertTrue("Jarvis is waiting for the answer", run.isAlive)
            assertEquals("nothing was sent while Jarvis waited", 0, GateFixtureActivity.sends)
            val c = person.confirmations.single()
            assertTrue(c.title, c.title.contains("Send", ignoreCase = true))
            assertTrue(c.reason, c.reason.contains("send", ignoreCase = true))

            release.countDown()
            run.join(30_000)
            logDialog(server)
            assertEquals(Status.DECLINED, result.get().status)
            assertEquals("a declined send never runs", 0, GateFixtureActivity.sends)

            // The password field on that screen was never read: its text is not in anything sent to the model.
            assertTrue(server.bodies.isNotEmpty())
            assertFalse(server.bodies.any { it.contains("hunter2") })
            assertTrue(server.observations.first().contains("password field"))
        }
        home()
    }
}
