package com.ferratalabs.jarvis.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ModelsTest {
    class FakeHttp(private val status: Int, private val body: String) : Http {
        var url = ""; var headers = emptyMap<String, String>(); var sent = ""
        override fun post(url: String, headers: Map<String, String>, body: String): HttpResponse {
            this.url = url; this.headers = headers; this.sent = body
            return HttpResponse(status, this.body)
        }
    }

    private val req = ChatRequest("SYSTEM", listOf(Message("user", listOf(Part.Text("look"), Part.Image("image/jpeg", "QUJD")))), 300)

    @Test fun openAiShape() {
        val http = FakeHttp(200, """{"choices":[{"message":{"content":"tap #2"}}]}""")
        val m = OpenAICompatible(Provider.OPENAI, "gpt-5", "https://api.openai.com/v1/", "sk-secret", http)
        assertEquals("tap #2", m.complete(req))
        assertEquals("https://api.openai.com/v1/chat/completions", http.url)
        assertEquals("Bearer sk-secret", http.headers["authorization"])
        val j = JSONObject(http.sent)
        assertEquals("gpt-5", j.getString("model"))
        assertEquals(300, j.getInt("max_completion_tokens"))
        val msgs = j.getJSONArray("messages")
        assertEquals("system", msgs.getJSONObject(0).getString("role"))
        assertEquals("SYSTEM", msgs.getJSONObject(0).getString("content"))
        val parts = msgs.getJSONObject(1).getJSONArray("content")
        assertEquals("look", parts.getJSONObject(0).getString("text"))
        assertEquals("data:image/jpeg;base64,QUJD", parts.getJSONObject(1).getJSONObject("image_url").getString("url"))
        assertEquals("api.openai.com", m.host)
    }

    @Test fun compatibleAndOpenRouterUseMaxTokensAndAnOptionalKey() {
        val http = FakeHttp(200, """{"choices":[{"message":{"content":[{"type":"text","text":"home"}]}}]}""")
        val m = OpenAICompatible(Provider.COMPATIBLE, "llava", "http://192.168.1.20:11434/v1", null, http)
        assertEquals("home", m.complete(req))
        assertEquals(300, JSONObject(http.sent).getInt("max_tokens"))
        assertFalse(http.headers.containsKey("authorization"))
        assertEquals("192.168.1.20:11434", m.host)
        val r = OpenAICompatible(Provider.OPENROUTER, "a/b", "https://openrouter.ai/api/v1", null, http)
        try { r.complete(req); fail() } catch (e: ModelError) { assertTrue(e.message!!.contains("No OpenRouter API key")) }
    }

    @Test fun anthropicShape() {
        val http = FakeHttp(200, """{"content":[{"type":"text","text":"done \"ok\""}],"stop_reason":"end_turn"}""")
        val m = Anthropic("claude-opus-5-5", "ak-secret", http = http)
        assertEquals("done \"ok\"", m.complete(req))
        assertEquals("https://api.anthropic.com/v1/messages", http.url)
        assertEquals("ak-secret", http.headers["x-api-key"])
        assertTrue(http.headers.containsKey("anthropic-version"))
        val j = JSONObject(http.sent)
        assertEquals("SYSTEM", j.getString("system"))
        val img = j.getJSONArray("messages").getJSONObject(0).getJSONArray("content").getJSONObject(1)
        assertEquals("image", img.getString("type"))
        assertEquals("base64", img.getJSONObject("source").getString("type"))
        assertEquals("image/jpeg", img.getJSONObject("source").getString("media_type"))
        assertEquals("QUJD", img.getJSONObject("source").getString("data"))
        val refusal = Anthropic("m", "k", http = FakeHttp(200, """{"content":[],"stop_reason":"refusal"}"""))
        try { refusal.complete(req); fail() } catch (e: ModelError) { assertTrue(e.message!!.contains("declined")) }
    }

    @Test fun geminiShapeWithTheKeyInAHeaderNeverTheAddress() {
        val http = FakeHttp(200, """{"candidates":[{"content":{"parts":[{"text":"back"}]}}]}""")
        val m = Gemini("gemini-2.5-pro", "g-secret", http = http)
        assertEquals("back", m.complete(ChatRequest("S", listOf(Message("user", listOf(Part.Text("a"))), Message("assistant", listOf(Part.Text("b"))), Message("user", listOf(Part.Image("image/jpeg", "QUJD")))))))
        assertEquals("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent", http.url)
        assertFalse(http.url.contains("g-secret"))
        assertEquals("g-secret", http.headers["x-goog-api-key"])
        val j = JSONObject(http.sent)
        assertEquals("S", j.getJSONObject("systemInstruction").getJSONArray("parts").getJSONObject(0).getString("text"))
        val contents = j.getJSONArray("contents")
        assertEquals("model", contents.getJSONObject(1).getString("role"))
        assertEquals("QUJD", contents.getJSONObject(2).getJSONArray("parts").getJSONObject(0).getJSONObject("inline_data").getString("data"))
    }

    @Test fun errorsAreShortAndNeverCarryTheKey() {
        val m = OpenAICompatible(Provider.OPENAI, "gpt-5", "https://api.openai.com/v1", "sk-secret", FakeHttp(401, """{"error":{"message":"Incorrect API key provided: sk-secret"}}"""))
        try { m.complete(req); fail() } catch (e: ModelError) {
            assertFalse(e.message!!.contains("sk-secret"))
            assertTrue(e.message!!.startsWith("openai answered 401"))
        }
    }

    @Test fun buildPicksTheProviderAndItsDefaults() {
        assertTrue(Models.build(Provider.DEMO, null, null, null) is Demo)
        assertEquals("api.anthropic.com", Models.build(Provider.ANTHROPIC, null, null, "k").host)
        assertEquals("claude-opus-5-5", Models.build(Provider.ANTHROPIC, "", null, "k").model)
        assertEquals("openrouter.ai", Models.build(Provider.OPENROUTER, null, null, "k").host)
        assertEquals(null, Models.build(Provider.DEMO, null, null, null).host)
    }
}
