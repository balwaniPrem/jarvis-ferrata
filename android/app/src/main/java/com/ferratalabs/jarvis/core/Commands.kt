package com.ferratalabs.jarvis.core

/**
 * The command language, the phone's version of desktop Jarvis's. A model answers with one command per line; anything
 * else on a line is ignored and said so.
 *
 *   open "Settings"               open an app by its name (from the launcher's list of apps)
 *   tap #N | tap X Y              #N is an element from the list Jarvis sent; X Y are pixels in the picture
 *   longpress #N | longpress X Y  a long press ("long press" and "long-press" read the same)
 *   type "text" [in #N]           text as a JSON string, into the field in focus or into #N
 *   press enter                   the keyboard's action key (enter, search, go, send, done or next)
 *   scroll up|down|left|right [#N]
 *   swipe X1 Y1 X2 Y2             a straight swipe, in picture pixels
 *   back | home | recents | notifications
 *   wait 1.5                      seconds, at most 10
 *   say "text"                    tell the person something (spoken aloud)
 *   ask "question"                stop and ask the person (spoken aloud; they answer by voice)
 *   done "summary"                the task is finished
 *
 * "click" is read as "tap", so a model that knows desktop Jarvis's language is understood.
 */
sealed class Target {
    data class Element(val id: Int) : Target()
    data class Point(val x: Float, val y: Float) : Target()
}

enum class Direction { UP, DOWN, LEFT, RIGHT }
enum class GlobalKey { BACK, HOME, RECENTS, NOTIFICATIONS }

sealed class Command {
    data class Open(val app: String) : Command()
    data class Tap(val target: Target, val long: Boolean = false) : Command()
    data class Type(val text: String, val into: Int? = null) : Command()
    data class Press(val key: String) : Command()
    data class Scroll(val direction: Direction, val within: Int? = null) : Command()
    data class Swipe(val x1: Float, val y1: Float, val x2: Float, val y2: Float) : Command()
    data class Global(val key: GlobalKey) : Command()
    data class Wait(val seconds: Double) : Command()
    data class Say(val text: String) : Command()
    data class Ask(val text: String) : Command()
    data class Done(val text: String) : Command()

    /** Whether running it changes something on the phone. */
    val acting: Boolean get() = when (this) {
        is Open, is Tap, is Type, is Press, is Scroll, is Swipe, is Global -> true
        else -> false
    }
}

data class Ignored(val line: String, val why: String)
data class Parsed(val commands: List<Command>, val ignored: List<Ignored>)

object Commands {
    val PRESS_KEYS = setOf("enter", "search", "go", "send", "done", "next", "return")

    /** Words, with "double quoted" JSON strings kept whole. Null when a quote is not closed or cannot be read. */
    fun tokens(line: String): List<String>? {
        val out = mutableListOf<String>()
        var i = 0
        while (i < line.length) {
            val ch = line[i]
            if (ch.isWhitespace()) { i++; continue }
            if (ch == '"' || ch == '“') {
                val close = if (ch == '"') '"' else '”'
                val sb = StringBuilder()
                var j = i + 1
                var closed = false
                while (j < line.length) {
                    val c = line[j]
                    if (c == '\\' && j + 1 < line.length) {
                        when (val n = line[j + 1]) {
                            'n' -> sb.append('\n'); 't' -> sb.append('\t'); 'r' -> sb.append('\r')
                            'u' -> {
                                if (j + 6 > line.length) return null
                                val code = line.substring(j + 2, j + 6).toIntOrNull(16) ?: return null
                                sb.append(code.toChar()); j += 4
                            }
                            else -> sb.append(n)
                        }
                        j += 2; continue
                    }
                    if (c == close || c == '"') { closed = true; break }
                    sb.append(c); j++
                }
                if (!closed) return null
                out.add(sb.toString())
                i = j + 1
            } else {
                var j = i
                while (j < line.length && !line[j].isWhitespace()) j++
                out.add(line.substring(i, j))
                i = j
            }
        }
        return out
    }

    private fun target(t: List<String>): Pair<Target, List<String>>? {
        val first = t.firstOrNull() ?: return null
        if (first.startsWith("#")) {
            val id = first.drop(1).toIntOrNull() ?: return null
            return if (id > 0) Target.Element(id) to t.drop(1) else null
        }
        val x = first.toFloatOrNull() ?: return null
        val y = t.getOrNull(1)?.toFloatOrNull() ?: return null
        if (x < 0 || y < 0 || x.isNaN() || y.isNaN()) return null
        return Target.Point(x, y) to t.drop(2)
    }

