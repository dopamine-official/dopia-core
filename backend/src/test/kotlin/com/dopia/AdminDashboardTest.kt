package com.dopia

import com.dopia.account.OAuthService
import com.dopia.chat.AdminDashboard
import com.dopia.chat.Admins
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.context.annotation.Import
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.KeyPairGenerator
import java.time.Instant
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** CHAT BE-36: the admin dashboard over a fake PostHog and BigQuery. */
@Import(TestcontainersConfiguration::class)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class AdminDashboardTest(
    @LocalServerPort private val port: Int,
    @Autowired private val admins: Admins,
    @Autowired private val oauth: OAuthService,
    @Autowired private val dashboard: AdminDashboard,
) {
    private val mapper = ObjectMapper()
    private val client = HttpClient.newHttpClient()

    private fun get(
        path: String,
        admin: Boolean = true,
    ): HttpResponse<String> {
        val request =
            HttpRequest
                .newBuilder(URI("http://127.0.0.1:$port/api/v1/admin/dashboard/$path"))
                .apply {
                    if (admin) {
                        header(
                            "Cookie",
                            "admin_session=${oauth.seal("admin@example.com|${Instant.now().epochSecond + 600}")}",
                        )
                    }
                }.build()
        return client.send(request, HttpResponse.BodyHandlers.ofString())
    }

    private fun code(response: HttpResponse<String>) = mapper.readTree(response.body()).get("code").asString()

    @Test
    fun `reads metrics through fixed queries, keeps successes for a while and fails only the metric`() {
        admins.emails = setOf("admin@example.com")
        calls.clear()
        try {
            assertEquals("not_found", code(get("summary", admin = false)))
            assertEquals(404, get("nope").statusCode())
            assertEquals("invalid_input", code(get("user_profile?uid=a%27b")))
            assertEquals(422, get("user_profile").statusCode())
            assertEquals(422, get("user_timeline?uid=abc&page=0").statusCode())
            assertEquals(422, get("user_chats?uid=abc").statusCode())
            assertTrue(calls.isEmpty())

            // The second read is kept; refresh reads again.
            val first = get("summary")
            assertEquals(200, first.statusCode(), first.body())
            assertEquals(mapper.readTree("""{"rows":[{"dau":3,"model":"m"}]}"""), mapper.readTree(first.body()))
            assertEquals(first.body(), get("summary").body())
            assertEquals(1, calls.size)
            assertTrue(calls[0].first.startsWith("/api/projects/222/query/"))
            assertEquals("Bearer phx_test", calls[0].second)
            assertEquals(200, get("summary?refresh=true").statusCode())
            assertEquals(2, calls.size)

            // Request values travel as bound values, never inside the query text.
            assertEquals(200, get("user_chats?uid=abc-1&character=hEC9CA4&page=2").statusCode())
            val body = mapper.readTree(calls.last().third).get("query")
            assertEquals("HogQLQuery", body.get("kind").asString())
            assertEquals(mapper.readTree("""{"uid":"abc-1","offset":10,"character":"hEC9CA4"}"""), body.get("values"))
            assertFalse("abc-1" in body.get("query").asString())

            // A failure is not kept: the next request calls again.
            mode = "fail"
            val before = calls.size
            assertEquals("dashboard_source_failed", code(get("daily")))
            assertEquals(502, get("daily").statusCode())
            assertEquals(before + 2, calls.size)
            mode = "slow"
            assertEquals(502, get("activation").statusCode())
            mode = "ok"
            assertEquals(200, get("daily").statusCode())

            val settings = dashboard.settings
            dashboard.settings = settings.copy(posthogPersonalApiKey = "")
            assertEquals("dashboard_source_failed", code(get("funnel_chat")))
            dashboard.settings = settings
            assertEquals(502, get("ph_spend").statusCode())

            // BigQuery: a signed service account token, then numbers back as numbers.
            val cost = get("gcp_cost")
            assertEquals(200, cost.statusCode(), cost.body())
            val row = mapper.readTree(cost.body()).get("rows").get(0)
            assertEquals("2026-11", row.get("id").asString())
            assertTrue(row.get("usd").isNumber)
            assertEquals(12.5, row.get("usd").asDouble())
            assertTrue(row.get("credit_usd").isNull)
            assertTrue(calls.any { it.first == "/token" && "assertion=" in it.third })
            val query = calls.last { it.first.startsWith("/bigquery/") }
            assertEquals("/bigquery/v2/projects/billing-proj/queries", query.first)
            assertEquals("Bearer gcp-token", query.second)
            assertTrue("`proj.ds.table`" in mapper.readTree(query.third).get("query").asString())
        } finally {
            admins.emails = emptySet()
        }
    }

    /** CHAT BE-37. */
    @Test
    fun `reads and writes the exit feedback settings on the prod flag`() {
        admins.emails = setOf("admin@example.com")

        fun call(
            body: String? = null,
            admin: Boolean = true,
        ): HttpResponse<String> {
            val request =
                HttpRequest
                    .newBuilder(URI("http://127.0.0.1:$port/api/v1/admin/exit-feedback"))
                    .header("Content-Type", "application/json")
                    .apply {
                        if (admin) header("Cookie", "admin_session=${oauth.seal("admin@example.com|${Instant.now().epochSecond + 600}")}")
                        if (body != null) PUT(HttpRequest.BodyPublishers.ofString(body))
                    }.build()
            return client.send(request, HttpResponse.BodyHandlers.ofString())
        }
        try {
            assertEquals("not_found", code(call(admin = false)))
            assertEquals(
                mapper.readTree("""{"enabled":true,"min_turns":10,"rollout_pct":100}"""),
                mapper.readTree(call().body()),
            )
            assertEquals(422, call("""{"enabled":true,"min_turns":0,"rollout_pct":20}""").statusCode())
            assertEquals(422, call("""{"enabled":true,"min_turns":5,"rollout_pct":101}""").statusCode())
            assertEquals("invalid_input", code(call("""{"min_turns":5,"rollout_pct":20}""")))

            calls.clear()
            assertEquals(204, call("""{"enabled":false,"min_turns":5,"rollout_pct":20}""").statusCode())
            val patch = calls.last()
            assertEquals("/api/projects/222/feature_flags/7/", patch.first)
            val sent = mapper.readTree(patch.third)
            assertFalse(sent.get("active").asBoolean())
            val group = sent.get("filters").get("groups").get(0)
            assertEquals(20, group.get("rollout_percentage").asInt())
            assertEquals(
                "exit_feedback_shown",
                group
                    .get("properties")
                    .get(0)
                    .get("key")
                    .asString(),
            )
            assertEquals(
                5,
                mapper
                    .readTree(
                        sent
                            .get("filters")
                            .get("payloads")
                            .get("true")
                            .asString(),
                    ).get("min_turns")
                    .asInt(),
            )

            mode = "noflag"
            assertEquals("dashboard_source_failed", code(call()))
            mode = "fail"
            assertEquals(502, call("""{"enabled":true,"min_turns":5,"rollout_pct":20}""").statusCode())
        } finally {
            mode = "ok"
            admins.emails = emptySet()
        }
    }

    companion object {
        /** Path, Authorization and body of every call the fake received. */
        private val calls = CopyOnWriteArrayList<Triple<String, String, String>>()

        @Volatile
        private var mode = "ok"

        private val fake =
            HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
                executor = Executors.newCachedThreadPool()
                createContext("/") { exchange ->
                    val path = exchange.requestURI.path
                    calls.add(
                        Triple(
                            path,
                            exchange.requestHeaders.getFirst("Authorization") ?: "",
                            exchange.requestBody.readAllBytes().decodeToString(),
                        ),
                    )
                    val (status, body) =
                        when {
                            path == "/token" -> {
                                200 to """{"access_token":"gcp-token","expires_in":3600}"""
                            }

                            path.startsWith("/bigquery/") -> {
                                200 to
                                    """{"jobComplete":true,"schema":{"fields":[{"name":"id","type":"STRING"},""" +
                                    """{"name":"usd","type":"FLOAT"},{"name":"credit_usd","type":"FLOAT"}]},"rows":[{"f":[{"v":"2026-11"},{"v":"12.5"},{"v":null}]}]}"""
                            }

                            mode == "fail" -> {
                                500 to "{}"
                            }

                            "/feature_flags/" in path -> {
                                200 to
                                    if (mode == "noflag") {
                                        """{"results":[{"id":8,"key":"exit_feedback_old"}]}"""
                                    } else {
                                        """{"results":[{"id":7,"key":"exit_feedback","active":true,"filters":{"groups":[{"properties":""" +
                                            """[{"key":"exit_feedback_shown","type":"person","operator":"is_not_set"}],""" +
                                            """"rollout_percentage":100}],""" +
                                            """"payloads":{"true":"{\"min_turns\": 10}"}}}]}"""
                                    }
                            }

                            else -> {
                                if (mode == "slow") Thread.sleep(2000)
                                200 to """{"columns":["dau","model"],"results":[[3,"m"]]}"""
                            }
                        }
                    val bytes = body.toByteArray()
                    exchange.sendResponseHeaders(status, bytes.size.toLong())
                    exchange.responseBody.use { it.write(bytes) }
                }
                start()
            }

        @JvmStatic
        @AfterAll
        fun stopFake() = fake.stop(0)

        @JvmStatic
        @DynamicPropertySource
        fun dashboard(registry: DynamicPropertyRegistry) {
            val base = "http://127.0.0.1:${fake.address.port}"
            val key =
                KeyPairGenerator
                    .getInstance("RSA")
                    .apply { initialize(2048) }
                    .generateKeyPair()
                    .private
            val pem =
                "-----BEGIN PRIVATE KEY-----\n" + Base64.getMimeEncoder().encodeToString(key.encoded) + "\n-----END PRIVATE KEY-----\n"
            val account = mapOf("client_email" to "bq@example.iam.gserviceaccount.com", "private_key" to pem, "token_uri" to "$base/token")
            registry.add("app.dashboard.posthog_api_host") { base }
            registry.add("app.dashboard.posthog_personal_api_key") { "phx_test" }
            registry.add("app.dashboard.posthog_prod_project_id") { "222" }
            registry.add("app.dashboard.gcp_service_account_json") { ObjectMapper().writeValueAsString(account) }
            registry.add("app.dashboard.gcp_billing_project_id") { "billing-proj" }
            registry.add("app.dashboard.gcp_billing_table") { "proj.ds.table" }
            registry.add("app.dashboard.bigquery_host") { base }
            registry.add("app.dashboard.timeout") { "1s" }
        }
    }
}
