package com.ferratalabs.jarvis.core

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The model clients, the same set and the same request shapes as desktop Jarvis's: OpenAI's chat completions (which
 * also serves OpenRouter and any OpenAI-compatible server such as Ollama or LM Studio), Anthropic's messages, Gemini's
 * generateContent, and the demo. One HTTP call each, no SDK.
 */
sealed class Part {
    data class Text(val text: String) : Part()
    class Image(val mime: String, val base64: String) : Part()
}

data class Message(val role: String, val parts: List<Part>)
data class ChatRequest(val system: String, val messages: List<Message>, val maxTokens: Int = 1024)

enum class Provider(val id: String, val title: String, val needsKey: Boolean, val defaultModel: String, val defaultUrl: String?) {
    OPENAI("openai", "OpenAI", true, "gpt-5", "https://api.openai.com/v1"),
    ANTHROPIC("anthropic", "Anthropic", true, "claude-opus-5-5", "https://api.anthropic.com"),
    GEMINI("gemini", "Google Gemini", true, "gemini-2.5-pro", "https://generativelanguage.googleapis.com"),
    OPENROUTER("openrouter", "OpenRouter", true, "anthropic/claude-opus-5-5", "https://openrouter.ai/api/v1"),
    COMPATIBLE("compatible", "A local or open-source model (OpenAI-compatible URL: Ollama, LM Studio, vLLM)", false, "llama3.2-vision", "http://192.168.1.2:11434/v1"),
    DEMO("demo", "Demo (no model, nothing sent)", false, "demo", null);

    companion object {
        fun of(id: String?): Provider = entries.firstOrNull { it.id == id } ?: DEMO
    }
}

class ModelError(message: String) : Exception(message)

data class HttpResponse(val status: Int, val body: String)

/** The one network call. Replaced by a fake in tests. */
fun interface Http {
    fun post(url: String, headers: Map<String, String>, body: String): HttpResponse
}

object UrlConnectionHttp : Http {
    override fun post(url: String, headers: Map<String, String>, body: String): HttpResponse {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 20_000
            c.readTimeout = 180_000
            c.doOutput = true
            for ((k, v) in headers) c.setRequestProperty(k, v)
            c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = c.responseCode
            val stream = if (status in 200..299) c.inputStream else c.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            return HttpResponse(status, text)
        } finally {
            c.disconnect()
        }
    }
}

interface Model {
    val provider: Provider
    val model: String
    /** The host the request goes to, or null when nothing leaves the phone. */
    val host: String?
    fun complete(req: ChatRequest): String
}

private fun hostOf(url: String): String = try { URL(url).let { if (it.port > 0) "${it.host}:${it.port}" else it.host } } catch (e: Exception) { url }

/** A provider's error, short, with the key never in it. */
fun providerError(provider: Provider, status: Int, body: String, secret: String?): ModelError {
    var msg: String = body
    try {
        val j = JSONObject(body)
        val e = j.opt("error")
        msg = when (e) {
            is JSONObject -> e.optString("message", e.toString())
            is String -> e
            else -> j.optString("message", body)
        }
    } catch (_: Exception) { /* plain text */ }
    var text = msg.replace(Regex("\\s+"), " ").take(300)
    if (!secret.isNullOrEmpty()) text = text.replace(secret, "[key]")
    return ModelError("${provider.id} answered $status: $text")
}

class OpenAICompatible(
    override val provider: Provider,
    override val model: String,
    baseUrl: String,
    private val key: String?,
    private val http: Http = UrlConnectionHttp,
) : Model {
    private val base = baseUrl.trimEnd('/')
    override val host: String = hostOf(base)

    fun body(req: ChatRequest): JSONObject {
        val messages = JSONArray().put(JSONObject().put("role", "system").put("content", req.system))
        for (m in req.messages) {
            val content = JSONArray()
            for (p in m.parts) when (p) {
                is Part.Text -> content.put(JSONObject().put("type", "text").put("text", p.text))
                is Part.Image -> content.put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:${p.mime};base64,${p.base64}")))
            }
            messages.put(JSONObject().put("role", m.role).put("content", content))
        }
        val o = JSONObject().put("model", model).put("messages", messages)
        if (provider == Provider.OPENAI) o.put("max_completion_tokens", req.maxTokens) else o.put("max_tokens", req.maxTokens)
        return o
    }

    override fun complete(req: ChatRequest): String {
        if (provider.needsKey && key.isNullOrEmpty()) throw ModelError("No ${provider.title} API key is set. Add one in Jarvis's settings.")
        val headers = mutableMapOf("content-type" to "application/json")
        if (!key.isNullOrEmpty()) headers["authorization"] = "Bearer $key"
        val r = http.post("$base/chat/completions", headers, body(req).toString())
        if (r.status !in 200..299) throw providerError(provider, r.status, r.body, key)
        val j = try { JSONObject(r.body) } catch (e: Exception) { throw ModelError("${provider.id} gave an answer Jarvis could not read.") }
        val msg = j.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message") ?: throw ModelError("${provider.id} gave no answer.")
        return when (val c = msg.opt("content")) {
            is String -> c
            is JSONArray -> (0 until c.length()).joinToString("") { c.optJSONObject(it)?.optString("text", "") ?: "" }
            else -> throw ModelError("${provider.id} gave no answer.")
        }
    }
}

