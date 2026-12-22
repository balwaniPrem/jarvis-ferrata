package com.ferratalabs.jarvis.core

/** Small screens for the tests. */
object Fixtures {
    fun el(id: Int, label: String, role: String = "Button", clickable: Boolean = true, editable: Boolean = false, password: Boolean = false, focused: Boolean = false, viewId: String? = null, box: Box = Box(0, id * 100, 500, id * 100 + 90), enabled: Boolean = true) =
        Element(id, role, label, box, clickable, false, editable, false, password, focused, enabled, null, false, viewId, null)

    fun screen(vararg elements: Element, pkg: String = "com.example.chat", label: String = "Chat", withheld: Boolean = false) =
        Screen(pkg, label, "MainActivity", 1080, 2400, elements.toList(), null, withheld)
}
