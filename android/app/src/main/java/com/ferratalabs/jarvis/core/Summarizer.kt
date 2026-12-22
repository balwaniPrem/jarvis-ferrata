package com.ferratalabs.jarvis.core

/**
 * Turns the accessibility tree into the numbered element list the model reads: every visible element that has words
 * or can be acted on, with its bounds, its flags (tap, long-press, edit, scroll) and its id. A password field's text is
 * never read: it is listed by its hint only, marked as a password field. A tappable row with no words of its own takes
 * the words of what is inside it, so the model can tap the row.
 */
object Summarizer {
    const val MAX_ELEMENTS = 180
    const val MAX_LABEL = 120

    fun role(className: String?): String {
        val simple = className?.substringAfterLast('.')?.substringAfterLast('$').orEmpty()
        return simple.ifEmpty { "View" }
    }

    private fun clean(s: String?): String = s?.replace(Regex("\\s+"), " ")?.trim().orEmpty()

    /** The words a node shows. A password field shows only its hint or description. */
    fun ownLabel(n: UiNode): String {
        if (n.password) return clean(n.hint).ifEmpty { clean(n.desc) }
        val parts = listOf(clean(n.text), clean(n.desc)).filter { it.isNotEmpty() }.distinct()
        val words = parts.joinToString(" / ")
        return words.ifEmpty { if (n.editable) clean(n.hint) else "" }
    }

    private fun innerWords(n: UiNode, out: MutableList<String>, budget: IntArray) {
        for (c in n.children) {
            if (budget[0] <= 0) return
            if (!c.visible) continue
            val w = ownLabel(c)
            if (w.isNotEmpty() && w !in out) { out.add(w); budget[0] -= w.length }
            innerWords(c, out, budget)
        }
    }

    fun shortId(viewId: String?): String? = viewId?.substringAfter(":id/")?.takeIf { it.isNotBlank() }

    fun summarize(root: UiNode?, screenW: Int = Int.MAX_VALUE, screenH: Int = Int.MAX_VALUE): List<Element> {
        if (root == null) return emptyList()
        val out = mutableListOf<Element>()
        fun walk(n: UiNode, depth: Int) {
            if (out.size >= MAX_ELEMENTS || depth > 60) return
            if (!n.visible) return
            val b = n.bounds
            val onScreen = !b.empty && b.right > 0 && b.bottom > 0 && b.left < screenW && b.top < screenH
            if (onScreen) {
                var label = ownLabel(n)
                val actionable = n.clickable || n.longClickable || n.editable || n.scrollable
                if (label.isEmpty() && (n.clickable || n.longClickable)) {
                    val words = mutableListOf<String>()
                    innerWords(n, words, intArrayOf(MAX_LABEL))
                    label = words.joinToString(" / ")
                }
                if (label.isNotEmpty() || actionable) {
                    out.add(
                        Element(
                            id = out.size + 1,
                            role = role(n.className),
                            label = label.take(MAX_LABEL),
                            bounds = b,
                            clickable = n.clickable,
                            longClickable = n.longClickable,
                            editable = n.editable,
                            scrollable = n.scrollable,
                            password = n.password,
                            focused = n.focused,
                            enabled = n.enabled,
                            checked = if (n.checkable) n.checked else null,
                            selected = n.selected,
                            viewId = shortId(n.viewId),
                            value = null,
                            handle = n.handle,
                        )
                    )
                }
            }
            for (c in n.children) walk(c, depth + 1)
        }
        walk(root, 0)
        return out
    }

    /** One line per element, in picture pixels when there is a picture. */
    fun line(e: Element, scale: Float): String {
        val b = e.bounds
        val flags = listOfNotNull(
            if (e.clickable) "tap" else null,
            if (e.longClickable) "longpress" else null,
            if (e.editable) "edit" else null,
            if (e.scrollable) "scroll" else null,
            if (e.password) "password field (private: its text is never read)" else null,
            if (e.focused) "focused" else null,
            if (!e.enabled) "disabled" else null,
            e.checked?.let { if (it) "checked" else "unchecked" },
            if (e.selected) "selected" else null,
            e.viewId?.let { "id=$it" },
        ).joinToString(" ")
        val pos = "${(b.left * scale).toInt()},${(b.top * scale).toInt()} ${(b.width * scale).toInt()}x${(b.height * scale).toInt()}"
        return "#${e.id} ${e.role} ${Json.quote(e.label)} $pos" + if (flags.isNotEmpty()) " $flags" else ""
    }
}
