package com.biermancollective.hare.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biermancollective.hare.R
import com.biermancollective.hare.core.Agent
import com.biermancollective.hare.core.AgentStatus
import com.biermancollective.hare.core.Org
import com.biermancollective.hare.core.PersonaState
import com.biermancollective.hare.ui.persona.AgentPersona

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgentsScreen(
    orgs: List<Org>,
    selectedOrg: Org?,
    agents: List<Agent>,
    selectedAgentId: String?,
    isRefreshing: Boolean,
    errorMessage: String?,
    onSelectOrg: (Org) -> Unit,
    onSelectAgent: (Agent) -> Unit,
    onRefresh: () -> Unit,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var orgMenuExpanded by remember { mutableStateOf(false) }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.agents_title)) },
                actions = {
                    IconButton(onClick = onSignOut) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                            contentDescription = stringResource(R.string.sign_out),
                        )
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (orgs.size > 1 && selectedOrg != null) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                ) {
                    FilterChip(
                        selected = true,
                        onClick = { orgMenuExpanded = true },
                        label = { Text(selectedOrg.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        trailingIcon = {
                            Icon(
                                imageVector = Icons.Filled.ArrowDropDown,
                                contentDescription = stringResource(R.string.select_org),
                            )
                        },
                    )
                    DropdownMenu(
                        expanded = orgMenuExpanded,
                        onDismissRequest = { orgMenuExpanded = false },
                    ) {
                        for (org in orgs) {
                            DropdownMenuItem(
                                text = { Text(org.name) },
                                onClick = {
                                    orgMenuExpanded = false
                                    onSelectOrg(org)
                                },
                            )
                        }
                    }
                }
            }

            PullToRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                modifier = Modifier.fillMaxSize(),
            ) {
                when {
                    errorMessage != null && agents.isEmpty() -> {
                        EmptyOrErrorState(
                            title = stringResource(R.string.agents_error_title),
                            body = errorMessage,
                            actionLabel = stringResource(R.string.retry),
                            onAction = onRefresh,
                        )
                    }
                    !isRefreshing && agents.isEmpty() -> {
                        EmptyOrErrorState(
                            title = stringResource(R.string.agents_empty_title),
                            body = stringResource(R.string.agents_empty_body),
                            actionLabel = stringResource(R.string.refresh),
                            onAction = onRefresh,
                        )
                    }
                    else -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(vertical = 4.dp),
                        ) {
                            items(agents, key = { it.id }) { agent ->
                                val selected = agent.id == selectedAgentId
                                val personaState = if (agent.status == AgentStatus.SUSPENDED) {
                                    PersonaState.ASLEEP
                                } else {
                                    PersonaState.IDLE
                                }
                                ListItem(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onSelectAgent(agent) },
                                    colors = if (selected) {
                                        ListItemDefaults.colors(
                                            containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                        )
                                    } else {
                                        ListItemDefaults.colors()
                                    },
                                    leadingContent = {
                                        AgentPersona(
                                            agentId = agent.id,
                                            state = personaState,
                                            size = 40.dp,
                                        )
                                    },
                                    headlineContent = {
                                        Text(
                                            text = agent.name,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    },
                                    supportingContent = {
                                        val subtitle = if (agent.status == AgentStatus.SUSPENDED) {
                                            stringResource(R.string.agent_paused)
                                        } else {
                                            agent.modelId ?: agent.templateId
                                        }
                                        Text(
                                            text = subtitle,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    },
                                )
                                HorizontalDivider(modifier = Modifier.padding(start = 72.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyOrErrorState(
    title: String,
    body: String,
    actionLabel: String,
    onAction: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = body,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(20.dp))
        Row {
            Spacer(modifier = Modifier.width(4.dp))
            Button(onClick = onAction) {
                Text(actionLabel)
            }
        }
    }
}
