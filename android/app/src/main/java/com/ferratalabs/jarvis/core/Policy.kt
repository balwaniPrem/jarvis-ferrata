package com.ferratalabs.jarvis.core

/** What a command may do, for the gate. The first six are desktop Jarvis's; "call" is the phone's own. */
enum class WaitKind { SEND, DELETE, PAY, SUBMIT, POST, APPROVE, CALL, PASSWORD, TAP, TYPE, KEY, SCROLL, OPEN_APP, NAVIGATE, ANY }

/**
 * The person's rules. Blocked apps are never read and never acted in: banking, payment, wallet, authenticator and
 * password-manager apps by category, plus any the person adds in settings.
 */
data class Policy(
    val blockedPackages: Set<String> = DEFAULT_BLOCKED,
    val alwaysWait: Set<WaitKind> = ALWAYS_WAIT,
    /** Extra words that make a tap ask, as on desktop. */
    val waitWords: List<String> = emptyList(),
    /** Jarvis's own package: it never acts in its own windows, so only the person answers its questions. */
    val selfPackages: Set<String> = setOf("com.ferratalabs.jarvis"),
    val maxSteps: Int = 20,
) {
    /** Blocked by name, or by category from the package name and the app's name. */
    fun blocked(pkg: String?, label: String? = null): Boolean {
        if (pkg.isNullOrBlank()) return false
        val p = pkg.lowercase()
        if (blockedPackages.any { it.equals(p, ignoreCase = true) }) return true
        if (CATEGORY.containsMatchIn(p)) return true
        return label != null && CATEGORY_LABEL.containsMatchIn(label.lowercase())
    }

    companion object {
        val ALWAYS_WAIT: Set<WaitKind> = setOf(WaitKind.SEND, WaitKind.DELETE, WaitKind.PAY, WaitKind.SUBMIT, WaitKind.POST, WaitKind.APPROVE, WaitKind.CALL, WaitKind.PASSWORD)

        /** Banking, payment, wallet, authenticator and password-manager apps, by category. */
        val CATEGORY = Regex("bank|authenticator|authy|wallet|password|bitwarden|lastpass|keepass|dashlane|nordpass|coinbase|robinhood|paypal|venmo|zelle|cashapp|(^|[._])(otp|totp|2fa|twofactor|crypto|vault|pay)([._]|$)")
        val CATEGORY_LABEL = Regex("\\b(bank|banking|authenticator|wallet|password manager|passwords|credit union)\\b")

        /** Named apps in those categories whose package names do not say so. */
        val DEFAULT_BLOCKED: Set<String> = setOf(
            "com.google.android.apps.authenticator2",
            "com.azure.authenticator",
            "com.authy.authy",
            "com.duosecurity.duomobile",
            "com.okta.android.auth",
            "com.agilebits.onepassword",
            "com.x8bit.bitwarden",
            "com.lastpass.lpandroid",
            "com.dashlane",
            "com.google.android.apps.walletnfcrel",
            "com.samsung.android.spay",
            "com.paypal.android.p2pmobile",
            "com.venmo",
            "com.squareup.cash",
            "com.zellepay.zelle",
            "com.chase.sig.android",
            "com.wf.wellsfargomobile",
            "com.infonow.bofa",
            "com.citi.citimobile",
            "com.usbank.mobilebanking",
            "com.konylabs.capitalone",
            "com.americanexpress.android.acctsvcs.us",
            "com.discoverfinancial.mobile",
            "com.schwab.mobile",
            "com.fidelity.android",
            "com.vanguard",
            "com.robinhood.android",
            "com.coinbase.android",
        )
    }
}
