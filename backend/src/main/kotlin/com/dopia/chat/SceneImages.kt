package com.dopia.chat

import com.dopia.character.ChatImage

/**
 * A reply places a situation image by writing `[img:name]`. The room keeps the picture's
 * address instead of its name, so a picture renamed later still shows in what was said before.
 */
object SceneImages {
    // Models do not always write the tag exactly: two colons, a space inside, another case.
    private val tag = Regex("""\[\s*img\s*::?\s*([^\[\]\n]*?)\s*]""", RegexOption.IGNORE_CASE)

    // Stands where a tag was taken out, until its line is known to be empty or not.
    private const val GONE = "\u0000"
    private val emptiedLine = Regex("(^|\n)[ \t]*$GONE[ \t]*(?=\n|$)")

    private fun rewrite(
        text: String,
        replacement: (String) -> String?,
    ): String =
        tag
            .replace(text) { match -> replacement(match.groupValues[1])?.let(::tagOf) ?: GONE }
            // A tag that had a line to itself takes the line with it, leaving no gap.
            .replace(emptiedLine, "")
            .replace(GONE, "")
            .trim()

    /**
     * Which picture of a bundle a turn shows. The web shows the same one while the reply is
     * still arriving, so both count the same way from what both know: the character codes of
     * the user message's id and of the name, added up (CHAT 4-1-3).
     */
    fun pick(
        images: List<ChatImage>,
        name: String,
        seed: String,
    ): ChatImage = images[(seed.sumOf { it.code } + name.sumOf { it.code }) % images.size]

    /**
     * What is saved and shown: each name becomes the address of a picture under that name. A
     * name the character does not have, and a second tag for a name already in this reply, are
     * taken out. [seed] is the id of the turn's user message.
     */
    fun toStored(
        output: String,
        images: List<ChatImage>,
        seed: String,
    ): String {
        // The model may change the case of a name; it is still that bundle.
        val byName = images.groupBy { it.name.trim().lowercase() }
        val used = mutableSetOf<String>()
        val stored =
            rewrite(output) { value ->
                val name = value.lowercase()
                // The AI only ever reads names, so an address it writes is not taken (CHAT BE 5-1).
                val image = byName[name]?.let { pick(it, name, seed) }
                image?.takeIf { used.add(it.name.trim().lowercase()) }?.imageUrl
            }
        // A reply that was nothing but tags we took out is kept as written; the web hides them.
        return stored.ifEmpty { output }
    }

    /** The addresses a saved reply shows, for the member's collection. */
    fun addresses(
        stored: String,
        images: List<ChatImage>,
    ): List<String> {
        val urls = images.map { it.imageUrl }.toSet()
        return tag
            .findAll(stored)
            .map { it.groupValues[1] }
            .filter { it in urls }
            .toList()
    }

    /** The tag for [value], a name or an address, as it is saved. */
    fun tagOf(value: String): String = "[img:$value]"

    /** The text with every image tag taken out. */
    fun strip(text: String): String = rewrite(text) { null }

    /** What the AI reads back: names again. A picture the character no longer has is left out. */
    fun toAi(
        content: String,
        images: List<ChatImage>,
    ): String {
        val byUrl = images.associateBy { it.imageUrl }
        return rewrite(content) { value -> byUrl[value]?.name }.ifEmpty { content }
    }
}
