package com.dopia.chat

import com.dopia.common.ApiException
import com.dopia.common.ErrorBody
import com.dopia.common.FieldError
import com.dopia.common.Identity
import com.dopia.common.RequestLocale
import com.dopia.common.RequiresConsent
import com.dopia.common.RequiresMember
import com.dopia.config.AppProperties
import org.springframework.http.CacheControl
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter
import java.util.UUID

data class OpenRequest(
    val characterId: String?,
    val newRoom: Boolean? = null,
)

data class SendRequest(
    val content: String?,
    val clientMessageId: String?,
)

data class UserNameRequest(
    val userName: String?,
)

data class RatingRequest(
    val rating: String?,
)

data class RoomModelRequest(
    val modelId: String? = null,
)

@RestController
@RequestMapping("/api/v1/chats")
class ChatController(
    private val chat: ChatService,
    private val runner: TurnRunner,
    private val properties: AppProperties,
) {
    private fun uuid(
        value: String?,
        field: String,
    ): UUID = runCatching { UUID.fromString(value) }.getOrElse { throw ApiException.invalidInput(FieldError(field, "invalid_uuid")) }

    @PostMapping("/open")
    @RequiresConsent
    @RequiresMember
    fun open(
        identity: Identity,
        locale: RequestLocale,
        @RequestBody body: OpenRequest,
    ): OpenResponse = chat.open(identity, locale, uuid(body.characterId, "character_id"), body.newRoom == true)

    @GetMapping("/recent")
    fun recent(
        identity: Identity,
        locale: RequestLocale,
    ): ResponseEntity<RecentResponse> =
        ResponseEntity.ok().cacheControl(CacheControl.noStore().cachePrivate()).body(chat.recent(identity, locale))

    @GetMapping("/{room_id}")
    fun view(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable("room_id") roomId: String,
    ): ResponseEntity<RoomView> =
        ResponseEntity
            .ok()
            .cacheControl(CacheControl.noStore().cachePrivate())
            .body(chat.view(identity, locale, uuid(roomId, "room_id")))

    @GetMapping("/{room_id}/collection")
    fun collection(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable("room_id") roomId: String,
    ): ResponseEntity<CollectionView> =
        ResponseEntity
            .ok()
            .cacheControl(CacheControl.noStore().cachePrivate())
            .body(chat.collection(identity, locale, uuid(roomId, "room_id")))

    /** No name in the body: the room takes the account's nickname (4-2-9). */
    @PutMapping("/{room_id}/user-name")
    fun userName(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable("room_id") roomId: String,
        @RequestBody body: UserNameRequest,
    ): ResponseEntity<Void> {
        val typed = body.userName?.filterNot { it.isISOControl() }?.trim()
        if (typed != null && textLength(typed) !in 1..20) {
            throw ApiException.invalidInput(FieldError("user_name", if (typed.isEmpty()) "required" else "too_long"))
        }
        chat.saveUserName(identity, locale, uuid(roomId, "room_id"), typed)
        return ResponseEntity.noContent().build()
    }

    @PutMapping("/{room_id}/model")
    fun model(
        identity: Identity,
        @PathVariable("room_id") roomId: String,
        @RequestBody body: RoomModelRequest,
    ): ResponseEntity<Void> {
        chat.setModel(
            identity,
            uuid(roomId, "room_id"),
            body.modelId ?: throw ApiException.invalidInput(FieldError("model_id", "required")),
        )
        return ResponseEntity.noContent().build()
    }

    @PutMapping("/{room_id}/messages/{message_id}/rating")
    @RequiresMember
    fun rate(
        identity: Identity,
        @PathVariable("room_id") roomId: String,
        @PathVariable("message_id") messageId: String,
        @RequestBody body: RatingRequest,
    ): ResponseEntity<Void> {
        if (body.rating != null && body.rating !in setOf("up", "down")) {
            throw ApiException.invalidInput(FieldError("rating", "invalid_value"))
        }
        chat.rate(identity, uuid(roomId, "room_id"), uuid(messageId, "message_id"), body.rating)
        return ResponseEntity.noContent().build()
    }

    @DeleteMapping("/{room_id}")
    fun delete(
        identity: Identity,
        @PathVariable("room_id") roomId: String,
    ): ResponseEntity<Void> {
        chat.delete(identity, uuid(roomId, "room_id"))
        return ResponseEntity.noContent().build()
    }

    @PostMapping("/{room_id}/messages", consumes = [MediaType.APPLICATION_JSON_VALUE], produces = [MediaType.TEXT_EVENT_STREAM_VALUE])
    @RequiresConsent
    @RequiresMember
    fun send(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable("room_id") roomId: String,
        @RequestBody body: SendRequest,
    ): ResponseEntity<SseEmitter> {
        val content = body.content?.trim().orEmpty()
        val errors =
            buildList {
                if (content.isEmpty()) {
                    add(FieldError("content", "required"))
                } else if (content.length > 4000) {
                    add(FieldError("content", "too_long"))
                }
                if (body.clientMessageId.isNullOrBlank()) add(FieldError("client_message_id", "required"))
            }
        if (errors.isNotEmpty()) throw ApiException.invalidInput(*errors.toTypedArray())
        val clientMessageId = uuid(body.clientMessageId, "client_message_id")
        return stream(chat.startTurn(identity, locale, uuid(roomId, "room_id"), content, clientMessageId))
    }

    /** The last reply again: the stream is the one a send gets. */
    @PostMapping("/{room_id}/regenerate", produces = [MediaType.TEXT_EVENT_STREAM_VALUE])
    @RequiresConsent
    @RequiresMember
    fun regenerate(
        identity: Identity,
        locale: RequestLocale,
        @PathVariable("room_id") roomId: String,
    ): ResponseEntity<SseEmitter> = stream(chat.startRegeneration(identity, locale, uuid(roomId, "room_id")))

    private fun stream(start: TurnStart): ResponseEntity<SseEmitter> {
        val emitter = SseEmitter(properties.ai.timeout.toMillis() + 30_000)
        when (start) {
            is TurnStart.Replay -> {
                replay(start, emitter)
            }

            is TurnStart.Started -> {
                if (!runner.submit(start, emitter)) {
                    chat.reject(start, "server_busy")
                    throw ApiException("server_busy", HttpStatus.SERVICE_UNAVAILABLE, message = "generation capacity unavailable")
                }
            }
        }
        return ResponseEntity
            .ok()
            .cacheControl(CacheControl.noStore())
            .contentType(MediaType.TEXT_EVENT_STREAM)
            .body(emitter)
    }

    private fun replay(
        start: TurnStart.Replay,
        emitter: SseEmitter,
    ) {
        val stream = TurnRunner.WebStream(emitter)
        stream.send("accepted", AcceptedEvent(start.userMessageId))
        if (start.assistantMessageId != null) {
            stream.send("completed", CompletedEvent(start.assistantMessageId, start.content.orEmpty()))
        } else {
            stream.send("failed", ErrorBody(start.errorCode ?: "internal_error", "stored turn failure", emptyList()))
        }
        stream.close()
    }
}
