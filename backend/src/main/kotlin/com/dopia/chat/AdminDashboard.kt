package com.dopia.chat

import com.dopia.common.ApiException
import com.dopia.common.FieldError
import com.dopia.config.AppProperties
import jakarta.servlet.http.HttpServletRequest
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.stereotype.Component
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.node.ArrayNode
import tools.jackson.databind.node.ObjectNode
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.time.Duration
import java.time.Instant
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

/** Where a metric is read from (CHAT BE 4-2-13). */
enum class DashboardSource { EVENTS, USER, BIGQUERY, BILLING }

/**
 * A fixed, read-only query. A request only fills its placeholders, which PostHog binds as values:
 * `{uid}` (USER), `{offset}` (when [pageSize] is set) and `{character}`.
 */
class DashboardMetric(
    val source: DashboardSource,
    val query: String = "",
    val pageSize: Int = 0,
    val needsCharacter: Boolean = false,
)

/**
 * Reads the admin dashboard's metrics from PostHog's query API and the GCP billing export in
 * BigQuery. Successes are kept 5 minutes per metric and the values it used, in this instance only
 * (CHAT BE 3-1); a failure is never kept, so the next request reads again.
 */
@Component
class AdminDashboard(
    properties: AppProperties,
    private val mapper: JsonMapper,
) {
    private val log = LoggerFactory.getLogger(AdminDashboard::class.java)
    private val http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build()
    private val cache = ConcurrentHashMap<String, Pair<Instant, JsonNode>>()

    /** Tests set it directly. */
    @Volatile
    var settings = properties.dashboard

    /** The service account JSON it was made for, the token and when to stop using it. */
    @Volatile
    private var token: Triple<String, String, Instant>? = null

    fun rows(
        id: String,
        metric: DashboardMetric,
        values: Map<String, Any>,
        refresh: Boolean,
    ): JsonNode {
        val key = "$id|$values"
        val now = Instant.now()
        if (!refresh) cache[key]?.takeIf { it.first.isAfter(now) }?.let { return it.second }
        val rows =
            try {
                when (metric.source) {
                    DashboardSource.EVENTS, DashboardSource.USER -> posthog(metric.query, values)

                    DashboardSource.BIGQUERY -> bigquery(metric.query)

                    // shortcut: PostHog 청구 조회 API 미확인, 확인되면 구현
                    DashboardSource.BILLING -> throw failed()
                }
            } catch (e: ApiException) {
                throw e
            } catch (e: Exception) {
                log.warn("dashboard {} failed: {}", id, e.toString())
                throw failed()
            }
        cache.values.removeIf { !it.first.isAfter(now) }
        cache[key] = now.plus(TTL) to rows
        return rows
    }

    private fun posthog(
        query: String,
        values: Map<String, Any>,
    ): JsonNode {
        val s = settings
        val project = s.posthogProdProjectId
        if (s.posthogPersonalApiKey.isBlank() || project.isBlank()) throw missing("posthog")
        val body = mapOf("query" to mapOf("kind" to "HogQLQuery", "query" to query, "values" to values))
        val json =
            send(
                "posthog",
                HttpRequest
                    .newBuilder(URI.create("${s.posthogApiHost.trimEnd('/')}/api/projects/$project/query/"))
                    .header("Authorization", "Bearer ${s.posthogPersonalApiKey}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))),
            )
        val columns: List<String> = json.get("columns").values().map { it.asString() }
        val rows = mapper.createArrayNode()
        json.get("results").values().forEach { result ->
            val row = rows.addObject()
            columns.forEachIndexed { i, column -> row.set(column, result.get(i)) }
        }
        return rows
    }

    /** The exit feedback modal's settings, read from the flag on every request (CHAT BE 4-2-14). */
    fun exitFeedback(): ExitFeedbackSettings =
        guarded {
            val flag = exitFeedbackFlag()
            val payload = flag.path("filters").path("payloads").path("true")
            val minTurns =
                runCatching { if (payload.isString) mapper.readTree(payload.asString()) else payload }
                    .getOrNull()
                    ?.path("min_turns")
                    ?.takeIf { it.isInt && it.intValue() in MIN_TURNS }
                    ?.intValue() ?: 10
            val rollout =
                flag
                    .path("filters")
                    .path("groups")
                    .path(0)
                    .path("rollout_percentage")
            ExitFeedbackSettings(
                enabled = flag.path("active").asBoolean(false),
                minTurns = minTurns,
                rolloutPct = if (rollout.isNumber) rollout.intValue() else 100,
            )
        }

    /** Writes only the switch, the first condition's rollout and the payload; the condition's properties stay. */
    fun saveExitFeedback(
        enabled: Boolean,
        minTurns: Int,
        rolloutPct: Int,
    ) {
        guarded {
            val flag = exitFeedbackFlag()
            val filters = (flag.get("filters") as? ObjectNode)?.deepCopy() ?: mapper.createObjectNode()
            val groups = filters.get("groups") as? ArrayNode ?: filters.putArray("groups")
            (groups.get(0) as? ObjectNode ?: groups.addObject()).put("rollout_percentage", rolloutPct)
            (filters.get("payloads") as? ObjectNode ?: filters.putObject("payloads"))
                .put("true", mapper.writeValueAsString(mapOf("min_turns" to minTurns)))
            val body = mapper.createObjectNode().put("active", enabled)
            body.set("filters", filters)
            send(
                "posthog",
                flagRequest(
                    "${flag.get("id").asLong()}/",
                ).method("PATCH", HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))),
            )
        }
    }

    private fun exitFeedbackFlag(): JsonNode =
        send("posthog", flagRequest("?search=$EXIT_FEEDBACK").GET())
            .path("results")
            .values()
            .firstOrNull { it.path("key").asString("") == EXIT_FEEDBACK } ?: throw missing("flag $EXIT_FEEDBACK")

    private fun flagRequest(tail: String): HttpRequest.Builder {
        val s = settings
        if (s.posthogPersonalApiKey.isBlank() || s.posthogProdProjectId.isBlank()) throw missing("posthog")
        return HttpRequest
            .newBuilder(URI.create("${s.posthogApiHost.trimEnd('/')}/api/projects/${s.posthogProdProjectId}/feature_flags/$tail"))
            .header("Authorization", "Bearer ${s.posthogPersonalApiKey}")
            .header("Content-Type", "application/json")
    }

    private fun <T> guarded(block: () -> T): T =
        try {
            block()
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            log.warn("dashboard exit_feedback failed: {}", e.toString())
            throw failed()
        }

    /** BigQuery `jobs.query`; its cells are strings, so numbers are turned back into numbers. */
    private fun bigquery(query: String): JsonNode {
        val s = settings
        if (s.gcpServiceAccountJson.isBlank() || s.gcpBillingProjectId.isBlank() || s.gcpBillingTable.isBlank()) throw missing("bigquery")
        val body =
            mapOf(
                "query" to query.replace("{table}", s.gcpBillingTable),
                "useLegacySql" to false,
                "location" to "US",
                "timeoutMs" to s.timeout.toMillis(),
            )
        val json =
            send(
                "bigquery",
                HttpRequest
                    .newBuilder(URI.create("${s.bigqueryHost.trimEnd('/')}/bigquery/v2/projects/${s.gcpBillingProjectId}/queries"))
                    .header("Authorization", "Bearer ${accessToken(s.gcpServiceAccountJson)}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))),
            )
        check(json.get("jobComplete")?.asBoolean() == true) { "bigquery job not complete" }
        val fields: List<Pair<String, String>> =
            json
                .get("schema")
                .get("fields")
                .values()
                .map { it.get("name").asString() to it.get("type").asString() }
        val rows = mapper.createArrayNode()
        json.get("rows")?.values()?.forEach { cells ->
            val row = rows.addObject()
            fields.forEachIndexed { i, (column, type) ->
                val v = cells.get("f").get(i).get("v")
                when {
                    v == null || v.isNull -> row.putNull(column)
                    type == "INTEGER" || type == "INT64" -> row.put(column, v.asString().toLong())
                    type in setOf("FLOAT", "FLOAT64", "NUMERIC", "BIGNUMERIC") -> row.put(column, v.asString().toDouble())
                    type == "BOOLEAN" || type == "BOOL" -> row.put(column, v.asString().toBoolean())
                    else -> row.put(column, v.asString())
                }
            }
        }
        return rows
    }

    /** A service-account OAuth token: a JWT signed with its private key, exchanged at its token_uri. */
    private fun accessToken(serviceAccount: String): String {
        token?.takeIf { it.first == serviceAccount && it.third.isAfter(Instant.now()) }?.let { return it.second }
        val account = mapper.readTree(serviceAccount)
        val tokenUri = account.get("token_uri").asString()
        val now = Instant.now().epochSecond
        val b64 = Base64.getUrlEncoder().withoutPadding()
        val claims =
            mapOf("iss" to account.get("client_email").asString(), "scope" to SCOPE, "aud" to tokenUri, "iat" to now, "exp" to now + 3600)
        val unsigned =
            b64.encodeToString("""{"alg":"RS256","typ":"JWT"}""".toByteArray()) + "." + b64.encodeToString(mapper.writeValueAsBytes(claims))
        val pem = account.get("private_key").asString().replace(Regex("-----[A-Z ]+-----"), "")
        val key = KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(Base64.getMimeDecoder().decode(pem)))
        val signature =
            Signature
                .getInstance("SHA256withRSA")
                .apply { initSign(key) }
                .apply { update(unsigned.toByteArray()) }
                .sign()
        val form =
            "grant_type=" + URLEncoder.encode("urn:ietf:params:oauth:grant-type:jwt-bearer", Charsets.UTF_8) +
                "&assertion=$unsigned.${b64.encodeToString(signature)}"
        val json =
            send(
                "gcp token",
                HttpRequest
                    .newBuilder(URI.create(tokenUri))
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(form)),
            )
        val access = json.get("access_token").asString()
        // A minute early, so a token never runs out between this check and BigQuery reading it.
        token = Triple(serviceAccount, access, Instant.now().plusSeconds(json.get("expires_in").asLong() - 60))
        return access
    }

    private fun send(
        what: String,
        request: HttpRequest.Builder,
    ): JsonNode {
        val response = http.send(request.timeout(settings.timeout).build(), HttpResponse.BodyHandlers.ofString())
        if (response.statusCode() !in 200..299) {
            log.warn("dashboard {} status {}: {}", what, response.statusCode(), response.body().take(300))
            throw failed()
        }
        return mapper.readTree(response.body())
    }

    private fun missing(what: String): ApiException {
        log.warn("dashboard {} settings missing", what)
        return failed()
    }

    private fun failed() = ApiException("dashboard_source_failed", HttpStatus.BAD_GATEWAY)

    private companion object {
        val TTL: Duration = Duration.ofMinutes(5)
        const val SCOPE = "https://www.googleapis.com/auth/bigquery.readonly"
        const val EXIT_FEEDBACK = "exit_feedback"
        val MIN_TURNS = 1..999
    }
}

