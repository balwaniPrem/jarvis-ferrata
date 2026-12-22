package com.ferratalabs.jarvis

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.ferratalabs.jarvis.core.Agent
import com.ferratalabs.jarvis.core.Confirmation
import com.ferratalabs.jarvis.core.Control
import com.ferratalabs.jarvis.core.Event
import com.ferratalabs.jarvis.core.Person
import com.ferratalabs.jarvis.core.Status
import com.ferratalabs.jarvis.core.Voice
import com.ferratalabs.jarvis.core.VoiceIntent
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * A Jarvis session: hands free, from the persistent notification. Talk starts listening; Jarvis takes the request to
 * the model with the screen, acts step by step, says what it is doing, asks aloud when it needs to, and listens for the
 * answer. "Stop" or "cancel" by voice, Stop in the notification or on the acting pill, or volume-down twice stop it at
 * once. Touching the screen while it acts pauses it.
 */
class SessionService : Service() {
    companion object {
        const val ACTION_TALK = "com.ferratalabs.jarvis.TALK"
        const val ACTION_RUN = "com.ferratalabs.jarvis.RUN"
        const val ACTION_STOP = "com.ferratalabs.jarvis.STOP"
        const val ACTION_END = "com.ferratalabs.jarvis.END"
        const val EXTRA_REQUEST = "request"
        const val EXTRA_PROJECTION_CODE = "projectionCode"
        const val EXTRA_PROJECTION_DATA = "projectionData"
        private const val CHANNEL = "jarvis"
        private const val ID = 7
        /** What the session said last, for the app's own screen. */
        @Volatile var log: List<String> = emptyList()
            private set
        @Volatile var running = false
            private set

        /**
         * Start or reach the session. With the microphone allowed it runs in the foreground with its notification;
         * without it (typed requests only), it runs while the app is open.
         */
        fun start(c: Context, action: String, request: String? = null, extras: Intent? = null) {
            val i = Intent(c, SessionService::class.java).setAction(action)
            if (request != null) i.putExtra(EXTRA_REQUEST, request)
            if (extras != null) i.putExtras(extras)
            val mic = c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || mic || extras != null) c.startForegroundService(i) else c.startService(i)
        }