class Anthropic(
    override val model: String,
    private val key: String?,
    baseUrl: String = "https://api.anthropic.com",
    private val http: Http = UrlConnectionHttp,
) : Model {
    override val provider = Provider.ANTHROPIC
    private val base = baseUrl.trimEnd('/')
    override val host: String = hostOf(base)

    fun body(req: ChatRequest): JSONObject {
        val messages = JSONArray()
        for (m in req.messages) {
            val content = JSONArray()
            for (p in m.parts) when (p) {
                is Part.Text -> content.put(JSONObject().put("type", "text").put("text", p.text))
                is Part.Image -> content.put(JSONObject().put("type", "image").put("source", JSONObject().put("type", "base64").put("media_type", p.mime).put("data", p.base64)))
            }
            messages.put(JSONObject().put("role", m.role).put("content", content))
        }
        return JSONObject().put("model", model).put("max_tokens", req.maxTokens).put("system", req.system).put("messages", messages)
    }

    override fun complete(req: ChatRequest): String {
        if (key.isNullOrEmpty()) throw ModelError("No Anthropic API key is set. Add one in Jarvis's settings.")
        val r = http.post("$base/v1/messages", mapOf("content-type" to "application/json", "x-api-key" to key, "anthropic-version" to "2026-10-21"), body(req).toString())
        if (r.status !in 200..299) throw providerError(provider, r.status, r.body, key)
        val j = JSONObject(r.body)
        if (j.optString("stop_reason") == "refusal") throw ModelError("Anthropic's model declined this request.")
        val content = j.optJSONArray("content") ?: JSONArray()
        val out = (0 until content.length()).mapNotNull { content.optJSONObject(it) }.filter { it.optString("type") == "text" }.joinToString("") { it.optString("text") }
        if (out.isEmpty()) throw ModelError("anthropic gave no answer.")
        return out
    }
}

class Gemini(
    override val model: String,
    private val key: String?,
    baseUrl: String = "https://generativelanguage.googleapis.com",
    private val http: Http = UrlConnectionHttp,
) : Model {
    override val provider = Provider.GEMINI
    private val base = baseUrl.trimEnd('/')
    override val host: String = hostOf(base)

    fun body(req: ChatRequest): JSONObject {
        val contents = JSONArray()
        for (m in req.messages) {
            val parts = JSONArray()
            for (p in m.parts) when (p) {
                is Part.Text -> parts.put(JSONObject().put("text", p.text))
                is Part.Image -> parts.put(JSONObject().put("inline_data", JSONObject().put("mime_type", p.mime).put("data", p.base64)))
            }
            contents.put(JSONObject().put("role", if (m.role == "assistant") "model" else "user").put("parts", parts))
        }
        return JSONObject()
            .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", req.system))))
            .put("contents", contents)
            .put("generationConfig", JSONObject().put("maxOutputTokens", req.maxTokens))
    }

    override fun complete(req: ChatRequest): String {
        if (key.isNullOrEmpty()) throw ModelError("No Gemini API key is set. Add one in Jarvis's settings.")
        // The key goes in a header, never in the address.
        val r = http.post("$base/v1beta/models/${java.net.URLEncoder.encode(model, "UTF-8")}:generateContent", mapOf("content-type" to "application/json", "x-goog-api-key" to key), body(req).toString())
        if (r.status !in 200..299) throw providerError(provider, r.status, r.body, key)
        val parts = JSONObject(r.body).optJSONArray("candidates")?.optJSONObject(0)?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
        val out = (0 until parts.length()).joinToString("") { parts.optJSONObject(it)?.optString("text", "") ?: "" }
        if (out.isEmpty()) throw ModelError("gemini gave no answer.")
        return out
    }
}

/** The model the person chose. */
object Models {
    fun build(provider: Provider, model: String?, baseUrl: String?, key: String?, http: Http = UrlConnectionHttp): Model {
        val m = model?.takeIf { it.isNotBlank() } ?: provider.defaultModel
        val url = baseUrl?.takeIf { it.isNotBlank() } ?: provider.defaultUrl
        return when (provider) {
            Provider.DEMO -> Demo()
            Provider.ANTHROPIC -> Anthropic(m, key, url!!, http)
            Provider.GEMINI -> Gemini(m, key, url!!, http)
            Provider.OPENAI, Provider.OPENROUTER, Provider.COMPATIBLE -> OpenAICompatible(provider, m, url!!, key, http)
        }
    }
}
