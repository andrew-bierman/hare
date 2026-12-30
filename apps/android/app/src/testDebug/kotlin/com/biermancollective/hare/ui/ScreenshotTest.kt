package com.biermancollective.hare.ui

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.biermancollective.hare.core.Agent
import com.biermancollective.hare.core.ChatState
import com.biermancollective.hare.core.ConnectionStatus
import com.biermancollective.hare.core.MessageRole
import com.biermancollective.hare.core.Org
import com.biermancollective.hare.core.OrgRole
import com.biermancollective.hare.core.UIMessage
import com.biermancollective.hare.ui.screens.AgentsChatScaffold
import com.biermancollective.hare.ui.screens.AgentsScreen
import com.biermancollective.hare.ui.screens.ChatScreen
import com.biermancollective.hare.ui.screens.SignInScreen
import com.biermancollective.hare.ui.theme.HareTheme
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenshotTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val outDir: File by lazy {
        val path = System.getProperty("hare.screenshotsDir") ?: "build/outputs/roborazzi"
        File(path).apply { mkdirs() }
    }

    private val sampleOrgs = listOf(
        Org("org-1", "Bierman Collective", "bierman", OrgRole.OWNER),
        Org("org-2", "Personal", "personal", OrgRole.OWNER),
    )

    private val sampleAgents = listOf(
        Agent("agent_assistant", "Assistant", "general", modelId = "claude-sonnet-4-5"),
        Agent("research-bot", "Research", "research", modelId = "gpt-5"),
        Agent("ops", "Ops Helper", "ops", modelId = "claude-sonnet-4-5"),
    )

    private val sampleStreamingState = ChatState(
        status = ConnectionStatus.CONNECTED,
        hasThread = true,
        isBusy = true,
        messages = listOf(
            UIMessage.user("What is on my schedule today?", id = "m1"),
            UIMessage(
                id = "m2",
                role = MessageRole.ASSISTANT,
                parts = listOf(
                    buildJsonObject {
                        put("type", "reasoning")
                        put("text", "Checking calendar events for the day.")
                    },
                    buildJsonObject {
                        put("type", "tool-search_calendar")
                        put("toolCallId", "tc-1")
                        put("state", "output-available")
                    },
                ),
            ),
        ),
        streaming = UIMessage(
            id = "m2",
            role = MessageRole.ASSISTANT,
            parts = listOf(
                buildJsonObject {
                    put("type", "reasoning")
                    put("text", "Checking calendar events for the day.")
                },
                buildJsonObject {
                    put("type", "tool-search_calendar")
                    put("toolCallId", "tc-1")
                    put("state", "output-available")
                },
                buildJsonObject {
                    put("type", "text")
                    put("text", "You have standup at 10:00 AM and a design review at 2:30 PM.")
                    put("state", "streaming")
                },
            ),
        ),
    )

    private fun savePng(name: String) {
        composeRule.waitForIdle()
        val bitmap = composeRule.onRoot().captureToImage().asAndroidBitmap()
        val file = File(outDir, "jvm-$name.png")
        FileOutputStream(file).use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
    }

    @Test
    fun signInLight() {
        composeRule.setContent {
            HareTheme(darkTheme = false, dynamicColor = false) {
                SignInScreen(isSigningIn = false, errorMessage = null, onSignInClick = {})
            }
        }
        savePng("sign-in-phone-light")
    }

    @Test
    fun signInDark() {
        composeRule.setContent {
            HareTheme(darkTheme = true, dynamicColor = false) {
                SignInScreen(isSigningIn = false, errorMessage = null, onSignInClick = {})
            }
        }
        savePng("sign-in-phone-dark")
    }

    @Test
    fun agentsListLight() {
        composeRule.setContent {
            HareTheme(darkTheme = false, dynamicColor = false) {
                AgentsScreen(
                    orgs = sampleOrgs,
                    selectedOrg = sampleOrgs.first(),
                    agents = sampleAgents,
                    selectedAgentId = null,
                    isRefreshing = false,
                    errorMessage = null,
                    onSelectOrg = {},
                    onSelectAgent = {},
                    onRefresh = {},
                    onSignOut = {},
                )
            }
        }
        savePng("agents-phone-light")
    }

    @Test
    fun agentsListDark() {
        composeRule.setContent {
            HareTheme(darkTheme = true, dynamicColor = false) {
                AgentsScreen(
                    orgs = sampleOrgs,
                    selectedOrg = sampleOrgs.first(),
                    agents = sampleAgents,
                    selectedAgentId = null,
                    isRefreshing = false,
                    errorMessage = null,
                    onSelectOrg = {},
                    onSelectAgent = {},
                    onRefresh = {},
                    onSignOut = {},
                )
            }
        }
        savePng("agents-phone-dark")
    }

    @Test
    fun emptyChatLight() {
        composeRule.setContent {
            HareTheme(darkTheme = false, dynamicColor = false) {
                ChatScreen(
                    agent = sampleAgents.first(),
                    chatState = ChatState(status = ConnectionStatus.CONNECTED, hasThread = true),
                    showBackButton = true,
                    onBack = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("chat-empty-phone-light")
    }

    @Test
    fun emptyChatDark() {
        composeRule.setContent {
            HareTheme(darkTheme = true, dynamicColor = false) {
                ChatScreen(
                    agent = sampleAgents.first(),
                    chatState = ChatState(status = ConnectionStatus.CONNECTED, hasThread = true),
                    showBackButton = true,
                    onBack = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("chat-empty-phone-dark")
    }

    @Test
    fun streamingChatLight() {
        composeRule.setContent {
            HareTheme(darkTheme = false, dynamicColor = false) {
                ChatScreen(
                    agent = sampleAgents.first(),
                    chatState = sampleStreamingState,
                    showBackButton = true,
                    onBack = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("chat-streaming-phone-light")
    }

    @Test
    fun streamingChatDark() {
        composeRule.setContent {
            HareTheme(darkTheme = true, dynamicColor = false) {
                ChatScreen(
                    agent = sampleAgents.first(),
                    chatState = sampleStreamingState,
                    showBackButton = true,
                    onBack = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("chat-streaming-phone-dark")
    }

    @Test
    @Config(sdk = [35], qualifiers = "w1024dp-h768dp-xxhdpi")
    fun twoPaneTabletLight() {
        composeRule.setContent {
            HareTheme(darkTheme = false, dynamicColor = false) {
                AgentsChatScaffold(
                    orgs = sampleOrgs,
                    selectedOrg = sampleOrgs.first(),
                    agents = sampleAgents,
                    selectedAgent = sampleAgents.first(),
                    chatState = sampleStreamingState,
                    isRefreshing = false,
                    errorMessage = null,
                    onSelectOrg = {},
                    onSelectAgent = {},
                    onRefresh = {},
                    onSignOut = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("two-pane-tablet-light")
    }

    @Test
    @Config(sdk = [35], qualifiers = "w1024dp-h768dp-xxhdpi")
    fun twoPaneTabletDark() {
        composeRule.setContent {
            HareTheme(darkTheme = true, dynamicColor = false) {
                AgentsChatScaffold(
                    orgs = sampleOrgs,
                    selectedOrg = sampleOrgs.first(),
                    agents = sampleAgents,
                    selectedAgent = sampleAgents.first(),
                    chatState = sampleStreamingState,
                    isRefreshing = false,
                    errorMessage = null,
                    onSelectOrg = {},
                    onSelectAgent = {},
                    onRefresh = {},
                    onSignOut = {},
                    onSend = {},
                    onStop = {},
                    onRetry = {},
                    onAnswerApproval = { _, _ -> },
                )
            }
        }
        savePng("two-pane-tablet-dark")
    }
}
