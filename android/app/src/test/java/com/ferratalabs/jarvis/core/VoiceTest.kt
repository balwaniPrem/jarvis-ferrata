package com.ferratalabs.jarvis.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as desktop Jarvis's test/voice-controls.test.ts. */
class VoiceTest {
    @Test fun generalSpeechAndGenericYesCannotApprove() {
        for (t in listOf("Jarvis, stop!", "Cancel that.", "hey Jarvis stop now", "Never mind")) assertEquals(t, VoiceIntent.STOP, Voice.control(t))
        assertEquals(VoiceIntent.DENY, Voice.control("not now"))
        assertEquals(VoiceIntent.REPEAT, Voice.control("say that again"))
        for (t in listOf("yes", "yeah", "sure", "ok", "allow once", "type stop", "stop the chart at June")) assertEquals(t, VoiceIntent.REQUEST, Voice.control(t))
    }

    @Test fun onlyExactConfirmationPhrasesMatch() {
        for (t in listOf("Jarvis, confirm.", "Resume", "Go ahead!", "continue")) assertEquals(t, VoiceIntent.CONFIRM, Voice.control(t))
        for (t in listOf("please do not confirm", "type confirm", "confirm all", "yes confirm")) assertEquals(t, VoiceIntent.REQUEST, Voice.control(t))
    }

    @Test fun aStopInAnyGuessStopsButConfirmMustBeTheBestGuess() {
        assertEquals(VoiceIntent.STOP, Voice.controlOf(listOf("top", "stop")))
        assertEquals(VoiceIntent.REQUEST, Voice.controlOf(listOf("conform", "confirm")))
        assertEquals(VoiceIntent.CONFIRM, Voice.controlOf(listOf("confirm", "conform")))
        assertEquals(VoiceIntent.REQUEST, Voice.controlOf(emptyList()))
    }
}
