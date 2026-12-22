package com.ferratalabs.jarvis.core

/**
 * What a spoken reply means, the same rules as desktop Jarvis's `voiceControl`. Only an exact phrase confirms: a generic
 * "yes" is read as a new request, so it can never approve a gated action.
 */
enum class VoiceIntent { STOP, REPEAT, CONFIRM, DENY, REQUEST }

object Voice {
    private val STOP = Regex("^(stop|stop now|stop it|cancel|cancel that|that['’]?s enough|never mind|nevermind)$", RegexOption.IGNORE_CASE)
    private val REPEAT = Regex("^(repeat (that|the question)|say that again)$", RegexOption.IGNORE_CASE)
    private val CONFIRM = Regex("^(confirm|continue|go ahead|resume)$", RegexOption.IGNORE_CASE)
    private val DENY = Regex("^(no|deny|not now|don['’]t|do not allow)$", RegexOption.IGNORE_CASE)

    fun control(text: String): VoiceIntent {
        val words = text.trim().replace(Regex("^((hey )?jarvis[, ]+)?", RegexOption.IGNORE_CASE), "").replace(Regex("[.!?]+$"), "").trim()
        return when {
            STOP.matches(words) -> VoiceIntent.STOP
            REPEAT.matches(words) -> VoiceIntent.REPEAT
            CONFIRM.matches(words) -> VoiceIntent.CONFIRM
            DENY.matches(words) -> VoiceIntent.DENY
            else -> VoiceIntent.REQUEST
        }
    }

    /** Speech recognizers return several guesses. A stop in any of them stops; a confirm must be the best guess. */
    fun controlOf(guesses: List<String>): VoiceIntent {
        if (guesses.any { control(it) == VoiceIntent.STOP }) return VoiceIntent.STOP
        return guesses.firstOrNull()?.let { control(it) } ?: VoiceIntent.REQUEST
    }
}
