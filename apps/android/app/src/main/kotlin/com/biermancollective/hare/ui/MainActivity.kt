package com.biermancollective.hare.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.biermancollective.hare.core.OAuthClient
import com.biermancollective.hare.ui.screens.AgentsChatScaffold
import com.biermancollective.hare.ui.screens.SignInScreen
import com.biermancollective.hare.ui.theme.HareTheme

class MainActivity : ComponentActivity() {
    private val viewModel: HareViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleIntent(intent)
        setContent {
            HareTheme {
                val uiState by viewModel.uiState.collectAsStateWithLifecycle()
                val chatState by viewModel.chatState.collectAsStateWithLifecycle()

                if (!uiState.isSignedIn) {
                    SignInScreen(
                        isSigningIn = uiState.isSigningIn,
                        errorMessage = uiState.authError,
                        onSignInClick = { viewModel.startSignIn(this) },
                    )
                } else {
                    AgentsChatScaffold(
                        orgs = uiState.orgs,
                        selectedOrg = uiState.selectedOrg,
                        agents = uiState.agents,
                        selectedAgent = uiState.selectedAgent,
                        chatState = chatState,
                        isRefreshing = uiState.isRefreshing,
                        errorMessage = uiState.agentsError,
                        onSelectOrg = viewModel::selectOrg,
                        onSelectAgent = viewModel::selectAgent,
                        onRefresh = viewModel::refresh,
                        onSignOut = viewModel::signOut,
                        onSend = viewModel::sendMessage,
                        onStop = viewModel::stopGenerating,
                        onRetry = viewModel::retryLastTurn,
                        onAnswerApproval = viewModel::answerApproval,
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme.equals(OAuthClient.CALLBACK_SCHEME, ignoreCase = true) &&
            data.host.equals(OAuthClient.CALLBACK_HOST, ignoreCase = true) &&
            data.path == OAuthClient.CALLBACK_PATH
        ) {
            intent.data = null
            viewModel.handleOAuthCallback(data)
        }
    }
}
