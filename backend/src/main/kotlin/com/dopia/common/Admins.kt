package com.dopia.common

import com.dopia.config.AppProperties
import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component
import java.security.MessageDigest

/**
 * Who may call the admin endpoints: the admin app, which sends `app.admin.api_key` (ADMIN_API_KEY) as a
 * bearer token. Nobody when it is empty. The service account and session play no part (CHAT BE 5-1-1).
 */
@Component
class Admins(
    properties: AppProperties,
) {
    /** Tests set it directly. */
    @Volatile
    var apiKey: String = properties.admin.apiKey

    /** Anyone else is told the page does not exist (CHAT BE 5-1-1). */
    fun require(request: HttpServletRequest) {
        val key = apiKey
        val sent = request.getHeader("Authorization")?.takeIf { it.startsWith(BEARER) }?.substring(BEARER.length)
        // Compared in constant time, so the answer's timing says nothing about the key.
        if (key.isBlank() || sent == null || !MessageDigest.isEqual(sent.toByteArray(), key.toByteArray())) {
            throw ApiException("not_found", HttpStatus.NOT_FOUND, message = "not found")
        }
    }

    private companion object {
        const val BEARER = "Bearer "
    }
}
