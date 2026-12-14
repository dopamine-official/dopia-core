package com.dopia

import com.dopia.character.ChatImage
import com.dopia.chat.SceneImages
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals

/** The room keeps a picture's address; the AI is told, and reads back, its name. */
class SceneImagesTest {
    private val images = listOf(ChatImage("hallway", "in the hallway", "/files/a.webp"), ChatImage("smile", "she smiles", "/files/b.webp"))

    @Test
    fun `a name becomes the picture's address when the reply is saved`() {
        assertEquals(
            "[img:/files/a.webp]\n*She waves.*\n[img:/files/b.webp]\nYou came.",
            SceneImages.toStored("[img:hallway]\n*She waves.*\n[ IMG::Smile ]\nYou came.", images, "seed"),
        )
        assertEquals("You came.", SceneImages.toStored("You came.", images, "seed"))
    }

    @Test
    fun `a name the character does not have and a repeated picture are taken out`() {
        assertEquals(
            "[img:/files/a.webp]\none\ntwo\nthree",
            SceneImages.toStored("[img:hallway]\none\n[img:rooftop]\ntwo\n[img:hallway]\nthree", images, "seed"),
        )
        // The AI only reads names: an address it writes is taken out, even one of this character's.
        assertEquals(
            "one",
            SceneImages.toStored("[img:/files/a.webp]\n[img:https://else/x.png]\none", images, "seed"),
        )
        // The old form is no tag any more: it stays as text.
        assertEquals("{{img::hallway}}\none", SceneImages.toStored("{{img::hallway}}\none", images, "seed"))
        // Nothing left to save: the reply stays as written.
        assertEquals("[img:rooftop]", SceneImages.toStored("[img:rooftop]", images, "seed"))
        assertEquals("one", SceneImages.toStored("[img:hallway]\none", emptyList(), "seed"))
    }

    @Test
    fun `a bundle shows one of its pictures, the same one for the same user message`() {
        val bundle = listOf("a", "b", "c").map { ChatImage("smile", "she smiles", "/files/$it.webp") }
        // "m1" adds up to 158 and "smile" to 538: 696 % 3 is 0, and one more is 1.
        assertEquals("[img:/files/a.webp]", SceneImages.toStored("[img:Smile]", bundle, "m1"))
        assertEquals("[img:/files/b.webp]", SceneImages.toStored("[img:smile]", bundle, "m2"))
        // A second tag for the bundle is taken out, whichever picture it would show.
        assertEquals("[img:/files/a.webp]\none", SceneImages.toStored("[img:smile]\none\n[img:smile]", bundle, "m1"))
        assertEquals("[img:smile]\none", SceneImages.toAi("[img:/files/c.webp]\none", bundle))
    }

    @Test
    fun `the AI reads names back, without a picture the character no longer has`() {
        val stored = "[img:/files/a.webp]\none\n[img:/files/gone.webp]\ntwo"
        assertEquals("[img:hallway]\none\ntwo", SceneImages.toAi(stored, images))
        // Taken out of the middle of a line, the rest of the line stays.
        assertEquals("one  two", SceneImages.toAi("one [img:/files/gone.webp] two", images))
        assertEquals("one", SceneImages.toAi("one", images))
    }

    @Test
    fun `the prologue goes to the AI without its pictures`() {
        // BE-35
        assertEquals(
            "*She looks up.*\nYou came.\n<status>\nmood: calm\n</status>",
            SceneImages.strip(
                SceneImages.tagOf("/files/p1.webp") + "\n" + SceneImages.tagOf("/files/p2.webp") +
                    "\n*She looks up.*\nYou came.\n<status>\nmood: calm\n</status>",
            ),
        )
        assertEquals("You came.", SceneImages.strip("You came."))
    }
}
