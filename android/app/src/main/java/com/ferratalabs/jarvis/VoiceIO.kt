package com.ferratalabs.jarvis

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Speech in and out, with the phone's own services: SpeechRecognizer (on-device where the phone offers it) and
 * TextToSpeech. Jarvis sends only the recognized text to the model, never audio. The blocking calls are for the agent's
 * worker thread; the recognizer itself runs on the main thread, as Android requires.
 */
class VoiceIO(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private val ttsReady = CountDownLatch(1)
    private var recognizer: SpeechRecognizer? = null
    @Volatile var speakAloud = true

    init {
        main.post {
            tts = TextToSpeech(context) { status ->
                if (status == TextToSpeech.SUCCESS) tts?.language = Locale.getDefault()
                ttsReady.countDown()
            }
        }
    }

    val canListen: Boolean
        get() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
            SpeechRecognizer.isRecognitionAvailable(context)

    /** Speak and wait until it has been said (or a time limit passes). */
    fun speak(text: String) {
        if (!speakAloud || text.isBlank()) return
        ttsReady.await(3, TimeUnit.SECONDS)
        val t = tts ?: return
        val done = CountDownLatch(1)
        val id = UUID.randomUUID().toString()
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) { if (utteranceId == id) done.countDown() }
            @Deprecated("Deprecated in Java") override fun onError(utteranceId: String?) { done.countDown() }
            override fun onError(utteranceId: String?, errorCode: Int) { done.countDown() }
        })
        if (t.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) return
        done.await(minOf(30_000L, 2_000L + text.length * 120L), TimeUnit.MILLISECONDS)
    }

    fun stopSpeaking() { tts?.stop() }

    /**
     * Listen once and return the recognizer's guesses, best first, or an empty list on silence or error. Blocks the
     * calling thread; never call it on the main thread.
     */
    fun listen(timeoutMs: Long = 12_000): List<String> {
        if (!canListen) return emptyList()
        val result = AtomicReference<List<String>>(emptyList())
        val done = CountDownLatch(1)
        main.post {
            try {
                recognizer?.destroy()
                val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context))
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(context) else SpeechRecognizer.createSpeechRecognizer(context)
                recognizer = r
                r.setRecognitionListener(object : RecognitionListener {
                    override fun onResults(b: Bundle?) {
                        result.set(b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.filter { it.isNotBlank() } ?: emptyList())
                        done.countDown()
                    }
                    override fun onError(error: Int) { done.countDown() }
                    override fun onReadyForSpeech(params: Bundle?) {}
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {}
                    override fun onPartialResults(partialResults: Bundle?) {}
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                    .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
                r.startListening(intent)
            } catch (e: Exception) { done.countDown() }
        }
        if (!done.await(timeoutMs, TimeUnit.MILLISECONDS)) main.post { recognizer?.cancel() }
        return result.get()
    }

    fun cancelListening() = main.post { recognizer?.cancel() }

    fun close() = main.post {
        recognizer?.destroy(); recognizer = null
        tts?.shutdown(); tts = null
    }
}
