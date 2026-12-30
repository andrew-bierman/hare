package com.biermancollective.hare.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

class ApiException(
    val status: Int,
    val error: String,
    override val message: String,
) : Exception(message)

/**
 * Talks to hare-web's `/api/v1` with Bearer tokens managed by [TokenStore].
 * Refreshes stale tokens proactively and retries once after a 401; a refused refresh signs out.
 * Never attaches the Bearer token to requests whose origin differs from [baseUrl].
 */
class ApiClient(
    baseUrlString: String,
    private val store: TokenStore,
    private val client: OkHttpClient = OkHttpClient(),
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    val flow: OAuthFlow = OAuthFlow(baseUrlString)
    val baseUrl: HttpUrl = flow.baseUrl

    private val refreshMutex = Mutex()
    @Volatile
    var onSessionInvalidated: (() -> Unit)? = null

    fun hasSession(): Boolean = store.load() != null

    suspend fun exchangeCode(code: String, pkce: PKCE): TokenSet {
        val tokens = performTokenRequest(flow.codeExchangeRequest(code, pkce))
        store.save(tokens)
        return tokens
    }

    fun signOut() {
        store.clear()
    }

    suspend fun me(): Me = get("me") { HareJson.decodeFromString(Me.serializer(), it) }

    suspend fun agents(orgId: String): List<Agent> =
        get("orgs/${escapePathSegment(orgId)}/agents") {
            HareJson.decodeFromString(AgentsResponse.serializer(), it).agents
        }

    suspend fun connectToken(orgId: String, agentId: String): ConnectToken =
        post(
            "orgs/${escapePathSegment(orgId)}/agents/${escapePathSegment(agentId)}/connect-token",
            body = null,
        ) { HareJson.decodeFromString(ConnectToken.serializer(), it) }

    /**
     * Fetches an arbitrary URL, attaching the Bearer token ONLY if the target matches [baseUrl]'s
     * scheme, host, and port.
     */
    suspend fun fetchUrl(url: HttpUrl): Pair<Int, String> {
        val request = if (isSameOrigin(url)) {
            sendAuthorized { token ->
                Request.Builder()
                    .url(url)
                    .get()
                    .header("Authorization", "Bearer $token")
                    .header("Accept", "application/json")
                    .build()
            }
        } else {
            val req = Request.Builder().url(url).get().build()
            execute(req)
        }
        return request
    }

    internal fun isSameOrigin(url: HttpUrl): Boolean =
        url.scheme.equals(baseUrl.scheme, ignoreCase = true) &&
            url.host.equals(baseUrl.host, ignoreCase = true) &&
            url.port == baseUrl.port

    private suspend fun <T> get(path: String, decode: (String) -> T): T {
        val (code, body) = sendAuthorized { token ->
            apiRequest(path, method = "GET", token = token, body = null)
        }
        if (code !in 200..299) throw toApiException(code, body)
        return decode(body)
    }

    private suspend fun <T> post(path: String, body: String?, decode: (String) -> T): T {
        val (code, responseBody) = sendAuthorized { token ->
            apiRequest(path, method = "POST", token = token, body = body)
        }
        if (code !in 200..299) throw toApiException(code, responseBody)
        return decode(responseBody)
    }

    private suspend fun sendAuthorized(buildRequest: (String) -> Request): Pair<Int, String> {
        val tokens = validTokens()
        val first = execute(buildRequest(tokens.accessToken))
        if (first.first != 401) return first
        val refreshed = refresh(expectedOldAccessToken = tokens.accessToken)
        return execute(buildRequest(refreshed.accessToken))
    }

    private fun apiRequest(path: String, method: String, token: String, body: String?): Request {
        val url = baseUrl.newBuilder()
            .addPathSegments("api/v1/$path")
            .build()
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
        if (isSameOrigin(url)) {
            builder.header("Authorization", "Bearer $token")
        }
        when (method) {
            "POST" -> builder.post((body ?: "").toRequestBody(JSON_MEDIA_TYPE))
            else -> builder.get()
        }
        return builder.build()
    }

    private suspend fun validTokens(): TokenSet {
        val tokens = store.load() ?: run {
            onSessionInvalidated?.invoke()
            throw SignInError.NotSignedIn
        }
        return if (tokens.isStale(clock())) {
            refresh(expectedOldAccessToken = tokens.accessToken)
        } else {
            tokens
        }
    }

    /** One refresh at a time; concurrent callers share the refreshed token. */
    private suspend fun refresh(expectedOldAccessToken: String): TokenSet =
        refreshMutex.withLock {
            val latest = store.load() ?: run {
                onSessionInvalidated?.invoke()
                throw SignInError.NotSignedIn
            }
            if (latest.accessToken != expectedOldAccessToken && !latest.isStale(clock())) {
                return@withLock latest
            }
            val refreshToken = latest.refreshToken ?: run {
                store.clear()
                onSessionInvalidated?.invoke()
                throw SignInError.NotSignedIn
            }
            try {
                val renewed = performTokenRequest(flow.refreshRequest(refreshToken))
                store.save(renewed)
                renewed
            } catch (e: SignInError) {
                store.clear()
                onSessionInvalidated?.invoke()
                throw if (e is SignInError.NotSignedIn) e else SignInError.NotSignedIn
            }
        }

    @Serializable
    private data class OAuthErrorBody(val error: String)

    private suspend fun performTokenRequest(request: Request): TokenSet {
        val (code, body) = execute(request)
        if (code != 200) {
            if (code >= 500 || code == 408 || code == 429) {
                throw toApiException(code, body)
            }
            val reason = try {
                HareJson.decodeFromString(OAuthErrorBody.serializer(), body).error
            } catch (_: Exception) {
                "HTTP $code"
            }
            throw SignInError.TokenRequestFailed(reason)
        }
        return OAuthFlow.parseTokens(body, nowEpochMs = clock())
    }

    private suspend fun execute(request: Request): Pair<Int, String> =
        withContext(Dispatchers.IO) {
            client.newCall(request).execute().use { response ->
                val code = response.code
                val body = response.body?.string() ?: ""
                code to body
            }
        }

    private fun toApiException(status: Int, body: String): ApiException {
        val parsed = try {
            HareJson.decodeFromString(ApiErrorBody.serializer(), body)
        } catch (_: Exception) {
            null
        }
        return ApiException(
            status = status,
            error = parsed?.error ?: "HTTP_$status",
            message = parsed?.message ?: "Request failed (HTTP $status)",
        )
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun escapePathSegment(segment: String): String =
            "http://example.com".toHttpUrl()
                .newBuilder()
                .addPathSegment(segment)
                .build()
                .encodedPathSegments
                .first()
    }
}
