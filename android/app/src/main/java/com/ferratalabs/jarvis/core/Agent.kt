package com.ferratalabs.jarvis.core

/**
 * The agent loop: look at the screen, ask the model, read its commands, pass each through the gate, run it, take a
 * fresh look, and go round until the model says done or asks a question nobody answers, the steps run out, or the
 * person stops it. Nothing about what to do is decided here: every step comes from the model, with the whole screen in
 * front of it. Only stop, pause and the gate are local.
 */
interface Device {
    /** One look at the phone: the app in front, the element list and a picture, with private things left out. */
    fun observe(): Screen
    /** Find an installed app by the name the model used. */
    fun resolveApp(name: String): AppRef?
    /** Run one command the gate allowed. */
    fun perform(c: Command, screen: Screen, app: AppRef?): Outcome
    /** Wait for the screen to settle after an action. */
    fun settle() {}
}

data class Outcome(val ok: Boolean, val text: String)

/** Confirmation of a gated action. `spoken` is what Jarvis says aloud. */
data class Confirmation(val title: String, val reason: String, val spoken: String)

/** The person, as the loop sees them: spoken to, asked, and asked to allow. */
interface Person {
    fun say(text: String)
    /** Ask a question and wait for the answer. Null: no answer (the task ends). */
    fun answer(question: String): String?
    /** Ask to allow a gated action. Only the person's explicit allow returns true. */
    fun confirm(c: Confirmation): Boolean
    /** The person touched the screen while Jarvis was acting: go on? */
    fun resume(why: String): Boolean
}

/** Set from outside: Stop in the notification or overlay, "stop" by voice, volume-down twice; a touch pauses. */
class Control {
    @Volatile var stopped = false
    @Volatile var paused: String? = null
    fun stop() { stopped = true }
}

enum class Status { FINISHED, ASKED, STOPPED, DECLINED, STEPS, FAILED }

data class Result(val status: Status, val summary: String, val steps: Int)

sealed class Event {
    data class Look(val step: Int, val app: String?, val picture: Boolean, val elements: Int) : Event()
    data class Plan(val step: Int, val lines: List<String>, val ignored: List<Ignored>) : Event()
    data class Act(val step: Int, val command: String, val decision: Decision, val outcome: String) : Event()
    data class End(val status: Status, val summary: String) : Event()
}

