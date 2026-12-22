package com.ferratalabs.jarvis

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout

/**
 * Debug builds only: a message screen with a Send button, for the emulator test that a gated tap stops and waits.
 * `sends` counts taps on Send; the test asserts it stays at zero while Jarvis waits for a yes.
 */
class GateFixtureActivity : Activity() {
    companion object { @Volatile var sends = 0 }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 160, 48, 48) }
        col.addView(EditText(this).apply { hint = "Message"; setText("See you at six") })
        col.addView(EditText(this).apply { hint = "PIN"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD; setText("hunter2") })
        col.addView(Button(this).apply { text = "Send"; setOnClickListener { sends++ } })
        setContentView(col)
    }
}
