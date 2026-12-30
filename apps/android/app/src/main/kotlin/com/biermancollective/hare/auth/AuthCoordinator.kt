package com.biermancollective.hare.auth

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import com.biermancollective.hare.core.ApiClient
import com.biermancollective.hare.core.PKCE
import com.biermancollective.hare.core.SignInError

/**
 * Manages the single-use PKCE authorization request across the Custom Tab redirect.
 * Never logs authorization codes, tokens, or PKCE verifiers.
 */
class AuthCoordinator(
    context: Context,
    private val apiClient: ApiClient,
) {
    private val prefs = context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Volatile
    private var pendingInMemory: PendingAuth? = null

    private data class PendingAuth(val verifier: String, val state: String)

    /** Creates a fresh PKCE challenge + state and opens the authorize URL in a Custom Tab. */
    fun startSignIn(activityContext: Context): Result<Unit> {
        val pkce = PKCE.generate()
        val state = PKCE.randomUrlSafe(16)
        savePending(PendingAuth(verifier = pkce.verifier, state = state))
        val authorizeUrl = Uri.parse(apiClient.flow.authorizeUrl(pkce, state))
        return try {
            val intent = CustomTabsIntent.Builder().build()
            intent.launchUrl(activityContext, authorizeUrl)
            Result.success(Unit)
        } catch (e: ActivityNotFoundException) {
            consumePending()
            Result.failure(e)
        }
    }

    /**
     * Handles the `hare://oauth/callback` URI. Rejects callbacks when no pending request exists
     * and consumes the pending request on the first attempt so it is strictly single-use.
     */
    suspend fun handleCallback(callbackUri: Uri): Result<Unit> {
        val pending = consumePending()
            ?: return Result.failure(SignInError.NoPendingRequest)
        return try {
            val code = apiClient.flow.parseCode(callbackUri.toString(), expectedState = pending.state)
            val pkce = PKCE.fromVerifier(pending.verifier)
            apiClient.exchangeCode(code, pkce)
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    private fun savePending(pending: PendingAuth) {
        pendingInMemory = pending
        prefs.edit()
            .putString(KEY_VERIFIER, pending.verifier)
            .putString(KEY_STATE, pending.state)
            .apply()
    }

    private fun consumePending(): PendingAuth? {
        val inMem = pendingInMemory
        pendingInMemory = null
        val verifier = inMem?.verifier ?: prefs.getString(KEY_VERIFIER, null)
        val state = inMem?.state ?: prefs.getString(KEY_STATE, null)
        prefs.edit().clear().apply()
        if (verifier.isNullOrEmpty() || state.isNullOrEmpty()) return null
        return PendingAuth(verifier = verifier, state = state)
    }

    companion object {
        private const val PREFS_NAME = "hare_pending_oauth"
        private const val KEY_VERIFIER = "v"
        private const val KEY_STATE = "s"
    }
}
