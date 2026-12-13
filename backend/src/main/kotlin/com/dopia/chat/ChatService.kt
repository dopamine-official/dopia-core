package com.dopia.chat

import com.dopia.account.AccountRepository
import com.dopia.character.CharacterNotFound
import com.dopia.character.CharacterService
import com.dopia.common.ApiException
import com.dopia.common.AppEvents
import com.dopia.common.FieldError
import com.dopia.common.Identity
import com.dopia.common.RequestLocale
import com.dopia.config.AppProperties
import com.dopia.payment.Credits
import com.fasterxml.jackson.annotation.JsonInclude
import org.slf4j.LoggerFactory
import org.springframework.dao.DuplicateKeyException
import org.springframework.http.HttpStatus
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant
import java.util.UUID

// Responses (CHAT 4-2)
data class CharacterSummary(
    val id: UUID,
    val name: String,
    val imageUrl: String,
    /** The pictures a reply's `{{img::name}}` tags stand for. Only the room view carries them. */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val images: List<RoomImage>? = null,
)

data class RoomImage(
    val name: String,
    val imageUrl: String,
)

/** One slot of the collection: the address once collected, null until then (4-2-12). */
data class CollectionImage(
    @get:JsonInclude(JsonInclude.Include.ALWAYS)
    val imageUrl: String?,
)

data class CollectionView(
    val images: List<CollectionImage>,
    /** Collected, then taken off the character. */
    val removedImages: List<CollectionImage>,
)

data class OpenResponse(
    val roomId: UUID,
    val created: Boolean,
)

data class RecentChat(
    val roomId: UUID,
    val character: CharacterSummary,
    val lastMessage: String?,
    val updatedAt: Instant,
)

data class RecentResponse(
    val chats: List<RecentChat>,
)

data class MessageView(
    val id: UUID,
    val role: String,
    val content: String,
    val createdAt: Instant,
    val clientMessageId: UUID?,
    val turnStatus: String?,
    val errorCode: String?,
    val rating: String?,
)

data class RoomView(
    val roomId: UUID,
    /** Null until the user saves one: the web asks for it then. */
    val userName: String?,
    val character: CharacterSummary,
    val messages: List<MessageView>,
    val generating: Boolean,
    /** The model this room generates with; turned off, the room cannot send. */
    val model: RoomModel,
    /** Every model that is on, for the picker. */
    val models: List<ModelOption>,
)

data class RoomModel(
    val id: String,
    val name: String,
    val provider: String,
    val enabled: Boolean,
)

data class ModelOption(
    val id: String,
    val name: String,
    val provider: String,
    val creditsPerTurn: Int,
)

/** What the room contributes to an AI turn request (4-2-6). */
data class AiMaterial(
    val prologue: String,
    val summary: String,
    val history: List<MessageRow>,
)

/** What the AI request carried besides the input, for `server_turn_completed`. */
data class AiInputShape(
    val historyCount: Int,
    val hasSummary: Boolean,
)

/** Characters as people count them (code points), for message lengths in events. */
fun textLength(text: String): Int = text.codePointCount(0, text.length)

/** Outcome of a send request before the stream opens. */
sealed interface TurnStart {
    /** A new generating turn that the runner must execute. */
    data class Started(
        val turnId: UUID,
        val roomId: UUID,
        val characterId: UUID,
        val userMessageId: UUID,
        val userMessageSeq: Int,
        val userInput: String,
        val clientMessageId: UUID,
        val aiRequestId: String,
        val isAdult: Boolean,
        val locale: String,
        val accountId: UUID,
        /** Null only in a room made before rooms had one. */
        val userName: String?,
        // The sender's adult mode and charge kind, for `server_turn_completed`.
        val adultMode: Boolean,
        val chargeType: String,
        /** The room's model when the turn started: `generation.model` of the AI request. */
        val modelId: String,
        /** A regeneration: the AI request of the reply being replaced. */
        val regeneratedFrom: String? = null,
    ) : TurnStart

    /** Same client_message_id as a finished turn: replay the stored result. */
    data class Replay(
        val userMessageId: UUID,
        val assistantMessageId: UUID?,
        val content: String?,
        val errorCode: String?,
    ) : TurnStart
}