data class DashboardRows(
    val rows: JsonNode,
)

@RestController
@RequestMapping("/api/v1/admin/dashboard")
class AdminDashboardController(
    private val dashboard: AdminDashboard,
    private val admins: Admins,
) {
    @GetMapping("/{metric}")
    fun get(
        request: HttpServletRequest,
        @PathVariable("metric") id: String,
        @RequestParam uid: String?,
        @RequestParam page: String?,
        @RequestParam character: String?,
        @RequestParam refresh: String?,
    ): DashboardRows {
        admins.require(request)
        val metric = DASHBOARD_METRICS[id] ?: throw ApiException("not_found", HttpStatus.NOT_FOUND, message = "not found")
        val pageNumber = page?.toIntOrNull() ?: 1
        val user = metric.source == DashboardSource.USER
        val errors =
            listOfNotNull(
                FieldError("uid", "required").takeIf { user && uid == null },
                FieldError("uid", "format").takeIf { uid != null && !UID.matches(uid) },
                FieldError("page", "range").takeIf { page != null && (page.toIntOrNull() ?: 0) !in 1..9999 },
                FieldError("character", "required").takeIf { metric.needsCharacter && character == null },
                FieldError("character", "format").takeIf { character != null && !CHARACTER.matches(character) },
                FieldError("refresh", "format").takeIf { refresh != null && refresh != "true" && refresh != "false" },
            )
        if (errors.isNotEmpty()) throw ApiException.invalidInput(*errors.toTypedArray())
        val values =
            buildMap {
                if (user) put("uid", uid!!)
                if (metric.pageSize > 0) put("offset", (pageNumber - 1) * metric.pageSize)
                if (metric.needsCharacter) put("character", character!!)
            }
        return DashboardRows(dashboard.rows(id, metric, values, refresh == "true"))
    }

    private companion object {
        val UID = Regex("^[A-Za-z0-9-]{1,64}$")
        val CHARACTER = Regex("^h[0-9A-F]{1,400}$")
    }
}

