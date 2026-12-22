package com.ferratalabs.jarvis

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.ferratalabs.jarvis.core.Box
import com.ferratalabs.jarvis.core.UiNode
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Jarvis's eyes and hands: an Accessibility service. It reads the screen's element tree, takes pictures of the screen
 * (Android 11 and later), taps, types and swipes, and goes back or home. It does nothing on its own: the agent loop calls
 * it, one command at a time, after the gate. Pressing volume-down twice stops whatever Jarvis is doing.
 */
class JarvisService : AccessibilityService() {
    companion object {
        @Volatile var instance: JarvisService? = null
            private set
        /** Called on volume-down twice. Set by whoever runs a task. */
        @Volatile var onStop: (() -> Unit)? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private var lastVolumeDown = 0L
    /** The activity class last seen in front, per package. */
    private val activities = HashMap<String, String>()
    val overlay by lazy { Overlay(this) }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        instance = null
        overlay.hideAll()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val pkg = event.packageName?.toString() ?: return
            val cls = event.className?.toString() ?: return
            if (cls.contains('.') && !cls.startsWith("android.widget.") && !cls.startsWith("android.view.")) synchronized(activities) { activities[pkg] = cls }
        }
    }

    override fun onInterrupt() {}

    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val now = SystemClock.uptimeMillis()
            if (now - lastVolumeDown < 700) { lastVolumeDown = 0; onStop?.invoke() } else lastVolumeDown = now
        }
        return false
    }

    fun activityOf(pkg: String?): String? = pkg?.let { synchronized(activities) { activities[it] } }

    /** The root of the window in front: the active window, else the first application window. */
    fun frontRoot(): AccessibilityNodeInfo? =
        rootInActiveWindow ?: windows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }.firstNotNullOfOrNull { it.root }

    /** The tree as plain data, password text never read. */
    fun snapshot(root: AccessibilityNodeInfo?): UiNode? {
        if (root == null) return null
        val count = intArrayOf(0)
        fun conv(n: AccessibilityNodeInfo, depth: Int): UiNode {
            count[0]++
            val r = Rect().also { n.getBoundsInScreen(it) }
            val kids = ArrayList<UiNode>()
            if (depth < 50 && count[0] < 1500) for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                kids.add(conv(c, depth + 1))
            }
            val pw = n.isPassword
            return UiNode(
                className = n.className?.toString(),
                text = if (pw) null else n.text?.toString(),
                desc = n.contentDescription?.toString(),
                hint = n.hintText?.toString(),
                viewId = n.viewIdResourceName,
                bounds = Box(r.left, r.top, r.right, r.bottom),
                clickable = n.isClickable,
                longClickable = n.isLongClickable,
                editable = n.isEditable,
                scrollable = n.isScrollable,
                password = pw,
                focused = n.isFocused,
                enabled = n.isEnabled,
                checkable = n.isCheckable,
                checked = n.isChecked,
                selected = n.isSelected,
                visible = n.isVisibleToUser,
                children = kids,
                handle = n,
            )
        }
        return conv(root, 0)
    }

    sealed class Shot {
        class Ok(val bitmap: Bitmap) : Shot()
        object Secure : Shot()
        class Failed(val why: String) : Shot()
    }

    /** A picture of the screen (Android 11 and later), or the reason there is none. A private screen gives Secure. */
    fun screenshot(): Shot {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return Projection.capture()
        val result = AtomicReference<Shot>(Shot.Failed("no answer"))
        repeat(3) { attempt ->
            val latch = CountDownLatch(1)
            takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(s: ScreenshotResult) {
                    try {
                        val hw = Bitmap.wrapHardwareBuffer(s.hardwareBuffer, s.colorSpace)
                        val soft = hw?.copy(Bitmap.Config.ARGB_8888, false)
                        hw?.recycle(); s.hardwareBuffer.close()
                        result.set(if (soft != null) Shot.Ok(soft) else Shot.Failed("the picture could not be read"))
                    } catch (e: Exception) { result.set(Shot.Failed(e.message ?: "error")) }
                    latch.countDown()
                }
                override fun onFailure(code: Int) {
                    result.set(if (code == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) Shot.Secure else Shot.Failed("error $code"))
                    latch.countDown()
                }
            })
            latch.await(5, TimeUnit.SECONDS)
            val r = result.get()
            if (r is Shot.Failed && r.why == "error $ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT" && attempt < 2) SystemClock.sleep(400) else return r
        }
        return result.get()
    }

    /** A gesture, waited for. */
    fun gesture(path: Path, durationMs: Long): Boolean {
        val done = CountDownLatch(1)
        val ok = AtomicBoolean(false)
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, durationMs)).build()
        overlay.selfTouch(durationMs + 500)
        main.post {
            val sent = dispatchGesture(g, object : GestureResultCallback() {
                override fun onCompleted(d: GestureDescription?) { ok.set(true); done.countDown() }
                override fun onCancelled(d: GestureDescription?) { done.countDown() }
            }, null)
            if (!sent) done.countDown()
        }
        done.await(durationMs + 5000, TimeUnit.MILLISECONDS)
        return ok.get()
    }

    fun tapAt(x: Float, y: Float, long: Boolean): Boolean = gesture(Path().apply { moveTo(x, y) }, if (long) 800 else 60)

    fun swipe(x1: Float, y1: Float, x2: Float, y2: Float): Boolean = gesture(Path().apply { moveTo(x1, y1); lineTo(x2, y2) }, 350)

    fun global(action: Int): Boolean {
        overlay.selfTouch(800)
        return performGlobalAction(action)
    }
}
