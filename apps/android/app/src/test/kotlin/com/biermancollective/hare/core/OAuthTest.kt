package com.biermancollective.hare.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OAuthTest {
    @Test
    fun pkceMatchesRfc7636AppendixB() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        val expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        val pkce = PKCE.fromVerifier(verifier)
        assertEquals(verifier, pkce.verifier)
        assertEquals(expectedChallenge, pkce.challenge)
    }

    @Test
    fun authorizeUrlHasExpectedParameters() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        val pkce = PKCE.fromVerifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        val url = flow.authorizeUrl(pkce, state = "state-123")
        assertTrue(url.startsWith("https://hare.biermancollective.com/api/auth/oauth2/authorize?"))
        assertTrue(url.contains("client_id=hare-apple"))
        assertTrue(url.contains("response_type=code"))
        assertTrue(url.contains("redirect_uri=hare%3A%2F%2Foauth%2Fcallback"))
        assertTrue(url.contains("state=state-123"))
        assertTrue(url.contains("code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"))
        assertTrue(url.contains("code_challenge_method=S256"))
        assertTrue(url.contains("openid"))
        assertTrue(url.contains("offline_access"))
    }

    @Test
    fun parseCodeAcceptsValidCallback() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        val code = flow.parseCode("hare://oauth/callback?code=abc123&state=xyz", expectedState = "xyz")
        assertEquals("abc123", code)
    }

    @Test(expected = SignInError.StateMismatch::class)
    fun parseCodeRejectsStateMismatch() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        flow.parseCode("hare://oauth/callback?code=abc123&state=wrong", expectedState = "xyz")
    }

    @Test(expected = SignInError.StateMismatch::class)
    fun parseCodeRejectsWrongHostOrPath() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        flow.parseCode("hare://other/callback?code=abc123&state=xyz", expectedState = "xyz")
    }

    @Test(expected = SignInError.Denied::class)
    fun parseCodeThrowsDeniedOnErrorParam() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        flow.parseCode("hare://oauth/callback?error=access_denied&state=xyz", expectedState = "xyz")
    }

    @Test(expected = SignInError.MissingCode::class)
    fun parseCodeThrowsMissingCode() {
        val flow = OAuthFlow("https://hare.biermancollective.com")
        flow.parseCode("hare://oauth/callback?state=xyz", expectedState = "xyz")
    }

    @Test
    fun formEncodeEscapesRfc3986ReservedCharacters() {
        val encoded = OAuthFlow.formEncode(
            mapOf(
                "b" to "hello world/a+b",
                "a" to "ok-._~",
            ),
        )
        assertEquals("a=ok-._~&b=hello%20world%2Fa%2Bb", encoded)
    }

    @Test
    fun parseTokensAndStaleness() {
        val now = 1_000_000L
        val json = """{"access_token":"at","refresh_token":"rt","expires_in":120}"""
        val tokens = OAuthFlow.parseTokens(json, nowEpochMs = now)
        assertEquals("at", tokens.accessToken)
        assertEquals("rt", tokens.refreshToken)
        assertEquals(now + 120_000L, tokens.expiresAtEpochMs)
        assertFalse(tokens.isStale(now))
        assertFalse(tokens.isStale(now + 59_000L))
        assertTrue(tokens.isStale(now + 61_000L))
    }
}
