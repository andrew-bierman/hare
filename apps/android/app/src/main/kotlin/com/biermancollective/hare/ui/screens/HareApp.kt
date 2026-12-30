package com.biermancollective.hare.ui.screens

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.layout.AnimatedPane
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole
import androidx.compose.material3.adaptive.layout.PaneAdaptedValue
import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.biermancollective.hare.R
import com.biermancollective.hare.core.Agent
import com.biermancollective.hare.core.ChatState
import com.biermancollective.hare.core.Org
import com.biermancollective.hare.core.UIPart
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun AgentsChatScaffold(
    orgs: List<Org>,
    selectedOrg: Org?,
    agents: List<Agent>,
    selectedAgent: Agent?,
    chatState: ChatState,
    isRefreshing: Boolean,
    errorMessage: String?,
    onSelectOrg: (Org) -> Unit,
    onSelectAgent: (Agent) -> Unit,
    onRefresh: () -> Unit,
    onSignOut: () -> Unit,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
    onRetry: () -> Unit,
    onAnswerApproval: (UIPart.ToolPart, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val navigator = rememberListDetailPaneScaffoldNavigator<String>()
    val scope = rememberCoroutineScope()
    val isSinglePane = navigator.scaffoldValue[ListDetailPaneScaffoldRole.List] == PaneAdaptedValue.Hidden ||
        navigator.scaffoldValue[ListDetailPaneScaffoldRole.Detail] == PaneAdaptedValue.Hidden

    ListDetailPaneScaffold(
        modifier = modifier.fillMaxSize(),
        directive = navigator.scaffoldDirective,
        value = navigator.scaffoldValue,
        listPane = {
            AnimatedPane {
                AgentsScreen(
                    orgs = orgs,
                    selectedOrg = selectedOrg,
                    agents = agents,
                    selectedAgentId = selectedAgent?.id,
                    isRefreshing = isRefreshing,
                    errorMessage = errorMessage,
                    onSelectOrg = onSelectOrg,
                    onSelectAgent = { agent ->
                        onSelectAgent(agent)
                        scope.launch {
                            navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, agent.id)
                        }
                    },
                    onRefresh = onRefresh,
                    onSignOut = onSignOut,
                )
            }
        },
        detailPane = {
            AnimatedPane {
                if (selectedAgent != null) {
                    ChatScreen(
                        agent = selectedAgent,
                        chatState = chatState,
                        showBackButton = isSinglePane && navigator.canNavigateBack(),
                        onBack = {
                            scope.launch { navigator.navigateBack() }
                        },
                        onSend = onSend,
                        onStop = onStop,
                        onRetry = onRetry,
                        onAnswerApproval = onAnswerApproval,
                    )
                } else {
                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = MaterialTheme.colorScheme.background,
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(32.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = stringResource(R.string.select_agent_placeholder),
                                style = MaterialTheme.typography.bodyLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        },
    )
}
