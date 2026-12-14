package com.dopia

import com.dopia.chat.Placeholders
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals

/** `{{user}}` and `{{char}}` in a creator's text (CHAT 4-1-7). */
class PlaceholdersTest {
    @Test
    fun `user and char become the names, whatever their case or spacing, and other braces stay`() {
        assertEquals(
            "서아 likes 하늘 and 하늘. Affinity: {{affinity}} {{img::smile}}",
            Placeholders.fill("{{char}} likes {{user}} and {{ User }}. Affinity: {{affinity}} {{img::smile}}", "하늘", "서아"),
        )
    }

    @Test
    fun `a name put in is not read again, and a room with no user name keeps the user tag`() {
        assertEquals("{{char}} meets 서아", Placeholders.fill("{{user}} meets {{char}}", "{{char}}", "서아"))
        assertEquals("{{user}} meets 서아", Placeholders.fill("{{user}} meets {{char}}", null, "서아"))
    }
}
