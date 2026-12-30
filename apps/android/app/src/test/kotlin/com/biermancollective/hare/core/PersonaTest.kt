package com.biermancollective.hare.core

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

class PersonaTest {
    @Test
    fun resolvePersonaMatchesTypeScriptReferenceVectors() {
        assertEquals(1179628229u, personaFnv1aHash("shape:agent_1"))
        assertEquals(
            PersonaLook(PersonaShape.PEBBLE, PersonaColor.ROSE, PersonaTemperament.CALM),
            resolvePersona("agent_1"),
        )
        assertEquals(4112893474u, personaFnv1aHash("shape:agent_assistant"))
        assertEquals(
            PersonaLook(PersonaShape.GHOST, PersonaColor.GRAPHITE, PersonaTemperament.CALM),
            resolvePersona("agent_assistant"),
        )
        assertEquals(3057354413u, personaFnv1aHash("shape:abc-123"))
        assertEquals(
            PersonaLook(PersonaShape.PEBBLE, PersonaColor.INDIGO, PersonaTemperament.FOCUSED),
            resolvePersona("abc-123"),
        )
        assertEquals(795187809u, personaFnv1aHash("shape:research-bot"))
        assertEquals(
            PersonaLook(PersonaShape.PEBBLE, PersonaColor.ROSE, PersonaTemperament.CALM),
            resolvePersona("research-bot"),
        )
        assertEquals(2575896912u, personaFnv1aHash("shape:ops"))
        assertEquals(
            PersonaLook(PersonaShape.ORB, PersonaColor.AMBER, PersonaTemperament.CALM),
            resolvePersona("ops"),
        )
        assertEquals(2001651476u, personaFnv1aHash("shape:"))
        assertEquals(
            PersonaLook(PersonaShape.ORB, PersonaColor.GRAPHITE, PersonaTemperament.FOCUSED),
            resolvePersona(""),
        )
    }

    @Test
    fun threadPresencePrecedence() {
        val approvalMsg = UIMessage(
            id = "m1",
            role = MessageRole.ASSISTANT,
            parts = listOf(
                buildJsonObject {
                    put("type", "tool-web_search")
                    put("toolCallId", "tc1")
                    put("state", "approval-requested")
                },
            ),
        )
        // Approval overrides error, disconnected, and busy
        assertEquals(
            PersonaState.APPROVAL,
            threadPresence(approvalMsg, busy = true, failed = true, connected = false).state,
        )
        // Failed overrides disconnected and busy
        assertEquals(
            PersonaState.ERROR,
            threadPresence(null, busy = true, failed = true, connected = false).state,
        )
        // Disconnected -> asleep
        assertEquals(
            PersonaState.ASLEEP,
            threadPresence(null, busy = true, failed = false, connected = false).state,
        )
        // Busy with running tool -> tool
        val toolMsg = UIMessage(
            id = "m2",
            role = MessageRole.ASSISTANT,
            parts = listOf(
                buildJsonObject {
                    put("type", "tool-search_tools")
                    put("toolCallId", "tc2")
                    put("state", "input-available")
                },
            ),
        )
        assertEquals(
            PersonaState.TOOL,
            threadPresence(toolMsg, busy = true, failed = false, connected = true).state,
        )
        // Busy with trailing text part -> speaking
        val textMsg = UIMessage(
            id = "m3",
            role = MessageRole.ASSISTANT,
            parts = listOf(buildJsonObject { put("type", "text"); put("text", "Hi") }),
        )
        assertEquals(
            PersonaState.SPEAKING,
            threadPresence(textMsg, busy = true, failed = false, connected = true).state,
        )
        // Busy with no text part yet -> thinking
        assertEquals(
            PersonaState.THINKING,
            threadPresence(UIMessage.user("Hello"), busy = true, failed = false, connected = true).state,
        )
        // Idle and readingAloud
        assertEquals(
            PersonaState.SPEAKING,
            threadPresence(null, busy = false, failed = false, connected = true, readingAloud = true).state,
        )
        assertEquals(
            PersonaState.IDLE,
            threadPresence(null, busy = false, failed = false, connected = true).state,
        )
    }
}