data class ExitFeedbackSettings(
    val enabled: Boolean? = null,
    val minTurns: Int? = null,
    val rolloutPct: Int? = null,
)

@RestController
@RequestMapping("/api/v1/admin/exit-feedback")
class AdminExitFeedbackController(
    private val dashboard: AdminDashboard,
    private val admins: Admins,
) {
    @GetMapping
    fun get(request: HttpServletRequest): ExitFeedbackSettings {
        admins.require(request)
        return dashboard.exitFeedback()
    }

    @PutMapping
    fun put(
        request: HttpServletRequest,
        @RequestBody body: ExitFeedbackSettings,
    ): ResponseEntity<Void> {
        admins.require(request)
        val errors =
            listOfNotNull(
                FieldError("enabled", "required").takeIf { body.enabled == null },
                FieldError("min_turns", "range").takeIf { body.minTurns !in 1..999 },
                FieldError("rollout_pct", "range").takeIf { body.rolloutPct !in 0..100 },
            )
        if (errors.isNotEmpty()) throw ApiException.invalidInput(*errors.toTypedArray())
        dashboard.saveExitFeedback(body.enabled!!, body.minTurns!!, body.rolloutPct!!)
        return ResponseEntity.noContent().build()
    }
}

// The queries, ported from the claude.ai dashboard. Shared pieces first.

private const val NO_FAKE_AI = $$"NOT (event = '$ai_generation' AND coalesce(toString(properties.$ai_provider), '') = 'fake')"
private const val TAIPEI_DAY = "toDate(toTimeZone(timestamp, 'Asia/Taipei'))"
private const val NOT_AI_DETAIL = $$"event NOT IN ('$ai_span', '$ai_trace', '$ai_generation_summary', '$ai_trace_summary')"
private const val THE_USER =
    "person_id IN (SELECT person_id FROM events WHERE timestamp >= now() - INTERVAL 30 DAY " +
        "AND (toString(person_id) = {uid} OR distinct_id = {uid}) LIMIT 1)"
