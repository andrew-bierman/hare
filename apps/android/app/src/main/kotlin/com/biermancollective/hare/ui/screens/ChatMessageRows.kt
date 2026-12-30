package com.biermancollective.hare.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biermancollective.hare.R
import com.biermancollective.hare.core.MessageRole
import com.biermancollective.hare.core.UIMessage
import com.biermancollective.hare.core.UIPart
import com.biermancollective.hare.core.toPrettyJson
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
fun ChatMessageRow(
    message: UIMessage,
    onAnswerApproval: (UIPart.ToolPart, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (message.role == MessageRole.USER) {
        UserMessageBubble(text = message.text, modifier = modifier)
    } else {
        AssistantMessageContent(
            message = message,
            onAnswerApproval = onAnswerApproval,
            modifier = modifier,
        )
    }
}

@Composable
private fun UserMessageBubble(
    text: String,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.End,
    ) {
        Surface(
            shape = RoundedCornerShape(18.dp, 18.dp, 4.dp, 18.dp),
            color = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.widthIn(max = 320.dp),
        ) {
            Text(
                text = text,
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }
    }
}

@Composable
private fun AssistantMessageContent(
    message: UIMessage,
    onAnswerApproval: (UIPart.ToolPart, Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val parts = remember(message.parts) { message.uiParts }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .widthIn(max = 680.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (part in parts) {
            when (part) {
                is UIPart.Text -> {
                    if (part.text.isNotEmpty()) {
                        Text(
                            text = part.text,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onBackground,
                        )
                    }
                }
                is UIPart.Reasoning -> ReasoningRow(text = part.text)
                is UIPart.Tool -> ToolRow(tool = part.part, onAnswerApproval = onAnswerApproval)
                UIPart.StepStart -> Unit
                is UIPart.Data -> RawJsonRow(
                    label = "data-${part.name}",
                    json = buildJsonObject {
                        put("type", "data-${part.name}")
                        put("data", part.data)
                    },
                )
                is UIPart.File -> RawJsonRow(
                    label = part.filename ?: "file",
                    json = buildJsonObject {
                        put("type", "file")
                        put("mediaType", part.mediaType)
                        put("url", part.url)
                    },
                )
                is UIPart.Source -> RawJsonRow(
                    label = part.title ?: "source",
                    json = buildJsonObject {
                        put("type", "source")
                        part.url?.let { put("url", it) }
                        part.title?.let { put("title", it) }
                    },
                )
                is UIPart.Unknown -> RawJsonRow(label = part.type.ifEmpty { "unknown" }, json = part.raw)
            }
        }
    }
}

@Composable
private fun ReasoningRow(text: String) {
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = stringResource(R.string.chat_reasoning),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = if (expanded) "Hide" else "Show",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            AnimatedVisibility(visible = expanded) {
                Column {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = text,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun ToolRow(
    tool: UIPart.ToolPart,
    onAnswerApproval: (UIPart.ToolPart, Boolean) -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = tool.displayTitle,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.padding(horizontal = 4.dp))
                Text(
                    text = stringResource(toolStateLabel(tool.state)),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (tool.needsApproval) {
                Spacer(modifier = Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { onAnswerApproval(tool, true) }) {
                        Text(stringResource(R.string.chat_approve))
                    }
                    OutlinedButton(onClick = { onAnswerApproval(tool, false) }) {
                        Text(stringResource(R.string.chat_deny))
                    }
                }
            }
        }
    }
}

@Composable
private fun RawJsonRow(label: String, json: JsonElement) {
    var expanded by remember { mutableStateOf(false) }
    val pretty = remember(json) { json.toPrettyJson() }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Text(
                text = stringResource(R.string.chat_raw_json, label),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            AnimatedVisibility(visible = expanded) {
                Column {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = pretty,
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** The tool part's protocol state in plain words; a state this version does not know reads as working. */
private fun toolStateLabel(state: String): Int = when (state) {
    "output-available" -> R.string.tool_state_done
    "output-error" -> R.string.tool_state_failed
    "output-denied" -> R.string.tool_state_denied
    "approval-requested" -> R.string.tool_state_needs_approval
    "approval-responded" -> R.string.tool_state_answered
    else -> R.string.tool_state_working
}
