package com.ferratalabs.jarvis

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Ferrata's design tokens, the same as desktop Jarvis's windows: warm monochrome, ink as the accent, iron oxide for one
 * eyebrow only. Content is sharp (radius 0); floating chrome and small status objects are pills.
 */
object Ui {
    const val INK = 0xFF111111.toInt()
    const val SLATE = 0xFF37352F.toInt()
    const val STEEL = 0xFF6B6862.toInt()
    const val LINE = 0xFFE8E6E1.toInt()
    const val LINE_2 = 0xFFF1EFEB.toInt()
    const val SURFACE = 0xFFFFFFFF.toInt()
    const val CANVAS = 0xFFF7F6F3.toInt()
    const val ACCENT_LIT = 0xFF333333.toInt()
    const val RUST = 0xFFA34A32.toInt()
    const val RUST_WASH = 0xFFFBF3F0.toInt()
    const val RUST_LINE = 0xFFE6CFC7.toInt()
    const val POS_BG = 0xFFEDF3EC.toInt(); const val POS_LINE = 0xFFCFE0CD.toInt(); const val POS_INK = 0xFF346538.toInt()
    const val NEG_BG = 0xFFFBECEC.toInt(); const val NEG_LINE = 0xFFE7CFCF.toInt(); const val NEG_INK = 0xFF8F2F2D.toInt()
    const val WARN_BG = 0xFFFBF6E9.toInt(); const val WARN_LINE = 0xFFE6DCC0.toInt(); const val WARN_INK = 0xFF7A5C14.toInt()

    private var displayType: Typeface? = null
    private var body: Typeface? = null
    private var mono: Typeface? = null
    private var monoRegular: Typeface? = null

    fun fonts(c: Context) {
        if (body != null) return
        body = try { c.resources.getFont(R.font.plex_sans) } catch (e: Exception) { Typeface.SANS_SERIF }
        displayType = try { c.resources.getFont(R.font.archivo) } catch (e: Exception) { Typeface.DEFAULT_BOLD }
        mono = try { c.resources.getFont(R.font.plex_mono_medium) } catch (e: Exception) { Typeface.MONOSPACE }
        monoRegular = try { c.resources.getFont(R.font.plex_mono) } catch (e: Exception) { Typeface.MONOSPACE }
    }

    fun dp(c: Context, v: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.resources.displayMetrics).toInt()

    fun box(fill: Int, stroke: Int? = null, radius: Float = 0f, c: Context? = null): GradientDrawable = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = radius
        if (stroke != null && c != null) setStroke(dp(c, 1f), stroke)
    }

    fun column(c: Context, padH: Float = 20f, padV: Float = 0f): LinearLayout = LinearLayout(c).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(c, padH), dp(c, padV), dp(c, padH), dp(c, padV))
    }

    fun lp(c: Context, top: Float = 0f, w: Int = LinearLayout.LayoutParams.MATCH_PARENT): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(w, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(c, top) }

    /** The one iron-oxide element: a pill badge above a heading. */
    fun eyebrow(c: Context, text: String): TextView = TextView(c).apply {
        fonts(c)
        this.text = text.uppercase()
        typeface = mono
        setTextColor(RUST)
        letterSpacing = 0.15f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
        background = box(RUST_WASH, RUST_LINE, 999f, c)
        setPadding(dp(c, 10f), dp(c, 4f), dp(c, 10f), dp(c, 4f))
    }

    fun heading(c: Context, text: String, size: Float = 28f): TextView = TextView(c).apply {
        fonts(c)
        this.text = text
        typeface = displayType
        fontVariationSettings = "'wght' 800"
        setTextColor(INK)
        letterSpacing = -0.03f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    }

    fun sub(c: Context, text: String): TextView = TextView(c).apply {
        fonts(c)
        this.text = text
        typeface = displayType
        fontVariationSettings = "'wght' 600"
        setTextColor(INK)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
    }

    fun body(c: Context, text: String, color: Int = SLATE): TextView = TextView(c).apply {
        fonts(c)
        this.text = text
        typeface = body
        setTextColor(color)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setLineSpacing(0f, 1.5f)
    }

    fun label(c: Context, text: String, color: Int = STEEL): TextView = TextView(c).apply {
        fonts(c)
        this.text = text.uppercase()
        typeface = mono
        setTextColor(color)
        letterSpacing = 0.14f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
    }

    fun mono(c: Context, text: String): TextView = TextView(c).apply {
        fonts(c)
        this.text = text
        typeface = monoRegular
        setTextColor(SLATE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
    }

    /** A content button: sharp. Primary is ink on white text; secondary is a hairline outline. */
    fun button(c: Context, text: String, primary: Boolean = true, onClick: () -> Unit): Button = Button(c).apply {
        fonts(c)
        this.text = text
        isAllCaps = false
        typeface = body
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        stateListAnimator = null
        minHeight = dp(c, 48f)
        setTextColor(if (primary) Color.WHITE else INK)
        val bg = if (primary) box(INK) else box(SURFACE, INK, 0f, c)
        background = RippleDrawable(ColorStateList.valueOf(if (primary) ACCENT_LIT else LINE_2), bg, null)
        setPadding(dp(c, 18f), dp(c, 12f), dp(c, 18f), dp(c, 12f))
        setOnClickListener { onClick() }
    }

    fun input(c: Context, hint: String, value: String = "", secret: Boolean = false, lines: Int = 1): EditText = EditText(c).apply {
        fonts(c)
        this.hint = hint
        setText(value)
        typeface = body
        setTextColor(INK)
        setHintTextColor(STEEL)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        background = box(SURFACE, LINE, 0f, c)
        setPadding(dp(c, 12f), dp(c, 12f), dp(c, 12f), dp(c, 12f))
        inputType = when {
            secret -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            lines > 1 -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        if (lines > 1) { minLines = lines; gravity = Gravity.TOP or Gravity.START }
    }

    /** A content card: white, hairline border, sharp. */
    fun card(c: Context): LinearLayout = LinearLayout(c).apply {
        orientation = LinearLayout.VERTICAL
        background = box(SURFACE, LINE, 0f, c)
        setPadding(dp(c, 16f), dp(c, 16f), dp(c, 16f), dp(c, 16f))
    }

    /** A status chip (pill): pos, neg or warn. */
    fun chip(c: Context, text: String, kind: String): TextView = TextView(c).apply {
        fonts(c)
        this.text = text
        typeface = mono
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
        val (bg, line, ink) = when (kind) { "pos" -> Triple(POS_BG, POS_LINE, POS_INK); "neg" -> Triple(NEG_BG, NEG_LINE, NEG_INK); else -> Triple(WARN_BG, WARN_LINE, WARN_INK) }
        setTextColor(ink)
        background = box(bg, line, 999f, c)
        setPadding(dp(c, 10f), dp(c, 3f), dp(c, 10f), dp(c, 3f))
    }

    fun rule(c: Context): View = View(c).apply {
        setBackgroundColor(LINE)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(c, 1f)).apply { topMargin = dp(c, 20f); bottomMargin = dp(c, 4f) }
    }

    fun monoFace(c: Context): Typeface? { fonts(c); return mono }
    fun bodyFace(c: Context): Typeface? { fonts(c); return body }
}
