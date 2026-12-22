package com.ferratalabs.jarvis.core

/**
 * Before first use, Jarvis says plainly what goes to which provider, as desktop Jarvis does. The person reads it once
 * per provider and host, and it is recorded with the time. Nothing goes to Ferrata Labs, ever.
 */
object Disclosure {
    fun isLocal(host: String?): Boolean = host == null || Regex("^(127\\.\\d+\\.\\d+\\.\\d+|localhost|\\[::1])(:\\d+)?$").matches(host)
    fun isPrivateNetwork(host: String?): Boolean = host != null && Regex("^(10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[01])\\.|[a-z0-9-]+\\.local(:|$))").containsMatchIn(host)

    fun key(provider: Provider, host: String?) = "${provider.id}|${host ?: "local"}"

    fun lines(provider: Provider, host: String?): List<String> {
        if (provider == Provider.DEMO) return listOf(
            "You chose the Demo model. Nothing leaves this phone: the demo is a few rules inside Jarvis, with no network.",
            "It understands simple steps only, such as: open Settings, then tap Display.",
        )
        val where = when {
            isLocal(host) -> "a server on this phone ($host)"
            isPrivateNetwork(host) -> "the server at $host on your own network"
            else -> "${provider.title} at $host"
        }
        return listOf(
            "When you give Jarvis a request, by voice or typed, it sends to $where, at every step of the task:",
            "  - your request, as text (your voice is turned into text by your phone's speech service first);",
            "  - a picture of the screen, with password fields blacked out;",
            "  - the app in front and the buttons, fields and labels on the screen (from accessibility). A password field's text is never read;",
            "  - what Jarvis did so far in this task, and what you answered when it asked.",
            "It never sends: anything from an app on the blocklist (banking, payment, authenticator and password apps, and any you add); anything from a screen an app marks private; a picture while a password field has the keyboard; your API key to anyone but this provider.",
            when {
                isLocal(host) -> "This server is on your phone, so nothing goes over the network, unless that server itself sends it on."
                isPrivateNetwork(host) -> "This server is on your own network. It goes over your Wi-Fi, unencrypted unless the address starts with https."
                else -> "What ${provider.title} does with it is set by your account's terms with ${provider.title}. Check whether they keep it or train on it."
            },
            "Jarvis for Android keeps no activity record and makes no network call to Ferrata Labs.",
        )
    }
}
