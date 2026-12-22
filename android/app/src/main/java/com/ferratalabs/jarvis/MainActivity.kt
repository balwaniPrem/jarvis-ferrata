package com.ferratalabs.jarvis

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import com.ferratalabs.jarvis.core.Disclosure
import com.ferratalabs.jarvis.core.Provider

/**
 * Setup and the request screen. Setup walks through five steps: choose a model, read what is sent, turn on the
 * Accessibility service, allow the microphone (and screen capture on Android 10), and the first request. After that
 * this screen takes a typed request, starts a voice session, and shows what Jarvis did.
 */
class MainActivity : Activity() {
    private val prefs by lazy { Prefs(this) }
    private lateinit var root: LinearLayout
    private var step = 0
    private var settings = false
    private val main = Handler(Looper.getMainLooper())
    private val refreshLog = object : Runnable {
        override fun run() { logView?.text = SessionService.log.takeLast(14).joinToString("\n"); main.postDelayed(this, 1000) }
    }
    private var logView: android.widget.TextView? = null

    companion object {
        const val REQ_PERMS = 1
        const val REQ_PROJECTION = 2
        val STEPS = listOf("Choose a model", "What is sent", "Accessibility", "Microphone", "First request")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Ui.CANVAS
        window.navigationBarColor = Ui.CANVAS
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        root = Ui.column(this, 20f, 28f)
        val scroll = ScrollView(this).apply { setBackgroundColor(Ui.CANVAS); addView(root); isFillViewport = true }
        setContentView(scroll)
    }

    override fun onResume() {
        super.onResume()
        render()
        main.post(refreshLog)
    }

    override fun onPause() {
        super.onPause()
        main.removeCallbacks(refreshLog)
    }

    private fun accessibilityOn(): Boolean = JarvisService.instance != null
    private fun micOn(): Boolean = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun render() {
        root.removeAllViews()
        logView = null
        if (!prefs.setupDone || settings) renderSetup() else renderHome()
    }

