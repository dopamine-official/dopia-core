package com.dopia.chat.ai

import com.dopia.chat.AiMeta
import com.dopia.config.AppProperties
import org.slf4j.LoggerFactory
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.http.MediaType
import org.springframework.http.client.SimpleClientHttpRequestFactory
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter
import org.springframework.stereotype.Component
import org.springframework.web.client.ResourceAccessException
import org.springframework.web.client.RestClient
import tools.jackson.core.JacksonException
import tools.jackson.databind.json.JsonMapper
import java.io.BufferedReader
import java.net.SocketTimeoutException
import java.util.UUID

/** Real chat-ai over HTTP SSE (AI 5-CONTRACT). Selected with AI_MODE=http. */
@Component
@ConditionalOnProperty(prefix = "app.ai", name = ["mode"], havingValue = "http")
class HttpAiClient(
    properties: AppProperties,
    private val mapper: JsonMapper,
) : AiClient {
    private val log = LoggerFactory.getLogger(HttpAiClient::class.java)

    // The app's JsonMapper carries the snake_case setting the AI contract requires.
    // SimpleClientHttpRequestFactory's read timeout is a socket timeout, so it also fires when
    // chat-ai goes silent in the middle of a stream; AI_TIMEOUT is the longest silence we accept.
    private val client =
        RestClient
            .builder()
            .baseUrl(properties.ai.baseUrl)
            .requestFactory(
                SimpleClientHttpRequestFactory().apply {
                    setConnectTimeout(java.time.Duration.ofSeconds(5))
                    setReadTimeout(properties.ai.timeout)
                },
            ).messageConverters { converters -> converters.add(0, JacksonJsonHttpMessageConverter(mapper)) }
            .build()

    override fun turn(
        requestId: String,
        accountId: UUID,
        request: AiTurnRequest,
        characterId: UUID,
        listener: AiTurnListener,
    ): AiTurnResult {
        var answered = false
        try {
            return client
                .post()
                .uri("/api/v1/chat/turn")
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-Request-Id", requestId)
                .header("X-Account-Id", accountId.toString())
                .accept(MediaType.TEXT_EVENT_STREAM)
                .body(request)
                // The stream is consumed inside the exchange function, so RestClient closes the response
                // (and releases the connection) when it returns or throws.
                .exchange { _, response ->
                    answered = true
                    if (!response.statusCode.is2xxSuccessful) {
                        val body = runCatching { mapper.readTree(response.body) }.getOrNull()
                        // chat-ai always sends a code, so an answer without one came from something in front of it.
                        throw AiFailure(
                            relayed(body?.path("code")?.asString().orEmpty(), "ai_unreachable"),
                            "ai server returned ${response.statusCode}",
                        )
                    }
                    readStream(response.body.bufferedReader(), listener)
                }
        } catch (error: ResourceAccessException) {
            // RestClient wraps every I/O failure, before and during the stream, in this one type.
            val causes = generateSequence<Throwable>(error) { it.cause }
            // shortcut: a connect timeout is told from a silent server by the JDK's message, upgrade if the HTTP client changes.
            val silent = causes.any { it is SocketTimeoutException && it.message?.contains("connect", ignoreCase = true) != true }
            val code =
                when {
                    silent -> "ai_timeout"
                    answered -> "ai_stream_broken"
                    else -> "ai_unreachable"
                }
            // The cause names internal hosts and the message goes on to the web, so it stays in the log.
            log.warn("request {} to chat-ai failed: {} ({})", requestId, code, error.mostSpecificCause.toString())
            throw AiFailure(code, "ai request failed")
        }
    }

    /** chat-ai's code as it is, except its internal_error, which would read as this server's own. */
    private fun relayed(
        code: String,
        missing: String,
    ) = when (code) {
        "" -> missing
        "internal_error" -> "ai_internal_error"
        else -> code
    }

    private fun readStream(
        reader: BufferedReader,
        listener: AiTurnListener,
    ): AiTurnResult {
        var event: String? = null
        val data = StringBuilder()
        var result: AiTurnResult? = null
        while (true) {
            // Once the turn was ended elsewhere, close the body ourselves before leaving. RestClient's own
            // close on SimpleClientHttpResponse drains the stream to the end first, which would keep the
            // connection open until chat-ai finished generating, so chat-ai would never see a disconnect
            // and the provider call would run (and bill) to completion. Closing a chunked body that is
            // still streaming drops the socket instead.
            if (!listener.stillWanted()) {
                runCatching { reader.close() }
                // Never stored: the turn already ended elsewhere and that code is the one reported.
                throw AiFailure("internal_error", "turn no longer wanted")
            }
            val line = reader.readLine() ?: break
            if (line.isEmpty()) {
                if (event != null && data.isNotEmpty()) {
                    val node =
                        try {
                            mapper.readTree(data.toString())
                        } catch (error: JacksonException) {
                            throw AiFailure("ai_bad_response", "unreadable $event frame")
                        }
                    when (event) {
                        "token" -> {
                            listener.onToken(node.path("text").asString())
                        }

                        "retrying" -> {
                            listener.onRetrying(
                                node.path("reason").asString(),
                                node.path("attempt").asInt(),
                                node.path("max_attempts").asInt(),
                            )
                        }

                        "completed" -> {
                            if (node.path("output").asString().isBlank()) {
                                throw AiFailure("ai_bad_response", "completed with empty output")
                            }
                            val meta = node.path("meta")
                            result =
                                AiTurnResult(
                                    output = node.path("output").asString(),
                                    meta =
                                        AiMeta(
                                            model = meta.path("model").asString().ifEmpty { null },
                                            provider = meta.path("provider").asString().ifEmpty { null },
                                            promptVersion = meta.path("prompt_version").asString().ifEmpty { null },
                                            inputTokenCount = meta.path("input_token_count").takeIf { it.isNumber }?.asInt(),
                                            outputTokenCount = meta.path("output_token_count").takeIf { it.isNumber }?.asInt(),
                                            ttftMs = meta.path("ttft_ms").takeIf { it.isNumber }?.asInt(),
                                            generationMs = meta.path("generation_ms").takeIf { it.isNumber }?.asInt(),
                                        ),
                                )
                        }

                        "failed" -> {
                            throw AiFailure(relayed(node.path("code").asString(), "ai_bad_response"), node.path("message").asString())
                        }
                    }
                    if (result != null) return result
                }
                event = null
                data.setLength(0)
                continue
            }
            when {
                line.startsWith("event:") -> event = line.substring(6).trim()
                line.startsWith("data:") -> data.append(line.substring(5).trimStart())
            }
        }
        throw AiFailure("ai_stream_broken", "stream ended without a terminal event")
    }
}
