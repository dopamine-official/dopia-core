package com.dopia

import com.dopia.account.AccountService
import com.dopia.common.ApiException
import com.dopia.payment.Credits
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.context.annotation.Import
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.ActiveProfiles
import org.springframework.transaction.support.TransactionTemplate
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** DOMAIN/PAYMENT/BE/5-5-TEST-CASES.md and the charge and refund of chat turns (CHAT BE-04, BE-05, BE-08). */
@Import(TestcontainersConfiguration::class)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("dev")
class CreditsTest(
    @LocalServerPort private val port: Int,
    @Autowired private val accounts: AccountService,
    @Autowired private val credits: Credits,
    @Autowired private val jdbc: JdbcClient,
    @Autowired private val tx: TransactionTemplate,
) {
    private val mapper = ObjectMapper()
    private val client = HttpClient.newHttpClient()
    private val winter = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d"

    private fun call(
        cookie: String,
        method: String,
        path: String,
        body: String? = null,
    ): HttpResponse<String> =
        client.send(
            HttpRequest
                .newBuilder(URI("http://127.0.0.1:$port/api/v1$path"))
                .header("X-Locale", "ko-KR")
                .header("Cookie", cookie)
                .header("Content-Type", "application/json")
                .method(method, body?.let { HttpRequest.BodyPublishers.ofString(it) } ?: HttpRequest.BodyPublishers.noBody())
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )

    private fun json(
        cookie: String,
        method: String,
        path: String,
        body: String? = null,
    ): JsonNode {
        val response = call(cookie, method, path, body)
        assertTrue(response.statusCode() in 200..299, "$method $path -> ${response.statusCode()} ${response.body()}")
        return mapper.readTree(response.body().ifEmpty { "{}" })
    }

    /** A guest that agreed to the terms: its cookie and account ID. */
    private fun guest(): Pair<String, UUID> {
        val response = call("", "POST", "/account/guest")
        val cookie =
            response
                .headers()
                .firstValue("Set-Cookie")
                .get()
                .substringBefore(';')
        json(cookie, "POST", "/account/me/consents", AGREE_ALL)
        return cookie to UUID.fromString(mapper.readTree(response.body()).get("account_id").asString())
    }

    private fun balance(cookie: String) = json(cookie, "GET", "/credits").get("balance").asInt()

    private fun send(
        cookie: String,
        room: String,
    ) = call(cookie, "POST", "/chats/$room/messages", """{"content":"안녕","client_message_id":"${UUID.randomUUID()}"}""")

    private fun grant(
        account: UUID,
        kind: String,
        amount: Int,
        expires: String?,
    ): UUID =
        jdbc
            .sql(
                "INSERT INTO credit_grants (account_id, kind, source, amount, remaining, expires_at) " +
                    "VALUES (:account, :kind, 'operator', :amount, :amount, now() + cast(:expires AS interval)) RETURNING id",
            ).param("account", account)
            .param("kind", kind)
            .param("amount", amount)
            .param("expires", expires)
            .query(UUID::class.java)
            .single()

    private fun remaining(grant: UUID) =
        jdbc
            .sql("SELECT remaining FROM credit_grants WHERE id = :id")
            .param("id", grant)
            .query(Int::class.java)
            .single()

    @Test
    fun `a new member starts with free credits, a turn and a regeneration each cost twenty and a failure is refunded`() {
        val (guestCookie, guestId) = guest()
        // PAY-BE-02
        assertEquals(0, balance(guestCookie))
        val (member, token) = accounts.loginFresh(guestId)
        val cookie = "session=$token"
        // PAY-BE-01
        assertEquals(1000, balance(cookie))
        val grant =
            jdbc
                .sql(
                    "SELECT kind || ' ' || source || ' ' || date_part('day', expires_at - created_at) FROM credit_grants WHERE account_id = :id",
                ).param("id", UUID.fromString(member))
                .query(String::class.java)
                .single()
        assertEquals("free signup 30", grant)

        val room = json(cookie, "POST", "/chats/open", """{"character_id":"$winter"}""").get("room_id").asString()
        call(cookie, "PUT", "/chats/$room/user-name", """{"user_name":"하늘"}""")
        assertTrue(send(cookie, room).body().contains("event:completed"))
        assertEquals(980, balance(cookie))
        assertTrue(call(cookie, "POST", "/chats/$room/regenerate").body().contains("event:completed"))
        assertEquals(960, balance(cookie))

        // BE-08: a regeneration that fails gives its credit back and keeps the reply.
        json(cookie, "PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        assertTrue(call(cookie, "POST", "/chats/$room/regenerate").body().contains("event:failed"))
        assertEquals(960, balance(cookie))
        // BE-05
        json(cookie, "PUT", "/mock/scenario", """{"response":"fail","home":"normal"}""")
        assertTrue(send(cookie, room).body().contains("event:failed"))
        assertEquals(960, balance(cookie))
        val failed = json(cookie, "GET", "/mock/events").filter { it.get("name").asString() == "server_turn_failed" }
        assertTrue(failed.isNotEmpty() && failed.all { it.get("properties").get("refunded").asBoolean() })
        assertEquals(
            2L,
            jdbc
                .sql("SELECT count(*) FROM credit_charges WHERE account_id = :id AND refunded_at IS NOT NULL")
                .param("id", UUID.fromString(member))
                .query(Long::class.java)
                .single(),
        )

        // BE-04: with nothing left, neither a message nor a regeneration starts.
        jdbc.sql("UPDATE credit_grants SET remaining = 0 WHERE account_id = :id").param("id", UUID.fromString(member)).update()
        val messages = json(cookie, "GET", "/chats/$room").get("messages").size()
        for (refused in listOf(send(cookie, room), call(cookie, "POST", "/chats/$room/regenerate"))) {
            assertEquals(402, refused.statusCode())
            assertEquals("insufficient_credits", mapper.readTree(refused.body()).get("code").asString())
        }
        val after = json(cookie, "GET", "/chats/$room")
        assertEquals(messages, after.get("messages").size())
        assertEquals(false, after.get("generating").asBoolean())
    }

    @Test
    fun `free credits go first and the soonest to expire first, expired ones do not count, a refund happens once`() {
        val account = UUID.randomUUID()
        val turn = UUID.randomUUID()
        val paid = grant(account, "paid", 5, null)
        val later = grant(account, "free", 5, "20 days")
        val sooner = grant(account, "free", 2, "10 days")
        val expired = grant(account, "free", 9, "-1 days")
        // PAY-BE-05
        assertEquals(12, credits.balance(account))

        // PAY-BE-03
        val charge = UUID.randomUUID()
        tx.execute { credits.charge(charge, account, turn, 3) }
        assertEquals(listOf(0, 4, 5, 9), listOf(sooner, later, paid, expired).map(::remaining))
        assertEquals(
            3,
            jdbc
                .sql(
                    "SELECT sum(amount) FROM credit_charge_parts WHERE charge_id = :id",
                ).param("id", charge)
                .query(Int::class.java)
                .single(),
        )

        // PAY-BE-04
        val short = assertFailsWith<ApiException> { tx.execute { credits.charge(UUID.randomUUID(), account, turn, 10) } }
        assertEquals("insufficient_credits", short.code)
        assertEquals(9, credits.balance(account))

        // PAY-BE-06
        tx.execute { credits.refund(charge) }
        tx.execute { credits.refund(charge) }
        assertEquals(listOf(2, 5, 5, 9), listOf(sooner, later, paid, expired).map(::remaining))
    }

    @Test
    fun `attendance gives free credits once a day in Taipei and only to members`() {
        val (guestCookie, guestId) = guest()
        // PAY-BE-10
        val refused = call(guestCookie, "POST", "/credits/attendance")
        assertEquals(403, refused.statusCode())
        assertEquals("member_required", mapper.readTree(refused.body()).get("code").asString())
        assertEquals(false, json(guestCookie, "GET", "/credits").get("attended_today").asBoolean())

        val (member, token) = accounts.loginFresh(guestId)
        val cookie = "session=$token"
        val id = UUID.fromString(member)
        val before = json(cookie, "GET", "/credits")
        assertEquals(100, before.get("attendance_credits").asInt())
        assertEquals(false, before.get("attended_today").asBoolean())

        // PAY-BE-08
        for (attempt in 1..2) {
            val after = json(cookie, "POST", "/credits/attendance")
            assertEquals(1100, after.get("balance").asInt())
            assertEquals(true, after.get("attended_today").asBoolean())
        }
        val grants =
            jdbc
                .sql(
                    "SELECT kind || ' ' || date_part('day', expires_at - created_at) FROM credit_grants " +
                        "WHERE account_id = :id AND source = 'attendance'",
                ).param("id", id)
                .query(String::class.java)
                .list()
        assertEquals(listOf("free 30"), grants)
        // TRACKING-PLAN 9-5-1: recorded once, for the request that gave credits.
        val granted = json(cookie, "GET", "/mock/events").filter { it.get("name").asString() == "server_attendance_granted" }
        assertEquals(listOf(100), granted.map { it.get("properties").get("credits").asInt() })

        // PAY-BE-09: yesterday's attendance does not count for today.
        jdbc
            .sql("UPDATE credit_grants SET created_at = created_at - interval '1 day' WHERE account_id = :id AND source = 'attendance'")
            .param("id", id)
            .update()
        assertEquals(false, json(cookie, "GET", "/credits").get("attended_today").asBoolean())
        assertEquals(1200, json(cookie, "POST", "/credits/attendance").get("balance").asInt())
    }
}