@Service
class ChatService(
    private val repository: ChatRepository,
    private val characters: CharacterService,
    private val tx: TransactionTemplate,
    private val events: AppEvents,
    private val properties: AppProperties,
    private val credits: Credits,
    private val accounts: AccountRepository,
    private val models: ChatModels,
) {
    private val log = LoggerFactory.getLogger(ChatService::class.java)

    private fun notFound() = ApiException("room_not_found", HttpStatus.NOT_FOUND, message = "room not found")

    /** The character is there, but adult mode is off: the web says so instead of "not found". */
    private fun adultModeOff(locale: RequestLocale) =
        if (locale.region.adultModeAvailable) {
            ApiException("adult_mode_required", HttpStatus.FORBIDDEN, message = "adult mode is off")
        } else {
            ApiException("adult_mode_unavailable", HttpStatus.FORBIDDEN, message = "region does not offer adult mode")
        }

    // Refusals recorded as `server_turn_rejected`.
    private val refusals = setOf("generation_in_progress", "insufficient_credits")

    private fun inProgress() = ApiException("generation_in_progress", HttpStatus.CONFLICT, message = "a reply is being generated")

    // 4-1-1 open

    fun open(
        identity: Identity,
        locale: RequestLocale,
        characterId: UUID,
        newRoom: Boolean = false,
    ): OpenResponse {
        var isAdult = false
        val opened =
            tx.execute {
                val character =
                    try {
                        characters.forChat(characterId, locale.locale, characters.adultAllowed(identity, locale), identity.accountId)
                    } catch (error: CharacterNotFound) {
                        throw notFound()
                    }
                // A creator testing a character under review starts over each time; the rooms there stay (4-1-1).
                if (!newRoom) repository.latestRoom(identity.accountId, characterId)?.let { return@execute OpenResponse(it.id, false) }
                if (character.needsAdultMode) throw adultModeOff(locale)
                if (!character.canOpenNewRoom) throw notFound()
                // The first message waits for the user name (4-1-7).
                val roomId = repository.insertRoom(identity.accountId, characterId, character.isAdult)
                isAdult = character.isAdult
                OpenResponse(roomId, true)
            }!!
        // A room opened again is not a new room (TRACKING-PLAN 8-3-1).
        if (opened.created) {
            events.record(
                identity.accountId,
                "server_room_created",
                mapOf("room_id" to opened.roomId.toString(), "character_id" to characterId.toString(), "is_adult" to isAdult),
            )
        }
        return opened
    }

    // 4-1-7 user name

    /** [typed] null: the modal was closed, so the room takes the account's nickname. */
    fun saveUserName(
        identity: Identity,
        locale: RequestLocale,
        roomId: UUID,
        typed: String?,
    ) {
        tx.executeWithoutResult {
            val room = repository.lockRoom(roomId)?.takeIf { !it.deleted && it.ownerAccountId == identity.accountId } ?: throw notFound()
            if (room.userName !=
                null
            ) {
                throw ApiException("user_name_already_set", HttpStatus.CONFLICT, message = "room already has a user name")
            }
            val name = typed ?: accounts.profiles(listOf(identity.accountId))[identity.accountId]?.first ?: throw notFound()
            val character =
                try {
                    characters.forChat(room.characterId, locale.locale, adultAllowed = true, requesterId = identity.accountId)
                } catch (error: CharacterNotFound) {
                    throw notFound()
                }
            repository.setUserName(roomId, name)
            // A room from before user names already has its first message.
            if (repository.nextSeq(roomId) == 1) {
                repository.insertMessage(
                    roomId,
                    null,
                    1,
                    "assistant",
                    Placeholders.fill(character.firstMessage, name, character.characterName),
                )
                repository.touchRoom(roomId)
            }
        }
    }

    // 4-1-2 read

    private fun ownedRoom(
        identity: Identity,
        roomId: UUID,
    ): RoomRow = repository.findRoom(roomId)?.takeIf { !it.deleted && it.ownerAccountId == identity.accountId } ?: throw notFound()

    fun view(
        identity: Identity,
        locale: RequestLocale,
        roomId: UUID,
    ): RoomView =
        tx.execute {
            val room = ownedRoom(identity, roomId)
            val character = characters.forChat(room.characterId, locale.locale, adultAllowed = true, requesterId = identity.accountId)
            val messages = repository.messagesOf(roomId)
            RoomView(
                roomId = roomId,
                userName = room.userName,
                character =
                    CharacterSummary(
                        character.id,
                        character.name,
                        character.imageUrl,
                        character.images.map { RoomImage(it.name, it.imageUrl) },
                    ),
                messages =
                    messages.map {
                        MessageView(it.id, it.role, it.content, it.createdAt, it.clientMessageId, it.turnStatus, it.errorCode, it.rating)
                    },
                generating = messages.any { it.turnStatus == "generating" },
                model = models.of(room).let { RoomModel(it.id, it.displayName, it.provider, it.enabled) },
                models = models.all().filter { it.enabled }.map { ModelOption(it.id, it.displayName, it.provider, it.creditsPerTurn) },
            )
        }!!

    /** 4-2-12: the character's pictures in order, each with its address only if collected. */
    fun collection(
        identity: Identity,
        locale: RequestLocale,
        roomId: UUID,
    ): CollectionView =
        tx.execute {
            val room = ownedRoom(identity, roomId)
            val current =
                characters
                    .forChat(room.characterId, locale.locale, adultAllowed = true, requesterId = identity.accountId)
                    .images
                    .map { it.imageUrl }
            val collected = repository.collectedImages(identity.accountId, room.characterId)
            CollectionView(
                current.map { CollectionImage(it.takeIf(collected::contains)) },
                (collected - current.toSet()).map(::CollectionImage),
            )
        }!!

    /** 4-2-10: the room generates with this model from its next reply. */
    fun setModel(
        identity: Identity,
        roomId: UUID,
        modelId: String,
    ) {
        tx.executeWithoutResult {
            val room = ownedRoom(identity, roomId)
            val model = models.all().firstOrNull { it.id == modelId } ?: throw ApiException.invalidInput(FieldError("model_id", "unknown"))
            if (!model.enabled) throw models.disabled()
            repository.setRoomModel(room.id, model.id)
        }
    }

    fun recent(
        identity: Identity,
        locale: RequestLocale,
    ): RecentResponse =
        tx.execute {
            val rooms = repository.roomsOf(identity.accountId)
            val names = characters.forChat(rooms.map { it.characterId }.toSet(), locale.locale, identity.accountId)
            val last = repository.lastMessages(rooms.map { it.id })
            RecentResponse(
                rooms.mapNotNull { room ->
                    val character = names[room.characterId] ?: return@mapNotNull null
                    // A room with no message yet is not a conversation to come back to.
                    val lastMessage = last[room.id] ?: return@mapNotNull null
                    RecentChat(
                        room.id,
                        CharacterSummary(character.id, character.name, character.imageUrl),
                        lastMessage,
                        room.lastMessageAt,
                    )
                },
            )
        }!!

    /** A reply is marked good (up) or bad (down); null takes the mark back. */
    fun rate(
        identity: Identity,
        roomId: UUID,
        messageId: UUID,
        rating: String?,
    ) {
        val (room, turn) =
            tx.execute {
                val room = ownedRoom(identity, roomId)
                val turn =
                    repository.rateReply(roomId, messageId, rating)
                        ?: throw ApiException("message_not_found", HttpStatus.NOT_FOUND, message = "no such reply")
                room to turn
            }!!
        // TRACKING-PLAN 9-3-6: `none` is a rating taken back.
        events.record(
            identity.accountId,
            "server_reply_rated",
            mapOf(
                "ai_request_id" to turn.aiRequestId,
                "room_id" to roomId.toString(),
                "character_id" to room.characterId.toString(),
                "turn_id" to turn.turnId.toString(),
                "rating" to (rating ?: "none"),
                "model" to turn.model,
                "prompt_version" to turn.promptVersion,
            ),
        )
    }

    // 4-1-6 delete

    fun delete(
        identity: Identity,
        roomId: UUID,
    ) {
        val characterId =
            tx.execute {
                val room =
                    repository.lockRoom(roomId)?.takeIf { !it.deleted && it.ownerAccountId == identity.accountId } ?: throw notFound()
                repository.deleteRoom(room.id)
                room.characterId
            }!!
        events.record(
            identity.accountId,
            "server_room_deleted",
            mapOf("room_id" to roomId.toString(), "character_id" to characterId.toString()),
        )
    }

    // 4-1-3 send, steps 1 to 5

    fun startTurn(
        identity: Identity,
        locale: RequestLocale,
        roomId: UUID,
        content: String,
        clientMessageId: UUID,
    ): TurnStart {
        // Known once the room is found, so a refusal after that can say which character.
        var characterId: UUID? = null
        return try {
            tx.execute {
                val room =
                    repository.lockRoom(roomId)?.takeIf { !it.deleted && it.ownerAccountId == identity.accountId } ?: throw notFound()
                characterId = room.characterId
                if (room.userName == null) throw ApiException("user_name_required", HttpStatus.CONFLICT, message = "room has no user name")
                repository.findTurn(roomId, clientMessageId)?.let { existing ->
                    val userMessage = repository.findMessage(existing.userMessageId)!!
                    if (userMessage.content != content) {
                        throw ApiException.invalidInput(FieldError("client_message_id", "content_mismatch"))
                    }
                    return@execute when (existing.status) {
                        "generating" -> {
                            throw inProgress()
                        }

                        "completed" -> {
                            val reply = repository.findMessage(existing.assistantMessageId!!)!!
                            TurnStart.Replay(existing.userMessageId, reply.id, reply.content, null)
                        }

                        else -> {
                            TurnStart.Replay(existing.userMessageId, null, null, existing.errorCode ?: "internal_error")
                        }
                    }
                }
                if (repository.hasGeneratingTurn(roomId)) throw inProgress()
                // A model that is off generates nothing; the member picks another (2-2 모델 선택).
                val model = models.of(room).takeIf { it.enabled } ?: throw models.disabled()
                // Only members chat, so every turn is a credit turn.
                val chargeType = "credit"
                val chargeId = UUID.randomUUID().takeIf { model.creditsPerTurn > 0 }
                val seq = repository.nextSeq(roomId)
                val userMessageId = repository.insertMessage(roomId, null, seq, "user", content)
                val aiRequestId = UUID.randomUUID().toString()
                val turnId =
                    repository.insertTurn(
                        roomId,
                        clientMessageId,
                        aiRequestId,
                        userMessageId,
                        chargeType,
                        room.isAdult,
                        properties.instanceId,
                        chargeId,
                    )
                // Short of credits: the exception undoes the message and the turn.
                chargeId?.let { credits.charge(it, identity.accountId, turnId, model.creditsPerTurn) }
                repository.linkMessageTurn(userMessageId, turnId)
                repository.touchRoom(roomId)
                events.note(
                    identity.accountId,
                    "message_sent",
                    mapOf(
                        "room_id" to roomId.toString(),
                        "client_message_id" to clientMessageId.toString(),
                    ),
                )
                TurnStart.Started(
                    turnId,
                    roomId,
                    room.characterId,
                    userMessageId,
                    seq,
                    content,
                    clientMessageId,
                    aiRequestId,
                    room.isAdult,
                    locale.locale,
                    identity.accountId,
                    room.userName,
                    identity.adultMode,
                    chargeType,
                    model.id,
                )
            }!!
        } catch (error: DuplicateKeyException) {
            // Another request won the one-generating-turn or idempotency race.
            characterId?.let { rejected(identity.accountId, roomId, it, "generation_in_progress") }
            throw inProgress()
        } catch (error: ApiException) {
            if (error.code in refusals) characterId?.let { rejected(identity.accountId, roomId, it, error.code) }
            throw error
        }
    }

    /** The last reply is asked for again: the same turn generates once more from the same input. */
    fun startRegeneration(
        identity: Identity,
        locale: RequestLocale,
        roomId: UUID,
    ): TurnStart.Started {
        var characterId: UUID? = null
        return try {
            tx.execute {
                val room =
                    repository.lockRoom(roomId)?.takeIf { !it.deleted && it.ownerAccountId == identity.accountId } ?: throw notFound()
                characterId = room.characterId
                if (repository.hasGeneratingTurn(roomId)) throw inProgress()
                val model = models.of(room).takeIf { it.enabled } ?: throw models.disabled()
                // Only a reply that ends the conversation: the room's first message is no turn.
                val turn =
                    repository.lastTurn(roomId)
                        ?: throw ApiException("nothing_to_regenerate", HttpStatus.CONFLICT, message = "no reply to regenerate")
                val user = repository.findMessage(turn.userMessageId)!!
                val aiRequestId = UUID.randomUUID().toString()
                // A regeneration costs what a turn costs with the room's model now; the charge is refunded if it fails.
                val chargeId = UUID.randomUUID().takeIf { model.creditsPerTurn > 0 }
                if (!repository.restartTurn(turn.id, aiRequestId, properties.instanceId, chargeId)) throw inProgress()
                chargeId?.let { credits.charge(it, identity.accountId, turn.id, model.creditsPerTurn) }
                TurnStart.Started(
                    turn.id,
                    roomId,
                    room.characterId,
                    user.id,
                    user.seq,
                    user.content,
                    turn.clientMessageId,
                    aiRequestId,
                    room.isAdult,
                    locale.locale,
                    identity.accountId,
                    room.userName,
                    identity.adultMode,
                    "credit",
                    model.id,
                    regeneratedFrom = turn.aiRequestId,
                )
            }!!
        } catch (error: DuplicateKeyException) {
            throw inProgress()
        } catch (error: ApiException) {
            if (error.code == "insufficient_credits") characterId?.let { rejected(identity.accountId, roomId, it, error.code) }
            throw error
        }
    }

    /** `server_turn_rejected` (TRACKING-PLAN 8-3-5): refused before any reply was generated. */
    private fun rejected(
        accountId: UUID,
        roomId: UUID,
        characterId: UUID,
        code: String,
    ) = events.record(
        accountId,
        "server_turn_rejected",
        mapOf("room_id" to roomId.toString(), "character_id" to characterId.toString(), "code" to code),
    )

    /**
     * No room to run the turn (server_busy): the turn ends at once and the send is refused.
     * Recorded as a refusal, not a failed reply.
     */
    fun reject(
        started: TurnStart.Started,
        code: String,
    ) {
        val ended =
            tx.execute {
                val turn = repository.lockTurn(started.turnId) ?: return@execute false
                if (turn.status != "generating" || turn.workerId != properties.instanceId) return@execute false
                repository.failTurn(started.turnId, code).also { if (it) turn.chargeRef?.let(credits::refund) }
            } ?: false
        if (ended) rejected(started.accountId, started.roomId, started.characterId, code)
    }

    // Steps 10 to 13: completion and failure, confirmed only for this worker's generating turn.

    fun complete(
        started: TurnStart.Started,
        output: String,
        meta: AiMeta,
        sent: AiInputShape,
        images: List<String> = emptyList(),
    ): UUID? {
        val assistantId =
            tx.execute {
                repository.lockRoom(started.roomId)
                val turn = repository.lockTurn(started.turnId) ?: return@execute null
                if (turn.status != "generating" || turn.workerId != properties.instanceId) return@execute null
                val id =
                    if (turn.assistantMessageId != null) {
                        repository.replaceReply(started.turnId, output)
                        turn.assistantMessageId
                    } else {
                        repository.insertMessage(started.roomId, started.turnId, repository.nextSeq(started.roomId), "assistant", output)
                    }
                repository.completeTurn(started.turnId, id, meta)
                repository.collectImages(started.accountId, started.characterId, images)
                repository.touchRoom(started.roomId)
                id
            }
        if (assistantId != null) {
            events.record(
                started.accountId,
                "server_turn_completed",
                mapOf(
                    "ai_request_id" to started.aiRequestId,
                    "room_id" to started.roomId.toString(),
                    "character_id" to started.characterId.toString(),
                    "turn_id" to started.turnId.toString(),
                    "user_message_length" to textLength(started.userInput),
                    "assistant_message_length" to textLength(output),
                    "adult_mode" to started.adultMode,
                    "charge_type" to started.chargeType,
                    "model" to meta.model,
                    "model_provider" to meta.provider,
                    "prompt_version" to meta.promptVersion,
                    "input_token_count" to meta.inputTokenCount,
                    "output_token_count" to meta.outputTokenCount,
                    "ttft_ms" to meta.ttftMs,
                    "generation_ms" to meta.generationMs,
                    "history_count" to sent.historyCount,
                    "has_summary" to sent.hasSummary,
                    "regenerated_from" to started.regeneratedFrom,
                ),
            )
        }
        return assistantId
    }

    /** [stage]: before_ai until the first token arrives, stream after (TRACKING-PLAN 8-3-3). */
    fun fail(
        started: TurnStart.Started,
        code: String,
        stage: String,
    ): Boolean {
        var refunded = false
        val failed =
            tx.execute {
                val turn = repository.lockTurn(started.turnId) ?: return@execute false
                if (turn.status != "generating" || turn.workerId != properties.instanceId) return@execute false
                refunded = turn.chargeRef != null
                repository.failTurn(started.turnId, code).also { if (it) turn.chargeRef?.let(credits::refund) }
            } ?: false
        if (failed) {
            turnFailed(
                started.accountId,
                started.aiRequestId,
                started.roomId,
                started.characterId,
                started.turnId,
                textLength(started.userInput),
                code,
                stage,
                refunded,
            )
        }
        return failed
    }

    fun heartbeat(turnId: UUID): Boolean = repository.heartbeat(turnId, properties.instanceId)

    /** Error code stored on a turn that was ended by someone else (recovery, another worker). */
    fun storedErrorCode(turnId: UUID): String? = repository.findTurnById(turnId)?.errorCode

    /** AI request material (4-2-6): prologue, summary, un-summarized history before this input. */
    fun aiMaterial(started: TurnStart.Started): AiMaterial {
        val summary = repository.summaryOf(started.roomId)
        val after = summary?.lastSummarizedSeq ?: 0
        return AiMaterial(
            prologue = repository.prologueOf(started.roomId),
            summary = summary?.content ?: "",
            history = repository.historyAfter(started.roomId, after, started.userMessageSeq),
        )
    }

    // 4-1-5 lost turn recovery

    @Scheduled(initialDelayString = "PT2S", fixedDelayString = "PT15S")
    fun recoverLostTurns() {
        runCatching {
            val lost =
                tx.execute {
                    repository.failLostTurns(properties.turns.lostAfter.seconds).onEach { (_, charge) -> charge?.let(credits::refund) }
                }!!
            if (lost.isNotEmpty()) log.warn("marked {} generating turn(s) as worker_lost", lost.size)
            val charged = lost.toMap()
            for (turn in repository.turnFacts(lost.map { it.first })) {
                turnFailed(
                    turn.ownerAccountId,
                    turn.aiRequestId,
                    turn.roomId,
                    turn.characterId,
                    turn.turnId,
                    turn.userMessageLength,
                    "worker_lost",
                    "worker_lost",
                    charged[turn.turnId] != null,
                )
            }
        }.onFailure { log.warn("lost turn recovery failed", it) }
    }

    /** `server_turn_failed` (TRACKING-PLAN 8-3-3). */
    private fun turnFailed(
        accountId: UUID,
        aiRequestId: String,
        roomId: UUID,
        characterId: UUID,
        turnId: UUID,
        userMessageLength: Int,
        code: String,
        stage: String,
        refunded: Boolean,
    ) = events.record(
        accountId,
        "server_turn_failed",
        mapOf(
            "ai_request_id" to aiRequestId,
            "room_id" to roomId.toString(),
            "character_id" to characterId.toString(),
            "turn_id" to turnId.toString(),
            "user_message_length" to userMessageLength,
            "error_code" to code,
            "stage" to stage,
            "refunded" to refunded,
        ),
    )
}
