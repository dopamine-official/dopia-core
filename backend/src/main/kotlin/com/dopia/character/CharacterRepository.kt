package com.dopia.character

import org.springframework.jdbc.core.RowMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Repository
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import java.sql.ResultSet
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID

data class CharacterRow(
    val id: UUID,
    val creatorId: UUID,
    /** draft, pending, approved or rejected. */
    val status: String,
    val rejectionReason: String?,
    val sourceLocale: String,
    val name: JsonNode,
    val characterName: JsonNode,
    val tagline: JsonNode,
    val firstMessage: JsonNode,
    val personality: JsonNode,
    val speechStyle: JsonNode,
    val worldSetting: JsonNode,
    val statusWindowEnabled: Boolean,
    val statusWindowFormat: JsonNode,
    val statusWindowInitial: JsonNode,
    val statusWindowRules: JsonNode,
    val gender: String?,
    val age: Int?,
    val imageUrl: String?,
    /** Addresses shown above the first message, in order (3-2-3). */
    val prologueImages: List<String>,
    val isAdult: Boolean,
    /** True while a public character's images are being changed: the copies are what is public (3-2-9). */
    val hasImageRevision: Boolean,
    val deleted: Boolean,
    val updatedAt: Instant,
) {
    val approved get() = status == "approved"
}

/** What the creator of a public character submitted and an operator has not approved yet (3-2-11). */
data class RevisionRow(
    val characterId: UUID,
    /** pending or rejected. */
    val status: String,
    val rejectionReason: String?,
    val name: JsonNode,
    val characterName: JsonNode,
    val tagline: JsonNode,
    val firstMessage: JsonNode,
    val personality: JsonNode,
    val speechStyle: JsonNode,
    val worldSetting: JsonNode,
    val statusWindowEnabled: Boolean,
    val statusWindowFormat: JsonNode,
    val statusWindowInitial: JsonNode,
    val statusWindowRules: JsonNode,
    val gender: String,
    val age: Int,
    val imageUrl: String,
    val prologueImages: List<String>,
    val isAdult: Boolean,
)

/** The character as its creator sees it: the revision's content in place of the public one. */
fun CharacterRow.with(revision: RevisionRow?): CharacterRow =
    if (revision == null) {
        this
    } else {
        copy(
            name = revision.name,
            characterName = revision.characterName,
            tagline = revision.tagline,
            firstMessage = revision.firstMessage,
            personality = revision.personality,
            speechStyle = revision.speechStyle,
            worldSetting = revision.worldSetting,
            statusWindowEnabled = revision.statusWindowEnabled,
            statusWindowFormat = revision.statusWindowFormat,
            statusWindowInitial = revision.statusWindowInitial,
            statusWindowRules = revision.statusWindowRules,
            gender = revision.gender,
            age = revision.age,
            imageUrl = revision.imageUrl,
            prologueImages = revision.prologueImages,
            isAdult = revision.isAdult,
        )
    }

data class CharacterImageRow(
    val id: UUID,
    /** The bundle the picture is in; null when it is in none. */
    val name: String?,
    val description: String,
    val imageUrl: String,
    val position: Int,
)

data class BannerRow(
    val id: UUID,
    val imageUrl: String,
    val linkUrl: String?,
)

data class SectionRow(
    val id: UUID,
    val sourceLocale: String,
    val name: JsonNode,
    val position: Int,
)

data class SectionCharacterRow(
    val sectionId: UUID,
    val characterId: UUID,
    val position: Int,
)

/** The localized text columns a creator writes. */
val TEXT_COLUMNS =
    listOf(
        "name",
        "character_name",
        "tagline",
        "personality",
        "speech_style",
        "world_setting",
        "first_message",
        "status_window_format",
        "status_window_initial",
        "status_window_rules",
    )

