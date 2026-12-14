package com.dopia.chat

import org.springframework.jdbc.core.RowMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Repository
import java.sql.ResultSet
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID

data class RoomRow(
    val id: UUID,
    val ownerAccountId: UUID,
    val characterId: UUID,
    val isAdult: Boolean,
    val lastMessageAt: Instant,
    val deleted: Boolean,
    /** Null until the user saves one; the room has no first message until then. */
    val userName: String?,
    /** The model the member picked; null follows the default model. */
    val modelId: String? = null,
)

data class MessageRow(
    val id: UUID,
    val roomId: UUID,
    val turnId: UUID?,
    val seq: Int,
    val role: String,
    val content: String,
    val createdAt: Instant,
    val clientMessageId: UUID?,
    val turnStatus: String?,
    val errorCode: String?,
    /** The member's rating of this reply: up, down or none. */
    val rating: String? = null,
)

data class TurnRow(
    val id: UUID,
    val roomId: UUID,
    val clientMessageId: UUID,
    val aiRequestId: String,
    val status: String,
    val userMessageId: UUID,
    val assistantMessageId: UUID?,
    val workerId: String?,
    val errorCode: String?,
    /** The PAYMENT charge of the generation under way or last finished. */
    val chargeRef: UUID?,
)

data class AiMeta(
    val model: String?,
    val provider: String?,
    val promptVersion: String?,
    val inputTokenCount: Int?,
    val outputTokenCount: Int?,
    val ttftMs: Int?,
    val generationMs: Int?,
)

