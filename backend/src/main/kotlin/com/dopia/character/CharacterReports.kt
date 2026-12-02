package com.dopia.character

import com.dopia.common.ApiException
import com.dopia.common.AppEvents
import com.dopia.common.FieldError
import com.dopia.common.Identity
import com.dopia.common.RequestLocale
import com.dopia.common.RequiresMember
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

data class ReportRequest(
    val reason: String?,
    val detail: String?,
    val roomId: String?,
)

data class ReportResponse(
    val reported: Boolean,
)

/** A member reports a character they can see. Operators read `character_reports` and act by hand. */
@RestController
class CharacterReports(
    private val characters: CharacterService,
    private val jdbc: JdbcClient,
    private val events: AppEvents,
) {
    private fun uuid(
        value: String,
        field: String,
    ): UUID = runCatching { UUID.fromString(value) }.getOrElse { throw ApiException.invalidInput(FieldError(field, "invalid_value")) }

    @RequiresMember
    @PostMapping("/api/v1/characters/{characterId}/reports")
    fun report(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable characterId: String,
        @RequestBody body: ReportRequest,
    ): ReportResponse {
        val id = uuid(characterId, "character_id")
        val reason = body.reason?.takeIf { it in REASONS } ?: throw ApiException.invalidInput(FieldError("reason", "invalid_value"))
        val detail = body.detail.orEmpty().trim()
        if (detail.codePointCount(0, detail.length) > DETAIL_MAX) throw ApiException.invalidInput(FieldError("detail", "too_long"))
        val room = body.roomId?.let { uuid(it, "room_id") }
        // Only a character this member can open: unknown, draft and hidden ones answer 404.
        val missing = ApiException("character_not_found", HttpStatus.NOT_FOUND, message = "no such character")
        val seen =
            try {
                characters.forChat(id, locale.locale, characters.adultAllowed(identity, locale), identity.accountId)
            } catch (error: CharacterNotFound) {
                throw missing
            }
        // A room this member already has stays open after adult mode goes off or the character is taken down.
        val inRoom =
            jdbc
                .sql(
                    "SELECT count(*) FROM chat_rooms WHERE owner_account_id = :reporter AND character_id = :character AND deleted_at IS NULL",
                ).param("reporter", identity.accountId)
                .param("character", id)
                .query(Int::class.java)
                .single() > 0
        if (!inRoom && (!seen.canOpenNewRoom || seen.needsAdultMode)) throw missing
        val stored =
            jdbc
                .sql(
                    "INSERT INTO character_reports (character_id, reporter_id, room_id, reason, detail) VALUES (:character, :reporter, " +
                        // A room id is kept only when it is this member's room with this character.
                        "(SELECT id FROM chat_rooms WHERE id = :room AND owner_account_id = :reporter AND character_id = :character), " +
                        ":reason, :detail) ON CONFLICT (character_id, reporter_id) DO NOTHING",
                ).param("character", id)
                .param("reporter", identity.accountId)
                .param("room", room)
                .param("reason", reason)
                .param("detail", detail)
                .update()
        if (stored == 0) throw ApiException("already_reported", HttpStatus.CONFLICT, message = "this member already reported the character")
        events.record(identity.accountId, "server_character_reported", mapOf("character_id" to id.toString(), "reason" to reason))
        return ReportResponse(true)
    }

    companion object {
        val REASONS = setOf("minor_sexual", "illegal_harmful", "rights_infringement", "other")
        const val DETAIL_MAX = 500
    }
}
