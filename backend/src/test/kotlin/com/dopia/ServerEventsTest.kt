package com.dopia

import com.dopia.account.AccountService
import com.dopia.chat.ChatService
import com.dopia.common.AppEvent
import com.dopia.common.AppEvents
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.context.annotation.Import
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.test.context.ActiveProfiles
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import java.net.CookieManager
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Server events (TRACKING-PLAN 9), read from the recorder. One test per event, named after it:
 * a test that passes proves its event (TRACKING 2-TEST-CASE). The login failure and
 * cancellation events need the fake provider and are in [GoogleLoginTest].
 */
@Import(TestcontainersConfiguration::class)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("dev")
class ServerEventsTest(
    @LocalServerPort private val port: Int,
    @Autowired private val events: AppEvents,
    @Autowired private val jdbc: JdbcClient,
    @Autowired private val accounts: AccountService,
    @Autowired private val chat: ChatService,
) {
    private val mapper = ObjectMapper()
    private val winter = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d"

    // A 1x1 PNG.
    private val png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    private inner class Browser {
        private val client = HttpClient.newBuilder().cookieHandler(CookieManager()).build()

        /** Session set outside HTTP: the login transaction runs in-process. */
        var session: String? = null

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
        ): HttpResponse<String> {
            val request =
                HttpRequest
                    .newBuilder(URI("http://127.0.0.1:$port/api/v1$path"))
                    .header("X-Locale", "ko-KR")
                    .apply { session?.let { header("Cookie", "session=$it") } }
                    .method(method, body?.let { HttpRequest.BodyPublishers.ofString(it) } ?: HttpRequest.BodyPublishers.noBody())
                    .apply { if (body != null) header("Content-Type", type) }
                    .build()
            return client.send(request, HttpResponse.BodyHandlers.ofString())
        }

        /** A multipart profile save: a nickname, a PNG photo, or both. */
        fun saveProfile(
            nickname: String?,
            photo: Boolean,
        ): HttpResponse<String> {
            val boundary = "e2e-boundary"
            val body = java.io.ByteArrayOutputStream()
            if (nickname != null) {
                body.write("--$boundary\r\nContent-Disposition: form-data; name=\"nickname\"\r\n\r\n$nickname\r\n".toByteArray())
            }
            if (photo) {
                body.write(
                    (
                        "--$boundary\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"face.png\"\r\n" +
                            "Content-Type: image/png\r\n\r\n"
                    ).toByteArray(),
                )
                body.write(
                    java.util.Base64
                        .getDecoder()
                        .decode(png),
                )
                body.write("\r\n".toByteArray())
            }
            body.write("--$boundary--\r\n".toByteArray())
            val request =
                HttpRequest
                    .newBuilder(URI("http://127.0.0.1:$port/api/v1/account/me"))
                    .header("X-Locale", "ko-KR")
                    .header("Cookie", "session=$session")
                    .header("Content-Type", "multipart/form-data; boundary=$boundary")
                    .method("PATCH", HttpRequest.BodyPublishers.ofByteArray(body.toByteArray()))
                    .build()
            return client.send(request, HttpResponse.BodyHandlers.ofString())
        }

        fun json(
            method: String,
            path: String,
            body: String? = null,
        ): JsonNode {
            val response = call(method, path, body)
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

    private fun named(
        account: String,
        name: String,
    ): List<AppEvent> = events.forAccount(UUID.fromString(account)).filter { it.name == name }

    private fun only(
        account: String,
        name: String,
    ): AppEvent {
        val found = named(account, name)
        assertEquals(1, found.size, "$name for $account: $found")
        return found.single()
    }

    /** The one [name] event of [account], carrying exactly [expected] and nothing else. */
    private fun exactly(
        account: String,
        name: String,
        expected: Map<String, Any?>,
    ): AppEvent = only(account, name).also { assertEquals(expected, it.properties, name) }

    private fun open(browser: Browser): String {
        val room = browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        browser.call("PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        return room
    }

    private fun send(
        browser: Browser,
        room: String,
        content: String,
    ) = browser.call("POST", "/chats/$room/messages", """{"content":"$content","client_message_id":"${UUID.randomUUID()}"}""")

    @Test
    fun `server_guest_created`() {
        val browser = Browser()
        val guest = browser.json("POST", "/account/guest").get("account_id").asString()
        exactly(guest, "server_guest_created", mapOf("reason" to "first_visit"))
        // The same visitor asking again is the same guest: nothing new.
        assertEquals(guest, browser.json("POST", "/account/guest").get("account_id").asString())
        only(guest, "server_guest_created")

        browser.login()
        val afterLogout = browser.json("POST", "/account/logout").get("account_id").asString()
        browser.session = null
        exactly(afterLogout, "server_guest_created", mapOf("reason" to "logout"))

        val leaving = Browser()
        leaving.login()
        val afterWithdraw = leaving.json("POST", "/account/withdraw").get("account_id").asString()
        exactly(afterWithdraw, "server_guest_created", mapOf("reason" to "withdraw"))
    }

    @Test
    fun `server_login_succeeded`() {
        val browser = Browser()
        val guest = browser.json("POST", "/account/guest").get("account_id").asString()
        assertTrue(named(guest, "server_login_succeeded").isEmpty())
        val member = browser.login()
        val login = exactly(member, "server_login_succeeded", mapOf("provider" to "google", "is_new_member" to true, "had_guest" to true))
        // The guest's consents were copied: the member's person has them from the login on.
        assertEquals("0.2", login.person["consent_terms_version"])
        assertEquals(false, login.person["adult_verified"])
        // The same provider account again, with no guest: neither a new member nor a guest's.
        val profile = AccountService.ProviderProfile("google", "again-${UUID.randomUUID()}", "Again ${UUID.randomUUID()}", null)
        val guest2 = Browser().json("POST", "/account/guest").get("account_id").asString()
        val returning = accounts.completeLogin(profile, UUID.fromString(guest2), MockHttpServletResponse()).toString()
        assertEquals(returning, accounts.completeLogin(profile, null, MockHttpServletResponse()).toString())
        assertEquals(
            listOf(
                mapOf("provider" to "google", "is_new_member" to true, "had_guest" to true),
                mapOf("provider" to "google", "is_new_member" to false, "had_guest" to false),
            ),
            named(returning, "server_login_succeeded").sortedBy { it.at }.map { it.properties },
        )
    }

    @Test
    fun `server_logged_out`() {
        val browser = Browser()
        val member = browser.login()
        assertTrue(named(member, "server_logged_out").isEmpty())
        browser.json("POST", "/account/logout")
        exactly(member, "server_logged_out", emptyMap())
        assertTrue(named(member, "server_withdrawn").isEmpty())
    }

    @Test
    fun `server_withdrawn`() {
        val browser = Browser()
        val member = browser.login()
        browser.json("POST", "/account/withdraw")
        exactly(member, "server_withdrawn", mapOf("days_since_created" to 0L))
        assertTrue(named(member, "server_logged_out").isEmpty())
    }

    @Test
    fun `server_profile_updated`() {
        val browser = Browser()
        val member = browser.login()
        val boundary = "e2e-boundary"
        val save = { nickname: String ->
            val form = "--$boundary\r\nContent-Disposition: form-data; name=\"nickname\"\r\n\r\n$nickname\r\n--$boundary--\r\n"
            browser.call("PATCH", "/account/me", form, "multipart/form-data; boundary=$boundary")
        }
        // 2 to 16 characters of letters, digits, spaces and _ - . (ACCOUNT nickname rule): a
        // refused save records nothing.
        for (refused in listOf("가", "가".repeat(17), "별 ★", "<b>bold</b>")) assertEquals(422, save(refused).statusCode(), refused)
        assertTrue(named(member, "server_profile_updated").isEmpty())
        val saved = save("記錄_${UUID.randomUUID().toString().take(8)}")
        assertEquals(200, saved.statusCode(), saved.body())
        exactly(member, "server_profile_updated", mapOf("changed" to "nickname"))
        for ((nickname, changed) in listOf(null to "photo", "記錄_${UUID.randomUUID().toString().take(8)}" to "both")) {
            val other = Browser()
            val account = other.login()
            val response = other.saveProfile(nickname, photo = true)
            assertEquals(200, response.statusCode(), response.body())
            exactly(account, "server_profile_updated", mapOf("changed" to changed))
        }
    }

    @Test
    fun `server_safe_mode_changed`() {
        val browser = Browser()
        val member = browser.login()
        // Start from on, so turning it off is a change.
        jdbc
            .sql(
                "UPDATE accounts SET gender = 'male', birth_date = DATE '1990-01-01', " +
                    "adult_verified_at = now(), adult_mode = true WHERE id = :id",
            ).param("id", UUID.fromString(member))
            .update()
        browser.json("PATCH", "/account/me/adult_mode", """{"adult_mode":false}""")
        exactly(member, "server_safe_mode_changed", mapOf("adult_mode" to false))
        // The same value again (a stale second tab) changes nothing.
        browser.json("PATCH", "/account/me/adult_mode", """{"adult_mode":false}""")
        only(member, "server_safe_mode_changed")

        // Back on by request.
        browser.json("PATCH", "/account/me/adult_mode", """{"adult_mode":true}""")
        assertEquals(
            listOf(false, true),
            named(member, "server_safe_mode_changed").sortedBy { it.at }.map { it.properties["adult_mode"] },
        )

        // Passing the adult verification turns adult mode on; a refusal changes nothing.
        val passing = Browser()
        val adult = passing.login()
        passing.json("POST", "/account/me/adult_verification", """{"gender":"male","birth_date":"1990-05-05"}""")
        exactly(adult, "server_safe_mode_changed", mapOf("adult_mode" to true))
        val young = Browser()
        val minor = young.login()
        val underage = LocalDate.now(ZoneId.of("Asia/Taipei")).minusYears(17)
        young.json("POST", "/account/me/adult_verification", """{"gender":"female","birth_date":"$underage"}""")
        assertTrue(named(minor, "server_safe_mode_changed").isEmpty())
    }

    @Test
    fun `server_consents_recorded`() {
        val browser = Browser()
        val guest = browser.json("POST", "/account/guest").get("account_id").asString()
        val consented = exactly(guest, "server_consents_recorded", mapOf("items" to listOf("terms", "privacy"), "is_guest" to true))
        // A consent sets only the consent versions.
        assertEquals(
            mapOf("consent_terms_version" to "0.2", "consent_privacy_version" to "0.1"),
            consented.person,
        )
        // Agreeing again records nothing new.
        browser.json("POST", "/account/me/consents", AGREE_ALL)
        only(guest, "server_consents_recorded")

        // A member with no record left (as after a new version of the terms) agrees as a member.
        val other = Browser()
        val member = other.login()
        jdbc.sql("DELETE FROM account_consents WHERE account_id = :id").param("id", UUID.fromString(member)).update()
        other.json("POST", "/account/me/consents", AGREE_ALL)
        assertEquals(
            mapOf("items" to listOf("terms", "privacy"), "is_guest" to false),
            named(member, "server_consents_recorded").first().properties,
        )
    }

    @Test
    fun `server_adult_verification_submitted`() {
        val browser = Browser()
        val member = browser.login()
        val birth = LocalDate.of(1990, 5, 5)
        browser.json("POST", "/account/me/adult_verification", """{"gender":"male","birth_date":"$birth"}""")
        val age = Period.between(birth, LocalDate.now(ZoneId.of("Asia/Taipei"))).years
        val submitted =
            exactly(member, "server_adult_verification_submitted", mapOf("result" to "passed", "gender" to "male", "age" to age))
        assertEquals(
            // Only what the verification changed, with the event's own age.
            mapOf(
                "adult_verification_result" to "passed",
                "adult_verified" to true,
                "gender" to "male",
                "age" to age,
            ),
            submitted.person,
        )

        val young = Browser()
        val minor = young.login()
        val underage = LocalDate.now(ZoneId.of("Asia/Taipei")).minusYears(17)
        young.json("POST", "/account/me/adult_verification", """{"gender":"female","birth_date":"$underage"}""")
        val rejected =
            exactly(minor, "server_adult_verification_submitted", mapOf("result" to "rejected", "gender" to "female", "age" to 17))
        assertEquals("rejected", rejected.person["adult_verification_result"])
        assertEquals(false, rejected.person["adult_verified"])
        // A second submission is refused and records nothing.
        assertEquals(
            409,
            young.call("POST", "/account/me/adult_verification", """{"gender":"female","birth_date":"1990-01-01"}""").statusCode(),
        )
        only(minor, "server_adult_verification_submitted")
    }

    @Test
    fun `server_room_created`() {
        val browser = Browser()
        val guest = browser.json("POST", "/account/guest").get("account_id").asString()
        // Chat is for members: a guest's request creates nothing.
        assertEquals(403, browser.call("POST", "/chats/open", """{"character_id":"$winter"}""").statusCode())
        assertTrue(named(guest, "server_room_created").isEmpty())

        val member = browser.login()
        val room = open(browser)
        exactly(member, "server_room_created", mapOf("room_id" to room, "character_id" to winter, "is_adult" to false))
        // The room opened again is not a new room.
        assertEquals(room, browser.json("POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString())
        only(member, "server_room_created")

        // An adult character's room, for a verified member with adult mode on.
        val adult = Browser()
        val grown = adult.login()
        jdbc
            .sql(
                "UPDATE accounts SET gender = 'male', birth_date = DATE '1990-01-01', " +
                    "adult_verified_at = now(), adult_mode = true WHERE id = :id",
            ).param("id", UUID.fromString(grown))
            .update()
        val adultCharacter =
            jdbc
                .sql("SELECT id FROM characters WHERE is_adult AND status = 'approved' LIMIT 1")
                .query(UUID::class.java)
                .single()
                .toString()
        val adultRoom = adult.json("POST", "/chats/open", """{"character_id":"$adultCharacter"}""").get("room_id").asString()
        exactly(grown, "server_room_created", mapOf("room_id" to adultRoom, "character_id" to adultCharacter, "is_adult" to true))
    }

    @Test
    fun `server_turn_completed`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        val reply = send(browser, room, "안녕 😀")
        assertTrue(reply.body().contains("event:completed"), reply.body())
        val completed = only(member, "server_turn_completed").properties
        // The stub reports no token counts and this is no regeneration: left out, not null.
        assertEquals(
            setOf(
                "ai_request_id",
                "room_id",
                "character_id",
                "turn_id",
                "user_message_length",
                "assistant_message_length",
                "adult_mode",
                "charge_type",
                "model",
                "model_provider",
                "prompt_version",
                "ttft_ms",
                "generation_ms",
                "history_count",
                "has_summary",
            ),
            completed.keys,
        )
        assertEquals(room, completed["room_id"])
        assertEquals(winter, completed["character_id"])
        // Characters as people count them: the emoji is one.
        assertEquals(4, completed["user_message_length"])
        assertTrue((completed["assistant_message_length"] as Int) > 0)
        assertEquals(false, completed["adult_mode"])
        assertEquals("credit", completed["charge_type"])
        // The first message is the prologue, not history: nothing was exchanged before this turn.
        assertEquals(0, completed["history_count"])
        assertEquals(false, completed["has_summary"])
        for (key in listOf("ai_request_id", "turn_id", "model", "model_provider", "prompt_version")) {
            assertTrue((completed[key] as String).isNotBlank(), key)
        }
        assertTrue(named(member, "server_turn_failed").isEmpty())

        // The preview event list reads it, with no null value.
        val listed = browser.json("GET", "/mock/events")
        assertTrue(listed.any { it.get("name").asString() == "server_turn_completed" })
        for (event in listed) {
            for (value in event.get("properties").values()) assertTrue(!value.isNull, event.toString())
        }
    }

    @Test
    fun `server_turn_failed`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        browser.json("PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        send(browser, room, "실패")
        val failed = only(member, "server_turn_failed").properties
        assertEquals(
            mapOf(
                "ai_request_id" to failed["ai_request_id"],
                "room_id" to room,
                "character_id" to winter,
                "turn_id" to failed["turn_id"],
                "user_message_length" to 2,
                "error_code" to "mock_response_failed",
                "stage" to "before_ai",
                "refunded" to true,
            ),
            failed,
        )
        assertTrue((failed["ai_request_id"] as String).isNotBlank() && (failed["turn_id"] as String).isNotBlank())
        assertTrue(named(member, "server_turn_completed").isEmpty())
    }

    @Test
    fun `server_turn_failed, a reply whose worker went silent`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        browser.json("PUT", "/mock/scenario", """{"response":"slow","home":"normal"}""")
        val sending =
            java.util.concurrent.CompletableFuture
                .supplyAsync { send(browser, room, "멈춤") }
        Thread.sleep(1000)
        jdbc
            .sql("UPDATE chat_turns SET heartbeat_at = now() - interval '1 hour' WHERE room_id = :room AND status = 'generating'")
            .param("room", UUID.fromString(room))
            .update()
        chat.recoverLostTurns()
        sending.get()
        val failed = only(member, "server_turn_failed").properties
        assertEquals(
            mapOf(
                "ai_request_id" to failed["ai_request_id"],
                "room_id" to room,
                "character_id" to winter,
                "turn_id" to failed["turn_id"],
                "user_message_length" to 2,
                "error_code" to "worker_lost",
                "stage" to "worker_lost",
                "refunded" to true,
            ),
            failed,
        )
    }

    @Test
    fun `server_turn_rejected`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        // A send while a reply is being generated.
        val first =
            java.util.concurrent.CompletableFuture
                .supplyAsync { send(browser, room, "하나") }
        Thread.sleep(800)
        assertEquals(409, send(browser, room, "둘").statusCode())
        first.get()
        exactly(
            member,
            "server_turn_rejected",
            mapOf("room_id" to room, "character_id" to winter, "code" to "generation_in_progress"),
        )

        // A send with no credits left.
        val broke = Browser()
        val poor = broke.login()
        val other = open(broke)
        jdbc.sql("UPDATE credit_grants SET remaining = 0 WHERE account_id = :id").param("id", UUID.fromString(poor)).update()
        assertEquals(402, send(broke, other, "셋").statusCode())
        exactly(poor, "server_turn_rejected", mapOf("room_id" to other, "character_id" to winter, "code" to "insufficient_credits"))
        assertTrue(named(poor, "server_turn_failed").isEmpty())
    }

    @Test
    fun `server_room_deleted`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        assertTrue(named(member, "server_room_deleted").isEmpty())
        assertTrue(browser.call("DELETE", "/chats/$room").statusCode() in 200..299)
        exactly(member, "server_room_deleted", mapOf("room_id" to room, "character_id" to winter))
        // Gone: deleting it again finds nothing and records nothing.
        assertEquals(404, browser.call("DELETE", "/chats/$room").statusCode())
        only(member, "server_room_deleted")
    }

    @Test
    fun `server_reply_rated`() {
        val browser = Browser()
        val member = browser.login()
        val room = open(browser)
        assertTrue(send(browser, room, "안녕").body().contains("event:completed"))
        val turn = only(member, "server_turn_completed").properties
        val reply =
            browser
                .json("GET", "/chats/$room")
                .get("messages")
                .last()
                .get("id")
                .asString()
        val rate = { body: String -> browser.call("PUT", "/chats/$room/messages/$reply/rating", body).statusCode() }
        // A value that is no rating is refused and records nothing.
        assertEquals(422, rate("""{"rating":"great"}"""))
        assertTrue(named(member, "server_reply_rated").isEmpty())
        // Each saved rating is an event that names the reply's AI request; null takes it back.
        for ((body, rating) in listOf("\"up\"" to "up", "\"down\"" to "down", "null" to "none")) {
            assertEquals(204, rate("""{"rating":$body}"""))
            assertEquals(
                mapOf(
                    "ai_request_id" to turn["ai_request_id"],
                    "room_id" to room,
                    "character_id" to winter,
                    "turn_id" to turn["turn_id"],
                    "rating" to rating,
                    "model" to turn["model"],
                    "prompt_version" to turn["prompt_version"],
                ),
                named(member, "server_reply_rated").single { it.properties["rating"] == rating }.properties,
            )
        }
        assertEquals(3, named(member, "server_reply_rated").size)
    }

    @Test
    fun `server_attendance_granted`() {
        val browser = Browser()
        val member = browser.login()
        assertTrue(named(member, "server_attendance_granted").isEmpty())
        browser.json("POST", "/credits/attendance")
        exactly(member, "server_attendance_granted", mapOf("credits" to 100))
        // The same day again gives nothing and records nothing.
        browser.call("POST", "/credits/attendance")
        only(member, "server_attendance_granted")
    }

    @Test
    fun `server_character_reported`() {
        val browser = Browser()
        val member = browser.login()
        // A reason that is not on the list is refused and records nothing.
        assertEquals(422, browser.call("POST", "/characters/$winter/reports", """{"reason":"boring"}""").statusCode())
        assertTrue(named(member, "server_character_reported").isEmpty())
        browser.json("POST", "/characters/$winter/reports", """{"reason":"other"}""")
        exactly(member, "server_character_reported", mapOf("character_id" to winter, "reason" to "other"))
    }
}
