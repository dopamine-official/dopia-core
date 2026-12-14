package com.dopia

import com.dopia.chat.ai.AiCharacter
import com.dopia.chat.ai.AiFailure
import com.dopia.chat.ai.AiGeneration
import com.dopia.chat.ai.AiImage
import com.dopia.chat.ai.AiStatusWindow
import com.dopia.chat.ai.AiTurnListener
import com.dopia.chat.ai.AiTurnRequest
import com.dopia.chat.ai.HttpAiClient
import com.dopia.config.AppProperties
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.json.JsonMapper
import java.net.InetSocketAddress
import java.time.Duration
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** HttpAiClient against a fake chat-ai: request headers (BE-09) and stopping a turn mid-stream. */
class HttpAiClientTest {
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val headers = ConcurrentHashMap<String, String>()
    private val bodies = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val serverSawDisconnect = CountDownLatch(1)
    private val mapper = JsonMapper.builder().propertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE).build()

    /** Streams [tokens] tokens [gapMs] apart, then a completed event. */
    private fun serve(
        tokens: Int,
        gapMs: Long,
        retrying: Int = 0,
    ) {
        server.createContext("/api/v1/chat/turn") { exchange ->
            exchange.requestHeaders.forEach { (k, v) -> headers[k.lowercase()] = v.first() }
            bodies += String(exchange.requestBody.readAllBytes())
            exchange.responseHeaders.add("Content-Type", "text/event-stream")
            exchange.sendResponseHeaders(200, 0)
            try {
                exchange.responseBody.use { out ->
                    repeat(retrying) {
                        out.write(
                            "event: retrying\ndata: {\"reason\":\"refused\",\"attempt\":${it + 2},\"max_attempts\":3}\n\n".toByteArray(),
                        )
                    }
                    repeat(tokens) {
                        out.write("event: token\ndata: {\"text\":\"t$it\"}\n\n".toByteArray())
                        out.flush()
                        Thread.sleep(gapMs)
                    }
                    out.write(
                        (
                            "event: completed\ndata: {\"output\":\"done\",\"meta\":{\"model\":\"m\",\"provider\":\"p\"," +
                                "\"prompt_version\":\"chat_v1\",\"ttft_ms\":5}}\n\n"
                        ).toByteArray(),
                    )
                }
            } catch (_: java.io.IOException) {
                serverSawDisconnect.countDown()
            }
        }
        server.start()
    }

    private fun client(
        port: Int = server.address.port,
        timeout: Duration = Duration.ofSeconds(30),
    ) = HttpAiClient(AppProperties(ai = AppProperties.Ai(mode = "http", baseUrl = "http://127.0.0.1:$port", timeout = timeout)), mapper)

    /** Answers with [status] and [body], waiting [holdMs] after the headers. */
    private fun answer(
        status: Int,
        body: String,
        holdMs: Long = 0,
    ) {
        server.createContext("/api/v1/chat/turn") { exchange ->
            exchange.requestBody.readAllBytes()
            exchange.sendResponseHeaders(status, 0)
            runCatching {
                exchange.responseBody.use { out ->
                    out.flush()
                    Thread.sleep(holdMs)
                    out.write(body.toByteArray())
                }
            }
        }
        server.start()
    }

    private fun failureCode(client: HttpAiClient = client()): String = failure(client).code

    private fun failure(client: HttpAiClient = client()): AiFailure =
        assertFailsWith<AiFailure> {
            client.turn(
                "req-fail",
                UUID.randomUUID(),
                request,
                UUID.randomUUID(),
                object : AiTurnListener {
                    override fun onToken(text: String) {}

                    override fun stillWanted() = true
                },
            )
        }

    private val request =
        AiTurnRequest(
            character = AiCharacter("A", "f", null, "p", "s", "w", false),
            prologue = "opening",
            history = emptyList(),
            summary = "",
            userInput = "hi",
            generation = AiGeneration("ko-KR", "deepseek_low"),
        )

    @AfterEach
    fun stop() = server.stop(0)

    @Test
    fun `BE-09 sends request id and the room owner as account id`() {
        serve(tokens = 2, gapMs = 0)
        val account = UUID.randomUUID()
        val tokens = mutableListOf<String>()
        val result =
            client().turn(
                "req-123",
                account,
                request,
                UUID.randomUUID(),
                object : AiTurnListener {
                    override fun onToken(text: String) {
                        tokens += text
                    }

                    override fun stillWanted() = true
                },
            )
        assertEquals("req-123", headers["x-request-id"])
        assertEquals(account.toString(), headers["x-account-id"])
        val sent = mapper.readTree(bodies.single())
        assertEquals("opening", sent.get("prologue").asString())
        assertEquals(0, sent.get("history").size())
        assertEquals("hi", sent.get("user_input").asString())
        assertEquals("deepseek_low", sent.get("generation").get("model").asString())
        // A character with the status window off: the object is left out, not sent as null.
        assertEquals(false, sent.get("character").has("status_window"))
        // Likewise a character without situation images sends no list.
        assertEquals(false, sent.get("character").has("images"))
        assertEquals(listOf("t0", "t1"), tokens)
        assertEquals("done", result.output)
        assertEquals("chat_v1", result.meta.promptVersion)
    }

    @Test
    fun `a refused reply being asked for again is passed on before the tokens`() {
        serve(tokens = 1, gapMs = 0, retrying = 2)
        val seen = mutableListOf<String>()
        val result =
            client().turn(
                "req-retry",
                UUID.randomUUID(),
                request,
                UUID.randomUUID(),
                object : AiTurnListener {
                    override fun onToken(text: String) {
                        seen += text
                    }

                    override fun onRetrying(
                        reason: String,
                        attempt: Int,
                        maxAttempts: Int,
                    ) {
                        seen += "retrying:$reason:$attempt/$maxAttempts"
                    }

                    override fun stillWanted() = true
                },
            )
        assertEquals(listOf("retrying:refused:2/3", "retrying:refused:3/3", "t0"), seen)
        assertEquals("done", result.output)
    }

    @Test
    fun `status window settings are sent with the character when it has them`() {
        serve(tokens = 1, gapMs = 0)
        val withWindow = request.copy(character = request.character.copy(statusWindow = AiStatusWindow("Stage: <stage>", "slow")))
        client().turn(
            "req-status",
            UUID.randomUUID(),
            withWindow,
            UUID.randomUUID(),
            object : AiTurnListener {
                override fun onToken(text: String) {}

                override fun stillWanted() = true
            },
        )
        val window = mapper.readTree(bodies.single()).get("character").get("status_window")
        assertEquals("Stage: <stage>", window.get("format").asString())
        assertEquals("slow", window.get("rules").asString())
    }

    @Test
    fun `situation images are sent with the character as name and description`() {
        serve(tokens = 1, gapMs = 0)
        val withImages = request.copy(character = request.character.copy(images = listOf(AiImage("골목", "좁은 골목"), AiImage("눈길", ""))))
        client().turn(
            "req-images",
            UUID.randomUUID(),
            withImages,
            UUID.randomUUID(),
            object : AiTurnListener {
                override fun onToken(text: String) {}

                override fun stillWanted() = true
            },
        )
        val images = mapper.readTree(bodies.single()).get("character").get("images")
        assertEquals(
            listOf("골목" to "좁은 골목", "눈길" to ""),
            images.toList().map {
                it.get("name").asString() to
                    it.get("description").asString()
            },
        )
        assertEquals(
            setOf("name", "description"),
            images
                .get(0)
                .properties()
                .map { it.key }
                .toSet(),
        )
    }

    @Test
    fun `status window rules are left out when the character has none`() {
        serve(tokens = 1, gapMs = 0)
        val formatOnly = request.copy(character = request.character.copy(statusWindow = AiStatusWindow("Stage: <stage>")))
        client().turn(
            "req-status",
            UUID.randomUUID(),
            formatOnly,
            UUID.randomUUID(),
            object : AiTurnListener {
                override fun onToken(text: String) {}

                override fun stillWanted() = true
            },
        )
        val window = mapper.readTree(bodies.single()).get("character").get("status_window")
        assertEquals("Stage: <stage>", window.get("format").asString())
        assertEquals(false, window.has("rules"))
    }

    @Test
    fun `stopping a turn closes the connection instead of reading the rest`() {
        // 40 tokens 100 ms apart: reading to the end would take 4 s.
        serve(tokens = 40, gapMs = 100)
        var seen = 0
        val started = System.nanoTime()
        assertFailsWith<AiFailure> {
            client().turn(
                "req-stop",
                UUID.randomUUID(),
                request,
                UUID.randomUUID(),
                object : AiTurnListener {
                    override fun onToken(text: String) {
                        seen++
                    }

                    override fun stillWanted() = seen < 1
                },
            )
        }
        val elapsedMs = Duration.ofNanos(System.nanoTime() - started).toMillis()
        assertTrue(elapsedMs < 1500, "turn() returned after $elapsedMs ms; it read the stream to the end")
        // chat-ai must see the disconnect so it can cancel the provider call.
        assertTrue(serverSawDisconnect.await(3, TimeUnit.SECONDS), "server never saw the connection close")
    }

    @Test
    fun `BE-25 a server that cannot be reached is ai_unreachable`() {
        // A port that was just closed: nothing listens there.
        val port = java.net.ServerSocket(0).use { it.localPort }
        val failure = failure(client(port))
        assertEquals("ai_unreachable", failure.code)
        // The message reaches the web: no exception text, no host.
        assertEquals("ai request failed", failure.message)
    }

    @Test
    fun `BE-25 an error answer without a code is ai_unreachable`() {
        answer(502, "Bad Gateway")
        assertEquals("ai_unreachable", failureCode())
    }

    @Test
    fun `BE-25 a server silent past the wait limit is ai_timeout`() {
        answer(200, "event: token\ndata: {\"text\":\"late\"}\n\n", holdMs = 2000)
        assertEquals("ai_timeout", failureCode(client(timeout = Duration.ofMillis(300))))
    }

    @Test
    fun `BE-25 a stream that ends without a terminal event is ai_stream_broken`() {
        answer(200, "event: token\ndata: {\"text\":\"half\"}\n\n")
        assertEquals("ai_stream_broken", failureCode())
    }

    @Test
    fun `BE-25 a connection lost mid-stream is ai_stream_broken`() {
        // A raw socket: HttpServer always ends a chunked body properly, a dying chat-ai does not.
        java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()).use { raw ->
            val serving =
                Thread.startVirtualThread {
                    raw.accept().use { socket ->
                        val input = socket.getInputStream()
                        val head = StringBuilder()
                        while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
                        val length = Regex("(?i)content-length: (\\d+)").find(head)!!.groupValues[1].toInt()
                        input.readNBytes(length)
                        val token = "event: token\ndata: {\"text\":\"half\"}\n\n"
                        socket.getOutputStream().apply {
                            write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n".toByteArray())
                            write("${token.length.toString(16)}\r\n$token\r\n".toByteArray())
                            flush()
                        }
                    }
                }
            assertEquals("ai_stream_broken", failureCode(client(raw.localPort)))
            serving.join()
        }
    }

    @Test
    fun `BE-25 an unreadable frame, a failure without a code and an empty reply are ai_bad_response`() {
        val bodies =
            listOf(
                "event: token\ndata: {\"text\":\n\n",
                "event: failed\ndata: {\"message\":\"no code\"}\n\n",
                "event: completed\ndata: {\"output\":\"  \",\"meta\":{}}\n\n",
            )
        var next = 0
        server.createContext("/api/v1/chat/turn") { exchange ->
            exchange.requestBody.readAllBytes()
            exchange.sendResponseHeaders(200, 0)
            exchange.responseBody.use { it.write(bodies[next++].toByteArray()) }
        }
        server.start()
        repeat(bodies.size) { assertEquals("ai_bad_response", failureCode(), "body $it") }
    }

    @Test
    fun `BE-25 chat-ai's own codes are passed on as they are`() {
        answer(200, "event: failed\ndata: {\"code\":\"provider_timeout\",\"message\":\"slow\"}\n\n")
        assertEquals("provider_timeout", failureCode())
    }

    @Test
    fun `BE-25 chat-ai's internal_error is ai_internal_error before and inside the stream`() {
        val answers =
            listOf(
                500 to "{\"code\":\"internal_error\",\"message\":\"internal error\"}",
                200 to "event: failed\ndata: {\"code\":\"internal_error\",\"message\":\"internal error\"}\n\n",
            )
        var next = 0
        server.createContext("/api/v1/chat/turn") { exchange ->
            exchange.requestBody.readAllBytes()
            val (status, body) = answers[next++]
            exchange.sendResponseHeaders(status, 0)
            exchange.responseBody.use { it.write(body.toByteArray()) }
        }
        server.start()
        repeat(answers.size) { assertEquals("ai_internal_error", failureCode(), "answer $it") }
    }
}