        private fun note(line: String) {
            log = (log + line).takeLast(60)
        }
    }

    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var voice: VoiceIO
    @Volatile private var control: Control? = null
    @Volatile private var busy = false
    private val recent = ArrayDeque<String>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        voice = VoiceIO(this)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Jarvis session", NotificationManager.IMPORTANCE_LOW).apply { description = "Shown while a Jarvis session is on." }
        )
    }

    private fun pending(action: String, code: Int): PendingIntent =
        PendingIntent.getService(this, code, Intent(this, SessionService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val icon = Icon.createWithResource(this, R.drawable.ic_notification)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Jarvis")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(icon, "Talk", pending(ACTION_TALK, 1)).build())
            .addAction(Notification.Action.Builder(icon, "Stop", pending(ACTION_STOP, 2)).build())
            .addAction(Notification.Action.Builder(icon, "End session", pending(ACTION_END, 3)).build())
            .build()
    }

    /** Whether the session can run in the foreground: with the microphone, or with screen capture on Android 10. */
    private fun canForeground(projection: Boolean): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.R || projection || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun foreground(text: String, projection: Boolean): Boolean {
        if (!canForeground(projection)) return false
        val n = notification(text)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            var type = 0
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (projection) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            startForeground(ID, n, type)
        } else {
            startForeground(ID, n)
        }
        return true
    }

    private fun update(text: String) {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        getSystemService(NotificationManager::class.java).notify(ID, notification(text))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val projCode = intent?.getIntExtra(EXTRA_PROJECTION_CODE, 0) ?: 0
        @Suppress("DEPRECATION") val projData: Intent? = intent?.getParcelableExtra(EXTRA_PROJECTION_DATA)
        val inForeground = try {
            foreground("Ready. Tap Talk and say what you need.", projection = projData != null)
        } catch (e: Exception) {
            Log.w("Jarvis", "The session could not start in the foreground: ${e.javaClass.simpleName}")
            false
        }
        if (!inForeground && intent?.action != ACTION_RUN && intent?.action != ACTION_STOP) {
            note("A hands-free session needs the microphone. Allow it in Jarvis's setup, or type a request.")
            stopSelf(); return START_NOT_STICKY
        }
        running = true
        if (projData != null && Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            val mpm = getSystemService(MediaProjectionManager::class.java)
            try { Projection.start(this, mpm.getMediaProjection(projCode, projData)) } catch (e: Exception) { note("Screen capture did not start.") }
        }
        when (intent?.action) {
            ACTION_STOP -> stopTask()
            ACTION_END -> { stopTask(); stopSelf() }
            ACTION_RUN -> intent.getStringExtra(EXTRA_REQUEST)?.let { r -> submit { runTask(r) } }
            ACTION_TALK, null -> submit { conversation() }
        }
        return START_NOT_STICKY
    }

    private fun submit(job: () -> Unit) {
        if (busy) { note("Jarvis is already working. Say stop, or tap Stop."); return }
        busy = true
        worker.execute {
            try { job() } catch (e: Exception) { note("Something went wrong: ${e.message}") } finally { busy = false; update("Ready. Tap Talk and say what you need.") }
        }
    }

    private fun stopTask() {
        control?.stop()
        voice.stopSpeaking()
        voice.cancelListening()
    }

    /** The hands-free conversation: listen, run, report, and listen again until the person is done or quiet. */
    private fun conversation() {
        if (!voice.canListen) {
            note("Jarvis needs the microphone and a speech service to listen. You can still type a request in the app.")
            voice.speak("I need the microphone to listen. You can type a request in the Jarvis app.")
            return
        }
        update("Listening")
        voice.speak("What should I do?")
        var quiet = 0
        while (true) {
            val heard = voice.listen()
            if (heard.isEmpty()) {
                quiet++
                if (quiet >= 2) { voice.speak("I'll wait. Tap Talk when you need me."); return }
                voice.speak("I didn't catch that. What should I do?")
                continue
            }
            quiet = 0
            if (Voice.controlOf(heard) == VoiceIntent.STOP) { voice.speak("Okay."); return }
            val request = heard.first()
            note("You: $request")
            val status = runTask(request)
            if (status == Status.STOPPED) return
            voice.speak("Anything else?")
            update("Listening")
        }
    }

    private fun runTask(request: String): Status {
        val prefs = Prefs(this)
        voice.speakAloud = prefs.speak
        val svc = JarvisService.instance
        if (svc == null) {
            note("Turn on Jarvis under Settings, Accessibility, first.")
            voice.speak("Turn on Jarvis in Accessibility settings first.")
            return Status.FAILED
        }
        if (!prefs.disclosed(prefs.provider)) {
            note("Open Jarvis and read what is sent before the first request.")
            voice.speak("Open the Jarvis app and read what is sent before your first request.")
            return Status.FAILED
        }
        val model = try { prefs.buildModel() } catch (e: Exception) { note("The model is not set up: ${e.message}"); return Status.FAILED }
        val c = Control()
        control = c
        JarvisService.onStop = { stopTask() }
        val stopListener = StopListener(c)
        val person = SpokenPerson(svc, c, stopListener)
        svc.overlay.showActing("Jarvis: ${request.take(40)}", onStop = { stopTask() }, onPersonTouch = { if (c.paused == null && !c.stopped) c.paused = "you touched the screen" })
        update("Working: ${request.take(60)}")
        note("Task: $request")
        val agent = Agent(model, AndroidDevice(this, svc, prefs.policy()), person, prefs.policy(), c, report = { e ->
            when (e) {
                is Event.Plan -> e.lines.firstOrNull()?.let { note("Model: $it") }
                is Event.Act -> note("${e.command}: ${e.outcome}")
                is Event.End -> note("End (${e.status.name.lowercase()}): ${e.summary}")
                else -> {}
            }
        })
        stopListener.start()
        val result = try {
            agent.run(request, recent.toList())
        } finally {
            stopListener.end()
            svc.overlay.hideAll()
            JarvisService.onStop = null
            control = null
        }
        recent.addLast("Earlier request: $request. Result: ${result.status.name.lowercase()}, ${result.summary}")
        while (recent.size > 6) recent.removeFirst()
        voice.speak(result.summary)
        return result.status
    }

    /**
     * Listens for "stop" while Jarvis works, between its own words and questions, so a spoken stop ends the task at
     * once. Off while Jarvis speaks or asks, so its own voice is not heard as an answer.
     */
    inner class StopListener(private val c: Control) {
        @Volatile private var on = false
        @Volatile var hold = false
        private var thread: Thread? = null
        fun start() {
            if (!voice.canListen) return
            on = true
            thread = Thread {
                while (on && !c.stopped) {
                    if (hold) { Thread.sleep(200); continue }
                    val heard = voice.listen(8_000)
                    if (on && !hold && heard.isNotEmpty() && Voice.controlOf(heard) == VoiceIntent.STOP) { c.stop(); note("You said stop.") }
                }
            }.also { it.isDaemon = true; it.start() }
        }
        fun pause() { hold = true; voice.cancelListening() }
        fun resume() { hold = false }
        fun end() { on = false; voice.cancelListening() }
    }

    /** The person, by voice and the overlay. A gated action needs the exact word "confirm" or the Allow button. */
    inner class SpokenPerson(private val svc: JarvisService, private val c: Control, private val listener: StopListener) : Person {
        override fun say(text: String) {
            svc.overlay.status(text)
            listener.pause()
            try { voice.speak(text) } finally { listener.resume() }
        }

        override fun answer(question: String): String? {
            note("Jarvis asks: $question")
            svc.overlay.status(question)
            listener.pause()
            try {
                voice.speak(question)
                repeat(2) {
                    val heard = voice.listen()
                    if (heard.isEmpty()) { if (it == 0) voice.speak("Sorry, I didn't hear you. $question"); return@repeat }
                    if (Voice.controlOf(heard) == VoiceIntent.STOP) { c.stop(); return null }
                    note("You: ${heard.first()}")
                    return heard.first()
                }
                return null
            } finally { listener.resume() }
        }

        private fun decide(title: String, reason: String, spoken: String, eyebrow: String, hint: String, yes: String, no: String, retry: String): Boolean {
            val choice = AtomicReference<Boolean?>(null)
            val decided = CountDownLatch(1)
            val set = { v: Boolean -> if (choice.compareAndSet(null, v)) decided.countDown() }
            listener.pause()
            svc.overlay.showConfirm(title, reason, { set(it) }, eyebrow, hint, yes, no)
            try {
                voice.speak(spoken)
                var tries = 0
                while (choice.get() == null && !c.stopped && tries < 4 && voice.canListen) {
                    val heard = voice.listen(10_000)
                    if (choice.get() != null) break
                    if (heard.isEmpty()) { tries++; continue }
                    when (Voice.controlOf(heard)) {
                        VoiceIntent.CONFIRM -> set(true)
                        VoiceIntent.DENY -> set(false)
                        VoiceIntent.STOP -> { c.stop(); set(false) }
                        VoiceIntent.REPEAT -> voice.speak(spoken)
                        VoiceIntent.REQUEST -> { tries++; voice.speak(retry) }
                    }
                }
                // No spoken answer: the buttons still work, for a while.
                decided.await(60, TimeUnit.SECONDS)
                return choice.get() == true && !c.stopped
            } finally {
                svc.overlay.hideConfirm()
                listener.resume()
            }
        }

        override fun confirm(c: Confirmation): Boolean {
            note("Jarvis asks to allow: ${c.title}. ${c.reason}")
            val ok = decide(c.title, c.reason, c.spoken, "Jarvis asks before it acts", "Say \"confirm\" to allow it, or \"no\". A plain \"yes\" is not enough.", "Allow", "Don't allow", "To allow it, say the word confirm. To stop, say no.")
            note(if (ok) "You allowed it." else "You did not allow it.")
            return ok
        }

        override fun resume(why: String): Boolean =
            decide("Paused because $why", "Jarvis stopped acting so you can use the phone.", "Paused because $why. Say continue to go on, or stop.", "Paused", "Say \"continue\" to go on, or \"stop\".", "Continue", "Stop", "Say continue to go on, or stop.")
    }

    override fun onDestroy() {
        stopTask()
        running = false
        Projection.stop()
        voice.close()
        worker.shutdownNow()
        super.onDestroy()
    }
}
