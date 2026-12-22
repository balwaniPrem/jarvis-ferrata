package com.ferratalabs.jarvis

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import com.ferratalabs.jarvis.core.AppRef
import com.ferratalabs.jarvis.core.Command
import com.ferratalabs.jarvis.core.Device
import com.ferratalabs.jarvis.core.Direction
import com.ferratalabs.jarvis.core.Element
import com.ferratalabs.jarvis.core.Gate
import com.ferratalabs.jarvis.core.GlobalKey
import com.ferratalabs.jarvis.core.Outcome
import com.ferratalabs.jarvis.core.Picture
import com.ferratalabs.jarvis.core.Policy
import com.ferratalabs.jarvis.core.Screen
import com.ferratalabs.jarvis.core.Summarizer
import com.ferratalabs.jarvis.core.Target
import java.io.ByteArrayOutputStream

/**
 * The phone, as the agent loop sees it, through Jarvis's Accessibility service. A look is the app in front, the element
 * list and a picture; blocked apps and private screens give none of it, and password fields are blacked out of the
 * picture. Acting goes through accessibility actions first and falls back to a gesture at the element's center.
 */
class AndroidDevice(
    private val context: Context,
    private val service: JarvisService,
    private val policy: Policy,
    private val maxPictureWidth: Int = 720,
    private val settleMs: Long = 1200,
) : Device {
    private val pm: PackageManager = context.packageManager

    fun appLabel(pkg: String?): String? = pkg?.let {
        try { pm.getApplicationLabel(pm.getApplicationInfo(it, 0)).toString() } catch (e: Exception) { null }
    }

    override fun observe(): Screen {
        val dm = context.resources.displayMetrics
        val (w, h) = screenSize()
        val root = service.frontRoot()
        val pkg = root?.packageName?.toString()
        val label = appLabel(pkg)
        val activity = service.activityOf(pkg)?.substringAfterLast('.')
        if (policy.blocked(pkg, label)) {
            return Screen(pkg, label, null, w, h, emptyList(), null, withheld = true, notes = listOf("${label ?: pkg} is on Jarvis's blocklist. Nothing from it is read or sent, and Jarvis does not act in it. Go home or ask the person."))
        }
        val tree = service.snapshot(root)
        val elements = Summarizer.summarize(tree, w, h)
        val notes = mutableListOf<String>()
        if (root == null) notes.add("Jarvis could not read the window in front.")
        val focusedPassword = elements.any { it.password && it.focused }
        var picture: Picture? = null
        if (focusedPassword) {
            notes.add("A password field has the keyboard, so no picture was taken. Ask the person to type it.")
        } else {
            when (val shot = service.screenshot()) {
                is JarvisService.Shot.Secure -> {
                    return Screen(pkg, label, activity, w, h, emptyList(), null, withheld = true, notes = listOf("This screen is marked private by the app (FLAG_SECURE). Nothing from it is read or sent. Ask the person to do this part."))
                }
                is JarvisService.Shot.Failed -> notes.add("No picture this time (${shot.why}). Use the element list.")
                is JarvisService.Shot.Ok -> picture = encode(shot.bitmap, elements, w)
            }
        }
        if (elements.any { it.password }) notes.add("Password fields are private: their text is never read and they are blacked out in the picture.")
        if (dm.density > 0 && picture == null && elements.isEmpty()) notes.add("The screen may still be loading.")
        return Screen(pkg, label, activity, w, h, elements, picture, notes = notes)
    }

    private fun screenSize(): Pair<Int, Int> {
        val wm = context.getSystemService(android.view.WindowManager::class.java)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = wm.maximumWindowMetrics.bounds
            b.width() to b.height()
        } else {
            val p = android.graphics.Point()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealSize(p)
            p.x to p.y
        }
    }

    /** Scale to at most maxPictureWidth, black out password fields, JPEG. */
    private fun encode(src: Bitmap, elements: List<Element>, screenW: Int): Picture {
        val scale = minOf(1f, maxPictureWidth.toFloat() / src.width)
        val pw = (src.width * scale).toInt().coerceAtLeast(1)
        val ph = (src.height * scale).toInt().coerceAtLeast(1)
        val out = Bitmap.createScaledBitmap(src, pw, ph, true).copy(Bitmap.Config.ARGB_8888, true)
        if (out !== src) src.recycle()
        val s = pw.toFloat() / screenW
        val canvas = Canvas(out)
        val ink = Paint().apply { color = Ui.INK; style = Paint.Style.FILL }
        for (e in elements.filter { it.password }) canvas.drawRect(e.bounds.left * s, e.bounds.top * s, e.bounds.right * s, e.bounds.bottom * s, ink)
        val bytes = ByteArrayOutputStream()
        out.compress(Bitmap.CompressFormat.JPEG, 70, bytes)
        out.recycle()
        return Picture(bytes.toByteArray(), pw, ph)
    }

    /** Installed apps that open from the launcher, by name. */
    fun launchable(): List<AppRef> {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        @Suppress("DEPRECATION")
        return pm.queryIntentActivities(intent, 0).map { AppRef(it.loadLabel(pm).toString(), it.activityInfo.packageName) }.distinctBy { it.packageName }
    }

    override fun resolveApp(name: String): AppRef? {
        val n = name.trim().trim('"').lowercase()
        if (n.isEmpty()) return null
        val apps = launchable()
        return apps.firstOrNull { it.label.lowercase() == n }
            ?: apps.firstOrNull { it.packageName.lowercase() == n }
            ?: apps.firstOrNull { it.label.lowercase().startsWith(n) }
            ?: apps.firstOrNull { it.label.lowercase().contains(n) }
            ?: apps.firstOrNull { n.contains(it.label.lowercase()) && it.label.length >= 3 }
    }

    private fun node(e: Element?): AccessibilityNodeInfo? = e?.handle as? AccessibilityNodeInfo

    /** The element, or the nearest ancestor that takes the action. */
    private fun actionable(n: AccessibilityNodeInfo?, long: Boolean): AccessibilityNodeInfo? {
        var cur = n
        var depth = 0
        while (cur != null && depth < 8) {
            if (if (long) cur.isLongClickable else cur.isClickable) return cur
            cur = cur.parent; depth++
        }
        return null
    }

    override fun perform(c: Command, screen: Screen, app: AppRef?): Outcome {
        val s = screen.scale
        return when (c) {
            is Command.Open -> {
                val ref = app ?: return Outcome(false, "No installed app is called \"${c.app}\".")
                val launch = pm.getLaunchIntentForPackage(ref.packageName) ?: return Outcome(false, "${ref.label} cannot be opened from the launcher.")
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                service.startActivity(launch)
                Outcome(true, "Opened ${ref.label}.")
            }
            is Command.Tap -> {
                val target = Gate.targetOf(c, screen)
                when (val t = c.target) {
                    is Target.Element -> {
                        val e = target ?: return Outcome(false, "There is no #${t.id}.")
                        val a = actionable(node(e), c.long)
                        val action = if (c.long) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
                        val ok = (a?.performAction(action) == true) || service.tapAt(e.bounds.centerX, e.bounds.centerY, c.long)
                        Outcome(ok, if (ok) "Tapped #${t.id}." else "The tap on #${t.id} did not go through.")
                    }
                    is Target.Point -> {
                        val ok = service.tapAt(t.x / s, t.y / s, c.long)
                        Outcome(ok, if (ok) "Tapped." else "The tap did not go through.")
                    }
                }
            }
            is Command.Type -> {
                val e = Gate.targetOf(c, screen)
                val n = node(e) ?: service.frontRoot()?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    ?: return Outcome(false, "No text field has the keyboard. Tap the field first, or use type \"...\" in #N.")
                if (!n.isFocused) n.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, c.text) }
                val ok = n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                Outcome(ok, if (ok) "Typed ${c.text.length} characters." else "That field does not accept typing.")
            }
            is Command.Press -> {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return Outcome(false, "The keyboard's action key needs Android 11 or later. Tap the on-screen button instead.")
                val n = node(screen.focusedField) ?: service.frontRoot()?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    ?: return Outcome(false, "No text field has the keyboard.")
                val ok = n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                Outcome(ok, if (ok) "Pressed ${c.key}." else "The field did not take the key.")
            }
            is Command.Scroll -> scroll(c, screen)
            is Command.Swipe -> {
                val ok = service.swipe(c.x1 / s, c.y1 / s, c.x2 / s, c.y2 / s)
                Outcome(ok, if (ok) "Swiped." else "The swipe did not go through.")
            }
            is Command.Global -> {
                val action = when (c.key) {
                    GlobalKey.BACK -> AccessibilityService.GLOBAL_ACTION_BACK
                    GlobalKey.HOME -> AccessibilityService.GLOBAL_ACTION_HOME
                    GlobalKey.RECENTS -> AccessibilityService.GLOBAL_ACTION_RECENTS
                    GlobalKey.NOTIFICATIONS -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
                }
                val ok = service.global(action)
                Outcome(ok, if (ok) "Done." else "Android did not take it.")
            }
            else -> Outcome(true, "Nothing to do.")
        }
    }

    private fun scroll(c: Command.Scroll, screen: Screen): Outcome {
        val within = c.within?.let { screen.element(it) }
        val target = within ?: screen.elements.filter { it.scrollable }.maxByOrNull { it.bounds.area }
        val n = node(target)
        if (n != null && (c.direction == Direction.DOWN || c.direction == Direction.UP || c.direction == Direction.RIGHT || c.direction == Direction.LEFT)) {
            val action = if (c.direction == Direction.DOWN || c.direction == Direction.RIGHT) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            if (n.performAction(action)) return Outcome(true, "Scrolled.")
        }
        // A swipe across the middle: scrolling down moves the content up.
        val b = target?.bounds
        val cx = b?.centerX ?: (screen.width / 2f)
        val cy = b?.centerY ?: (screen.height / 2f)
        val dy = (b?.height ?: screen.height) * 0.3f
        val dx = (b?.width ?: screen.width) * 0.3f
        val ok = when (c.direction) {
            Direction.DOWN -> service.swipe(cx, cy + dy, cx, cy - dy)
            Direction.UP -> service.swipe(cx, cy - dy, cx, cy + dy)
            Direction.RIGHT -> service.swipe(cx + dx, cy, cx - dx, cy)
            Direction.LEFT -> service.swipe(cx - dx, cy, cx + dx, cy)
        }
        return Outcome(ok, if (ok) "Scrolled." else "The scroll did not go through.")
    }

    override fun settle() {
        SystemClock.sleep(settleMs)
    }
}
