package com.ferratalabs.jarvis.core

/**
 * The safety gate, the phone's version of desktop Jarvis's. Every command passes here before it runs. It is code, not
 * the model: the model never sees a way around it, and nothing it writes changes a decision.
 *
 *   - Send, delete, pay, submit, post, approve and call always ask the person, and so does typing into a password field.
 *   - A tap whose target cannot be read asks, because the gate cannot tell what it would do.
 *   - Blocked apps (banking, payment, authenticator, password managers, and any the person adds) are never acted in,
 *     and Jarvis never acts in its own windows, so only the person answers its questions.
 */
enum class Decision { ALLOW, ASK, DENY }

data class Verdict(val decision: Decision, val kinds: List<WaitKind>, val reason: String)

data class GateInput(
    val command: Command,
    val screen: Screen?,
    /** For open: the app it resolved to (label and package), when it resolved. */
    val openTarget: AppRef? = null,
    val policy: Policy,
)

data class AppRef(val label: String, val packageName: String)

object Gate {
    /** Words on a button that mean the tap does one of the consequential things. Whole words only. */
    val WORDS: Map<WaitKind, List<String>> = linkedMapOf(
        WaitKind.SEND to listOf("send", "send now", "reply", "reply all", "forward", "send message", "send email", "send invite", "invite", "share location"),
        WaitKind.DELETE to listOf("delete", "remove", "trash", "move to trash", "erase", "discard", "empty trash", "destroy", "wipe", "uninstall", "archive", "unsubscribe", "revoke", "factory reset", "reset", "clear data", "clear storage", "force stop"),
        WaitKind.PAY to listOf("pay", "pay now", "buy", "buy now", "purchase", "checkout", "check out", "place order", "order", "transfer", "send money", "donate", "subscribe", "upgrade", "add payment", "confirm payment", "install"),
        WaitKind.SUBMIT to listOf("submit", "confirm", "save and submit", "file", "apply", "sign", "sign and submit", "finish", "complete"),
        WaitKind.POST to listOf("post", "publish", "tweet", "share", "comment", "go live", "deploy", "release", "merge", "upload"),
        WaitKind.APPROVE to listOf("approve", "accept", "authorize", "authorise", "allow", "grant", "agree", "ok to pay", "release payment"),
        WaitKind.CALL to listOf("call", "call back", "dial", "voice call", "video call", "start call", "answer", "join call", "join meeting"),
    )

    private fun phrase(p: String) = Regex("(^|[^a-z])" + Regex.escape(p).replace(" ", "\\E\\s+\\Q") + "([^a-z]|$)", RegexOption.IGNORE_CASE)
    private val compiled = WORDS.mapValues { (_, list) -> list.map { it to phrase(it) } }

    /** The kinds a label's words mean, and the words that matched. View ids count too: send_button reads as "send button". */
    fun wordKinds(label: String, extra: List<String> = emptyList()): Pair<List<WaitKind>, List<String>> {
        val kinds = mutableListOf<WaitKind>()
        val words = mutableListOf<String>()
        for ((kind, list) in compiled) {
            val hit = list.firstOrNull { it.second.containsMatchIn(label) }
            if (hit != null) { kinds.add(kind); words.add(hit.first) }
        }
        val custom = extra.firstOrNull { phrase(it).containsMatchIn(label) }
        if (custom != null) { kinds.add(WaitKind.TAP); words.add(custom) }
        return kinds to words
    }

    private fun words(e: Element): String {
        val id = e.viewId?.replace(Regex("[_\\-.]+"), " ")?.replace(Regex("([a-z])([A-Z])"), "$1 $2").orEmpty()
        return "${e.label} $id".trim()
    }

    private fun join(kinds: List<WaitKind>): String {
        val names = mapOf(
            WaitKind.SEND to "send", WaitKind.DELETE to "delete", WaitKind.PAY to "pay", WaitKind.SUBMIT to "submit",
            WaitKind.POST to "post", WaitKind.APPROVE to "approve", WaitKind.CALL to "call", WaitKind.PASSWORD to "type into a password field",
            WaitKind.TAP to "tap", WaitKind.TYPE to "type", WaitKind.KEY to "press a key", WaitKind.SCROLL to "scroll",
            WaitKind.OPEN_APP to "open an app", WaitKind.NAVIGATE to "go back or home",
        )
        val list = kinds.filter { it != WaitKind.ANY }.distinct().map { names[it] ?: it.name.lowercase() }
        return when (list.size) { 0 -> "act"; 1 -> list[0]; else -> list.dropLast(1).joinToString(", ") + " or " + list.last() }
    }

