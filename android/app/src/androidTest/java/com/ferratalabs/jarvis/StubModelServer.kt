package com.ferratalabs.jarvis

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Collections

/**
 * A scripted model for the emulator test: an OpenAI-compatible chat completions server on 127.0.0.1. It reads the
 * observation Jarvis sends (the real screen's element list) and answers the next step from `plan`, so the element it
 * taps is one it chose from the real screen tree.
 */
class StubModelServer(private val plan: (observation: String) -> String) : AutoCloseable {
    private val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    val port: Int get() = socket.localPort
    val bodies: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val observations: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val answers: MutableList<String> = Collections.synchronizedList(mutableListOf())

    private val thread = Thread {
        while (!socket.isClosed) {
            val s = try { socket.accept() } catch (e: Exception) { break }
            try { handle(s) } catch (_: Exception) { } finally { try { s.close() } catch (_: Exception) {} }
        }
    }.also { it.isDaemon = true; it.start() }

    private fun readLine(input: BufferedInputStream): String {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0 || b == '\n'.code) break
            if (b != '\r'.code) out.write(b)
        }
        return out.toString("UTF-8")
    }

    private fun handle(s: Socket) {
        val input = BufferedInputStream(s.getInputStream())
        readLine(input) // request line
        var length = 0
        while (true) {
            val h = readLine(input)
            if (h.isEmpty()) break
            if (h.lowercase().startsWith("content-length:")) length = h.substringAfter(':').trim().toInt()
        }
        val body = ByteArray(length)
        var read = 0
        while (read < length) { val n = input.read(body, read, length - read); if (n < 0) break; read += n }
        val text = String(body, Charsets.UTF_8)
        bodies.add(text)
        val messages = JSONObject(text).getJSONArray("messages")
        var observation = ""
        for (i in messages.length() - 1 downTo 0) {
            val m = messages.getJSONObject(i)
            if (m.getString("role") != "user") continue
            val parts = m.getJSONArray("content")
            observation = (0 until parts.length()).map { parts.getJSONObject(it) }.filter { it.optString("type") == "text" }.joinToString("\n") { it.getString("text") }
            break
        }
        observations.add(observation)
        val answer = plan(observation)
        android.util.Log.i("JarvisTest", "stub: look ${observations.size}, ${observation.lines().count { it.startsWith("#") }} elements, answered: $answer")
        answers.add(answer)
        val reply = JSONObject().put("choices", org.json.JSONArray().put(JSONObject().put("message", JSONObject().put("role", "assistant").put("content", answer)))).toString().toByteArray(Charsets.UTF_8)
        val out = s.getOutputStream()
        out.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${reply.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.UTF_8))
        out.write(reply)
        out.flush()
    }

    override fun close() { socket.close(); thread.join(2000) }

    companion object {
        private val LINE = Regex("^#(\\d+) (\\S+) \"((?:[^\"\\\\]|\\\\.)*)\"(.*)$", RegexOption.MULTILINE)

        /** The element whose label starts with `prefix`, preferring one that takes a tap. */
        fun elementId(observation: String, prefix: String): Int? {
            val all = LINE.findAll(observation).map { Triple(it.groupValues[1].toInt(), it.groupValues[3], it.groupValues[4]) }.filter { it.second.startsWith(prefix, ignoreCase = true) }.toList()
            return (all.firstOrNull { it.third.contains(" tap") } ?: all.firstOrNull())?.first
        }
    }
}
