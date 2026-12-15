package com.dopia

import com.dopia.account.AccountService
import com.dopia.account.OAuthService
import com.dopia.character.CharacterService
import com.dopia.character.StatusWindow
import com.dopia.chat.Admins
import com.dopia.chat.ChatRepository
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.context.annotation.Import
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.ActiveProfiles
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import java.net.CookieManager
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** End-to-end contract checks over HTTP against a throwaway PostgreSQL (Testcontainers). */
@Import(TestcontainersConfiguration::class)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("dev")
class ChatFlowTest(
    @LocalServerPort private val port: Int,
    @Autowired private val accounts: AccountService,
    @Autowired private val chats: ChatRepository,
    @Autowired private val characters: CharacterService,
    @Autowired private val jdbc: JdbcClient,
    @Autowired private val admins: Admins,
    @Autowired private val oauth: OAuthService,
) {
    private val mapper = ObjectMapper()
    private val winter = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d"

    /** One browser: its own cookie jar. */
    private inner class Browser {
        private val client = HttpClient.newBuilder().cookieHandler(CookieManager()).build()

        /** Session set outside HTTP: the login transaction runs in-process. */
        var session: String? = null

        /** The admin session cookie, sent with every call when set. */
        var admin: String? = null

        /** A new guest (agreed to the terms) logged in as a fresh member of its own. */
        fun login(): String {
            val guest = json("POST", "/account/guest").get("account_id").asString()
            val (member, token) = accounts.loginFresh(UUID.fromString(guest))
            session = token
            return member
        }

        fun call(
            method: String,
            path: String,
            body: String? = null,
            type: String = "application/json",
            locale: String = "ko-KR",
        ): HttpResponse<String> {
            val request =
                HttpRequest
                    .newBuilder(URI("http://127.0.0.1:$port/api/v1$path"))
                    .header("X-Locale", locale)
                    .apply {
                        listOfNotNull(session?.let { "session=$it" }, admin?.let { "admin_session=$it" })
                            .takeIf { it.isNotEmpty() }
                            ?.let { header("Cookie", it.joinToString("; ")) }
                    }.method(method, body?.let { HttpRequest.BodyPublishers.ofString(it) } ?: HttpRequest.BodyPublishers.noBody())
                    .apply { if (body != null) header("Content-Type", type) }
                    .build()
            return client.send(request, HttpResponse.BodyHandlers.ofString())
        }

        fun json(
            method: String,
            path: String,
            body: String? = null,
            locale: String = "ko-KR",
        ): JsonNode {
            val response = call(method, path, body, locale = locale)
            assertTrue(response.statusCode() in 200..299, "$method $path -> ${response.statusCode()} ${response.body()}")
            // A new guest agrees first, as the web's consent modal makes it (chat needs it).
            if (path ==
                "/account/guest"
            ) {
                json(
                    "POST",
                    "/account/me/consents",
                    """{"items":[{"id":"terms","version":"0.2"},{"id":"privacy","version":"0.1"}]}""",
                )
            }
            return mapper.readTree(response.body())
        }
    }

    private fun send(
        browser: Browser,
        room: String,
        content: String,
        clientId: String = UUID.randomUUID().toString(),
    ): HttpResponse<String> = browser.call("POST", "/chats/$room/messages", """{"content":"$content","client_message_id":"$clientId"}""")

    @Test
    fun `a guest browses but cannot chat, a member chats and an idempotent resend replays the reply`() {
        val browser = Browser()
        val guest = browser.json("POST", "/account/guest")
        val guestId = guest.get("account_id").asString()
        assertTrue(browser.json("GET", "/account/me").get("is_guest").asBoolean())

        val home = browser.json("GET", "/home")
        assertEquals(
            "오리지널",
            home
                .get("sections")
                .get(0)
                .get("name")
                .asString(),
        )
        assertEquals(
            "Winter",
            browser
                .json("GET", "/home", locale = "en-US")
                .get("sections")
                .get(0)
                .get("characters")
                .get(1)
                .get("name")
                .asString(),
        )

        // Chat is for members: no room for a guest, and a guest has no rooms to list.
        val refused = browser.call("POST", "/chats/open", """{"character_id":"$winter"}""")
        assertEquals(403, refused.statusCode())
        assertEquals("member_required", mapper.readTree(refused.body()).get("code").asString())
        assertEquals(0, browser.json("GET", "/chats/recent").get("chats").size())

        val member = browser.login()
        assertEquals(false, browser.json("GET", "/account/me").get("is_guest").asBoolean())
        assertNotEquals(guestId, member)

        val opened = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""")
        val room = opened.get("room_id").asString()
        assertEquals(room, browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString())
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        // Asked for a new room: one more is made, and the room there keeps its messages.
        val another = browser.json("POST", "/chats/open", """{"character_id":"$winter","new_room":true}""")
        assertEquals(true, another.get("created").asBoolean())
        assertNotEquals(room, another.get("room_id").asString())
        assertEquals(1, browser.json("GET", "/chats/$room").get("messages").size())
        // The next new room clears the one left without a user name; the named room stays.
        val third = browser.json("POST", "/chats/open", """{"character_id":"$winter","new_room":true}""").get("room_id").asString()
        assertEquals(404, browser.call("GET", "/chats/${another.get("room_id").asString()}").statusCode())
        assertEquals(1, browser.json("GET", "/chats/$room").get("messages").size())
        browser.call("DELETE", "/chats/$third")

        val clientId = UUID.randomUUID().toString()
        val stream = send(browser, room, "안녕", clientId)
        assertEquals(200, stream.statusCode())
        assertTrue(
            stream
                .headers()
                .firstValue("content-type")
                .orElse("")
                .startsWith("text/event-stream"),
        )
        assertTrue(stream.body().contains("event:accepted"))
        assertTrue(stream.body().contains("event:completed"))

        val view = browser.json("GET", "/chats/$room")
        assertEquals(3, view.get("messages").size())
        assertEquals(
            "completed",
            view
                .get("messages")
                .get(1)
                .get("turn_status")
                .asString(),
        )
        assertEquals(false, view.get("generating").asBoolean())

        // Same key and text: stored result, no new turn. Same key, other text: 422.
        val replay = send(browser, room, "안녕", clientId)
        assertTrue(replay.body().contains("event:completed"))
        assertEquals(3, browser.json("GET", "/chats/$room").get("messages").size())
        val mismatch = send(browser, room, "다른 내용", clientId)
        assertEquals(422, mismatch.statusCode())
        assertEquals(
            "client_message_id",
            mapper
                .readTree(mismatch.body())
                .get("detail")
                .get(0)
                .get("field")
                .asString(),
        )

        assertEquals(
            room,
            browser
                .json("GET", "/chats/recent")
                .get("chats")
                .get(0)
                .get("room_id")
                .asString(),
        )

        // Multipart profile edits are covered by the web E2E suite.

        val loggedOut = browser.json("POST", "/account/logout")
        browser.session = null
        assertNotEquals(member, loggedOut.get("account_id").asString())
        assertEquals(404, browser.call("GET", "/chats/$room").statusCode())
        assertEquals(403, browser.call("POST", "/account/logout").statusCode())
    }

    @Test
    fun `unknown cookies are 401 and invalid ids are 422`() {
        val browser = Browser()
        assertEquals(401, browser.call("GET", "/account/me").statusCode())
        browser.login()
        assertEquals(422, browser.call("POST", "/chats/open", """{"character_id":"nope"}""").statusCode())
        assertEquals(404, browser.call("POST", "/chats/open", """{"character_id":"${UUID.randomUUID()}"}""").statusCode())
        assertEquals(422, browser.call("DELETE", "/chats/not-a-uuid").statusCode())
        browser.json("POST", "/account/logout")
        browser.session = null
        val adult = browser.call("PATCH", "/account/me/adult_mode", """{"adult_mode":true}""")
        assertEquals(403, adult.statusCode())
        assertEquals("adult_verification_required", mapper.readTree(adult.body()).get("code").asString())
    }

    @Test
    fun `BE-09 the first message goes to the AI as the prologue, not as history`() {
        val browser = Browser()
        browser.login()
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        val roomId = UUID.fromString(room)
        val firstMessage =
            browser
                .json("GET", "/chats/$room")
                .get("messages")
                .get(0)
                .get("content")
                .asString()
        assertEquals(firstMessage, chats.prologueOf(roomId))
        // A new room: nothing has been exchanged yet.
        assertEquals(emptyList(), chats.historyAfter(roomId, 0, Int.MAX_VALUE))

        assertTrue(send(browser, room, "하나").body().contains("event:completed"))
        browser.json("PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        assertTrue(send(browser, room, "실패").body().contains("event:failed"))
        assertTrue(send(browser, room, "둘").body().contains("event:completed"))

        // Completed turns only, starting with the user; the first message and the failed turn are left out.
        val history = chats.historyAfter(roomId, 0, Int.MAX_VALUE)
        assertEquals(listOf("user", "assistant", "user", "assistant"), history.map { it.role })
        assertEquals(listOf("하나", "둘"), history.filter { it.role == "user" }.map { it.content })
        assertTrue(history.none { it.content == firstMessage })
        assertEquals(firstMessage, chats.prologueOf(roomId))
    }

    @Test
    fun `status window settings reach chat only while the creator has it turned on`() {
        fun character(
            enabled: Boolean,
            format: String,
            rules: String,
        ): UUID {
            val id = UUID.randomUUID()
            jdbc
                .sql(
                    """
                    INSERT INTO characters (id, source_locale, name, character_name, tagline, first_message, personality,
                                            speech_style, world_setting, gender, age, image_url, creator_id, status,
                                            status_window_enabled, status_window_format, status_window_initial,
                                            status_window_rules)
                    VALUES (:id, 'ko-KR', '{"ko-KR": "n"}', '{"ko-KR": "c"}', '{"ko-KR": "t"}', '{"ko-KR": "f"}',
                            '{"ko-KR": "p"}', '{"ko-KR": "s"}', '{"ko-KR": "w"}', 'female', 20, '/images/mock_gray.svg',
                            '00000000-0000-4000-8000-000000000001', 'pending',
                            :enabled, CAST(:format AS jsonb), '{"ko-KR": "i"}', CAST(:rules AS jsonb))
                    """.trimIndent(),
                ).param("id", id)
                .param("enabled", enabled)
                .param("format", format)
                .param("rules", rules)
                .update()
            return id
        }

        fun window(
            id: UUID,
            locale: String = "ko-KR",
        ) = characters.forChat(id, locale, adultAllowed = false).statusWindow
        val format = """{"ko-KR": " 관계: <단계> "}"""
        val rules = """{"ko-KR": "천천히"}"""

        val on = character(true, format, rules)
        assertEquals(StatusWindow("관계: <단계>", "천천히"), window(on))
        // The texts fall back to the source locale like every other text.
        assertEquals(StatusWindow("관계: <단계>", "천천히"), window(on, "zh-TW"))
        assertEquals(StatusWindow("관계: <단계>", null), window(character(true, format, "{}")))

        // Turned off: what the creator wrote is kept in the row but chat gets nothing.
        assertEquals(null, window(character(false, format, rules)))
        assertEquals(null, window(UUID.fromString(winter)))

        // It cannot be turned on without a format in the language the character was written in.
        assertFailsWith<DataIntegrityViolationException> { character(true, "{}", rules) }
        assertFailsWith<DataIntegrityViolationException> { character(true, """{"zh-TW": "關係"}""", rules) }
    }

    @Test
    fun `the room view carries the character's situation images, the chat list does not`() {
        val winterId = UUID.fromString(winter)
        val browser = Browser()
        browser.login()
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        // No images: an empty list, so the web knows every tag in a reply is unknown.
        assertEquals(
            0,
            browser
                .json("GET", "/chats/$room")
                .get("character")
                .get("images")
                .size(),
        )
        try {
            jdbc
                .sql(
                    "INSERT INTO character_images (character_id, name, description, image_url, position) " +
                        "VALUES (:id, '눈길', '눈 오는 거리', '/files/b.webp', 1), (:id, '골목', '좁은 골목', '/files/a.webp', 0)",
                ).param("id", winterId)
                .update()
            val images = browser.json("GET", "/chats/$room").get("character").get("images")
            assertEquals(
                listOf("골목" to "/files/a.webp", "눈길" to "/files/b.webp"),
                images.toList().map { it.get("name").asString() to it.get("image_url").asString() },
            )
            // The description is for the AI only.
            assertEquals(
                setOf("name", "image_url"),
                images
                    .get(0)
                    .properties()
                    .map { it.key }
                    .toSet(),
            )
            assertEquals(
                listOf("골목" to "좁은 골목", "눈길" to "눈 오는 거리"),
                characters.forChat(winterId, "ko-KR", adultAllowed = false).images.map { it.name to it.description },
            )
            // A reply that names a picture is saved, and sent, with the picture's address.
            val sent = send(browser, room, "안녕").body()
            assertTrue(sent.contains("event:completed"))
            assertTrue(sent.contains("[img:/files/a.webp]"))
            val reply =
                browser
                    .json("GET", "/chats/$room")
                    .get("messages")
                    .toList()
                    .last()
                    .get("content")
                    .asString()
            assertTrue(reply.startsWith("[img:/files/a.webp]\n"), reply)
            val listed = browser.json("GET", "/chats/recent").get("chats").first { it.get("room_id").asString() == room }
            assertEquals(false, listed.get("character").has("images"))

            // The picture the reply showed is collected; the other is a slot with no address.
            fun slots(
                path: String,
                from: Browser = browser,
            ) = from
                .json("GET", path)
                .also { assertEquals(setOf("images"), it.properties().map { field -> field.key }.toSet()) }
                .get("images")
                .toList()
                .map { it.get("image_url").takeUnless { url -> url.isNull }?.asString() }
            assertEquals(listOf("/files/a.webp", null), slots("/chats/$room/collection"))
            // Another member has collected nothing, and cannot read this room's.
            val other = Browser()
            other.login()
            assertEquals(404, other.call("GET", "/chats/$room/collection").statusCode())
            val theirs = other.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
            assertEquals(listOf(null, null), slots("/chats/$theirs/collection", other))
            // Deleting the room keeps the collection for the next room with this character.
            assertEquals(204, browser.call("DELETE", "/chats/$room").statusCode())
            assertEquals(404, browser.call("GET", "/chats/$room/collection").statusCode())
            val next = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
            assertEquals(listOf("/files/a.webp", null), slots("/chats/$next/collection"))
            // A collected picture taken off the character is not in the collection: its file is gone.
            jdbc.sql("DELETE FROM character_images WHERE character_id = :id AND image_url = '/files/a.webp'").param("id", winterId).update()
            assertEquals(listOf(null), slots("/chats/$next/collection"))
        } finally {
            jdbc.sql("DELETE FROM character_images WHERE character_id = :id").param("id", winterId).update()
        }
    }

    @Test
    fun `the AI gets the character's own name, or the card name when none is set`() {
        val winterId = UUID.fromString(winter)
        // The sample's own name is the same as its card name.
        val before = characters.forChat(winterId, "ko-KR", adultAllowed = false)
        assertEquals("겨울", before.name)
        assertEquals("겨울", before.characterName)
        try {
            jdbc
                .sql("""UPDATE characters SET character_name = '{"ko-KR": " 한겨울 ", "zh-TW": "韓冬"}' WHERE id = :id""")
                .param("id", winterId)
                .update()
            val after = characters.forChat(winterId, "ko-KR", adultAllowed = false)
            assertEquals("겨울", after.name) // the card still shows its own text
            assertEquals("한겨울", after.characterName)
            assertEquals("韓冬", characters.forChat(winterId, "zh-TW", adultAllowed = false).characterName)
        } finally {
            jdbc
                .sql("""UPDATE characters SET character_name = '{"ko-KR": "겨울", "zh-TW": "冬", "en-US": "Winter"}' WHERE id = :id""")
                .param("id", winterId)
                .update()
        }
    }

    @Test
    fun `preview failure scenario stores a failed turn that the history exposes`() {
        val browser = Browser()
        browser.login()
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        browser.json("PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        val stream = send(browser, room, "실패")
        assertTrue(stream.body().contains("event:failed"), stream.body())
        val messages = browser.json("GET", "/chats/$room").get("messages")
        assertEquals("failed", messages.get(1).get("turn_status").asString())
        assertEquals("mock_response_failed", messages.get(1).get("error_code").asString())
        assertNotNull(
            browser
                .json("GET", "/chats/recent")
                .get("chats")
                .get(0)
                .get("last_message"),
        )
        assertEquals("normal", browser.json("GET", "/mock/scenario").get("response").asString())
    }

    @Test
    fun `the last reply is generated again in place, and the one it replaced is kept`() {
        val browser = Browser()
        browser.login()
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        val roomId = UUID.fromString(room)

        fun request() =
            jdbc
                .sql("SELECT ai_request_id FROM chat_turns WHERE room_id = :room")
                .param("room", roomId)
                .query(String::class.java)
                .single()

        fun kept() =
            jdbc
                .sql("SELECT r.ai_request_id FROM chat_replaced_replies r JOIN chat_turns t ON t.id = r.turn_id WHERE t.room_id = :room")
                .param("room", roomId)
                .query(String::class.java)
                .list()
        // The room's first message is no reply to ask for again.
        val none = browser.call("POST", "/chats/$room/regenerate")
        assertEquals(409, none.statusCode())
        assertEquals("nothing_to_regenerate", mapper.readTree(none.body()).get("code").asString())

        assertTrue(send(browser, room, "안녕").body().contains("event:completed"))
        val before = browser.json("GET", "/chats/$room").get("messages")
        val first = request()
        val again = browser.call("POST", "/chats/$room/regenerate")
        assertTrue(again.body().contains("event:completed"), again.body())
        val after = browser.json("GET", "/chats/$room")
        // Same messages, same reply id: only what the reply says is new.
        assertEquals(before.size(), after.get("messages").size())
        assertEquals(
            before.last().get("id").asString(),
            after
                .get("messages")
                .last()
                .get("id")
                .asString(),
        )
        assertEquals(
            "completed",
            after
                .get("messages")
                .last()
                .get("turn_status")
                .asString(),
        )
        assertEquals(false, after.get("generating").asBoolean())
        assertEquals(listOf(first), kept())
        val second = request()
        assertNotEquals(first, second)
        val completed = browser.json("GET", "/mock/events").filter { it.get("name").asString() == "server_turn_completed" }
        assertEquals(listOf(first), completed.mapNotNull { it.get("properties").get("regenerated_from")?.asString() })

        // The reply is rated, the rating is read back with the room, and null takes it back.
        val reply =
            after
                .get("messages")
                .last()
                .get("id")
                .asString()

        fun rate(
            message: String,
            body: String,
        ) = browser.call("PUT", "/chats/$room/messages/$message/rating", body).statusCode()

        fun rating() =
            browser
                .json("GET", "/chats/$room")
                .get("messages")
                .last()
                .get("rating")
        assertEquals(422, rate(reply, """{"rating":"great"}"""))
        // Only a reply can be rated: not the member's own message, not another member's room.
        assertEquals(
            404,
            rate(
                after
                    .get("messages")
                    .get(1)
                    .get("id")
                    .asString(),
                """{"rating":"up"}""",
            ),
        )
        val stranger = Browser()
        stranger.login()
        assertEquals(404, stranger.call("PUT", "/chats/$room/messages/$reply/rating", """{"rating":"up"}""").statusCode())
        assertEquals(204, rate(reply, """{"rating":"down"}"""))
        assertEquals("down", rating().asString())
        assertTrue(
            browser
                .json("GET", "/chats/$room")
                .get("messages")
                .get(1)
                .get("rating")
                .isNull,
        )
        assertEquals(204, rate(reply, """{"rating":null}"""))
        assertTrue(rating().isNull)
        // Each saved rating is an event that names the reply's AI request (TRACKING-PLAN 9-3-6).
        val rated = browser.json("GET", "/mock/events").filter { it.get("name").asString() == "server_reply_rated" }
        assertEquals(listOf("none", "down"), rated.map { it.get("properties").get("rating").asString() })
        assertEquals(setOf(second), rated.map { it.get("properties").get("ai_request_id").asString() }.toSet())
        assertEquals(
            "deepseek_low",
            rated
                .first()
                .get("properties")
                .get("model")
                .asString(),
        )
        // A new reply starts unrated; the one it replaced keeps its rating.
        assertEquals(204, rate(reply, """{"rating":"up"}"""))
        assertTrue(browser.call("POST", "/chats/$room/regenerate").body().contains("event:completed"))
        assertTrue(rating().isNull)
        assertEquals(
            listOf(null, "up"),
            jdbc
                .sql(
                    "SELECT r.rating FROM chat_replaced_replies r JOIN chat_turns t ON t.id = r.turn_id " +
                        "WHERE t.room_id = :room ORDER BY r.replaced_at",
                ).param("room", roomId)
                .query { rs, _ -> rs.getString(1) }
                .list(),
        )

        val third = request()

        // A regeneration that fails leaves the reply as it was.
        browser.json("PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        val failed = browser.call("POST", "/chats/$room/regenerate")
        assertTrue(failed.body().contains("event:failed"), failed.body())
        val kept = browser.json("GET", "/chats/$room")
        assertEquals(
            "completed",
            kept
                .get("messages")
                .last()
                .get("turn_status")
                .asString(),
        )
        assertEquals(false, kept.get("generating").asBoolean())
        assertEquals(third, request())
        assertEquals(setOf(first, second), kept().toSet())
        // The next message still follows the reply.
        assertTrue(send(browser, room, "그다음").body().contains("event:completed"))
        assertEquals(before.size() + 2, browser.json("GET", "/chats/$room").get("messages").size())
    }

    @Test
    fun `BE-29 BE-30 a new room has no first message until its user name is saved, once, typed or from the nickname`() {
        val browser = Browser()
        val member = UUID.fromString(browser.login())

        fun name(
            room: String,
            body: String,
        ) = browser.call("PUT", "/chats/$room/user-name", body)

        fun listed(room: String) = browser.json("GET", "/chats/recent").get("chats").any { it.get("room_id").asString() == room }

        val original =
            jdbc
                .sql(
                    "SELECT first_message::text FROM characters WHERE id = :id",
                ).param("id", UUID.fromString(winter))
                .query(String::class.java)
                .single()
        try {
            jdbc
                .sql(
                    """
                    UPDATE characters
                    SET first_message = (SELECT jsonb_object_agg(key, value || ' {{user}}|{{ Char }}|{{affinity}}') FROM jsonb_each_text(first_message))
                    WHERE id = :id
                    """,
                ).param("id", UUID.fromString(winter))
                .update()
            val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
            val empty = browser.json("GET", "/chats/$room")
            assertTrue(empty.get("user_name").isNull)
            assertEquals(0, empty.get("messages").size())
            assertEquals(false, listed(room))
            // No name, no turn: nothing is charged or stored.
            val refused = send(browser, room, "안녕")
            assertEquals(409, refused.statusCode())
            assertTrue(refused.body().contains("user_name_required"))
            assertEquals(0, browser.json("GET", "/chats/$room").get("messages").size())

            for (bad in listOf("", "   ", "가".repeat(21))) {
                assertEquals(422, name(room, mapper.writeValueAsString(mapOf("user_name" to bad))).statusCode(), bad)
            }
            assertEquals(404, name(UUID.randomUUID().toString(), """{"user_name":"하늘"}""").statusCode())
            val stranger = Browser().also { it.login() }
            assertEquals(404, stranger.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""").statusCode())

            assertEquals(204, name(room, mapper.writeValueAsString(mapOf("user_name" to "  ${"가".repeat(20)}  "))).statusCode())
            val named = browser.json("GET", "/chats/$room")
            val userName = "가".repeat(20)
            assertEquals(userName, named.get("user_name").asString())
            assertEquals(1, named.get("messages").size())
            val first =
                named
                    .get("messages")
                    .get(0)
                    .get("content")
                    .asString()
            val characterName =
                characters
                    .forChat(
                        UUID.fromString(winter),
                        "ko-KR",
                        adultAllowed = true,
                        requesterId = member,
                    ).characterName
            assertTrue(first.contains("$userName|$characterName|{{affinity}}"), first)
            assertTrue(listed(room))
            // Saved once: a second name is refused and changes nothing.
            val again = name(room, """{"user_name":"바다"}""")
            assertEquals(409, again.statusCode())
            assertTrue(again.body().contains("user_name_already_set"))
            assertEquals(userName, browser.json("GET", "/chats/$room").get("user_name").asString())
            assertTrue(send(browser, room, "안녕").body().contains("event:completed"))

            // The modal closed with no name: the room takes the account's nickname.
            browser.call("DELETE", "/chats/$room")
            val next = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
            assertNotEquals(room, next)
            assertEquals(204, name(next, "{}").statusCode())
            val nickname = browser.json("GET", "/account/me").get("nickname").asString()
            assertEquals(nickname, browser.json("GET", "/chats/$next").get("user_name").asString())
        } finally {
            jdbc
                .sql(
                    "UPDATE characters SET first_message = :original::jsonb WHERE id = :id",
                ).param("original", original)
                .param("id", UUID.fromString(winter))
                .update()
        }
    }

    @Test
    fun `BE-31 BE-32 BE-33 a room generates with the model picked for it, at that model's price, unless the model is off`() {
        val browser = Browser()
        val member = UUID.fromString(browser.login())
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")

        fun balance() =
            jdbc
                .sql("SELECT COALESCE(sum(remaining), 0) FROM credit_grants WHERE account_id = :account")
                .param("account", member)
                .query(Int::class.java)
                .single()

        fun code(response: HttpResponse<String>) = mapper.readTree(response.body()).get("code").asString()

        fun admin(
            id: String,
            body: String,
        ) = browser.call("PATCH", "/admin/chat-models/$id", body)

        try {
            // No admin session, a forged, expired or unlisted one: the admin pages do not exist.
            admins.emails = setOf("admin@example.com")
            val later = Instant.now().plusSeconds(600).epochSecond
            assertEquals(404, browser.call("GET", "/admin/chat-models").statusCode())
            assertEquals("not_found", code(admin("opus_low", """{"enabled":false}""")))
            for (cookie in listOf(
                oauth.seal("admin@example.com|$later") + "x",
                oauth.seal("admin@example.com|${Instant.now().minusSeconds(1).epochSecond}"),
                oauth.seal("other@example.com|$later"),
            )) {
                browser.admin = cookie
                assertEquals(404, browser.call("GET", "/admin/chat-models").statusCode())
            }
            browser.admin = oauth.seal("admin@example.com|$later")
            assertEquals(
                listOf("deepseek_low", "opus_low", "luna_none"),
                browser
                    .json("GET", "/admin/chat-models")
                    .get("models")
                    .toList()
                    .map { it.get("id").asString() },
            )
            assertEquals(204, admin("opus_low", """{"credits_per_turn":50,"name":"  Opus  "}""").statusCode())

            // A room that picked none follows the default, and is charged its price.
            val view = browser.json("GET", "/chats/$room")
            assertEquals("deepseek_low", view.get("model").get("id").asString())
            assertEquals(true, view.get("model").get("enabled").asBoolean())
            assertEquals(
                listOf("deepseek_low" to 20, "opus_low" to 50, "luna_none" to 20),
                view.get("models").toList().map { it.get("id").asString() to it.get("credits_per_turn").asInt() },
            )
            assertEquals("Opus", view.get("models")[1].get("name").asString())
            assertEquals("anthropic", view.get("models")[1].get("provider").asString())
            val start = balance()
            assertTrue(send(browser, room, "안녕").body().contains("event:completed"))
            assertEquals(start - 20, balance())

            // Picked: the next reply and its regeneration cost what that model costs.
            assertEquals(422, browser.call("PUT", "/chats/$room/model", """{"model_id":"nope"}""").statusCode())
            assertEquals(204, browser.call("PUT", "/chats/$room/model", """{"model_id":"opus_low"}""").statusCode())
            assertEquals(
                "opus_low",
                browser
                    .json("GET", "/chats/$room")
                    .get("model")
                    .get("id")
                    .asString(),
            )
            assertTrue(send(browser, room, "또 안녕").body().contains("event:completed"))
            assertEquals(start - 70, balance())
            // The picked model's name is what the AI server was asked for.
            assertEquals(
                "opus_low",
                jdbc
                    .sql("SELECT model FROM chat_turns WHERE room_id = :room ORDER BY completed_at DESC LIMIT 1")
                    .param("room", UUID.fromString(room))
                    .query(String::class.java)
                    .single(),
            )
            assertTrue(browser.call("POST", "/chats/$room/regenerate").body().contains("event:completed"))
            assertEquals(start - 120, balance())

            // Turned off: nothing is sent or charged until the member picks another model.
            assertEquals(204, admin("opus_low", """{"enabled":false}""").statusCode())
            val off = browser.json("GET", "/chats/$room")
            assertEquals(false, off.get("model").get("enabled").asBoolean())
            assertEquals(listOf("deepseek_low", "luna_none"), off.get("models").toList().map { it.get("id").asString() })
            val messages = off.get("messages").size()
            val refused = send(browser, room, "거기 있어?")
            assertEquals(409, refused.statusCode())
            assertEquals("model_disabled", code(refused))
            assertEquals("model_disabled", code(browser.call("POST", "/chats/$room/regenerate")))
            assertEquals("model_disabled", code(browser.call("PUT", "/chats/$room/model", """{"model_id":"opus_low"}""")))
            assertEquals(start - 120, balance())
            assertEquals(messages, browser.json("GET", "/chats/$room").get("messages").size())
            assertEquals(204, browser.call("PUT", "/chats/$room/model", """{"model_id":"luna_none"}""").statusCode())
            assertTrue(send(browser, room, "거기 있어?").body().contains("event:completed"))
            assertEquals(start - 140, balance())

            // The default is always one model that is on.
            assertEquals("default_model_must_be_enabled", code(admin("deepseek_low", """{"enabled":false}""")))
            assertEquals("default_model_must_be_enabled", code(admin("opus_low", """{"is_default":true}""")))
            assertEquals(422, admin("opus_low", """{"credits_per_turn":-1}""").statusCode())
            assertEquals(422, admin("opus_low", """{}""").statusCode())
            assertEquals(422, admin("opus_low", """{"is_default":false}""").statusCode())
            assertEquals(404, admin("nope", """{"enabled":true}""").statusCode())
            assertEquals(204, admin("opus_low", """{"enabled":true,"is_default":true}""").statusCode())
            val models = browser.json("GET", "/admin/chat-models").get("models")
            assertEquals(listOf("opus_low"), models.filter { it.get("is_default").asBoolean() }.map { it.get("id").asString() })
            // A room that picked none follows the new default.
            val other = Browser().apply { login() }
            val fresh = other.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
            assertEquals(
                "opus_low",
                other
                    .json("GET", "/chats/$fresh")
                    .get("model")
                    .get("id")
                    .asString(),
            )
        } finally {
            admins.emails = emptySet()
            jdbc.sql("UPDATE chat_rooms SET model_id = NULL").update()
            jdbc.sql("UPDATE chat_models SET is_default = false, enabled = true, credits_per_turn = 20").update()
            jdbc.sql("UPDATE chat_models SET is_default = true WHERE id = 'deepseek_low'").update()
            jdbc.sql("UPDATE chat_models SET display_name = 'Claude Opus 5.5' WHERE id = 'opus_low'").update()
        }
    }
}