private const val WEB_EVENTS =
    "'chat_open_failed', 'recent_chats_load_failed', 'chat_delete_failed', 'login_failed', 'message_reply_failed', " +
        "'profile_update_failed', 'logout_failed', 'withdraw_failed', 'consent_failed', 'adult_verification_failed', 'error_screen_viewed'"
private const val WEB_FAIL = $$"(event IN ($$WEB_EVENTS) OR (event = '$exception' AND coalesce(toString(properties.$lib), '') = 'web'))"
private const val SERVER_EXCEPTION =
    $$"(event = '$exception' AND coalesce(toString(properties.$lib), '') != 'web' AND coalesce(toString(properties.service), '') != 'chat-ai')"
private const val SERVER_FAIL = "(event IN ('server_turn_failed', 'server_login_failed', 'server_merge_failed') OR $SERVER_EXCEPTION)"
private const val AI_UNAVAILABLE = "(event = 'server_turn_failed' AND toString(properties.error_code) = 'ai_unavailable')"
private const val AI_EXCEPTION = $$"(event = '$exception' AND coalesce(toString(properties.service), '') = 'chat-ai')"
private const val AI_API_ERROR = $$"(event = '$ai_generation' AND properties.$ai_is_error = true)"
private const val AI_FAIL_KEY =
    $$"coalesce(nullIf(toString(properties.$ai_trace_id), ''), nullIf(toString(properties.request_id), ''), " +
        "nullIf(toString(properties.ai_request_id), ''), toString(uuid))"
private const val AI_FAIL = "($AI_API_ERROR OR $AI_UNAVAILABLE OR $AI_EXCEPTION)"
private const val INC_EVENTS =
    $$"$$WEB_EVENTS, 'not_found_viewed', '$exception', 'server_turn_failed', 'server_turn_completed', 'server_turn_rejected', " +
        $$"'server_login_failed', 'server_login_succeeded', 'server_merge_failed', '$ai_generation'"

/** Users who went through each step within 24 hours, in order. */
private fun funnel(vararg steps: String) =
    """
    SELECT arrayJoin([${(1..steps.size).joinToString()}]) AS step, countIf(level >= step) AS users,
      if(countIf(level >= 1) = 0, NULL, round(countIf(level >= step) / countIf(level >= 1) * 100, 1)) AS pct,
      if(step = 1 OR countIf(level >= 1) = 0, NULL,
        round((countIf(level >= step - 1) - countIf(level >= step)) / countIf(level >= 1) * 100, 1)) AS drop_pp
    FROM (SELECT person_id, windowFunnel(86400)(toDateTime(timestamp), ${steps.joinToString { "event = '$it'" }}) AS level
      FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN (${steps.joinToString { "'$it'" }})
      GROUP BY person_id)
    GROUP BY step ORDER BY step
    """

private fun events(query: String) = DashboardMetric(DashboardSource.EVENTS, query)

