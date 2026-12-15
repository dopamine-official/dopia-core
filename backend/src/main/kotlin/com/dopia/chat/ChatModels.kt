package com.dopia.chat

import com.dopia.account.OAuthService
import com.dopia.common.ApiException
import com.dopia.common.Cookies
import com.dopia.common.FieldError
import com.dopia.config.AppProperties
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.time.Duration
import java.time.Instant

/** A row of `chat_models` (CHAT BE 3-2-7). */
data class ChatModelRow(
    val id: String,
    val displayName: String,
    val provider: String,
    val creditsPerTurn: Int,
    val enabled: Boolean,
    val isDefault: Boolean,
)

/**
 * The models members pick from. Rows are read on every request, so a change an admin makes
 * applies from the next one without a deploy.
 */
@Component
class ChatModels(
    private val jdbc: JdbcClient,
    private val tx: TransactionTemplate,
) {
    private val columns = "id, display_name, provider, credits_per_turn, enabled, is_default"

    private fun read(order: String): List<ChatModelRow> =
        jdbc
            .sql("SELECT $columns FROM chat_models $order")
            .query { rs, _ ->
                ChatModelRow(
                    rs.getString("id"),
                    rs.getString("display_name"),
                    rs.getString("provider"),
                    rs.getInt("credits_per_turn"),
                    rs.getBoolean("enabled"),
                    rs.getBoolean("is_default"),
                )
            }.list()

    fun all(): List<ChatModelRow> = read("ORDER BY position, id")

    /** The model a room generates with: the one its member picked, or the default. */
    fun of(room: RoomRow): ChatModelRow =
        all().let { models ->
            models.firstOrNull { it.id == room.modelId }
                ?: models.first { it.isDefault }
        }

    fun disabled() = ApiException("model_disabled", HttpStatus.CONFLICT, message = "the room's model is turned off")

    /** 4-2-11: only the fields sent change. */
    fun update(
        id: String,
        name: String?,
        creditsPerTurn: Int?,
        enabled: Boolean?,
        makeDefault: Boolean,
    ) {
        tx.executeWithoutResult {
            // Every row, so two admins changing the default at once wait for each other.
            val model =
                read("ORDER BY id FOR UPDATE").firstOrNull { it.id == id }
                    ?: throw ApiException("not_found", HttpStatus.NOT_FOUND, message = "not found")
            val on = enabled ?: model.enabled
            if (!on && (model.isDefault || makeDefault)) {
                throw ApiException("default_model_must_be_enabled", HttpStatus.CONFLICT, message = "the default model stays on")
            }
            if (makeDefault && !model.isDefault) jdbc.sql("UPDATE chat_models SET is_default = false WHERE is_default").update()
            jdbc
                .sql(
                    "UPDATE chat_models SET display_name = :name, credits_per_turn = :credits, enabled = :enabled, " +
                        "is_default = :default, updated_at = now() WHERE id = :id",
                ).param("name", name ?: model.displayName)
                .param("credits", creditsPerTurn ?: model.creditsPerTurn)
                .param("enabled", on)
                .param("default", model.isDefault || makeDefault)
                .param("id", id)
                .update()
        }
    }
}

/**
 * Who may change the models: whoever holds an admin session, issued after a Google login with an
 * address in `app.admin.emails` (ADMIN_EMAILS, separated by commas). Nobody when it is empty.
 * The service account and session play no part (CHAT BE 5-1-1).
 */
@Component
class Admins(
    properties: AppProperties,
    private val oauth: OAuthService,
    private val cookies: Cookies,
) {
    /** Tests set it directly. */
    @Volatile
    var emails: Set<String> =
        properties.admin.emails
            .split(",")
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .toSet()

    fun isAdmin(
        email: String?,
        verified: Boolean,
    ) = verified && email != null && email.lowercase() in emails

    /** The admin session cookie: the signed address and when it ends. */
    fun startSession(
        email: String,
        response: HttpServletResponse,
        now: Instant = Instant.now(),
    ) {
        val token = oauth.seal("${email.lowercase()}|${now.plus(SESSION).epochSecond}")
        cookies.setAdminSession(response, token, SESSION)
    }

    /** Anyone else is told the page does not exist (CHAT BE 5-1-1). */
    fun require(request: HttpServletRequest) {
        val (email, expires) =
            oauth.unseal(cookies.read(request, Cookies.ADMIN_SESSION))?.split('|')?.takeIf { it.size == 2 } ?: throw notFound()
        val alive = (expires.toLongOrNull() ?: 0) > Instant.now().epochSecond
        if (!alive || email !in emails) throw notFound()
    }

    /** Ends the admin login at once; with none it is a no-op (CHAT BE 4-2-11). */
    fun endSession(response: HttpServletResponse) = cookies.clearAdminSession(response)

    private fun notFound() = ApiException("not_found", HttpStatus.NOT_FOUND, message = "not found")

    companion object {
        val SESSION: Duration = Duration.ofHours(2)
    }
}

data class AdminModel(
    val id: String,
    val name: String,
    val provider: String,
    val creditsPerTurn: Int,
    val enabled: Boolean,
    val isDefault: Boolean,
)

data class AdminModelsResponse(
    val models: List<AdminModel>,
)

data class AdminModelUpdate(
    val name: String? = null,
    val creditsPerTurn: Int? = null,
    val enabled: Boolean? = null,
    val isDefault: Boolean? = null,
)

@RestController
@RequestMapping("/api/v1/admin/chat-models")
class ChatModelAdminController(
    private val models: ChatModels,
    private val admins: Admins,
) {
    @GetMapping
    fun list(request: HttpServletRequest): AdminModelsResponse {
        admins.require(request)
        return AdminModelsResponse(
            models.all().map { AdminModel(it.id, it.displayName, it.provider, it.creditsPerTurn, it.enabled, it.isDefault) },
        )
    }

    @PatchMapping("/{model_id}")
    fun update(
        request: HttpServletRequest,
        @PathVariable("model_id") id: String,
        @RequestBody body: AdminModelUpdate,
    ): ResponseEntity<Void> {
        admins.require(request)
        val name = body.name?.filterNot { it.isISOControl() }?.trim()
        val errors =
            listOfNotNull(
                FieldError("name", "length").takeIf { name != null && textLength(name) !in 1..40 },
                FieldError("credits_per_turn", "range").takeIf { body.creditsPerTurn != null && body.creditsPerTurn !in 0..1000 },
                FieldError("is_default", "only_true").takeIf { body.isDefault == false },
                FieldError("body", "empty").takeIf { body == AdminModelUpdate() },
            )
        if (errors.isNotEmpty()) throw ApiException.invalidInput(*errors.toTypedArray())
        models.update(id, name, body.creditsPerTurn, body.enabled, body.isDefault == true)
        return ResponseEntity.noContent().build()
    }
}

@RestController
@RequestMapping("/api/v1/admin")
class AdminSessionController(
    private val admins: Admins,
) {
    @PostMapping("/logout")
    fun logout(response: HttpServletResponse): ResponseEntity<Void> {
        admins.endSession(response)
        return ResponseEntity.noContent().build()
    }
}
