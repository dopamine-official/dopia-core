package com.dopia.chat.ai

import com.dopia.chat.AiMeta
import com.fasterxml.jackson.annotation.JsonInclude

/** Request body of POST /api/v1/chat/turn (AI 5-2). */
data class AiCharacter(
    val name: String,
    val gender: String,
    /** Left out when unknown: the prompt then has no age line. */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val age: Int?,
    val personality: String,
    val speechStyle: String,
    val worldSetting: String,
    val isAdult: Boolean,
    /** Left out of the request when null (CHAT BE 4-2): the status window is turned off. */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val statusWindow: AiStatusWindow? = null,
    /** Left out of the request when the character has no situation images. */
    @get:JsonInclude(JsonInclude.Include.NON_EMPTY)
    val images: List<AiImage> = emptyList(),
)

/** A situation image the reply may place with `{{img::name}}`; the file itself is not sent. */
data class AiImage(
    val name: String,
    val description: String,
)

data class AiStatusWindow(
    val format: String,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val rules: String? = null,
)

data class AiHistoryItem(
    val role: String,
    val content: String,
)

data class AiGeneration(
    val locale: String,
    /** The room's model: a name under `models` in the AI server's model config (AI 5-2). */
    val model: String,
)

data class AiTurnRequest(
    val character: AiCharacter,
    /** The room's first message. Never part of [history]. */
    val prologue: String,
    /** What the user's character is called. Left out for a room that has none. */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val userName: String? = null,
    val history: List<AiHistoryItem>,
    val summary: String,
    val userInput: String,
    val generation: AiGeneration,
)

class AiFailure(
    val code: String,
    override val message: String,
) : RuntimeException(message)

/** Receives the AI stream. Callbacks run on the turn's executor thread. */
interface AiTurnListener {
    fun onToken(text: String)

    /** The model refused and chat-ai is asking it again; no token of the refused reply was sent. */
    fun onRetrying(
        reason: String,
        attempt: Int,
        maxAttempts: Int,
    ) {}

    /** Preview only: the web stream should be closed now while generation continues. */
    fun onWebDisconnectRequested() {}

    /** Returns false when generation should stop (turn finished elsewhere). */
    fun stillWanted(): Boolean
}

data class AiTurnResult(
    val output: String,
    val meta: AiMeta,
)

interface AiClient {
    /**
     * Streams a turn; returns the final output or throws AiFailure with the AI's code.
     * [accountId] is the room owner; chat-ai records it as the PostHog distinct_id (AI 5-CONTRACT X-Account-Id).
     */
    fun turn(
        requestId: String,
        accountId: java.util.UUID,
        request: AiTurnRequest,
        characterId: java.util.UUID,
        listener: AiTurnListener,
    ): AiTurnResult
}
