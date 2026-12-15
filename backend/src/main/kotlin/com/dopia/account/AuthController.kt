package com.dopia.account

import com.dopia.chat.Admins
import com.dopia.common.ApiException
import com.dopia.common.AppEvents
import com.dopia.common.Cookies
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.slf4j.LoggerFactory
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** Login start and provider callbacks (ACCOUNT 4-2-3). Results travel by redirect, never JSON. */
@RestController
@RequestMapping("/api/v1/account/auth")
class AuthController(
    private val oauth: OAuthService,
    private val accounts: AccountService,
    private val cookies: Cookies,
    private val events: AppEvents,
    private val admins: Admins,
) {
    private val log = LoggerFactory.getLogger(AuthController::class.java)

    @GetMapping("/{provider}/start")
    fun start(
        @PathVariable provider: String,
        @RequestParam("return_to", required = false) returnToParam: String?,
        @RequestParam(required = false) locale: String?,
        request: HttpServletRequest,
        response: HttpServletResponse,
    ): ResponseEntity<Void> {
        if (!oauth.isProvider(provider)) throw ApiException("provider_not_found", HttpStatus.NOT_FOUND, message = "unknown provider")
        val returnTo = oauth.safeReturnTo(returnToParam)
        val current = accounts.identifyOrNull(request)
        if (current != null && !current.isGuest) return redirect(HttpStatus.FOUND, oauth.webUrl(returnTo))
        if (!oauth.isConfigured()) {
            log.warn("google login requested but not configured")
            return redirect(HttpStatus.FOUND, oauth.loginModalUrl(returnTo, failed = true))
        }
        val state = oauth.newState(returnTo, current?.id, locale)
        cookies.setLoginState(response, oauth.sign(state))
        return redirect(HttpStatus.FOUND, oauth.authorizeUrl(state.state))
    }

    /** Admin login, apart from the service: no account, no service session (CHAT BE 4-2-11). */
    @GetMapping("/google/admin/start")
    fun adminStart(response: HttpServletResponse): ResponseEntity<Void> {
        if (!oauth.isConfigured()) return redirect(HttpStatus.FOUND, oauth.webUrl(ADMIN_PAGE))
        val state = oauth.newState(ADMIN_PAGE, null, null, admin = true)
        cookies.setLoginState(response, oauth.sign(state))
        return redirect(HttpStatus.FOUND, oauth.authorizeUrl(state.state, selectAccount = true))
    }

    @GetMapping("/google/callback")
    fun googleCallback(
        @RequestParam(required = false) code: String?,
        @RequestParam(required = false) state: String?,
        @RequestParam(required = false) error: String?,
        request: HttpServletRequest,
        response: HttpServletResponse,
    ): ResponseEntity<Void> {
        val provider = OAuthService.PROVIDER
        val status = HttpStatus.FOUND
        cookies.clearLoginState(response)
        // Recorded under the guest that started the login; with no guest there is no one to record.
        val visitor = { guest: java.util.UUID? -> guest ?: accounts.identifyOrNull(request)?.id }
        val saved =
            try {
                oauth.verify(cookies.read(request, Cookies.LOGIN_STATE))
            } catch (failure: LoginFailed) {
                log.info("{} login state rejected: {}", provider, failure.message)
                visitor(null)?.let { loginFailed(it, provider, "state_mismatch") }
                return redirect(status, oauth.loginModalUrl("/", failed = true))
            }
        if (saved.admin) return adminCallback(code, state, error, saved, response)
        if (error != null) {
            visitor(saved.guestAccountId)?.let {
                events.record(it, "server_login_cancelled", mapOf("provider" to provider))
            }
            return redirect(status, oauth.loginModalUrl(saved.returnTo, failed = false))
        }
        var stage = "state_mismatch"
        try {
            if (state != saved.state) throw LoginFailed("state mismatch")
            stage = "token_invalid"
            if (code.isNullOrBlank()) throw LoginFailed("code missing")
            val profile = oauth.exchange(code)
            stage = "transaction_failed"
            accounts.completeLogin(profile, saved.guestAccountId, response, saved.locale)
        } catch (failure: Exception) {
            log.warn("{} login failed: {}", provider, failure.message)
            visitor(saved.guestAccountId)?.let { loginFailed(it, provider, stage) }
            return redirect(status, oauth.loginModalUrl(saved.returnTo, failed = true))
        }
        return redirect(status, oauth.webUrl(saved.returnTo))
    }

    /** An admin address gets the admin session; any other account is turned away (CHAT BE 4-2-11). */
    private fun adminCallback(
        code: String?,
        state: String?,
        error: String?,
        saved: LoginState,
        response: HttpServletResponse,
    ): ResponseEntity<Void> {
        if (error != null) return redirect(HttpStatus.FOUND, oauth.webUrl(ADMIN_PAGE))
        val profile =
            try {
                if (state != saved.state) throw LoginFailed("state mismatch")
                if (code.isNullOrBlank()) throw LoginFailed("code missing")
                oauth.exchange(code)
            } catch (failure: Exception) {
                log.warn("admin login failed: {}", failure.message)
                return redirect(HttpStatus.FOUND, oauth.webUrl(ADMIN_PAGE))
            }
        if (!admins.isAdmin(profile.email, profile.emailVerified)) {
            log.info("admin login refused")
            return redirect(HttpStatus.FOUND, oauth.webUrl("$ADMIN_PAGE?denied=1"))
        }
        admins.startSession(profile.email!!, response)
        return redirect(HttpStatus.FOUND, oauth.webUrl(ADMIN_PAGE))
    }

    /** `server_login_failed` (TRACKING-PLAN 8-1-3). */
    private fun loginFailed(
        accountId: java.util.UUID,
        provider: String,
        reason: String,
    ) = events.record(accountId, "server_login_failed", mapOf("provider" to provider, "reason" to reason))

    private fun redirect(
        status: HttpStatus,
        location: String,
    ): ResponseEntity<Void> =
        ResponseEntity
            .status(status)
            .header(HttpHeaders.LOCATION, location)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .build()

    companion object {
        private const val ADMIN_PAGE = "/admin"
    }
}
