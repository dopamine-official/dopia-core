package com.dopia.chat

/** `{{user}}` and `{{char}}` in what a creator wrote (CHAT 4-1-7). */
object Placeholders {
    private val pattern = Regex("""\{\{\s*(user|char)\s*}}""", RegexOption.IGNORE_CASE)

    /** One pass: a name put in is not read again. `{{user}}` stays as written in a room with no user name. */
    fun fill(
        text: String,
        userName: String?,
        characterName: String,
    ): String = pattern.replace(text) { if (it.groupValues[1].equals("char", ignoreCase = true)) characterName else userName ?: it.value }
}
