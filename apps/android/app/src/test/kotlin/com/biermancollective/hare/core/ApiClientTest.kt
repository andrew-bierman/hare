package com.biermancollective.hare.core

import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var otherServer: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        otherServer = MockWebServer()
        otherServer.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        otherServer.shutdown()
    }

    @Test
    fun sendsBearerHeaderToConfiguredOrigin() = runTest {
        val now = 1_000_000L
        val store = InMemoryTokenStore(TokenSet("tok-1", "rt-1", now + 300_000L))
        val client = ApiClient(server.url("/").toString(), store, OkHttpClient(), clock = { now })

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"user":{"id":"u1","name":"Ada","email":"ada@example.com"},"orgs":[]}"""),
        )

        val me = client.me()
        assertEquals("u1", me.user.id)
        val req = server.takeRequest()
        assertEquals("/api/v1/me", req.path)
        assertEquals("Bearer tok-1", req.getHeader("Authorization"))
    }

    @Test
    fun retriesOnceAfter401WithRefreshedToken() = runTest {
        val now = 1_000_000L
        val store = InMemoryTokenStore(TokenSet("expired-tok", "rt-1", now + 300_000L))
        val client = ApiClient(server.url("/").toString(), store, OkHttpClient(), clock = { now })

        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"unauthorized","message":"expired"}"""))
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"access_token":"fresh-tok","refresh_token":"rt-2","expires_in":3600}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"user":{"id":"u1","name":"Ada","email":"ada@example.com"},"orgs":[]}"""),
        )

        val me = client.me()
        assertEquals("Ada", me.user.name)
        assertEquals("fresh-tok", store.load()?.accessToken)
        assertEquals("rt-2", store.load()?.refreshToken)

        val first = server.takeRequest()
        assertEquals("/api/v1/me", first.path)
        assertEquals("Bearer expired-tok", first.getHeader("Authorization"))

        val refreshReq = server.takeRequest()
        assertEquals("/api/auth/oauth2/token", refreshReq.path)
        val body = refreshReq.body.readUtf8()
        assertTrue(body.contains("grant_type=refresh_token"))
        assertTrue(body.contains("refresh_token=rt-1"))
        assertTrue(body.contains("client_id=hare-apple"))

        val retry = server.takeRequest()
        assertEquals("/api/v1/me", retry.path)
        assertEquals("Bearer fresh-tok", retry.getHeader("Authorization"))
    }

    @Test
    fun refreshFailureSignsOut() = runTest {
        val now = 1_000_000L
        val store = InMemoryTokenStore(TokenSet("tok-1", "rt-bad", now + 300_000L))
        val client = ApiClient(server.url("/").toString(), store, OkHttpClient(), clock = { now })
        var invalidated = false
        client.onSessionInvalidated = { invalidated = true }

        server.enqueue(MockResponse().setResponseCode(401).setBody("{}"))
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":"invalid_grant"}"""))

        var threwNotSignedIn = false
        try {
            client.me()
        } catch (_: SignInError.NotSignedIn) {
            threwNotSignedIn = true
        }
        assertTrue(threwNotSignedIn)
        assertTrue(invalidated)
        assertNull(store.load())
    }

    @Test
    fun redirectToAnotherOriginDoesNotCarryTheBearer() = runTest {
        val now = 1_000_000L
        val store = InMemoryTokenStore(TokenSet("secret-tok", "rt-1", now + 300_000L))
        val client = ApiClient(server.url("/").toString(), store, OkHttpClient(), clock = { now })

        server.enqueue(
            MockResponse().setResponseCode(307).setHeader("Location", otherServer.url("/api/v1/me").toString()),
        )
        otherServer.enqueue(MockResponse().setResponseCode(404).setBody("{}"))
        var failed = false
        try {
            client.me()
        } catch (_: ApiException) {
            failed = true
        }
        assertTrue(failed)
        assertEquals("Bearer secret-tok", server.takeRequest().getHeader("Authorization"))
        assertNull(otherServer.takeRequest().getHeader("Authorization"))
    }
}
