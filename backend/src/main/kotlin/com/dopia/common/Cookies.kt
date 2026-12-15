package com.dopia.common

import com.dopia.config.AppProperties
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpHeaders
import org.springframework.http.ResponseCookie
import org.springframework.stereotype.Component
import java.time.Duration

/** Cookie names and attributes from ACCOUNT 4-2-1. */
@Component
class Cookies(
    private val properties: AppProperties,
) {
    companion object {
        const val GUEST = "guest_id"
        const val SESSION = "session"
        const val LOGIN_STATE = "login_state"
        const val LOGIN_STATE_PATH = "/api/v1/account/auth/"
        const val ADMIN_SESSION = "admin_session"
        const val ADMIN_SESSION_PATH = "/api/v1/admin/"
    }

    fun read(
        request: HttpServletRequest,
        name: String,
    ): String? =
        request.cookies
            ?.firstOrNull { it.name == name }
            ?.value
            ?.takeIf { it.isNotEmpty() }

    fun setGuest(
        response: HttpServletResponse,
        value: String,
    ) = add(response, GUEST, value, Duration.ofDays(365))

    fun clearGuest(response: HttpServletResponse) = add(response, GUEST, "", Duration.ZERO)

    fun setSession(
        response: HttpServletResponse,
        value: String,
    ) = add(response, SESSION, value, properties.session.ttl)

    fun clearSession(response: HttpServletResponse) = add(response, SESSION, "", Duration.ZERO)

    /** Login progress cookie: 10 minutes, scoped to the auth path. */
    fun setLoginState(
        response: HttpServletResponse,
        value: String,
    ) = add(response, LOGIN_STATE, value, Duration.ofMinutes(10), LOGIN_STATE_PATH, withDomain = false)

    fun clearLoginState(response: HttpServletResponse) = add(response, LOGIN_STATE, "", Duration.ZERO, LOGIN_STATE_PATH, withDomain = false)

    /** Admin login, apart from the service session: sent only to the admin API (CHAT BE 5-1-1). */
    fun setAdminSession(
        response: HttpServletResponse,
        value: String,
        maxAge: Duration,
    ) = add(response, ADMIN_SESSION, value, maxAge, ADMIN_SESSION_PATH, withDomain = false)

    fun clearAdminSession(response: HttpServletResponse) =
        add(response, ADMIN_SESSION, "", Duration.ZERO, ADMIN_SESSION_PATH, withDomain = false)

    private fun add(
        response: HttpServletResponse,
        name: String,
        value: String,
        maxAge: Duration,
        path: String = "/",
        withDomain: Boolean = true,
    ) {
        val cookie =
            ResponseCookie
                .from(name, value)
                .path(path)
                .httpOnly(true)
                .secure(properties.cookie.secure)
                .sameSite("Lax")
                .maxAge(maxAge)
                .apply { if (withDomain && properties.cookie.domain.isNotBlank()) domain(properties.cookie.domain) }
                .build()
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString())
    }
}
