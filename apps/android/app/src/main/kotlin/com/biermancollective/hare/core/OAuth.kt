package com.biermancollective.hare.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The native OAuth client hare-web registers (`NATIVE_CLIENT` in apps/web/src/lib/auth.ts):
 * public, authorization code with PKCE (S256), no client secret.
 */
object OAuthClient {
    const val CLIENT_ID = "hare-apple"
    const val CALLBACK_SCHEME = "hare"
    const val CALLBACK_HOST = "oauth"
    const val CALLBACK_PATH = "/callback"
    const val REDIRECT_URI = "hare://oauth/callback"
    val SCOPES = listOf("openid", "profile", "email", "offline_access")
}

/** A PKCE verifier and its S256 challenge (RFC 7636). */
data class PKCE(
    val verifier: String,
    val challenge: String,
) {
    companion object {
        private val secureRandom = SecureRandom()

        fun generate(): PKCE = fromVerifier(randomUrlSafe(32))

        fun fromVerifier(verifier: String): PKCE {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(verifier.toByteArray(StandardCharsets.US_ASCII))
            return PKCE(verifier = verifier, challenge = base64UrlEncode(digest))
        }

        fun randomUrlSafe(byteCount: Int): String {
            val bytes = ByteArray(byteCount)
            secureRandom.nextBytes(bytes)
            return base64UrlEncode(bytes)
        }

        internal fun base64UrlEncode(bytes: ByteArray): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}

/** Tokens from `/api/auth/oauth2/token`, persisted through [TokenStore]. */
@Serializable
data class TokenSet(
    val accessToken: String,
    val refreshToken: String? = null,
    val expiresAtEpochMs: Long,
) {
    /** Expired, or within 60 seconds of expiry. */
    fun isStale(nowEpochMs: Long = System.currentTimeMillis()): Boolean =
        expiresAtEpochMs - nowEpochMs < 60_000L
}

sealed class SignInError(message: String) : Exception(message) {
    data object StateMismatch : SignInError("The sign-in response did not match this request.")
    data class Denied(val reason: String) : SignInError("Sign-in was refused ($reason).")
    data object MissingCode : SignInError("The sign-in response had no authorization code.")
    data object NoPendingRequest : SignInError("No sign-in request was waiting for this callback.")
    data class TokenRequestFailed(val reason: String) : SignInError("Sign-in could not finish ($reason).")
    data object NotSignedIn : SignInError("Sign in first.")
}

/** URLs and requests of the authorization code + PKCE flow against hare-web. */
class OAuthFlow(baseUrlString: String) {
    val baseUrl: HttpUrl = baseUrlString.trimEnd('/').toHttpUrl()

    /** `resource` of every token request: the API's audience, so the access token is a JWT for `/api/v1`. */
    val resource: String = baseUrl.newBuilder()
        .addPathSegments("api/v1")
        .build()
        .toString()

    fun authorizeUrl(pkce: PKCE, state: String): String =
        baseUrl.newBuilder()
            .addPathSegments("api/auth/oauth2/authorize")
            .addQueryParameter("client_id", OAuthClient.CLIENT_ID)
            .addQueryParameter("response_type", "code")
            .addQueryParameter("redirect_uri", OAuthClient.REDIRECT_URI)
            .addQueryParameter("scope", OAuthClient.SCOPES.joinToString(" "))
            .addQueryParameter("state", state)
            .addQueryParameter("code_challenge", pkce.challenge)
            .addQueryParameter("code_challenge_method", "S256")
            .build()
            .toString()

    /** Extracts the authorization code from a callback URI after verifying `state` in constant time. */
    fun parseCode(callbackUri: String, expectedState: String): String {
        val uri = URI(callbackUri)
        if (!uri.scheme.equals(OAuthClient.CALLBACK_SCHEME, ignoreCase = true) ||
            !uri.host.equals(OAuthClient.CALLBACK_HOST, ignoreCase = true) ||
            uri.path != OAuthClient.CALLBACK_PATH
        ) {
            throw SignInError.StateMismatch
        }
        val params = parseQueryParams(uri.rawQuery)
        params["error"]?.let { throw SignInError.Denied(it) }
        val actualState = params["state"]
        if (actualState == null || !constantTimeEquals(actualState, expectedState)) {
            throw SignInError.StateMismatch
        }
        val code = params["code"]
        if (code.isNullOrEmpty()) {
            throw SignInError.MissingCode
        }
        return code
    }

    fun codeExchangeRequest(code: String, pkce: PKCE): Request =
        tokenRequest(
            mapOf(
                "grant_type" to "authorization_code",
                "code" to code,
                "redirect_uri" to OAuthClient.REDIRECT_URI,
                "code_verifier" to pkce.verifier,
            ),
        )

    fun refreshRequest(refreshToken: String): Request =
        tokenRequest(
            mapOf(
                "grant_type" to "refresh_token",
                "refresh_token" to refreshToken,
            ),
        )

    private fun tokenRequest(fields: Map<String, String>): Request {
        val all = fields.toMutableMap()
        all["client_id"] = OAuthClient.CLIENT_ID
        all["resource"] = resource
        val body = formEncode(all).toRequestBody(FORM_MEDIA_TYPE)
        val url = baseUrl.newBuilder()
            .addPathSegments("api/auth/oauth2/token")
            .build()
        return Request.Builder()
            .url(url)
            .post(body)
            .header("Accept", "application/json")
            .build()
    }

    @Serializable
    private data class TokenResponseBody(
        @SerialName("access_token") val accessToken: String,
        @SerialName("refresh_token") val refreshToken: String? = null,
        @SerialName("expires_in") val expiresIn: Double? = null,
    )

    companion object {
        private val FORM_MEDIA_TYPE = "application/x-www-form-urlencoded".toMediaType()

        fun parseTokens(jsonText: String, nowEpochMs: Long = System.currentTimeMillis()): TokenSet {
            val body = HareJson.decodeFromString(TokenResponseBody.serializer(), jsonText)
            val ttlMs = ((body.expiresIn ?: 3600.0) * 1000.0).toLong()
            return TokenSet(
                accessToken = body.accessToken,
                refreshToken = body.refreshToken,
                expiresAtEpochMs = nowEpochMs + ttlMs,
            )
        }

        /** `application/x-www-form-urlencoded`, escaping everything outside RFC 3986's unreserved set. */
        fun formEncode(fields: Map<String, String>): String =
            fields.entries
                .sortedBy { it.key }
                .joinToString("&") { (k, v) -> "${rfc3986Encode(k)}=${rfc3986Encode(v)}" }

        private fun rfc3986Encode(value: String): String {
            val bytes = value.toByteArray(StandardCharsets.UTF_8)
            val out = StringBuilder(bytes.size)
            for (b in bytes) {
                val c = b.toInt() and 0xFF
                val isUnreserved =
                    (c in 'A'.code..'Z'.code) ||
                        (c in 'a'.code..'z'.code) ||
                        (c in '0'.code..'9'.code) ||
                        c == '-'.code || c == '.'.code || c == '_'.code || c == '~'.code
                if (isUnreserved) {
                    out.append(c.toChar())
                } else {
                    out.append('%')
                    out.append(HEX[c ushr 4])
                    out.append(HEX[c and 0x0F])
                }
            }
            return out.toString()
        }

        private const val HEX = "0123456789ABCDEF"

        private fun parseQueryParams(rawQuery: String?): Map<String, String> {
            if (rawQuery.isNullOrEmpty()) return emptyMap()
            val result = mutableMapOf<String, String>()
            for (pair in rawQuery.split('&')) {
                val idx = pair.indexOf('=')
                if (idx <= 0) continue
                val key = URLDecoder.decode(pair.substring(0, idx), StandardCharsets.UTF_8.name())
                val value = URLDecoder.decode(pair.substring(idx + 1), StandardCharsets.UTF_8.name())
                result.putIfAbsent(key, value)
            }
            return result
        }

        fun constantTimeEquals(a: String, b: String): Boolean =
            MessageDigest.isEqual(
                a.toByteArray(StandardCharsets.UTF_8),
                b.toByteArray(StandardCharsets.UTF_8),
            )
    }
}