/** The metric IDs and their queries (CHAT BE 4-2-13). */
val DASHBOARD_METRICS: Map<String, DashboardMetric> =
    mapOf(
        "summary" to
            events(
                $$"""
                SELECT uniqIf(person_id, event = '$pageview' AND $$TAIPEI_DAY = toDate(toTimeZone(now(), 'Asia/Taipei')) - 1) AS dau,
                  uniqIf(person_id, event = '$pageview' AND properties.is_member = true
                    AND $$TAIPEI_DAY = toDate(toTimeZone(now(), 'Asia/Taipei')) - 1) AS dau_member,
                  uniqIf(person_id, event = '$pageview' AND timestamp >= now() - INTERVAL 7 DAY) AS wau,
                  uniqIf(person_id, event = '$pageview' AND properties.is_member = true AND timestamp >= now() - INTERVAL 7 DAY) AS wau_member,
                  uniqIf(person_id, event = '$pageview') AS mau,
                  uniqIf(person_id, event = '$pageview' AND properties.is_member = true) AS mau_member,
                  if(mau = 0, NULL, round(dau / mau * 100, 1)) AS stickiness_pct,
                  countIf(event = 'server_turn_completed') AS turns,
                  uniqIf(person_id, event = 'server_turn_completed') AS chatters,
                  if(chatters = 0, NULL, round(turns / chatters, 1)) AS turns_per_chatter
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ('$pageview', 'server_turn_completed')
                """,
            ),
        "daily" to
            events(
                $$"""
                SELECT $$TAIPEI_DAY AS day, uniqIf(person_id, event = '$pageview') AS dau,
                  uniqIf(person_id, event = '$pageview' AND properties.is_member = true) AS dau_member,
                  uniqIf(person_id, event = 'server_turn_completed') AS chatters,
                  uniqIf(person_id, event = 'server_login_succeeded' AND properties.is_new_member = true) AS new_members
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY
                  AND event IN ('$pageview', 'server_turn_completed', 'server_login_succeeded')
                GROUP BY day ORDER BY day DESC
                """,
            ),
        "activation" to
            events(
                """
                SELECT count() AS signups, countIf(activated) AS activated, if(signups = 0, NULL, round(activated / signups * 100, 1)) AS rate_pct
                FROM (SELECT person_id,
                    minIf(timestamp, event = 'server_login_succeeded' AND properties.is_new_member = true) AS signup_at,
                    groupArrayIf(timestamp, event = 'server_turn_completed') AS turn_times,
                    arrayExists(t -> t >= signup_at AND t <= signup_at + INTERVAL 1 DAY, turn_times) AS activated
                  FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ('server_login_succeeded', 'server_turn_completed')
                  GROUP BY person_id
                  HAVING countIf(event = 'server_login_succeeded' AND properties.is_new_member = true) > 0
                    AND signup_at <= now() - INTERVAL 1 DAY)
                """,
            ),
        "retention_daily" to
            events(
                $$"""
                SELECT arrayJoin(range(1, 8)) AS n, countIf(signup_day + n < toDate(toTimeZone(now(), 'Asia/Taipei'))) AS eligible,
                  countIf(signup_day + n < toDate(toTimeZone(now(), 'Asia/Taipei')) AND has(active_days, signup_day + n)) AS returned,
                  if(eligible = 0, NULL, round(returned / eligible * 100, 1)) AS rate_pct
                FROM (SELECT person_id,
                    toDate(toTimeZone(minIf(timestamp, event = 'server_login_succeeded' AND properties.is_new_member = true), 'Asia/Taipei'))
                      AS signup_day,
                    groupUniqArrayIf($$TAIPEI_DAY, event = '$pageview') AS active_days
                  FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ('$pageview', 'server_login_succeeded')
                  GROUP BY person_id HAVING countIf(event = 'server_login_succeeded' AND properties.is_new_member = true) > 0)
                GROUP BY n ORDER BY n
                """,
            ),
        "retention_weekly" to
            events(
                $$"""
                SELECT arrayJoin(range(1, 8)) AS n,
                  countIf(signup_week + n * 7 < toStartOfWeek(toDate(toTimeZone(now(), 'Asia/Taipei')), 1)) AS eligible,
                  countIf(signup_week + n * 7 < toStartOfWeek(toDate(toTimeZone(now(), 'Asia/Taipei')), 1)
                    AND has(active_weeks, signup_week + n * 7)) AS returned,
                  if(eligible = 0, NULL, round(returned / eligible * 100, 1)) AS rate_pct
                FROM (SELECT person_id,
                    toDate(toStartOfWeek(toDate(toTimeZone(
                      minIf(timestamp, event = 'server_login_succeeded' AND properties.is_new_member = true), 'Asia/Taipei')), 1)) AS signup_week,
                    groupUniqArrayIf(toDate(toStartOfWeek($$TAIPEI_DAY, 1)), event = '$pageview') AS active_weeks
                  FROM events WHERE timestamp >= now() - INTERVAL 70 DAY AND event IN ('$pageview', 'server_login_succeeded')
                  GROUP BY person_id HAVING countIf(event = 'server_login_succeeded' AND properties.is_new_member = true) > 0)
                GROUP BY n ORDER BY n
                """,
            ),
        "ai_summary" to
            events(
                $$"""
                SELECT count() AS calls, uniq(properties.$ai_trace_id) AS turns, uniq(person_id) AS users,
                  countIf(properties.$ai_is_error = true) AS errors,
                  sum(toFloat(properties.$ai_input_tokens)) AS input_tokens, sum(toFloat(properties.$ai_output_tokens)) AS output_tokens,
                  round(sum(toFloat(properties.$ai_total_cost_usd)), 4) AS cost_usd,
                  if(turns = 0, NULL, round(cost_usd / turns, 4)) AS cost_per_turn_usd,
                  if(users = 0, NULL, round(cost_usd / users, 4)) AS cost_per_user_usd
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$NO_FAKE_AI
                """,
            ),
        "ai_daily" to
            events(
                $$"""
                SELECT $$TAIPEI_DAY AS day, count() AS calls,
                  sum(toFloat(properties.$ai_input_tokens)) + sum(toFloat(properties.$ai_output_tokens)) AS tokens,
                  round(sum(toFloat(properties.$ai_total_cost_usd)), 4) AS cost_usd
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$NO_FAKE_AI
                GROUP BY day ORDER BY day DESC
                """,
            ),
        "ai_by_model" to
            events(
                $$"""
                SELECT properties.$ai_provider AS provider, properties.$ai_model AS model, count() AS calls,
                  sum(toFloat(properties.$ai_input_tokens)) AS input_tokens, sum(toFloat(properties.$ai_output_tokens)) AS output_tokens,
                  round(sum(toFloat(properties.$ai_total_cost_usd)), 4) AS cost_usd
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$NO_FAKE_AI
                GROUP BY provider, model ORDER BY calls DESC LIMIT 50
                """,
            ),
        // {table} is the billing export table from the settings, never a request value.
        "gcp_cost" to
            DashboardMetric(
                DashboardSource.BIGQUERY,
                """
                SELECT CONCAT(SUBSTR(invoice.month, 1, 4), '-', SUBSTR(invoice.month, 5, 2)) AS id,
                  ROUND(SUM(cost / currency_conversion_rate), 2) AS usd,
                  ROUND(SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0) / currency_conversion_rate), 2) AS credit_usd
                FROM `{table}` GROUP BY id ORDER BY id DESC LIMIT 36
                """,
            ),
        "ph_spend" to DashboardMetric(DashboardSource.BILLING),
        "ph_usage" to DashboardMetric(DashboardSource.BILLING),
        "ph_events_daily" to DashboardMetric(DashboardSource.BILLING),
        "inc_summary" to
            events(
                $$"""
                SELECT countIf($$WEB_FAIL) AS web_fails,
                  countIf($$WEB_FAIL AND timestamp >= now() - INTERVAL 1 DAY) AS web_fails_24h,
                  uniqIf(person_id, $$WEB_FAIL) AS web_fail_users,
                  countIf(event = 'error_screen_viewed') AS error_screens, countIf(event = 'not_found_viewed') AS not_found,
                  countIf(event = 'server_turn_completed') AS turns_done, countIf(event = 'server_turn_failed') AS turns_failed,
                  if(turns_done + turns_failed = 0, NULL, round(turns_failed / (turns_done + turns_failed) * 100, 1)) AS turn_fail_pct,
                  countIf(event = 'server_login_succeeded') AS logins_ok, countIf(event = 'server_login_failed') AS logins_failed,
                  if(logins_ok + logins_failed = 0, NULL, round(logins_failed / (logins_ok + logins_failed) * 100, 1)) AS login_fail_pct,
                  countIf(event = 'server_merge_failed') AS merge_failed, countIf(event = 'server_turn_rejected') AS turns_rejected,
                  countIf($$SERVER_EXCEPTION) AS server_exceptions,
                  countIf($$SERVER_FAIL) AS server_fails,
                  countIf($$SERVER_FAIL AND timestamp >= now() - INTERVAL 1 DAY) AS server_fails_24h,
                  countIf(event = '$ai_generation') AS ai_calls, countIf($$AI_API_ERROR) AS ai_errors,
                  if(ai_calls = 0, NULL, round(ai_errors / (ai_calls) * 100, 1)) AS ai_error_pct,
                  countIf($$AI_UNAVAILABLE) AS ai_unavailable_turns, countIf($$AI_EXCEPTION) AS ai_exceptions,
                  uniqIf($$AI_FAIL_KEY, $$AI_FAIL) AS ai_fails,
                  uniqIf($$AI_FAIL_KEY, $$AI_FAIL AND timestamp >= now() - INTERVAL 1 DAY) AS ai_fails_24h,
                  round(quantileIf(0.95)(toFloat(properties.generation_ms), event = 'server_turn_completed') / 1000, 1) AS gen_p95_s,
                  round(quantileIf(0.95)(toFloat(properties.ttft_ms), event = 'server_turn_completed') / 1000, 1) AS ttft_p95_s
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ($$INC_EVENTS) AND $$NO_FAKE_AI
                """,
            ),
        "inc_daily" to
            events(
                $$"""
                SELECT $$TAIPEI_DAY AS day, countIf($$WEB_FAIL) AS web, countIf($$SERVER_FAIL) AS server,
                  uniqIf($$AI_FAIL_KEY, $$AI_FAIL) AS ai, countIf($$AI_API_ERROR) AS ai_api,
                  uniqIf($$AI_FAIL_KEY, ($$AI_UNAVAILABLE OR $$AI_EXCEPTION)) AS ai_server
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ($$INC_EVENTS) AND $$NO_FAKE_AI
                GROUP BY day ORDER BY day DESC
                """,
            ),
        "inc_web" to
            events(
                $$"""
                SELECT multiIf(event = 'chat_open_failed', '채팅방 열기 실패', event = 'recent_chats_load_failed', '최근 대화 불러오기 실패',
                    event = 'chat_delete_failed', '대화 삭제 실패', event = 'login_failed', '로그인 실패',
                    event = 'message_reply_failed', '답장 받기 실패', event = 'profile_update_failed', '프로필 수정 실패',
                    event = 'logout_failed', '로그아웃 실패', event = 'withdraw_failed', '탈퇴 실패', event = 'consent_failed', '약관 동의 실패',
                    event = 'adult_verification_failed', '성인 인증 실패', event = 'error_screen_viewed', '오류 화면 노출',
                    event = '$exception', '웹 예외', event) AS label,
                  event,
                  coalesce(nullIf(toString(properties.error_code), ''), nullIf(toString(properties.reason), ''),
                    nullIf(toString(properties.code), ''),
                    nullIf(arrayStringConcat(JSONExtract(coalesce(toString(properties.$exception_types), '[]'), 'Array(String)'), ', '), ''),
                    '-') AS why,
                  count() AS fails, uniq(person_id) AS users,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%m-%d %H:%i') AS last_at
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND $$WEB_FAIL
                GROUP BY label, event, why ORDER BY fails DESC LIMIT 50
                """,
            ),
        "inc_server" to
            events(
                $$"""
                SELECT multiIf(event = 'server_turn_failed', '채팅 턴 실패', event = 'server_login_failed', '로그인 실패',
                    event = 'server_merge_failed', '계정 통합 실패', event = 'server_turn_rejected', '채팅 턴 거절',
                    event = '$exception', '서버 예외', event) AS label,
                  event,
                  coalesce(nullIf(toString(properties.stage), ''), nullIf(coalesce(toString(properties.service), ''), ''), '-') AS stage,
                  coalesce(nullIf(toString(properties.error_code), ''), nullIf(toString(properties.reason), ''),
                    nullIf(toString(properties.code), ''),
                    nullIf(arrayStringConcat(JSONExtract(coalesce(toString(properties.$exception_types), '[]'), 'Array(String)'), ', '), ''),
                    '-') AS why,
                  count() AS fails, uniq(person_id) AS users,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%m-%d %H:%i') AS last_at
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND ($$SERVER_FAIL OR event = 'server_turn_rejected')
                GROUP BY label, event, stage, why ORDER BY fails DESC LIMIT 50
                """,
            ),
        "inc_ai_server" to
            events(
                $$"""
                SELECT multiIf(event = '$exception', '서버 오류', '답변을 못 받은 턴') AS label,
                  event,
                  coalesce(nullIf(toString(properties.subtask), ''), nullIf(toString(properties.stage), ''), '-') AS stage,
                  coalesce(
                    nullIf(arrayStringConcat(JSONExtract(coalesce(toString(properties.$exception_types), '[]'), 'Array(String)'), ', '), ''),
                    nullIf(toString(properties.error_code), ''), '-') AS why,
                  count() AS fails, uniq(person_id) AS users,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%m-%d %H:%i') AS last_at
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND ($$AI_EXCEPTION OR $$AI_UNAVAILABLE)
                GROUP BY label, event, stage, why ORDER BY fails DESC LIMIT 50
                """,
            ),
        "inc_ai" to
            events(
                $$"""
                SELECT coalesce(toString(properties.$ai_model), '-') AS model, coalesce(toString(properties.$ai_provider), '-') AS provider,
                  count() AS calls, countIf(properties.$ai_is_error = true) AS errors,
                  if(calls = 0, NULL, round(errors / (calls) * 100, 1)) AS error_pct,
                  round(quantile(0.5)(toFloat(properties.$ai_latency)), 2) AS p50_s,
                  round(quantile(0.95)(toFloat(properties.$ai_latency)), 2) AS p95_s,
                  round(quantile(0.95)(toFloat(properties.$ai_time_to_first_token)), 2) AS ttft_p95_s
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$NO_FAKE_AI
                GROUP BY model, provider ORDER BY error_pct DESC, calls DESC LIMIT 30
                """,
            ),
        "users_recent" to
            events(
                $$"""
                SELECT toString(person_id) AS pid, argMax(distinct_id, timestamp) AS account_id,
                  max(properties.is_member = true) AS is_member, any(person.properties.$geoip_country_code) AS country,
                  any(person.properties.$initial_referring_domain) AS referrer, any(person.properties.$initial_utm_source) AS utm_source,
                  formatDateTime(toTimeZone(min(timestamp), 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS first_seen,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS last_seen,
                  count() AS events, countIf(event = 'server_turn_completed') AS turns
                FROM events WHERE timestamp >= now() - INTERVAL 7 DAY
                GROUP BY person_id HAVING countIf(event = '$pageview') > 0 ORDER BY max(timestamp) DESC LIMIT 50
                """,
            ),
        "user_profile" to
            DashboardMetric(
                DashboardSource.USER,
                $$"""
                SELECT argMax(distinct_id, timestamp) AS account_id, max(properties.is_member = true) AS is_member,
                  any(person.properties.$geoip_country_code) AS country, any(person.properties.$initial_referring_domain) AS referrer,
                  any(person.properties.$initial_utm_source) AS utm_source, any(person.properties.$initial_utm_medium) AS utm_medium,
                  any(person.properties.$initial_utm_campaign) AS utm_campaign, any(person.properties.$initial_pathname) AS landing_path,
                  any(person.properties.$initial_device_type) AS device,
                  formatDateTime(toTimeZone(min(timestamp), 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS first_seen,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS last_seen,
                  count() AS events, countIf(event = 'server_turn_completed') AS turns, countIf(event = 'server_turn_failed') AS failed_turns
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND $$THE_USER
                """,
            ),
        "user_timeline" to
            DashboardMetric(
                DashboardSource.USER,
                $$"""
                SELECT toString(uuid) AS id, formatDateTime(toTimeZone(timestamp, 'Asia/Taipei'), '%Y-%m-%d %H:%i:%S') AS ts, event,
                  properties.page AS page, properties.$pathname AS path, properties.character_id AS character_id,
                  properties.room_id AS room_id, properties.turn_index AS turn_index, properties.reason AS reason,
                  properties.error_code AS error_code, properties.$ai_model AS model, properties.$referring_domain AS referrer,
                  properties.utm_source AS utm_source, count() OVER () AS total
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND $$THE_USER AND $$NOT_AI_DETAIL
                ORDER BY timestamp ASC, uuid ASC LIMIT 100 OFFSET {offset}
                """,
                pageSize = 100,
            ),
        "user_last_day" to
            DashboardMetric(
                DashboardSource.USER,
                $$"""
                SELECT formatDateTime(toTimeZone(timestamp, 'Asia/Taipei'), '%Y-%m-%d %H:%i:%S') AS ts, event, properties.page AS page,
                  properties.$pathname AS path, properties.error_code AS error_code, properties.is_new_member AS is_new_member,
                  properties.reason AS reason
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND $$THE_USER AND $$NOT_AI_DETAIL
                  AND $$TAIPEI_DAY = (SELECT max($$TAIPEI_DAY) FROM events
                    WHERE timestamp >= now() - INTERVAL 30 DAY AND $$NOT_AI_DETAIL AND $$THE_USER)
                ORDER BY timestamp ASC, uuid ASC LIMIT 300
                """,
            ),
        "user_chat_chars" to
            DashboardMetric(
                DashboardSource.USER,
                $$"""
                SELECT concat('h', hex(toString(properties.character_name))) AS key, properties.character_name AS character_name,
                  count() AS turns, countIf(is_error) AS fails,
                  formatDateTime(toTimeZone(max(timestamp), 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS last_at
                FROM posthog.ai_events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$THE_USER
                GROUP BY key, character_name ORDER BY max(timestamp) DESC LIMIT 50
                """,
            ),
        "user_chats" to
            DashboardMetric(
                DashboardSource.USER,
                $$"""
                SELECT toString(uuid) AS id, formatDateTime(toTimeZone(timestamp, 'Asia/Taipei'), '%Y-%m-%d %H:%i:%S') AS ts,
                  properties.character_name AS character_name, is_error,
                  substringUTF8(JSONExtractString(toString(input), -1, 'content'), 1, 1000) AS user_text,
                  lengthUTF8(JSONExtractString(toString(input), -1, 'content')) AS user_len,
                  substringUTF8(JSONExtractString(toString(output_choices), 1, 'content'), 1, 1500) AS reply_text,
                  lengthUTF8(JSONExtractString(toString(output_choices), 1, 'content')) AS reply_len,
                  count() OVER () AS total
                FROM posthog.ai_events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = '$ai_generation' AND $$THE_USER
                  AND concat('h', hex(toString(properties.character_name))) = {character}
                ORDER BY timestamp DESC, uuid DESC LIMIT 10 OFFSET {offset}
                """,
                pageSize = 10,
                needsCharacter = true,
            ),
        "screen_moves" to
            events(
                $$"""
                SELECT pair.1 AS from_screen, pair.2 AS to_screen, count() AS moves
                FROM (SELECT arrayJoin(arrayZip(arrayPushFront(steps, 'start'), arrayPushBack(steps, 'exit'))) AS pair
                  FROM (SELECT properties.$session_id AS sid,
                      arrayMap(x -> x.2, arraySort(x -> x.1, groupArray((timestamp, event)))) AS raw_steps,
                      arrayFilter((x, i) -> i = 1 OR x != raw_steps[i - 1], raw_steps, arrayEnumerate(raw_steps)) AS steps
                    FROM events WHERE timestamp >= now() - INTERVAL 30 DAY
                      AND event IN ('home_viewed', 'chat_room_viewed', 'me_viewed', 'login_modal_viewed', 'consent_modal_viewed',
                        'adult_verification_viewed', 'not_found_viewed', 'error_screen_viewed')
                      AND properties.$session_id IS NOT NULL
                    GROUP BY sid))
                GROUP BY from_screen, to_screen ORDER BY moves DESC LIMIT 200
                """,
            ),
        "feedback_summary" to
            events(
                """
                SELECT countIf(event = 'exit_feedback_viewed') AS viewed, countIf(event = 'exit_feedback_submitted') AS submitted,
                  if(viewed = 0, NULL, round(submitted / viewed * 100, 1)) AS rate_pct,
                  if(submitted = 0, NULL, round(avgIf(toFloat(properties.score), event = 'exit_feedback_submitted'), 1)) AS avg_score
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event IN ('exit_feedback_viewed', 'exit_feedback_submitted')
                """,
            ),
        "feedback_list" to
            events(
                """
                SELECT formatDateTime(toTimeZone(timestamp, 'Asia/Taipei'), '%Y-%m-%d %H:%i') AS ts, distinct_id AS account_id,
                  properties.character_name AS character_name, properties.turns AS turns, properties.score AS score,
                  properties.comment AS comment
                FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND event = 'exit_feedback_submitted'
                ORDER BY timestamp DESC LIMIT 100
                """,
            ),
        "funnel_chat" to events(funnel("home_viewed", "chat_room_viewed", "message_send_clicked", "message_reply_completed")),
        "funnel_login" to events(funnel("home_viewed", "login_modal_viewed", "login_succeeded")),
        "funnel_consent" to events(funnel("consent_modal_viewed", "consent_checked", "consent_agree_clicked")),
        "funnel_adult" to events(funnel("adult_verification_viewed", "adult_verification_submit_clicked")),
        "funnel_login_modal" to events(funnel("login_modal_viewed", "login_provider_clicked", "login_succeeded")),
    )