/** What one save changes. A null leaves the column as it is. */
data class CharacterChange(
    /** Column to text; an empty text clears the column. */
    val texts: Map<String, String> = emptyMap(),
    /** Present when the request sent the field; the value inside may be null to clear it. */
    val gender: Value<String>? = null,
    val age: Value<Int>? = null,
    val statusWindowEnabled: Boolean? = null,
    val isAdult: Boolean? = null,
    val imageUrl: String? = null,
    /** The whole list, replacing what is there. */
    val prologueImages: List<String>? = null,
    val submit: Boolean = false,
) {
    data class Value<T>(
        val value: T?,
    )
}

@Repository
class CharacterRepository(
    private val jdbc: JdbcClient,
    private val mapper: ObjectMapper,
) {
    private val columns =
        "id, creator_id, status, rejection_reason, source_locale, name, tagline, first_message, personality, speech_style, " +
            "world_setting, status_window_enabled, status_window_format, status_window_initial, status_window_rules, " +
            "character_name, gender, age, image_url, prologue_images, is_adult, has_image_revision, deleted_at, updated_at"

    private fun json(
        rs: ResultSet,
        column: String,
    ): JsonNode = mapper.readTree(rs.getString(column))

    private fun strings(rs: ResultSet): List<String> =
        json(rs, "prologue_images").let { list ->
            (0 until list.size()).map {
                list.get(it).asString()
            }
        }

    private val character =
        RowMapper { rs: ResultSet, _: Int ->
            CharacterRow(
                id = rs.getObject("id", UUID::class.java),
                creatorId = rs.getObject("creator_id", UUID::class.java),
                status = rs.getString("status"),
                rejectionReason = rs.getString("rejection_reason"),
                sourceLocale = rs.getString("source_locale"),
                name = json(rs, "name"),
                characterName = json(rs, "character_name"),
                tagline = json(rs, "tagline"),
                firstMessage = json(rs, "first_message"),
                personality = json(rs, "personality"),
                speechStyle = json(rs, "speech_style"),
                worldSetting = json(rs, "world_setting"),
                statusWindowEnabled = rs.getBoolean("status_window_enabled"),
                statusWindowFormat = json(rs, "status_window_format"),
                statusWindowInitial = json(rs, "status_window_initial"),
                statusWindowRules = json(rs, "status_window_rules"),
                gender = rs.getString("gender"),
                age = rs.getObject("age") as Int?,
                imageUrl = rs.getString("image_url"),
                prologueImages = strings(rs),
                isAdult = rs.getBoolean("is_adult"),
                hasImageRevision = rs.getBoolean("has_image_revision"),
                deleted = rs.getObject("deleted_at") != null,
                updatedAt = rs.getObject("updated_at", OffsetDateTime::class.java).toInstant(),
            )
        }

    private val revisionColumns =
        "character_id, status, rejection_reason, name, character_name, tagline, first_message, personality, speech_style, " +
            "world_setting, status_window_enabled, status_window_format, status_window_initial, status_window_rules, " +
            "gender, age, image_url, prologue_images, is_adult"

    private val revision =
        RowMapper { rs: ResultSet, _: Int ->
            RevisionRow(
                characterId = rs.getObject("character_id", UUID::class.java),
                status = rs.getString("status"),
                rejectionReason = rs.getString("rejection_reason"),
                name = json(rs, "name"),
                characterName = json(rs, "character_name"),
                tagline = json(rs, "tagline"),
                firstMessage = json(rs, "first_message"),
                personality = json(rs, "personality"),
                speechStyle = json(rs, "speech_style"),
                worldSetting = json(rs, "world_setting"),
                statusWindowEnabled = rs.getBoolean("status_window_enabled"),
                statusWindowFormat = json(rs, "status_window_format"),
                statusWindowInitial = json(rs, "status_window_initial"),
                statusWindowRules = json(rs, "status_window_rules"),
                gender = rs.getString("gender"),
                age = rs.getInt("age"),
                imageUrl = rs.getString("image_url"),
                prologueImages = strings(rs),
                isAdult = rs.getBoolean("is_adult"),
            )
        }

    private val image =
        RowMapper { rs: ResultSet, _: Int ->
            CharacterImageRow(
                rs.getObject("id", UUID::class.java),
                rs.getString("name"),
                rs.getString("description"),
                rs.getString("image_url"),
                rs.getInt("position"),
            )
        }

    fun find(id: UUID): CharacterRow? =
        jdbc
            .sql("SELECT $columns FROM characters WHERE id = :id")
            .param("id", id)
            .query(character)
            .optional()
            .orElse(null)

    /** Locks the row until the transaction ends, so saves, image changes and deletion run one at a time. */
    fun lock(id: UUID): CharacterRow? =
        jdbc
            .sql("SELECT $columns FROM characters WHERE id = :id FOR UPDATE")
            .param("id", id)
            .query(character)
            .optional()
            .orElse(null)

    fun findAll(ids: Collection<UUID>): Map<UUID, CharacterRow> =
        if (ids.isEmpty()) {
            emptyMap()
        } else {
            jdbc
                .sql("SELECT $columns FROM characters WHERE id = ANY(:ids)")
                .param("ids", ids.toTypedArray())
                .query(character)
                .list()
                .associateBy { it.id }
        }

    /**
     * How many situation images others see of each character: the public copies while a change
     * waits, and only the pictures in a bundle, as a chat shows no other.
     */
    fun publicImageCounts(): Map<UUID, Int> =
        jdbc
            .sql(
                "SELECT i.character_id, count(*) FROM character_images i JOIN characters c ON c.id = i.character_id " +
                    "WHERE i.public_copy = c.has_image_revision AND i.name IS NOT NULL GROUP BY i.character_id",
            ).query { rs, _ -> rs.getObject(1, UUID::class.java) to rs.getInt(2) }
            .list()
            .toMap()

    /** Live, approved characters that may appear on the home page. */
    fun visibleCharacters(): List<CharacterRow> =
        jdbc.sql("SELECT $columns FROM characters WHERE deleted_at IS NULL AND status = 'approved'").query(character).list()

    fun mine(creatorId: UUID): List<CharacterRow> =
        jdbc
            .sql("SELECT $columns FROM characters WHERE creator_id = :creator AND deleted_at IS NULL ORDER BY updated_at DESC")
            .param("creator", creatorId)
            .query(character)
            .list()

    fun approvedBy(creatorId: UUID): List<CharacterRow> =
        jdbc
            .sql(
                "SELECT $columns FROM characters WHERE creator_id = :creator AND status = 'approved' AND deleted_at IS NULL " +
                    "ORDER BY approved_at DESC",
            ).param("creator", creatorId)
            .query(character)
            .list()

    fun insert(
        creatorId: UUID,
        sourceLocale: String,
    ): UUID =
        jdbc
            .sql("INSERT INTO characters (creator_id, source_locale) VALUES (:creator, :locale) RETURNING id")
            .param("creator", creatorId)
            .param("locale", sourceLocale)
            .query(UUID::class.java)
            .single()

    fun update(
        id: UUID,
        sourceLocale: String,
        change: CharacterChange,
    ) {
        val sets = mutableListOf<String>()
        val params = mutableMapOf<String, Any?>("id" to id, "locale" to sourceLocale)
        change.texts.forEach { (column, text) ->
            require(column in TEXT_COLUMNS)
            // Only the language the creator writes in is stored (2-2).
            sets += if (text.isEmpty()) "$column = '{}'::jsonb" else "$column = jsonb_build_object(:locale, :$column)"
            if (text.isNotEmpty()) params[column] = text
        }
        change.gender?.let {
            sets += "gender = :gender"
            params["gender"] = it.value
        }
        change.age?.let {
            sets += "age = :age"
            params["age"] = it.value
        }
        change.statusWindowEnabled?.let {
            sets += "status_window_enabled = :status_window_enabled"
            params["status_window_enabled"] = it
        }
        change.isAdult?.let {
            sets += "is_adult = :is_adult"
            params["is_adult"] = it
        }
        change.imageUrl?.let {
            sets += "image_url = :image_url"
            params["image_url"] = it
        }
        change.prologueImages?.let {
            sets += "prologue_images = :prologue_images::jsonb"
            params["prologue_images"] = mapper.writeValueAsString(it)
        }
        // The status trigger does the same; written here too so the rule is in one statement (3-2-4).
        if (change.submit) sets += "status = 'pending', submitted_at = now(), rejection_reason = NULL"
        if (sets.isEmpty()) return
        var statement = jdbc.sql("UPDATE characters SET ${sets.joinToString()} WHERE id = :id")
        params.forEach { (name, value) -> statement = statement.param(name, value) }
        statement.update()
    }

    fun revision(characterId: UUID): RevisionRow? =
        jdbc
            .sql("SELECT $revisionColumns FROM character_revisions WHERE character_id = :id")
            .param("id", characterId)
            .query(revision)
            .optional()
            .orElse(null)

    fun revisions(characterIds: Collection<UUID>): Map<UUID, RevisionRow> =
        if (characterIds.isEmpty()) {
            emptyMap()
        } else {
            jdbc
                .sql("SELECT $revisionColumns FROM character_revisions WHERE character_id = ANY(:ids)")
                .param("ids", characterIds.toTypedArray())
                .query(revision)
                .list()
                .associateBy { it.characterId }
        }

    /**
     * Stores the whole submitted content as the character's revision, replacing one that is
     * already there, and puts it back in line for a review (4-1-2).
     */
    fun saveRevision(
        characterId: UUID,
        sourceLocale: String,
        texts: Map<String, String>,
        statusWindowEnabled: Boolean,
        gender: String,
        age: Int,
        imageUrl: String,
        prologueImages: List<String>,
        isAdult: Boolean,
    ) {
        require(texts.keys == TEXT_COLUMNS.toSet())
        val names = TEXT_COLUMNS.joinToString()
        val values = TEXT_COLUMNS.joinToString { ":$it::jsonb" }
        val content = TEXT_COLUMNS + listOf("status_window_enabled", "gender", "age", "image_url", "prologue_images", "is_adult")
        val updates = content.joinToString { "$it = EXCLUDED.$it" }
        var statement =
            jdbc.sql(
                "INSERT INTO character_revisions " +
                    "(character_id, source_locale, $names, status_window_enabled, gender, age, image_url, prologue_images, is_adult) " +
                    "VALUES (:id, :locale, $values, :status_window_enabled, :gender, :age, :image_url, " +
                    ":prologue_images::jsonb, :is_adult) " +
                    "ON CONFLICT (character_id) DO UPDATE SET $updates, " +
                    "status = 'pending', rejection_reason = NULL, submitted_at = now()",
            )
        texts.forEach { (column, text) ->
            // Only the language the creator writes in is stored (2-2).
            val json = if (text.isEmpty()) "{}" else mapper.writeValueAsString(mapOf(sourceLocale to text))
            statement = statement.param(column, json)
        }
        statement
            .param("id", characterId)
            .param("locale", sourceLocale)
            .param("status_window_enabled", statusWindowEnabled)
            .param("gender", gender)
            .param("age", age)
            .param("image_url", imageUrl)
            .param("prologue_images", mapper.writeValueAsString(prologueImages))
            .param("is_adult", isAdult)
            .update()
    }

    /** True when there was a revision to delete. */
    fun deleteRevision(characterId: UUID): Boolean =
        jdbc.sql("DELETE FROM character_revisions WHERE character_id = :id").param("id", characterId).update() > 0

    /**
     * Up to [limit] files the database noted for deletion (3-2-12), oldest first, as id to URL.
     * The rows stay locked until the transaction ends; rows another server holds are skipped.
     */
    fun discardedFiles(limit: Int): List<Pair<UUID, String>> =
        jdbc
            .sql("SELECT id, url FROM discarded_files ORDER BY created_at LIMIT :limit FOR UPDATE SKIP LOCKED")
            .param("limit", limit)
            .query { rs, _ -> rs.getObject("id", UUID::class.java) to rs.getString("url") }
            .list()

    fun forgetDiscardedFiles(ids: Collection<UUID>) {
        if (ids.isEmpty()) return
        jdbc.sql("DELETE FROM discarded_files WHERE id = ANY(:ids)").param("ids", ids.toTypedArray()).update()
    }

    /** Marks the row changed: image edits belong to the character's last change time. */
    fun touch(id: UUID) {
        jdbc.sql("UPDATE characters SET updated_at = now() WHERE id = :id").param("id", id).update()
    }

    fun softDelete(id: UUID) {
        deleteRevision(id)
        jdbc.sql("UPDATE characters SET deleted_at = now() WHERE id = :id").param("id", id).update()
    }

    /**
     * Keeps the images of a public character as they are now for everyone else, before its creator
     * changes them (4-1-8 step 1-1). The copies are what is public; the creator edits the originals,
     * so their ids stay.
     */
    fun copyPublicImages(characterId: UUID) {
        jdbc
            .sql(
                "INSERT INTO character_images (character_id, name, description, image_url, position, public_copy) " +
                    "SELECT character_id, name, description, image_url, position, true " +
                    "FROM character_images WHERE character_id = :id AND NOT public_copy",
            ).param("id", characterId)
            .update()
        jdbc.sql("UPDATE characters SET has_image_revision = true WHERE id = :id").param("id", characterId).update()
    }

    /** Ends the image edit of a public character once its images are again what is public. */
    fun dropUnchangedImageRevision(characterId: UUID) {
        fun content(copy: Boolean) = images(characterId, copy).map { Triple(it.name, it.description, it.imageUrl) }
        if (content(false) != content(true)) return
        jdbc.sql("DELETE FROM character_images WHERE character_id = :id AND public_copy").param("id", characterId).update()
        jdbc.sql("UPDATE characters SET has_image_revision = false WHERE id = :id").param("id", characterId).update()
    }

    /**
     * Drops the images changed while the character was public and makes the copies its images
     * again. Returns the files only the dropped images used, for the caller to delete after the
     * commit.
     */
    fun restorePublicImages(characterId: UUID): List<String> {
        val files =
            jdbc
                .sql("SELECT restore_public_images(:id)")
                .param("id", characterId)
                .query { rs, _ -> rs.getString(1) }
                .list()
        jdbc.sql("UPDATE characters SET has_image_revision = false WHERE id = :id").param("id", characterId).update()
        return files
    }

    /** True when a public copy shows this file, so deleting the edited image must leave the file. */
    fun publicCopyUses(
        characterId: UUID,
        imageUrl: String,
    ): Boolean =
        jdbc
            .sql("SELECT EXISTS (SELECT 1 FROM character_images WHERE character_id = :id AND public_copy AND image_url = :url)")
            .param("id", characterId)
            .param("url", imageUrl)
            .query(Boolean::class.java)
            .single()

    /**
     * A creator who withdraws takes their characters off every list; rooms that exist keep working
     * (4-1-6). Returns the thumbnails only their revisions used and the images changed while public
     * that no public copy shows, for the caller to delete after the commit.
     */
    fun softDeleteByCreator(creatorId: UUID): List<String> {
        val images =
            jdbc
                .sql("SELECT id FROM characters WHERE creator_id = :creator AND deleted_at IS NULL AND has_image_revision")
                .param("creator", creatorId)
                .query { rs, _ -> rs.getObject("id", UUID::class.java) }
                .list()
                .flatMap { restorePublicImages(it) }
        val files =
            jdbc
                .sql(
                    "DELETE FROM character_revisions r USING characters c " +
                        "WHERE c.id = r.character_id AND c.creator_id = :creator " +
                        "RETURNING CASE WHEN r.image_url IS DISTINCT FROM c.image_url THEN r.image_url END",
                ).param("creator", creatorId)
                .query { rs, _ -> rs.getString(1).orEmpty() }
                .list()
                .filter { it.isNotEmpty() }
        jdbc
            .sql("UPDATE characters SET deleted_at = now() WHERE creator_id = :creator AND deleted_at IS NULL")
            .param("creator", creatorId)
            .update()
        return files + images
    }

    /**
     * The character's images in order. [publicCopy] picks the copies others see while the creator
     * of a public character changes the images; without it, the images the creator edits.
     */
    fun images(
        characterId: UUID,
        publicCopy: Boolean = false,
    ): List<CharacterImageRow> =
        jdbc
            .sql(
                "SELECT id, name, description, image_url, position FROM character_images " +
                    "WHERE character_id = :id AND public_copy = :copy ORDER BY position",
            ).param("id", characterId)
            .param("copy", publicCopy)
            .query(image)
            .list()

    fun findImage(
        characterId: UUID,
        imageId: UUID,
    ): CharacterImageRow? =
        jdbc
            .sql(
                "SELECT id, name, description, image_url, position FROM character_images " +
                    "WHERE character_id = :character AND id = :id AND NOT public_copy",
            ).param("character", characterId)
            .param("id", imageId)
            .query(image)
            .optional()
            .orElse(null)

    /** A new picture is in no bundle: it has no name. */
    fun insertImage(
        characterId: UUID,
        imageUrl: String,
        position: Int? = null,
    ): CharacterImageRow =
        jdbc
            .sql(
                "INSERT INTO character_images (character_id, name, description, image_url, position) " +
                    "SELECT :character, NULL, '', :url, " +
                    "coalesce(CAST(:position AS integer), max(position) + 1, 0) " +
                    "FROM character_images WHERE character_id = :character AND NOT public_copy " +
                    "RETURNING id, name, description, image_url, position",
            ).param("character", characterId)
            .param("url", imageUrl)
            .param("position", position, java.sql.Types.INTEGER)
            .query(image)
            .single()

    fun updateImage(
        imageId: UUID,
        name: String?,
        description: String,
    ) {
        jdbc
            .sql("UPDATE character_images SET name = :name, description = :description WHERE id = :id")
            .param("name", name, java.sql.Types.VARCHAR)
            .param("description", description)
            .param("id", imageId)
            .update()
    }

    /** Renames a bundle or changes its description: every picture of it at once. */
    fun updateBundle(
        characterId: UUID,
        bundle: String,
        name: String,
        description: String,
    ) {
        jdbc
            .sql(
                "UPDATE character_images SET name = :name, description = :description " +
                    "WHERE character_id = :character AND NOT public_copy AND name = :bundle",
            ).param("name", name)
            .param("description", description)
            .param("character", characterId)
            .param("bundle", bundle)
            .update()
    }

    fun deleteImage(imageId: UUID) {
        jdbc.sql("DELETE FROM character_images WHERE id = :id").param("id", imageId).update()
    }

    /** The banner the home page shows: the newest public one. A banner is not a character (3-2-10). */
    fun banner(): BannerRow? =
        jdbc
            .sql("SELECT id, image_url, link_url FROM home_banners WHERE is_public ORDER BY created_at DESC, id LIMIT 1")
            .query { rs, _ -> BannerRow(rs.getObject("id", UUID::class.java), rs.getString("image_url"), rs.getString("link_url")) }
            .optional()
            .orElse(null)

    fun publicSections(): List<SectionRow> =
        jdbc
            .sql("SELECT id, source_locale, name, position FROM home_sections WHERE deleted_at IS NULL AND is_public ORDER BY position")
            .query { rs, _ ->
                SectionRow(rs.getObject("id", UUID::class.java), rs.getString("source_locale"), json(rs, "name"), rs.getInt("position"))
            }.list()

    fun sectionCharacters(): List<SectionCharacterRow> =
        jdbc
            .sql("SELECT section_id, character_id, position FROM home_section_characters ORDER BY section_id, position")
            .query { rs, _ ->
                SectionCharacterRow(
                    rs.getObject("section_id", UUID::class.java),
                    rs.getObject("character_id", UUID::class.java),
                    rs.getInt("position"),
                )
            }.list()
}
