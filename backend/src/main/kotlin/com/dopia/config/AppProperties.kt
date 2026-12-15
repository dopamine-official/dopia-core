package com.dopia.config

import org.springframework.boot.context.properties.ConfigurationProperties
import java.time.Duration

/** Operator settings. Values come from environment variables; see application.yml. */
@ConfigurationProperties(prefix = "app")
data class AppProperties(
    val instanceId: String = "local",
    val regionProfile: String = "development",
    val cookie: Cookie = Cookie(),
    val session: Session = Session(),
    val photo: Photo = Photo(),
    val storage: Storage = Storage(),
    val ai: Ai = Ai(),
    val turns: Turns = Turns(),
    val home: Home = Home(),
    val oauth: OAuth = OAuth(),
    val posthog: PostHog = PostHog(),
    val character: Character = Character(),
    val credits: Credits = Credits(),
    val admin: Admin = Admin(),
    val dashboard: Dashboard = Dashboard(),
) {
    /** CHAT 6-3. */
    data class Admin(
        /** Google addresses that may sign in to /admin; see Admins. */
        val emails: String = "",
    )

    /** Where the admin dashboard reads its metrics (CHAT BE 4-2-13, 6). A missing value fails only its metrics. */
    data class Dashboard(
        val posthogApiHost: String = "https://us.posthog.com",
        /** A personal API key with query read access to both projects. */
        val posthogPersonalApiKey: String = "",
        val posthogDevProjectId: String = "",
        val posthogProdProjectId: String = "",
        /** The whole service account key JSON; it needs BigQuery read and job access. */
        val gcpServiceAccountJson: String = "",
        /** The project BigQuery runs the query in. */
        val gcpBillingProjectId: String = "",
        val gcpBillingTable: String = "project-9adb5d79-50fa-4c83-839.billing_export.gcp_billing_export_v1_01E0A0_59ACD9_E295F5",
        val bigqueryHost: String = "https://bigquery.googleapis.com",
        val timeout: Duration = Duration.ofSeconds(60),
    )

    data class Cookie(
        val secure: Boolean = true,
        val domain: String = "",
    )

    data class Session(
        val ttl: Duration = Duration.ofDays(30),
    )

    data class Photo(
        val maxBytes: Long = 4L * 1024 * 1024,
        /** Side of the square a profile photo is stored as, at most. */
        val maxPx: Int = 512,
    )

    data class Storage(
        /** local or r2 */
        val mode: String = "local",
        val localDir: String = "./data/photos",
        val publicBaseUrl: String = "/files",
        /** Cloudflare R2 (S3 compatible) */
        val r2AccountId: String = "",
        val r2AccessKeyId: String = "",
        val r2SecretAccessKey: String = "",
        val r2Bucket: String = "",
        /** Public origin of the bucket, e.g. https://pub-xxxx.r2.dev or a custom domain. */
        val r2PublicBaseUrl: String = "",
    )

    data class Ai(
        val mode: String = "stub",
        val baseUrl: String = "http://127.0.0.1:8100",
        val timeout: Duration = Duration.ofSeconds(100),
    )

    data class Turns(
        val maxConcurrent: Int = 64,
        val heartbeat: Duration = Duration.ofSeconds(5),
        val lostAfter: Duration = Duration.ofSeconds(45),
    )

    /** Server events (TRACKING-PLAN 8). Off when apiKey is blank. */
    data class PostHog(
        val apiKey: String = "",
        val host: String = "https://us.i.posthog.com",
        val release: String = "local",
    )

    /** CHARACTER 6-3. */
    data class Character(
        val imageMaxBytes: Long = 4L * 1024 * 1024,
        /** Width x height a received image may have; checked from the header before decoding. */
        val imageMaxPixels: Long = 25_000_000,
        val thumbnailMaxPx: Int = 1024,
        val imageMaxPx: Int = 2048,
        val imageMaxCount: Int = 100,
        /** At most 15, the characters_prologue_images CHECK. */
        val prologueImageMaxCount: Int = 5,
        /** Same value as the characters_adult_age CHECK. */
        val adultMinAge: Int = 20,
        /** Accounts that may make characters; see CharacterCreators. */
        val creators: String = "",
    )

    /** PAYMENT 6-2 and CHAT 6-3. */
    data class Credits(
        /** Free credits a new member gets; 0 gives none. */
        val signup: Int = 1000,
        /** Free credits one day's attendance gives; 0 gives none. */
        val attendance: Int = 100,
        /** Days a free grant lasts. */
        val freeValidDays: Int = 30,
    )

    data class Home(
        val cacheTtl: Duration = Duration.ofSeconds(60),
        /** Cards a section shows at most; the rest wait for paging or recommendations. */
        val sectionMaxCards: Int = 20,
    )

    data class OAuth(
        /** Origin the browser uses to reach this API (callbacks are registered under it). */
        val redirectBaseUrl: String = "http://127.0.0.1:3000",
        /** Origin of the web app for post-login redirects. */
        val webBaseUrl: String = "http://127.0.0.1:3000",
        /** HMAC key for the login_state cookie. */
        val stateKey: String = "dev-only-login-state-key",
        val google: Google = Google(),
    )

    data class Google(
        val clientId: String = "",
        val clientSecret: String = "",
        val authorizeUrl: String = "https://accounts.google.com/o/oauth2/v2/auth",
        val tokenUrl: String = "https://oauth2.googleapis.com/token",
        val jwksUrl: String = "https://www.googleapis.com/oauth2/v3/certs",
    )
}
