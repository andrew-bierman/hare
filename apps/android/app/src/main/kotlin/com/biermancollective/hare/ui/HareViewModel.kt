package com.biermancollective.hare.ui

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.biermancollective.hare.BuildConfig
import com.biermancollective.hare.auth.AuthCoordinator
import com.biermancollective.hare.auth.KeystoreTokenStore
import com.biermancollective.hare.core.Agent
import com.biermancollective.hare.core.ApiClient
import com.biermancollective.hare.core.ChatSession
import com.biermancollective.hare.core.ChatState
import com.biermancollective.hare.core.OkHttpChatSocket
import com.biermancollective.hare.core.Org
import com.biermancollective.hare.core.SignInError
import com.biermancollective.hare.core.UIPart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

data class AppUiState(
    val isSignedIn: Boolean = false,
    val isSigningIn: Boolean = false,
    val authError: String? = null,
    val orgs: List<Org> = emptyList(),
    val selectedOrg: Org? = null,
    val agents: List<Agent> = emptyList(),
    val selectedAgent: Agent? = null,
    val isRefreshing: Boolean = false,
    val agentsError: String? = null,
)

class HareViewModel(application: Application) : AndroidViewModel(application) {
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .pingInterval(30, TimeUnit.SECONDS)
        .build()

    private val tokenStore = KeystoreTokenStore(application)
    private val apiClient = ApiClient(
        baseUrlString = BuildConfig.HARE_BASE_URL,
        store = tokenStore,
        client = httpClient,
    )
    private val authCoordinator = AuthCoordinator(application, apiClient)

    private val _uiState = MutableStateFlow(AppUiState(isSignedIn = apiClient.hasSession()))
    val uiState: StateFlow<AppUiState> = _uiState.asStateFlow()

    private val _chatState = MutableStateFlow(ChatState())
    val chatState: StateFlow<ChatState> = _chatState.asStateFlow()

    private var chatSession: ChatSession? = null
    private var chatRunJob: Job? = null
    private var chatCollectJob: Job? = null

    init {
        apiClient.onSessionInvalidated = {
            viewModelScope.launch { clearSession() }
        }
        if (_uiState.value.isSignedIn) {
            loadMeAndAgents()
        }
    }

    fun startSignIn(activityContext: Context) {
        _uiState.update { it.copy(isSigningIn = true, authError = null) }
        val result = authCoordinator.startSignIn(activityContext)
        result.onFailure { err ->
            _uiState.update {
                it.copy(isSigningIn = false, authError = err.message ?: "Could not open browser.")
            }
        }
    }

    fun handleOAuthCallback(uri: Uri) {
        viewModelScope.launch {
            _uiState.update { it.copy(isSigningIn = true, authError = null) }
            val result = authCoordinator.handleCallback(uri)
            result.fold(
                onSuccess = {
                    _uiState.update { it.copy(isSignedIn = true, isSigningIn = false, authError = null) }
                    loadMeAndAgents()
                },
                onFailure = { err ->
                    _uiState.update {
                        it.copy(isSigningIn = false, authError = err.message ?: "Sign-in failed.")
                    }
                },
            )
        }
    }

    fun refresh() {
        if (!_uiState.value.isSignedIn) return
        val org = _uiState.value.selectedOrg
        if (org == null) {
            loadMeAndAgents()
        } else {
            loadAgents(org)
        }
    }

    fun selectOrg(org: Org) {
        if (_uiState.value.selectedOrg?.id == org.id) return
        stopChat()
        _uiState.update { it.copy(selectedOrg = org, selectedAgent = null, agents = emptyList()) }
        loadAgents(org)
    }

    fun selectAgent(agent: Agent) {
        val org = _uiState.value.selectedOrg ?: return
        if (_uiState.value.selectedAgent?.id == agent.id && chatSession != null) return
        stopChat()
        _uiState.update { it.copy(selectedAgent = agent) }
        val session = ChatSession(
            agentId = agent.id,
            connector = {
                val token = apiClient.connectToken(org.id, agent.id)
                OkHttpChatSocket.connect(httpClient, apiClient.baseUrl, token)
            },
            scope = viewModelScope,
        )
        chatSession = session
        _chatState.value = ChatState()
        chatCollectJob = viewModelScope.launch {
            session.state.collect { _chatState.value = it }
        }
        chatRunJob = viewModelScope.launch {
            session.run()
        }
    }

    fun sendMessage(text: String) {
        viewModelScope.launch { chatSession?.send(text) }
    }

    fun stopGenerating() {
        viewModelScope.launch { chatSession?.stop() }
    }

    fun retryLastTurn() {
        viewModelScope.launch { chatSession?.retry() }
    }

    fun answerApproval(tool: UIPart.ToolPart, approved: Boolean) {
        viewModelScope.launch { chatSession?.answerApproval(tool, approved) }
    }

    fun signOut() {
        apiClient.signOut()
        clearSession()
    }

    private fun loadMeAndAgents() {
        viewModelScope.launch {
            _uiState.update { it.copy(isRefreshing = true, agentsError = null) }
            try {
                val me = apiClient.me()
                val orgs = me.orgs
                val active = orgs.firstOrNull { it.id == _uiState.value.selectedOrg?.id } ?: orgs.firstOrNull()
                _uiState.update { it.copy(orgs = orgs, selectedOrg = active) }
                if (active != null) {
                    val agents = apiClient.agents(active.id)
                    _uiState.update { it.copy(agents = agents, isRefreshing = false, agentsError = null) }
                } else {
                    _uiState.update { it.copy(agents = emptyList(), isRefreshing = false, agentsError = null) }
                }
            } catch (e: SignInError) {
                if (e is SignInError.NotSignedIn) clearSession()
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(isRefreshing = false, agentsError = e.message ?: "Failed to load agents.")
                }
            }
        }
    }

    private fun loadAgents(org: Org) {
        viewModelScope.launch {
            _uiState.update { it.copy(isRefreshing = true, agentsError = null) }
            try {
                val agents = apiClient.agents(org.id)
                _uiState.update { it.copy(agents = agents, isRefreshing = false, agentsError = null) }
            } catch (e: SignInError) {
                if (e is SignInError.NotSignedIn) clearSession()
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(isRefreshing = false, agentsError = e.message ?: "Failed to load agents.")
                }
            }
        }
    }

    private fun stopChat() {
        chatRunJob?.cancel()
        chatRunJob = null
        chatCollectJob?.cancel()
        chatCollectJob = null
        chatSession = null
        _chatState.value = ChatState()
    }

    private fun clearSession() {
        stopChat()
        _uiState.value = AppUiState(isSignedIn = false)
    }

    override fun onCleared() {
        stopChat()
        super.onCleared()
    }
}
