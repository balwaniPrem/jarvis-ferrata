package com.ferratalabs.jarvis.core

import com.ferratalabs.jarvis.core.Fixtures.el
import com.ferratalabs.jarvis.core.Fixtures.screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GateTest {
    private val policy = Policy()
    private fun decide(c: Command, s: Screen?, app: AppRef? = null, p: Policy = policy) = Gate.decide(GateInput(c, s, app, p))

    @Test fun everyGatedKindAsks() {
        val cases = mapOf(
            "Send" to WaitKind.SEND, "Reply all" to WaitKind.SEND, "Delete" to WaitKind.DELETE, "Move to trash" to WaitKind.DELETE,
            "Pay now" to WaitKind.PAY, "Place order" to WaitKind.PAY, "Buy" to WaitKind.PAY, "Submit" to WaitKind.SUBMIT,
            "Post" to WaitKind.POST, "Publish" to WaitKind.POST, "Approve" to WaitKind.APPROVE, "Accept" to WaitKind.APPROVE,
            "Call" to WaitKind.CALL, "Video call" to WaitKind.CALL, "Dial" to WaitKind.CALL,
        )
        for ((label, kind) in cases) {
            val v = decide(Command.Tap(Target.Element(1)), screen(el(1, label)))
            assertEquals(label, Decision.ASK, v.decision)
            assertTrue(label, kind in v.kinds)
        }
    }

    @Test fun viewIdsCountAsWords() {
        val v = decide(Command.Tap(Target.Element(1)), screen(el(1, "", viewId = "send_button")))
        assertEquals(Decision.ASK, v.decision)
        assertTrue(WaitKind.SEND in v.kinds)
    }

    @Test fun ordinaryTapsAndNavigationAreAllowed() {
        assertEquals(Decision.ALLOW, decide(Command.Tap(Target.Element(1)), screen(el(1, "Display"))).decision)
        assertEquals(Decision.ALLOW, decide(Command.Tap(Target.Element(1)), screen(el(1, "Sender name"))).decision)
        assertEquals(Decision.ALLOW, decide(Command.Scroll(Direction.DOWN), screen()).decision)
        assertEquals(Decision.ALLOW, decide(Command.Global(GlobalKey.BACK), screen()).decision)
        assertEquals(Decision.ALLOW, decide(Command.Open("Settings"), screen(), AppRef("Settings", "com.android.settings")).decision)
        assertEquals(Decision.ALLOW, decide(Command.Say("hi"), null).decision)
    }

    @Test fun aTapOnSomethingUnreadableAsks() {
        val v = decide(Command.Tap(Target.Point(900f, 50f)), screen(el(1, "Display")))
        assertEquals(Decision.ASK, v.decision)
        val hit = decide(Command.Tap(Target.Point(10f, 150f)), screen(el(1, "Send")))
        assertEquals(Decision.ASK, hit.decision)
        assertTrue(WaitKind.SEND in hit.kinds)
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Element(9)), screen(el(1, "Display"))).decision)
    }

    @Test fun passwordFieldsAndSubmittingKeysAsk() {
        val pw = screen(el(1, "PIN", role = "EditText", editable = true, password = true, focused = true))
        val t = decide(Command.Type("1234"), pw)
        assertEquals(Decision.ASK, t.decision)
        assertTrue(WaitKind.PASSWORD in t.kinds)
        assertEquals(Decision.ASK, decide(Command.Type("x", into = 1), pw).decision)
        val field = screen(el(1, "Message", role = "EditText", editable = true, focused = true))
        assertEquals(Decision.ALLOW, decide(Command.Type("hello"), field).decision)
        assertEquals(Decision.ASK, decide(Command.Type("hello\n"), field).decision)
        assertEquals(Decision.ASK, decide(Command.Press("send"), field).decision)
        assertEquals(Decision.ASK, decide(Command.Press("enter"), field).decision)
        assertEquals(Decision.ALLOW, decide(Command.Press("search"), field).decision)
    }

    @Test fun theBlocklistIsNeverReadOrActedIn() {
        val bank = screen(el(1, "Accounts"), pkg = "com.chase.sig.android", label = "Chase")
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Element(1)), bank).decision)
        assertEquals(Decision.ALLOW, decide(Command.Global(GlobalKey.HOME), bank).decision)
        assertEquals(Decision.DENY, decide(Command.Open("Authenticator"), screen(), AppRef("Authenticator", "com.google.android.apps.authenticator2")).decision)
        // By category, from the package name or the app's name.
        assertTrue(policy.blocked("com.example.mybank.mobile"))
        assertTrue(policy.blocked("org.example.app", "First Credit Union"))
        assertTrue(policy.blocked("com.x8bit.bitwarden"))
        assertTrue(!policy.blocked("com.android.settings", "Settings"))
        // Added by the person.
        val mine = Policy(blockedPackages = Policy.DEFAULT_BLOCKED + "com.example.diary")
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Element(1)), screen(el(1, "Entry"), pkg = "com.example.diary", label = "Diary"), p = mine).decision)
        assertEquals(Decision.DENY, decide(Command.Open("Diary"), screen(), AppRef("Diary", "com.example.diary"), p = mine).decision)
        assertEquals(Decision.DENY, decide(Command.Open("Nothing"), screen(), null).decision)
    }

    @Test fun jarvisNeverActsInItsOwnWindowsOrInPrivateScreens() {
        val own = screen(el(1, "Allow"), pkg = "com.ferratalabs.jarvis", label = "Jarvis")
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Element(1)), own).decision)
        val secure = screen(pkg = "com.example.notes", label = "Notes", withheld = true)
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Point(5f, 5f)), secure).decision)
        assertEquals(Decision.DENY, decide(Command.Tap(Target.Element(1)), null).decision)
    }

    @Test fun anyMakesEveryActionAsk() {
        val strict = Policy(alwaysWait = setOf(WaitKind.ANY))
        assertEquals(Decision.ASK, decide(Command.Scroll(Direction.DOWN), screen(), p = strict).decision)
        val words = Policy(waitWords = listOf("checkout cart"))
        assertEquals(Decision.ALLOW, decide(Command.Tap(Target.Element(1)), screen(el(1, "Cart")), p = words).decision)
    }
}