    /** One line, or the reason it is not a command. */
    fun parseLine(raw: String): Any {
        val line = raw.trim().replace(Regex("^[-*>\\d.)\\s]+(?=[`a-zA-Z])"), "").trim('`').trim()
        val t0 = tokens(line) ?: return Ignored(line, "it could not be read")
        if (t0.isEmpty()) return Ignored(line, "it could not be read")
        var t = t0
        var op = t[0].lowercase()
        // "long press #3" and "long-press #3" are "longpress #3".
        if (op == "long" && t.getOrNull(1)?.lowercase() == "press") { op = "longpress"; t = listOf("longpress") + t.drop(2) }
        if (op == "long-press" || op == "long_press") op = "longpress"
        val args = t.drop(1)
        val text = { args.joinToString(" ").trim() }
        return when (op) {
            "tap", "click", "longpress" -> {
                val tg = target(args) ?: return Ignored(line, "$op needs X Y or #N")
                Command.Tap(tg.first, long = op == "longpress")
            }
            "type" -> {
                if (args.isEmpty()) return Ignored(line, "type needs text")
                var rest = args
                var into: Int? = null
                if (rest.size >= 3 && rest[rest.size - 2].lowercase() == "in" && rest.last().startsWith("#")) {
                    into = rest.last().drop(1).toIntOrNull()?.takeIf { it > 0 } ?: return Ignored(line, "type ... in #N needs an element")
                    rest = rest.dropLast(2)
                }
                Command.Type(if (rest.size == 1) rest[0] else rest.joinToString(" ").trim(), into)
            }
            "press", "key" -> {
                val k = args.singleOrNull()?.lowercase() ?: return Ignored(line, "press needs one key: ${PRESS_KEYS.joinToString(", ")}")
                if (k !in PRESS_KEYS) return Ignored(line, "on a phone, press takes ${PRESS_KEYS.joinToString(", ")}")
                Command.Press(if (k == "return") "enter" else k)
            }
            "scroll" -> {
                val d = when (args.firstOrNull()?.lowercase()) {
                    "up" -> Direction.UP; "down" -> Direction.DOWN; "left" -> Direction.LEFT; "right" -> Direction.RIGHT
                    else -> return Ignored(line, "scroll needs up, down, left or right")
                }
                val within = args.getOrNull(1)?.takeIf { it.startsWith("#") }?.drop(1)?.toIntOrNull()
                Command.Scroll(d, within)
            }
            "swipe" -> {
                val n = args.take(4).map { it.toFloatOrNull() }
                if (n.size != 4 || n.any { it == null || it < 0 }) return Ignored(line, "swipe needs X1 Y1 X2 Y2")
                Command.Swipe(n[0]!!, n[1]!!, n[2]!!, n[3]!!)
            }
            "back" -> Command.Global(GlobalKey.BACK)
            "home" -> Command.Global(GlobalKey.HOME)
            "recents", "overview" -> Command.Global(GlobalKey.RECENTS)
            "notifications" -> Command.Global(GlobalKey.NOTIFICATIONS)
            "open", "launch" -> if (args.isEmpty()) Ignored(line, "open needs an app name") else Command.Open(text())
            "wait" -> {
                val s = (args.firstOrNull() ?: "1").toDoubleOrNull()
                if (s == null || s < 0 || s.isNaN()) Ignored(line, "wait needs seconds") else Command.Wait(minOf(s, 10.0))
            }
            "say" -> Command.Say(text())
            "ask" -> Command.Ask(text().ifEmpty { "I need your input to continue." })
            "done" -> Command.Done(text())
            else -> Ignored(line, "\"$op\" is not a command")
        }
    }

    /** Read a model's answer. Blank lines and code fences are skipped; nothing after done or ask is read. */
    fun parse(answer: String): Parsed {
        val commands = mutableListOf<Command>()
        val ignored = mutableListOf<Ignored>()
        for (raw in answer.split(Regex("\\r?\\n"))) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith("```") || line.startsWith("//")) continue
            when (val c = parseLine(line)) {
                is Ignored -> ignored.add(Ignored(c.line.take(200), c.why))
                is Command -> {
                    commands.add(c)
                    if (c is Command.Done || c is Command.Ask) break
                }
            }
        }
        return Parsed(commands, ignored)
    }

    private fun tg(t: Target) = when (t) {
        is Target.Element -> "#${t.id}"
        is Target.Point -> "${t.x.toInt()},${t.y.toInt()}"
    }

    /** One line, the way a person reads it. Typed text is shown only as its length unless asked. */
    fun describe(c: Command, showText: Boolean = false): String = when (c) {
        is Command.Open -> "open ${c.app}"
        is Command.Tap -> "${if (c.long) "long-press" else "tap"} ${tg(c.target)}"
        is Command.Type -> (if (showText) "type ${Json.quote(c.text)}" else "type ${c.text.length} characters") + (c.into?.let { " in #$it" } ?: "")
        is Command.Press -> "press ${c.key}"
        is Command.Scroll -> "scroll ${c.direction.name.lowercase()}" + (c.within?.let { " in #$it" } ?: "")
        is Command.Swipe -> "swipe ${c.x1.toInt()},${c.y1.toInt()} to ${c.x2.toInt()},${c.y2.toInt()}"
        is Command.Global -> c.key.name.lowercase()
        is Command.Wait -> "wait ${c.seconds}s"
        is Command.Say -> "say: ${c.text}"
        is Command.Ask -> "ask: ${c.text}"
        is Command.Done -> "done: ${c.text}"
    }
}
