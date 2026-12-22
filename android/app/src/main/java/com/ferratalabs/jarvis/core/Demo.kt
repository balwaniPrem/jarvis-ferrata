package com.ferratalabs.jarvis.core

/**
 * The demo model: no key, no network, the same answer every time. It reads the task as simple steps ("open Settings,
 * then tap Display") and answers one step a turn in the command language, finding elements by their labels in the
 * list Jarvis sent. It exists so Jarvis can be tried, and tested, without any provider.
 */
class Demo : Model {
    override val provider = Provider.DEMO
    override val model = "demo"
    override val host: String? = null

    data class Step(val kind: String, val arg: String)
    data class Seen(val id: Int, val label: String)

    companion object {
        private fun unquote(s: String) = s.trim().trim('"', '“', '”', '\'')

        fun splitSteps(task: String): List<Step> =
            task.split(Regex("\\s*(?:,\\s*(?:and\\s+)?then\\s+|,\\s*and\\s+|\\s+and\\s+then\\s+|\\s+then\\s+|;\\s*)", RegexOption.IGNORE_CASE))
                .map { it.trim().trimEnd('.') }.filter { it.isNotEmpty() }
                .map { p ->
                    fun m(re: String) = Regex(re, RegexOption.IGNORE_CASE).find(p)?.groupValues?.get(1)
                    m("^(?:open|launch|start)\\s+(?:the\\s+)?(.+?)(?:\\s+app)?$")?.let { return@map Step("open", unquote(it)) }
                    m("^(?:type|write|enter)\\s+(.+)$")?.let { return@map Step("type", unquote(it)) }
                    m("^(?:tap|click|press|select|go to)\\s+(?:on\\s+)?(?:the\\s+)?(.+?)(?:\\s+button)?$")?.let { return@map Step("tap", unquote(it)) }
                    m("^scroll\\s+(up|down|left|right)")?.let { return@map Step("scroll", it.lowercase()) }
                    m("^(?:go\\s+)?(back|home)$")?.let { return@map Step(it.lowercase(), "") }
                    Step("unknown", p)
                }

        fun seen(text: String): List<Seen> = Regex("^#(\\d+) (\\S+) \"((?:[^\"\\\\]|\\\\.)*)\"", RegexOption.MULTILINE)
            .findAll(text).map { Seen(it.groupValues[1].toInt(), it.groupValues[3].replace("\\\"", "\"")) }.toList()

        fun find(elements: List<Seen>, label: String): Seen? {
            val l = label.lowercase()
            return elements.firstOrNull { it.label.lowercase() == l }
                ?: elements.firstOrNull { it.label.lowercase().startsWith(l) }
                ?: elements.firstOrNull { it.label.lowercase().contains(l) }
        }
    }

    override fun complete(req: ChatRequest): String {
        val last = req.messages.lastOrNull { it.role == "user" } ?: return "ask \"What should I do?\""
        val text = last.parts.filterIsInstance<Part.Text>().joinToString("\n") { it.text }
        val task = Regex("^Task: (.*)$", RegexOption.MULTILINE).find(text)?.groupValues?.get(1).orEmpty()
        val steps = splitSteps(task)
        val turn = req.messages.count { it.role == "assistant" }
        if (steps.isEmpty() || steps.all { it.kind == "unknown" }) return "ask \"The demo understands simple steps, such as: open Settings, then tap Display. What should I do?\""
        if (turn >= steps.size) return "done \"Did: $task\""
        val s = steps[turn]
        return when (s.kind) {
            "open" -> "open ${Json.quote(s.arg)}"
            "type" -> "type ${Json.quote(s.arg)}"
            "scroll" -> "scroll ${s.arg}"
            "back" -> "back"
            "home" -> "home"
            "tap" -> find(seen(text), s.arg)?.let { "tap #${it.id}" } ?: "ask ${Json.quote("I cannot see \"${s.arg}\" on the screen. Where is it?")}"
            else -> "ask ${Json.quote("The demo does not understand \"${s.arg}\". It knows open, tap, type, scroll, back and home.")}"
        }
    }
}
