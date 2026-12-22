package com.ferratalabs.jarvis.core

/** A rectangle in screen pixels. */
data class Box(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width get() = right - left
    val height get() = bottom - top
    val centerX get() = (left + right) / 2f
    val centerY get() = (top + bottom) / 2f
    val empty get() = width <= 0 || height <= 0
    val area get() = if (empty) 0L else width.toLong() * height
    fun contains(x: Float, y: Float) = x >= left && x < right && y >= top && y < bottom
}

/** One node of the accessibility tree, as the platform read it. `handle` is the platform's own object, never sent. */
data class UiNode(
    val className: String? = null,
    val text: String? = null,
    val desc: String? = null,
    val hint: String? = null,
    val viewId: String? = null,
    val bounds: Box = Box(0, 0, 0, 0),
    val clickable: Boolean = false,
    val longClickable: Boolean = false,
    val editable: Boolean = false,
    val scrollable: Boolean = false,
    val password: Boolean = false,
    val focused: Boolean = false,
    val enabled: Boolean = true,
    val checkable: Boolean = false,
    val checked: Boolean = false,
    val selected: Boolean = false,
    val visible: Boolean = true,
    val children: List<UiNode> = emptyList(),
    val handle: Any? = null,
)

/** One element in the list the model sees, numbered #N. Bounds are in screen pixels. */
data class Element(
    val id: Int,
    val role: String,
    val label: String,
    val bounds: Box,
    val clickable: Boolean,
    val longClickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val password: Boolean,
    val focused: Boolean,
    val enabled: Boolean,
    val checked: Boolean?,
    val selected: Boolean,
    val viewId: String?,
    val value: String?,
    val handle: Any? = null,
)

/** A picture of the screen: JPEG bytes and its size in pixels. */
class Picture(val jpeg: ByteArray, val width: Int, val height: Int) {
    fun base64(): String = java.util.Base64.getEncoder().encodeToString(jpeg)
}

/** One look at the phone. */
data class Screen(
    val packageName: String?,
    val appLabel: String?,
    val activity: String?,
    val width: Int,
    val height: Int,
    val elements: List<Element>,
    val picture: Picture?,
    /** The app is on the blocklist, or the screen is private (FLAG_SECURE): nothing from it is read or sent. */
    val withheld: Boolean = false,
    val notes: List<String> = emptyList(),
) {
    /** Picture pixels per screen pixel; 1 when there is no picture. */
    val scale: Float get() = if (picture != null && width > 0) picture.width.toFloat() / width else 1f
    val focusedField: Element? get() = elements.firstOrNull { it.focused && it.editable }
    fun element(id: Int) = elements.firstOrNull { it.id == id }

    /** What is under a point (screen pixels): the smallest tappable element, else the smallest element of any kind. */
    fun hit(x: Float, y: Float): Element? {
        val under = elements.filter { it.bounds.contains(x, y) }
        return under.filter { it.clickable || it.longClickable || it.editable }.minByOrNull { it.bounds.area }
            ?: under.minByOrNull { it.bounds.area }
    }
}