@Repository
class ChatRepository(
    private val jdbc: JdbcClient,
) {
    private fun ResultSet.instant(column: String): Instant? = getObject(column, OffsetDateTime::class.java)?.toInstant()

    private fun ResultSet.uuid(column: String): UUID? = getObject(column, UUID::class.java)

    private val room =
        RowMapper { rs: ResultSet, _: Int ->
            RoomRow(
                id = rs.uuid("id")!!,
                ownerAccountId = rs.uuid("owner_account_id")!!,
                characterId = rs.uuid("character_id")!!,
                isAdult = rs.getBoolean("is_adult"),
                lastMessageAt = rs.instant("last_message_at")!!,
                deleted = rs.getObject("deleted_at") != null,
                userName = rs.getString("user_name"),
                modelId = rs.getString("model_id"),
            )
        }
    private val roomColumns = "id, owner_account_id, character_id, is_adult, last_message_at, deleted_at, user_name, model_id"

    private val message =
        RowMapper { rs: ResultSet, _: Int ->
            MessageRow(
                id = rs.uuid("id")!!,
                roomId = rs.uuid("room_id")!!,
                turnId = rs.uuid("turn_id"),
                seq = rs.getInt("seq"),
                role = rs.getString("role"),
                content = rs.getString("content"),
                createdAt = rs.instant("created_at")!!,
                clientMessageId = rs.uuid("client_message_id"),
                turnStatus = rs.getString("turn_status"),
                errorCode = rs.getString("error_code"),
                rating = rs.getString("rating"),
            )
        }
    private val messageSelect = """
        SELECT m.id, m.room_id, m.turn_id, m.seq, m.role, m.content, m.created_at,
               t.client_message_id, t.status AS turn_status, t.error_code,
               CASE WHEN m.role = 'assistant' THEN t.rating END AS rating
        FROM chat_messages m LEFT JOIN chat_turns t ON t.id = m.turn_id
    """

    private val turn =
        RowMapper { rs: ResultSet, _: Int ->
            TurnRow(
                id = rs.uuid("id")!!,
                roomId = rs.uuid("room_id")!!,
                clientMessageId = rs.uuid("client_message_id")!!,
                aiRequestId = rs.getString("ai_request_id"),
                status = rs.getString("status"),
                userMessageId = rs.uuid("user_message_id")!!,
                assistantMessageId = rs.uuid("assistant_message_id"),
                workerId = rs.getString("worker_id"),
                errorCode = rs.getString("error_code"),
                chargeRef = rs.getString("charge_ref")?.let(UUID::fromString),
            )
        }
    private val turnColumns =
        "id, room_id, client_message_id, ai_request_id, status, " +
            "user_message_id, assistant_message_id, worker_id, error_code, charge_ref"

    // Rooms

    fun findRoom(id: UUID): RoomRow? =
        jdbc
            .sql("SELECT $roomColumns FROM chat_rooms WHERE id = :id")
            .param("id", id)
            .query(room)
            .optional()
            .orElse(null)

    fun lockRoom(id: UUID): RoomRow? =
        jdbc
            .sql("SELECT $roomColumns FROM chat_rooms WHERE id = :id FOR UPDATE")
            .param("id", id)
            .query(room)
            .optional()
            .orElse(null)

    fun latestRoom(
        owner: UUID,
        characterId: UUID,
    ): RoomRow? =
        jdbc
            .sql(
                "SELECT $roomColumns FROM chat_rooms WHERE owner_account_id = :owner AND character_id = :character " +
                    "AND deleted_at IS NULL ORDER BY last_message_at DESC LIMIT 1",
            ).param("owner", owner)
            .param("character", characterId)
            .query(room)
            .optional()
            .orElse(null)

    fun roomsOf(owner: UUID): List<RoomRow> =
        jdbc
            .sql("SELECT $roomColumns FROM chat_rooms WHERE owner_account_id = :owner AND deleted_at IS NULL ORDER BY last_message_at DESC")
            .param("owner", owner)
            .query(room)
            .list()

    fun insertRoom(
        owner: UUID,
        characterId: UUID,
        isAdult: Boolean,
    ): UUID =
        jdbc
            .sql("INSERT INTO chat_rooms (owner_account_id, character_id, is_adult) VALUES (:owner, :character, :adult) RETURNING id")
            .param("owner", owner)
            .param("character", characterId)
            .param("adult", isAdult)
            .query(UUID::class.java)
            .single()

    fun setUserName(
        id: UUID,
        userName: String,
    ) {
        jdbc
            .sql("UPDATE chat_rooms SET user_name = :name WHERE id = :id")
            .param("name", userName)
            .param("id", id)
            .update()
    }

    fun setRoomModel(
        id: UUID,
        modelId: String,
    ) {
        jdbc
            .sql("UPDATE chat_rooms SET model_id = :model WHERE id = :id")
            .param("model", modelId)
            .param("id", id)
            .update()
    }

    fun touchRoom(id: UUID) {
        jdbc.sql("UPDATE chat_rooms SET last_message_at = now() WHERE id = :id").param("id", id).update()
    }

    /** The owner's rooms left before a user name, so before any message, other than [keep] (4-1-1). */
    fun deleteUnnamedRooms(
        owner: UUID,
        keep: UUID,
    ) {
        jdbc
            .sql(
                "UPDATE chat_rooms r SET deleted_at = now() WHERE r.owner_account_id = :owner AND r.id <> :keep " +
                    "AND r.deleted_at IS NULL AND r.user_name IS NULL " +
                    "AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.room_id = r.id)",
            ).param("owner", owner)
            .param("keep", keep)
            .update()
    }

    fun deleteRoom(id: UUID) {
        jdbc.sql("UPDATE chat_rooms SET deleted_at = now() WHERE id = :id").param("id", id).update()
    }

    // Messages

    fun messagesOf(roomId: UUID): List<MessageRow> =
        jdbc
            .sql("$messageSelect WHERE m.room_id = :room ORDER BY m.seq")
            .param("room", roomId)
            .query(message)
            .list()

    /** The room's first message (no turn): the prologue sent to the AI apart from the history. */
    fun prologueOf(roomId: UUID): String =
        jdbc
            .sql("SELECT content FROM chat_messages WHERE room_id = :room AND turn_id IS NULL ORDER BY seq LIMIT 1")
            .param("room", roomId)
            .query(String::class.java)
            .optional()
            .orElse("")

    /** Turn messages after the given seq whose turn is completed, in order. The first message is not one. */
    fun historyAfter(
        roomId: UUID,
        afterSeq: Int,
        beforeSeq: Int,
    ): List<MessageRow> =
        jdbc
            .sql(
                "$messageSelect WHERE m.room_id = :room AND m.seq > :after AND m.seq < :before " +
                    "AND t.status = 'completed' ORDER BY m.seq",
            ).param("room", roomId)
            .param("after", afterSeq)
            .param("before", beforeSeq)
            .query(message)
            .list()

    /** Latest message per room excluding failed turns, for the recent list. */
    fun lastMessages(roomIds: Collection<UUID>): Map<UUID, String> =
        if (roomIds.isEmpty()) {
            emptyMap()
        } else {
            jdbc
                .sql(
                    """
            SELECT DISTINCT ON (m.room_id) m.room_id, m.content
            FROM chat_messages m LEFT JOIN chat_turns t ON t.id = m.turn_id
            WHERE m.room_id = ANY(:rooms) AND (t.status IS NULL OR t.status <> 'failed')
            ORDER BY m.room_id, m.seq DESC
            """,
                ).param("rooms", roomIds.toTypedArray())
                .query { rs, _ -> rs.uuid("room_id")!! to rs.getString("content") }
                .list()
                .toMap()
        }

    fun findMessage(id: UUID): MessageRow? =
        jdbc
            .sql("$messageSelect WHERE m.id = :id")
            .param("id", id)
            .query(message)
            .optional()
            .orElse(null)

    fun nextSeq(roomId: UUID): Int =
        jdbc
            .sql("SELECT coalesce(max(seq), 0) + 1 FROM chat_messages WHERE room_id = :room")
            .param("room", roomId)
            .query(Int::class.java)
            .single()

    fun insertMessage(
        roomId: UUID,
        turnId: UUID?,
        seq: Int,
        role: String,
        content: String,
    ): UUID =
        jdbc
            .sql(
                "INSERT INTO chat_messages (room_id, turn_id, seq, role, content) VALUES (:room, :turn, :seq, :role, :content) RETURNING id",
            ).param("room", roomId)
            .param("turn", turnId)
            .param("seq", seq)
            .param("role", role)
            .param("content", content)
            .query(UUID::class.java)
            .single()

    fun linkMessageTurn(
        messageId: UUID,
        turnId: UUID,
    ) {
        jdbc
            .sql("UPDATE chat_messages SET turn_id = :turn WHERE id = :id")
            .param("turn", turnId)
            .param("id", messageId)
            .update()
    }

    // Turns

    fun findTurnById(id: UUID): TurnRow? =
        jdbc
            .sql("SELECT $turnColumns FROM chat_turns WHERE id = :id")
            .param("id", id)
            .query(turn)
            .optional()
            .orElse(null)

    fun findTurn(
        roomId: UUID,
        clientMessageId: UUID,
    ): TurnRow? =
        jdbc
            .sql("SELECT $turnColumns FROM chat_turns WHERE room_id = :room AND client_message_id = :client")
            .param("room", roomId)
            .param("client", clientMessageId)
            .query(turn)
            .optional()
            .orElse(null)

    /** The room's newest turn that did not fail: the one whose reply ends the conversation. */
    fun lastTurn(roomId: UUID): TurnRow? =
        jdbc
            .sql("SELECT $turnColumns FROM chat_turns WHERE room_id = :room AND status <> 'failed' ORDER BY created_at DESC LIMIT 1")
            .param("room", roomId)
            .query(turn)
            .optional()
            .orElse(null)

    /** A completed turn generates again under a new AI request; its reply stays until the new one is in. */
    fun restartTurn(
        turnId: UUID,
        aiRequestId: String,
        workerId: String,
        chargeRef: UUID?,
    ): Boolean =
        jdbc
            .sql(
                "UPDATE chat_turns SET status = 'generating', regenerate_request_id = :request, worker_id = :worker, " +
                    "charge_ref = :charge, refunded_at = NULL, heartbeat_at = now() WHERE id = :id AND status = 'completed'",
            ).param("id", turnId)
            .param("charge", chargeRef?.toString())
            .param("request", aiRequestId)
            .param("worker", workerId)
            .update() == 1

    /** Adds what a reply showed to the member's collection; a picture already there stays. */
    fun collectImages(
        accountId: UUID,
        characterId: UUID,
        urls: List<String>,
    ) {
        if (urls.isEmpty()) return
        jdbc
            .sql(
                "INSERT INTO chat_collected_images (account_id, character_id, image_url) " +
                    "SELECT :account, :character, unnest(:urls) ON CONFLICT DO NOTHING",
            ).param("account", accountId)
            .param("character", characterId)
            .param("urls", urls.toTypedArray())
            .update()
    }

    /** In the order they were collected. */
    fun collectedImages(
        accountId: UUID,
        characterId: UUID,
    ): List<String> =
        jdbc
            .sql(
                "SELECT image_url FROM chat_collected_images WHERE account_id = :account AND character_id = :character " +
                    "ORDER BY created_at, image_url",
            ).param("account", accountId)
            .param("character", characterId)
            .query { rs, _ -> rs.getString("image_url")!! }
            .list()

    /** Keeps the turn's reply in chat_replaced_replies, then puts [content] in its place. */
    fun replaceReply(
        turnId: UUID,
        content: String,
    ) {
        jdbc
            .sql(
                """
            INSERT INTO chat_replaced_replies (turn_id, ai_request_id, content, model, created_at, rating)
            SELECT t.id, t.ai_request_id, m.content, t.model, m.created_at, t.rating
            FROM chat_turns t JOIN chat_messages m ON m.id = t.assistant_message_id WHERE t.id = :id
            """,
            ).param("id", turnId)
            .update()
        jdbc
            .sql(
                "UPDATE chat_messages m SET content = :content, created_at = now() FROM chat_turns t " +
                    "WHERE t.id = :id AND m.id = t.assistant_message_id",
            ).param("id", turnId)
            .param("content", content)
            .update()
        jdbc
            .sql("UPDATE chat_turns SET ai_request_id = regenerate_request_id, rating = NULL WHERE id = :id")
            .param("id", turnId)
            .update()
    }

    /** The turn whose reply was rated, for `server_reply_rated`. */
    data class RatedTurn(
        val turnId: UUID,
        val aiRequestId: String,
        val model: String?,
        val promptVersion: String?,
    )

    /** Null when the message is not a finished reply of this room. */
    fun rateReply(
        roomId: UUID,
        messageId: UUID,
        rating: String?,
    ): RatedTurn? =
        jdbc
            .sql(
                "UPDATE chat_turns SET rating = :rating WHERE room_id = :room AND assistant_message_id = :message " +
                    "AND status = 'completed' RETURNING id, ai_request_id, model, prompt_version",
            ).param("rating", rating)
            .param("room", roomId)
            .param("message", messageId)
            .query { rs, _ ->
                RatedTurn(rs.uuid("id")!!, rs.getString("ai_request_id"), rs.getString("model"), rs.getString("prompt_version"))
            }.optional()
            .orElse(null)

    fun lockTurn(id: UUID): TurnRow? =
        jdbc
            .sql("SELECT $turnColumns FROM chat_turns WHERE id = :id FOR UPDATE")
            .param("id", id)
            .query(turn)
            .optional()
            .orElse(null)

    fun hasGeneratingTurn(roomId: UUID): Boolean =
        jdbc
            .sql("SELECT count(*) FROM chat_turns WHERE room_id = :room AND status = 'generating'")
            .param("room", roomId)
            .query(Long::class.java)
            .single() > 0

    fun insertTurn(
        roomId: UUID,
        clientMessageId: UUID,
        aiRequestId: String,
        userMessageId: UUID,
        chargeType: String,
        isAdult: Boolean,
        workerId: String,
        chargeRef: UUID?,
    ): UUID =
        jdbc
            .sql(
                """
            INSERT INTO chat_turns (room_id, client_message_id, ai_request_id, status, user_message_id, charge_type, charge_ref, is_adult, worker_id)
            VALUES (:room, :client, :request, 'generating', :user, :charge, :ref, :adult, :worker) RETURNING id
            """,
            ).param("room", roomId)
            .param("client", clientMessageId)
            .param("request", aiRequestId)
            .param("user", userMessageId)
            .param("charge", chargeType)
            .param("ref", chargeRef?.toString())
            .param("adult", isAdult)
            .param("worker", workerId)
            .query(UUID::class.java)
            .single()

    /** Returns false when the turn is no longer this worker's generating turn. */
    fun heartbeat(
        turnId: UUID,
        workerId: String,
    ): Boolean =
        jdbc
            .sql("UPDATE chat_turns SET heartbeat_at = now() WHERE id = :id AND status = 'generating' AND worker_id = :worker")
            .param("id", turnId)
            .param("worker", workerId)
            .update() == 1

    fun completeTurn(
        turnId: UUID,
        assistantMessageId: UUID,
        meta: AiMeta,
    ): Boolean =
        jdbc
            .sql(
                """
            UPDATE chat_turns SET status = 'completed', assistant_message_id = :assistant, completed_at = now(),
                regenerate_request_id = NULL,
                model = :model, model_provider = :provider, prompt_version = :prompt,
                input_token_count = :input, output_token_count = :output, ttft_ms = :ttft, generation_ms = :generation
            WHERE id = :id AND status = 'generating'
            """,
            ).param("id", turnId)
            .param("assistant", assistantMessageId)
            .param("model", meta.model)
            .param("provider", meta.provider)
            .param("prompt", meta.promptVersion)
            .param("input", meta.inputTokenCount)
            .param("output", meta.outputTokenCount)
            .param("ttft", meta.ttftMs)
            .param("generation", meta.generationMs)
            .update() == 1

    /** A regeneration that fails leaves the turn completed with the reply it had. The caller refunds the charge. */
    fun failTurn(
        turnId: UUID,
        code: String,
    ): Boolean =
        jdbc
            .sql(
                """
            UPDATE chat_turns SET
                status = CASE WHEN assistant_message_id IS NULL THEN 'failed' ELSE 'completed' END,
                error_code = CASE WHEN assistant_message_id IS NULL THEN :code END,
                completed_at = CASE WHEN assistant_message_id IS NULL THEN now() ELSE completed_at END,
                refunded_at = CASE WHEN charge_ref IS NOT NULL THEN now() END,
                regenerate_request_id = NULL
            WHERE id = :id AND status = 'generating'
            """,
            ).param("id", turnId)
            .param("code", code)
            .update() == 1

    /** Each ended turn with its charge, which the caller refunds in the same transaction. */
    fun failLostTurns(lostAfterSeconds: Long): List<Pair<UUID, UUID?>> =
        jdbc
            .sql(
                """
            UPDATE chat_turns SET
                status = CASE WHEN assistant_message_id IS NULL THEN 'failed' ELSE 'completed' END,
                error_code = CASE WHEN assistant_message_id IS NULL THEN 'worker_lost' END,
                completed_at = CASE WHEN assistant_message_id IS NULL THEN now() ELSE completed_at END,
                refunded_at = CASE WHEN charge_ref IS NOT NULL THEN now() END
            WHERE status = 'generating' AND heartbeat_at < now() - make_interval(secs => :seconds)
            RETURNING id, charge_ref
            """,
            ).param("seconds", lostAfterSeconds)
            .query { rs, _ -> rs.uuid("id")!! to rs.getString("charge_ref")?.let(UUID::fromString) }
            .list()

    data class TurnFacts(
        val turnId: UUID,
        val aiRequestId: String,
        val roomId: UUID,
        val characterId: UUID,
        val ownerAccountId: UUID,
        val userMessageLength: Int,
    )

    /** What a server event needs about turns ended without their worker. */
    fun turnFacts(turnIds: List<UUID>): List<TurnFacts> {
        if (turnIds.isEmpty()) return emptyList()
        return jdbc
            .sql(
                """
            SELECT t.id, coalesce(t.regenerate_request_id, t.ai_request_id) AS ai_request_id, t.room_id, r.character_id, r.owner_account_id, char_length(m.content) AS length
            FROM chat_turns t
            JOIN chat_rooms r ON r.id = t.room_id
            JOIN chat_messages m ON m.id = t.user_message_id
            WHERE t.id IN (:ids)
            """,
            ).param("ids", turnIds)
            .query { rs, _ ->
                TurnFacts(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("ai_request_id"),
                    rs.getObject("room_id", UUID::class.java),
                    rs.getObject("character_id", UUID::class.java),
                    rs.getObject("owner_account_id", UUID::class.java),
                    rs.getInt("length"),
                )
            }.list()
    }

    // Summaries

    data class SummaryRow(
        val content: String,
        val lastSummarizedSeq: Int,
    )

    fun summaryOf(roomId: UUID): SummaryRow? =
        jdbc
            .sql(
                "SELECT s.content, m.seq FROM chat_summaries s JOIN chat_messages m ON m.id = s.last_summarized_message_id WHERE s.room_id = :room",
            ).param("room", roomId)
            .query { rs, _ -> SummaryRow(rs.getString("content"), rs.getInt("seq")) }
            .optional()
            .orElse(null)
}
