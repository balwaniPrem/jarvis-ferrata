package com.ferratalabs.jarvis

import android.annotation.SuppressLint
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * What Jarvis shows over other apps, from its Accessibility service:
 *   - the acting pill, visible whenever Jarvis is working: what it is doing, and Stop. Touching the screen anywhere
 *     else while Jarvis is acting pauses it (Jarvis's own gestures are told apart by time);
 *   - the confirm card, when the gate asks: what Jarvis wants to do and why it asks, with Allow and Don't allow.
 * Jarvis never acts in these windows: only the person answers them.
 */
class Overlay(private val service: JarvisService) {
    private val main = Handler(Looper.getMainLooper())
    private val wm get() = service.getSystemService(WindowManager::class.java)
    private var pill: View? = null
    private var pillText: TextView? = null
    private var card: View? = null
    @Volatile private var ignoreTouchUntil = 0L
    @Volatile var inPrompt = false
    @Volatile private var onTouch: (() -> Unit)? = null

    /** Jarvis's own gesture is in flight: a touch now is Jarvis's, not the person's. */
    fun selfTouch(ms: Long) { ignoreTouchUntil = SystemClock.uptimeMillis() + ms }

    private fun params(touchable: Boolean, gravity: Int, watchOutside: Boolean, wide: Boolean = true) = WindowManager.LayoutParams(
        if (wide) WindowManager.LayoutParams.MATCH_PARENT else WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            (if (watchOutside) WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH else 0) or
            (if (touchable) 0 else WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE),
        PixelFormat.TRANSLUCENT,
    ).apply { this.gravity = gravity }

    @SuppressLint("ClickableViewAccessibility")
    fun showActing(text: String, onStop: () -> Unit, onPersonTouch: () -> Unit) = main.post {
        onTouch = onPersonTouch
        if (pill != null) { pillText?.text = text; return@post }
        val c = service
        val row = LinearLayout(c).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = Ui.box(Ui.INK, null, 999f)
            setPadding(Ui.dp(c, 14f), Ui.dp(c, 8f), Ui.dp(c, 8f), Ui.dp(c, 8f))
        }
        val label = TextView(c).apply {
            this.text = text
            setTextColor(0xFFFFFFFF.toInt())
            typeface = Ui.bodyFace(c)
            textSize = 14f
            maxLines = 1
        }
        val stop = TextView(c).apply {
            this.text = "Stop"
            setTextColor(Ui.INK)
            typeface = Ui.monoFace(c)
            textSize = 12f
            background = Ui.box(0xFFFFFFFF.toInt(), null, 999f)
            setPadding(Ui.dp(c, 12f), Ui.dp(c, 6f), Ui.dp(c, 12f), Ui.dp(c, 6f))
            contentDescription = "Stop Jarvis"
            setOnClickListener { onStop() }
        }
        row.addView(label, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { rightMargin = Ui.dp(c, 10f) })
        row.addView(stop)
        // Small, at the top edge over the status bar, so it covers as little of the app as it can.
        val frame = LinearLayout(c).apply {
            addView(row, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            setOnTouchListener { _, e ->
                if (e.action == MotionEvent.ACTION_OUTSIDE && !inPrompt && SystemClock.uptimeMillis() > ignoreTouchUntil) onTouch?.invoke()
                false
            }
        }
        val p = params(touchable = true, gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL, watchOutside = true, wide = false)
        try { wm.addView(frame, p); pill = frame; pillText = label } catch (_: Exception) { /* the service is going away */ }
    }

    fun status(text: String) = main.post { pillText?.text = text }

    fun hideActing() = main.post {
        pill?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        pill = null; pillText = null; onTouch = null
    }

    /** Show the confirm card. `answer` is called once, with the person's choice from the buttons. */
    fun showConfirm(title: String, reason: String, answer: (Boolean) -> Unit, eyebrow: String = "Jarvis asks before it acts", hint: String = "Say \"confirm\" to allow it, or \"no\". A plain \"yes\" is not enough.", yes: String = "Allow", no: String = "Don't allow") = main.post {
        hideConfirmNow()
        inPrompt = true
        val c = service
        var answered = false
        val done = { ok: Boolean -> if (!answered) { answered = true; answer(ok) } }
        val col = Ui.card(c).apply { setPadding(Ui.dp(c, 20f), Ui.dp(c, 20f), Ui.dp(c, 20f), Ui.dp(c, 24f)) }
        col.addView(Ui.label(c, eyebrow))
        col.addView(Ui.sub(c, title), Ui.lp(c, 8f))
        col.addView(Ui.body(c, reason), Ui.lp(c, 6f))
        col.addView(Ui.body(c, hint, Ui.STEEL), Ui.lp(c, 6f))
        val buttons = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL }
        buttons.addView(Ui.button(c, no, primary = false) { done(false) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = Ui.dp(c, 8f) })
        buttons.addView(Ui.button(c, yes) { done(true) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        col.addView(buttons, Ui.lp(c, 16f))
        val p = params(touchable = true, gravity = Gravity.BOTTOM, watchOutside = false)
        try { wm.addView(col, p); card = col } catch (_: Exception) { done(false) }
    }

    private fun hideConfirmNow() {
        card?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        card = null
    }

    fun hideConfirm() = main.post { hideConfirmNow(); inPrompt = false }

    fun hideAll() = main.post {
        hideConfirmNow(); inPrompt = false
        pill?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        pill = null; pillText = null
    }
}
