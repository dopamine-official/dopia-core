package com.dopia.payment

import com.dopia.common.ApiException
import com.dopia.common.Identity
import com.dopia.config.AppProperties
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Component
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * Credits (DOMAIN/PAYMENT/BE). A grant is one lot of credits with its own kind and expiry; a
 * charge records which lots it used, so a refund puts the credits back where they came from.
 * [grantSignup], [charge] and [refund] join the caller's transaction.
 */
@Component
class Credits(
    private val jdbc: JdbcClient,
    properties: AppProperties,
) {
    private val settings = properties.credits

    /** What one reply costs. Shortcut: one price for every model, per-model prices when members pick a model. */
    val turnCost: Int get() = settings.perTurn

    private val usable = "remaining > 0 AND (expires_at IS NULL OR expires_at > now())"

    // Charges and refunds lock lots in this one order, so two of them never wait on each other.
    private val order = "ORDER BY kind = 'paid', expires_at NULLS LAST, created_at, id FOR UPDATE"

    /** 4-1-2: the free credits a new member starts with. */
    fun grantSignup(accountId: UUID) {
        if (settings.signup <= 0) return
        jdbc
            .sql(
                "INSERT INTO credit_grants (account_id, kind, source, amount, remaining, expires_at) " +
                    "VALUES (:account, 'free', 'signup', :amount, :amount, now() + make_interval(days => :days))",
            ).param("account", accountId)
            .param("amount", settings.signup)
            .param("days", settings.freeValidDays)
            .update()
    }

    /** 4-1-3 */
    fun balance(accountId: UUID): Int =
        jdbc
            .sql("SELECT coalesce(sum(remaining), 0) FROM credit_grants WHERE account_id = :account AND $usable")
            .param("account", accountId)
            .query(Int::class.java)
            .single()

    /**
     * 4-1-4: takes [amount] from the account's lots, free ones first and the soonest to expire
     * first, and records it as charge [chargeId]. Nothing is taken when the balance is short.
     */
    fun charge(
        chargeId: UUID,
        accountId: UUID,
        turnId: UUID,
        amount: Int,
    ) {
        val lots =
            jdbc
                .sql(
                    "SELECT id, remaining FROM credit_grants WHERE account_id = :account AND $usable " +
                        order,
                ).param("account", accountId)
                .query { rs, _ -> rs.getObject("id", UUID::class.java) to rs.getInt("remaining") }
                .list()
        if (lots.sumOf { it.second } < amount) {
            throw ApiException("insufficient_credits", HttpStatus.PAYMENT_REQUIRED, message = "not enough credits")
        }
        jdbc
            .sql("INSERT INTO credit_charges (id, account_id, turn_id, amount) VALUES (:id, :account, :turn, :amount)")
            .param("id", chargeId)
            .param("account", accountId)
            .param("turn", turnId)
            .param("amount", amount)
            .update()
        var left = amount
        for ((grantId, remaining) in lots) {
            if (left == 0) break
            val used = minOf(left, remaining)
            jdbc
                .sql("UPDATE credit_grants SET remaining = remaining - :used WHERE id = :id")
                .param("used", used)
                .param("id", grantId)
                .update()
            jdbc
                .sql("INSERT INTO credit_charge_parts (charge_id, grant_id, amount) VALUES (:charge, :grant, :used)")
                .param("charge", chargeId)
                .param("grant", grantId)
                .param("used", used)
                .update()
            left -= used
        }
    }

    /** 4-1-5: puts a charge back into the lots it came from, once. */
    fun refund(chargeId: UUID) {
        val first =
            jdbc
                .sql("UPDATE credit_charges SET refunded_at = now() WHERE id = :id AND refunded_at IS NULL")
                .param("id", chargeId)
                .update() == 1
        if (!first) return
        jdbc
            .sql("SELECT id FROM credit_grants WHERE id IN (SELECT grant_id FROM credit_charge_parts WHERE charge_id = :id) $order")
            .param("id", chargeId)
            .query(UUID::class.java)
            .list()
        jdbc
            .sql(
                "UPDATE credit_grants g SET remaining = g.remaining + p.amount " +
                    "FROM credit_charge_parts p WHERE p.charge_id = :id AND g.id = p.grant_id",
            ).param("id", chargeId)
            .update()
    }
}

data class BalanceResponse(
    val balance: Int,
)

@RestController
class CreditsController(
    private val credits: Credits,
) {
    /** 4-2-2 */
    @GetMapping("/api/v1/credits")
    fun balance(identity: Identity): BalanceResponse = BalanceResponse(credits.balance(identity.accountId))
}