    private fun header(eyebrow: String, title: String) {
        root.addView(Ui.eyebrow(this, eyebrow), Ui.lp(this, 0f, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(Ui.heading(this, title), Ui.lp(this, 14f))
    }

    private fun stepper() {
        val row = Ui.label(this, STEPS.mapIndexed { i, s -> if (i == step) "${i + 1} $s" else "${i + 1}" }.joinToString("  ·  "))
        root.addView(row, Ui.lp(this, 10f))
    }

    private fun nav(next: String = "Continue", canNext: Boolean = true, onNext: () -> Unit = { step++; render() }) {
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        if (step > 0) row.addView(Ui.button(this, "Back", primary = false) { step--; render() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = Ui.dp(this@MainActivity, 8f) })
        val b = Ui.button(this, next) { onNext() }
        b.isEnabled = canNext
        b.alpha = if (canNext) 1f else 0.4f
        row.addView(b, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(row, Ui.lp(this, 24f))
    }

    private fun renderSetup() {
        when (step) {
            0 -> stepModel()
            1 -> stepDisclosure()
            2 -> stepAccessibility()
            3 -> stepMicrophone()
            else -> stepFirst()
        }
    }

    private fun stepModel() {
        header("Jarvis for Android", "Choose your model.")
        stepper()
        root.addView(Ui.body(this, "Jarvis has no model of its own and Ferrata Labs provides none. Every request goes to the model you choose, with a picture of the screen, so the model must accept images."), Ui.lp(this, 12f))
        val group = RadioGroup(this)
        val fields = Ui.column(this, 0f)
        var chosen = prefs.provider
        val model = Ui.input(this, "Model id")
        val url = Ui.input(this, "Server URL")
        val key = Ui.input(this, "API key", secret = true)
        val keyState = Ui.label(this, "")
        fun fill(p: Provider) {
            fields.removeAllViews()
            if (p == Provider.DEMO) {
                fields.addView(Ui.body(this, "The demo needs no key and sends nothing. It understands simple steps, such as: open Settings, then tap Display.", Ui.STEEL), Ui.lp(this, 8f))
                return
            }
            model.setText(prefs.model(p))
            fields.addView(Ui.label(this, "Model"), Ui.lp(this, 12f)); fields.addView(model, Ui.lp(this, 6f))
            if (p == Provider.COMPATIBLE) {
                url.setText(prefs.url(p))
                fields.addView(Ui.label(this, "OpenAI-compatible URL"), Ui.lp(this, 12f)); fields.addView(url, Ui.lp(this, 6f))
                fields.addView(Ui.body(this, "Ollama or LM Studio on your computer, over your Wi-Fi: use the computer's address, such as http://192.168.1.20:11434/v1 for Ollama (start it with OLLAMA_HOST=0.0.0.0) or http://192.168.1.20:1234/v1 for LM Studio. A server on this phone: http://127.0.0.1 and its port. A key is optional.", Ui.STEEL), Ui.lp(this, 6f))
            }
            key.setText("")
            keyState.text = if (prefs.hasKey(p)) "A KEY IS SAVED. TYPE A NEW ONE TO REPLACE IT." else if (p.needsKey) "NO KEY SAVED YET" else ""
            fields.addView(Ui.label(this, if (p.needsKey) "API key" else "API key (optional)"), Ui.lp(this, 12f)); fields.addView(key, Ui.lp(this, 6f)); fields.addView(keyState, Ui.lp(this, 6f))
            fields.addView(Ui.body(this, "Keys are encrypted with a key held in the Android Keystore, never shown again and never logged.", Ui.STEEL), Ui.lp(this, 6f))
        }
        for (p in Provider.entries) {
            val rb = RadioButton(this).apply {
                text = p.title; id = View.generateViewId(); isChecked = p == chosen
                typeface = Ui.bodyFace(this@MainActivity); setTextColor(Ui.INK); textSize = 16f
                setOnCheckedChangeListener { _, on -> if (on) { chosen = p; fill(p) } }
            }
            group.addView(rb)
        }
        root.addView(group, Ui.lp(this, 12f))
        root.addView(fields)
        fill(chosen)
        root.addView(Ui.body(this, "No ChatGPT sign-in on Android: desktop Jarvis signs in to ChatGPT through OpenAI's Codex CLI, which runs only on a computer. Use an OpenAI API key, or another option here.", Ui.STEEL), Ui.lp(this, 16f))
        nav {
            val p = chosen
            prefs.provider = p
            if (p != Provider.DEMO) {
                prefs.setModel(p, model.text.toString().ifBlank { p.defaultModel })
                if (p == Provider.COMPATIBLE) prefs.setUrl(p, url.text.toString())
                if (key.text.isNotBlank()) prefs.setKey(p, key.text.toString())
                key.setText("")
            }
            if (p.needsKey && !prefs.hasKey(p)) { keyState.text = "THIS PROVIDER NEEDS AN API KEY"; return@nav }
            step++; render()
        }
    }

    private fun stepDisclosure() {
        header("What is sent", "Before the first request.")
        stepper()
        val p = prefs.provider
        val card = Ui.card(this)
        for (line in Disclosure.lines(p, prefs.host(p))) card.addView(Ui.body(this, line), Ui.lp(this, 6f))
        root.addView(card, Ui.lp(this, 16f))
        root.addView(Ui.body(this, "Jarvis for Android keeps no activity tracking. It is the agent only.", Ui.STEEL), Ui.lp(this, 12f))
        nav("I understand") { prefs.acceptDisclosure(p); step++; render() }
    }

    private fun stepAccessibility() {
        header("Accessibility", "Let Jarvis see and act.")
        stepper()
        root.addView(Ui.body(this, "Jarvis reads the screen and taps, types and scrolls through Android's Accessibility service. It acts only on a request of yours, one step at a time, and asks you before anything that sends, deletes, pays, submits, posts, approves or calls. It never reads or acts in banking, payment, authenticator or password apps, or in screens an app marks private."), Ui.lp(this, 12f))
        root.addView(Ui.body(this, "In the list that opens, choose Jarvis (it may be under Installed apps or Downloaded apps), turn it on, and come back. If Android says the setting is restricted, open Jarvis's App info, choose the menu, then Allow restricted settings."), Ui.lp(this, 12f))
        root.addView(Ui.chip(this, if (accessibilityOn()) "ON" else "OFF", if (accessibilityOn()) "pos" else "warn"), Ui.lp(this, 12f, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(Ui.button(this, "Open Accessibility settings", primary = false) { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }, Ui.lp(this, 16f))
        nav(canNext = true)
    }

    private fun stepMicrophone() {
        header("Hands free", "Microphone and screen.")
        stepper()
        root.addView(Ui.body(this, "With the microphone, you talk to Jarvis and it talks back. Your phone's speech service turns your voice into text (on the phone where it offers that), and only the text goes to your model. The notification shows while a session is on."), Ui.lp(this, 12f))
        root.addView(Ui.chip(this, if (micOn()) "MICROPHONE ALLOWED" else "MICROPHONE NOT ALLOWED", if (micOn()) "pos" else "warn"), Ui.lp(this, 12f, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(Ui.button(this, "Allow microphone and notifications", primary = false) {
            val perms = mutableListOf(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS)
            requestPermissions(perms.toTypedArray(), REQ_PERMS)
        }, Ui.lp(this, 12f))
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            root.addView(Ui.body(this, "On Android 10, Jarvis takes pictures of the screen through screen capture, which Android asks you to allow each session."), Ui.lp(this, 16f))
            root.addView(Ui.button(this, "Allow screen capture", primary = false) { askProjection() }, Ui.lp(this, 12f))
        } else {
            root.addView(Ui.body(this, "Screen capture needs no extra permission on this phone: Jarvis takes pictures of the screen through its Accessibility service, and Android leaves out screens an app marks private.", Ui.STEEL), Ui.lp(this, 16f))
        }
        nav()
    }

    private fun stepFirst() {
        header("Ready", "Your first request.")
        stepper()
        root.addView(Ui.body(this, "Try something simple, such as: open Settings and turn on dark theme. Jarvis says what it is doing. Say \"stop\", tap Stop, or press volume-down twice to stop it. Touching the screen pauses it."), Ui.lp(this, 12f))
        requestArea()
        nav("Finish") { prefs.setupDone = true; settings = false; step = 0; render() }
    }

    private fun requestArea() {
        val input = Ui.input(this, "What should Jarvis do?", lines = 2)
        root.addView(input, Ui.lp(this, 16f))
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        row.addView(Ui.button(this, "Talk") { startVoice() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = Ui.dp(this@MainActivity, 8f) })
        row.addView(Ui.button(this, "Run typed request", primary = false) { runTyped(input) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(row, Ui.lp(this, 10f))
    }

    private fun runTyped(input: EditText) {
        val text = input.text.toString().trim()
        if (text.isEmpty()) return
        if (!ready()) return
        input.setText("")
        SessionService.start(this, SessionService.ACTION_RUN, text)
        moveTaskToBack(true)
    }

    private fun startVoice() {
        if (!ready()) return
        if (!micOn()) { step = 3; settings = true; render(); return }
        SessionService.start(this, SessionService.ACTION_TALK)
        moveTaskToBack(true)
    }

    private fun ready(): Boolean {
        if (!accessibilityOn()) { step = 2; settings = true; render(); return false }
        if (!prefs.disclosed(prefs.provider)) { step = 1; settings = true; render(); return false }
        return true
    }

    private fun renderHome() {
        header("Jarvis for Android", "Say what you need done.")
        val p = prefs.provider
        root.addView(Ui.label(this, "Model: ${p.id}${if (p != Provider.DEMO) " · ${prefs.model(p)}" else ""}"), Ui.lp(this, 10f))
        val chips = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        chips.addView(Ui.chip(this, if (accessibilityOn()) "ACCESSIBILITY ON" else "ACCESSIBILITY OFF", if (accessibilityOn()) "pos" else "neg"))
        chips.addView(Ui.chip(this, if (micOn()) "MICROPHONE ON" else "MICROPHONE OFF", if (micOn()) "pos" else "warn"), LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { leftMargin = Ui.dp(this@MainActivity, 8f) })
        root.addView(chips, Ui.lp(this, 10f))
        requestArea()
        root.addView(Ui.rule(this))
        root.addView(Ui.label(this, "What Jarvis did"), Ui.lp(this, 8f))
        val log = Ui.mono(this, SessionService.log.takeLast(14).joinToString("\n").ifEmpty { "Nothing yet." })
        logView = log
        root.addView(log, Ui.lp(this, 6f))
        root.addView(Ui.rule(this))
        root.addView(Ui.sub(this, "Settings"), Ui.lp(this, 8f))
        root.addView(Ui.label(this, "Blocklist: apps Jarvis never reads or acts in"), Ui.lp(this, 12f))
        root.addView(Ui.body(this, "Banking, payment, wallet, authenticator and password-manager apps are always blocked. Add more by package name, one per line (for example com.example.app).", Ui.STEEL), Ui.lp(this, 4f))
        val blocked = Ui.input(this, "com.example.app", prefs.extraBlocked, lines = 3)
        root.addView(blocked, Ui.lp(this, 6f))
        root.addView(Ui.label(this, "Step budget per task"), Ui.lp(this, 12f))
        val steps = Ui.input(this, "20", prefs.maxSteps.toString()).apply { inputType = android.text.InputType.TYPE_CLASS_NUMBER }
        root.addView(steps, Ui.lp(this, 6f))
        val speak = CheckBox(this).apply { text = "Speak what Jarvis is doing"; isChecked = prefs.speak; typeface = Ui.bodyFace(this@MainActivity); setTextColor(Ui.INK) }
        root.addView(speak, Ui.lp(this, 12f))
        root.addView(Ui.button(this, "Save settings", primary = false) {
            prefs.extraBlocked = blocked.text.toString()
            prefs.maxSteps = steps.text.toString().toIntOrNull() ?: 20
            prefs.speak = speak.isChecked
            render()
        }, Ui.lp(this, 12f))
        root.addView(Ui.button(this, "Change model or permissions", primary = false) { settings = true; step = 0; render() }, Ui.lp(this, 8f))
        root.addView(Ui.body(this, "Jarvis for Android 0.1.0 (preview). Apache-2.0, Ferrata Labs, Inc. Fonts: Archivo and IBM Plex, SIL Open Font License 1.1.", Ui.STEEL), Ui.lp(this, 24f))
    }

    private fun askProjection() {
        val mpm = getSystemService(MediaProjectionManager::class.java)
        @Suppress("DEPRECATION")
        startActivityForResult(mpm.createScreenCaptureIntent(), REQ_PROJECTION)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PROJECTION && resultCode == RESULT_OK && data != null) {
            val extras = Intent().putExtra(SessionService.EXTRA_PROJECTION_CODE, resultCode).putExtra(SessionService.EXTRA_PROJECTION_DATA, data)
            SessionService.start(this, "com.ferratalabs.jarvis.CAPTURE", extras = extras)
        }
        render()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        render()
    }
}