class Agent(
    private val model: Model,
    private val device: Device,
    private val person: Person,
    private val policy: Policy,
    private val control: Control = Control(),
    private val report: (Event) -> Unit = {},
    private val sleep: (Long) -> Unit = { Thread.sleep(it) },
    private val narrate: Boolean = true,
) {
    /** Pictures are big: only the newest look keeps its picture in what is sent. */
    fun compact(history: List<Message>): List<Message> {
        val lastUser = history.indexOfLast { it.role == "user" }
        return history.mapIndexed { i, m ->
            if (i == lastUser) m else m.copy(parts = m.parts.map { if (it is Part.Image) Part.Text("(an earlier picture of the screen, not sent again)") else it })
        }
    }

    private fun end(status: Status, summary: String, steps: Int): Result {
        report(Event.End(status, summary))
        return Result(status, summary, steps)
    }

    private fun settlePause(): Boolean {
        val why = control.paused ?: return true
        val go = person.resume(why)
        control.paused = null
        if (!go) control.stop()
        return go
    }

    fun run(task: String, context: List<String> = emptyList()): Result {
        val maxSteps = policy.maxSteps
        val system = Prompt.system()
        val history = mutableListOf<Message>()
        var notes = context.toMutableList()

        for (step in 1..maxSteps) {
            if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step - 1)
            if (!settlePause()) return end(Status.STOPPED, "Stopped at your word.", step - 1)

            val screen = try { device.observe() } catch (e: Exception) { return end(Status.FAILED, "Jarvis could not read the screen: ${e.message}", step) }
            report(Event.Look(step, screen.packageName, screen.picture != null, screen.elements.size))
            val parts = mutableListOf<Part>(Part.Text(Prompt.observation(task, screen, step, maxSteps, notes)))
            screen.picture?.let { parts.add(Part.Image("image/jpeg", it.base64())) }
            history.add(Message("user", parts))
            notes = mutableListOf()

            val answer = try { model.complete(ChatRequest(system, compact(history))) } catch (e: Exception) {
                return end(Status.FAILED, "The model did not answer: ${e.message}", step)
            }
            if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step)
            history.add(Message("assistant", listOf(Part.Text(answer))))
            val plan = Commands.parse(answer)
            report(Event.Plan(step, plan.commands.map { Commands.describe(it) }, plan.ignored))
            if (plan.ignored.isNotEmpty()) notes.add("These lines were not commands and were ignored: " + plan.ignored.joinToString("; ") { "${Json.quote(it.line)} (${it.why})" })
            if (plan.commands.isEmpty()) { notes.add("Answer with commands only, one per line."); continue }

            for (c in plan.commands) {
                if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step)
                when (c) {
                    is Command.Done -> return end(Status.FINISHED, c.text.ifEmpty { "Done." }, step)
                    is Command.Ask -> {
                        val reply = person.answer(c.text)
                        if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step)
                        if (reply == null) return end(Status.ASKED, c.text, step)
                        notes.add("You asked: ${c.text} The person answered: $reply")
                        break
                    }
                    is Command.Say -> { person.say(c.text); continue }
                    is Command.Wait -> { sleep((c.seconds * 1000).toLong()); continue }
                    else -> {}
                }
                if (!settlePause()) return end(Status.STOPPED, "Stopped at your word.", step)

                val app = if (c is Command.Open) device.resolveApp(c.app) else null
                val verdict = Gate.decide(GateInput(c, screen, app, policy))
                val described = Commands.describe(c)
                when (verdict.decision) {
                    Decision.DENY -> {
                        report(Event.Act(step, described, verdict.decision, "refused"))
                        notes.add("\"$described\" was refused: ${verdict.reason}")
                        break
                    }
                    Decision.ASK -> {
                        val what = Narration.of(c, screen, app)
                        val allowed = person.confirm(Confirmation(what, verdict.reason, "$what. ${verdict.reason} Say confirm to allow it, or no."))
                        if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step)
                        if (!allowed) {
                            report(Event.Act(step, described, verdict.decision, "declined"))
                            return end(Status.DECLINED, "You did not allow: $what. Jarvis stopped.", step)
                        }
                    }
                    Decision.ALLOW -> {}
                }
                if (narrate) person.say(Narration.of(c, screen, app))
                if (control.stopped) return end(Status.STOPPED, "Stopped at your word.", step)
                val r = try { device.perform(c, screen, app) } catch (e: Exception) { Outcome(false, e.message ?: "it failed") }
                report(Event.Act(step, described, verdict.decision, if (r.ok) "done" else "failed"))
                if (!r.ok) notes.add("\"$described\" failed: ${r.text}")
                else notes.add("\"$described\" ran. Look at the new screen before the next step or before saying done.")
                device.settle()
                // One action a turn: the model sees the result before it decides again.
                break
            }
        }
        return end(Status.STEPS, "Stopped after $maxSteps steps without the model saying done.", maxSteps)
    }
}

/** What Jarvis says aloud as it acts, in words a person follows without looking. */
object Narration {
    fun of(c: Command, screen: Screen?, app: AppRef?): String {
        val target = Gate.targetOf(c, screen)
        val name = target?.label?.takeIf { it.isNotBlank() }?.substringBefore(" / ")?.take(60)
        return when (c) {
            is Command.Open -> "Opening ${app?.label ?: c.app}"
            is Command.Tap -> (if (c.long) "Long-pressing " else "Tapping ") + (name ?: "the screen")
            is Command.Type -> if (target?.password == true) "Typing into a password field" else "Typing" + (name?.let { " into $it" } ?: "")
            is Command.Press -> "Pressing ${c.key}"
            is Command.Scroll -> "Scrolling ${c.direction.name.lowercase()}"
            is Command.Swipe -> "Swiping"
            is Command.Global -> when (c.key) {
                GlobalKey.BACK -> "Going back"; GlobalKey.HOME -> "Going home"; GlobalKey.RECENTS -> "Showing recent apps"; GlobalKey.NOTIFICATIONS -> "Opening notifications"
            }
            else -> Commands.describe(c)
        }
    }
}