    /** The element a command is aimed at, when it can be told. Coordinates are picture pixels. */
    fun targetOf(c: Command, screen: Screen?): Element? {
        if (screen == null) return null
        return when (c) {
            is Command.Tap -> when (val t = c.target) {
                is Target.Element -> screen.element(t.id)
                is Target.Point -> screen.hit(t.x / screen.scale, t.y / screen.scale)
            }
            is Command.Type -> c.into?.let { screen.element(it) } ?: screen.focusedField
            is Command.Press -> screen.focusedField
            else -> null
        }
    }

    fun decide(input: GateInput): Verdict {
        val c = input.command
        val policy = input.policy
        val screen = input.screen
        if (!c.acting) return Verdict(Decision.ALLOW, emptyList(), "Nothing on the phone changes.")

        val front = screen?.packageName
        // Opening an app is checked against the app it opens; going back or home is always allowed, so Jarvis can
        // leave; everything else against the app in front.
        if (c is Command.Open) {
            val t = input.openTarget ?: return Verdict(Decision.DENY, emptyList(), "No installed app is called \"${c.app}\".")
            if (policy.blocked(t.packageName, t.label)) return Verdict(Decision.DENY, emptyList(), "${t.label} is on Jarvis's blocklist, so Jarvis does not open it, read it or act in it.")
            if (t.packageName in policy.selfPackages) return Verdict(Decision.DENY, emptyList(), "Jarvis does not act in its own windows.")
        } else if (c !is Command.Global) {
            if (screen == null) return Verdict(Decision.DENY, emptyList(), "Jarvis could not read the screen, so it does not act.")
            if (policy.blocked(front, screen.appLabel)) return Verdict(Decision.DENY, emptyList(), "${screen.appLabel ?: front} is on Jarvis's blocklist, so Jarvis does not act in it.")
            if (front != null && front in policy.selfPackages) return Verdict(Decision.DENY, emptyList(), "Jarvis does not act in its own windows; only you answer its questions.")
            if (screen.withheld) return Verdict(Decision.DENY, emptyList(), "This screen is private, so Jarvis cannot see it and does not act in it.")
        }

        val kinds = mutableListOf<WaitKind>()
        var why = ""
        val target = targetOf(c, screen)
        when (c) {
            is Command.Tap -> {
                kinds.add(WaitKind.TAP)
                if (c.target is Target.Element && target == null) return Verdict(Decision.DENY, emptyList(), "There is no element #${c.target.id} on this screen.")
                if (target != null) {
                    if (!target.enabled) return Verdict(Decision.DENY, emptyList(), "#${target.id} is disabled.")
                    val (k, w) = wordKinds(words(target), policy.waitWords)
                    kinds.addAll(k)
                    if (w.isNotEmpty()) why = "The button says \"${target.label.ifEmpty { target.viewId ?: "" }}\"."
                } else {
                    kinds.add(WaitKind.SUBMIT)
                    why = "Jarvis cannot read what this tap is on, so it cannot rule out a send, delete, payment or submit."
                }
            }
            is Command.Type -> {
                kinds.add(WaitKind.TYPE)
                if (c.into != null && target == null) return Verdict(Decision.DENY, emptyList(), "There is no element #${c.into} on this screen.")
                if (target?.password == true) { kinds.add(WaitKind.PASSWORD); why = "The field is a password field." }
                if (c.text.contains('\n')) { kinds.add(WaitKind.SUBMIT); if (why.isEmpty()) why = "The text ends a line, which may send or submit." }
            }
            is Command.Press -> {
                kinds.add(WaitKind.KEY)
                when (c.key) {
                    "send" -> { kinds.add(WaitKind.SEND); why = "The keyboard's send key sends." }
                    "enter", "go", "done" -> { kinds.add(WaitKind.SUBMIT); why = "The keyboard's ${c.key} key may submit or send." }
                }
                if (target?.password == true) { kinds.add(WaitKind.SUBMIT); why = "This submits a password field." }
            }
            is Command.Scroll, is Command.Swipe -> kinds.add(WaitKind.SCROLL)
            is Command.Open -> kinds.add(WaitKind.OPEN_APP)
            is Command.Global -> {
                kinds.add(WaitKind.NAVIGATE)
            }
            else -> {}
        }

        val waiting = kinds.filter { it in policy.alwaysWait }
        if (WaitKind.ANY in policy.alwaysWait || waiting.isNotEmpty()) {
            val list = if (waiting.isEmpty()) listOf(WaitKind.ANY) else waiting
            return Verdict(Decision.ASK, list, "${if (why.isNotEmpty()) "$why " else ""}Jarvis asks before it may ${join(list)}.".trim())
        }
        return Verdict(Decision.ALLOW, kinds, "Allowed: ${Commands.describe(c)}.")
    }
}
