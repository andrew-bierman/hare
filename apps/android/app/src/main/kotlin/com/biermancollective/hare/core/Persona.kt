package com.biermancollective.hare.core

/**
 * Port of `packages/definition/src/persona.ts` and `apps/web/src/lib/presence.ts`
 * from PR #1093 (`origin/feat/persona-presence-chat`).
 */
enum class PersonaShape(val wireName: String) {
    ORB("orb"),
    PEBBLE("pebble"),
    GHOST("ghost"),
    BOT("bot"),
}

enum class PersonaColor(val wireName: String) {
    GRAPHITE("graphite"),
    INDIGO("indigo"),
    TEAL("teal"),
    GREEN("green"),
    AMBER("amber"),
    ROSE("rose"),
}

enum class PersonaTemperament(val wireName: String) {
    CALM("calm"),
    CHEERFUL("cheerful"),
    FOCUSED("focused"),
}

data class PersonaLook(
    val shape: PersonaShape,
    val color: PersonaColor,
    val temperament: PersonaTemperament,
)

enum class PersonaState(val wireName: String, val label: String) {
    IDLE("idle", "Ready"),
    LISTENING("listening", "Listening"),
    THINKING("thinking", "Thinking"),
    TOOL("tool", "Using a tool"),
    SPEAKING("speaking", "Speaking"),
    APPROVAL("approval", "Needs approval"),
    ERROR("error", "Something went wrong"),
    ASLEEP("asleep", "Resting"),
}

data class Presence(
    val state: PersonaState,
    val activity: String? = null,
)

/** FNV-1a 32-bit hash matching `persona.ts` (`Math.imul(value ^ charCode, 0x01000193) >>> 0`). */
fun personaFnv1aHash(text: String): UInt {
    var value = 0x811c9dc5u
    for (i in text.indices) {
        value = (value xor text[i].code.toUInt()) * 0x01000193u
    }
    return value
}

/** Resolves the automatic [PersonaLook] from an agent id using the exact salts and order from `persona.ts`. */
fun resolvePersona(agentId: String): PersonaLook {
    val shapes = PersonaShape.entries
    val colors = PersonaColor.entries
    val temperaments = PersonaTemperament.entries
    return PersonaLook(
        shape = shapes[(personaFnv1aHash("shape:$agentId") % shapes.size.toUInt()).toInt()],
        color = colors[(personaFnv1aHash("color:$agentId") % colors.size.toUInt()).toInt()],
        temperament = temperaments[(personaFnv1aHash("temperament:$agentId") % temperaments.size.toUInt()).toInt()],
    )
}

/** Checks the last assistant message for a tool call awaiting approval or still running. */
private fun openToolCall(message: UIMessage?): Presence? {
    if (message?.role != MessageRole.ASSISTANT) return null
    var running: Presence? = null
    for (part in message.uiParts) {
        if (part !is UIPart.Tool) continue
        val tool = part.part
        if (tool.needsApproval) {
            return Presence(state = PersonaState.APPROVAL, activity = "Needs approval: ${tool.displayTitle}")
        }
        if (tool.state == "input-streaming" || tool.state == "input-available") {
            running = Presence(state = PersonaState.TOOL, activity = "Using ${tool.displayTitle}")
        }
    }
    return running
}

/**
 * Port of `threadPresence` precedence from `presence.ts`:
 * 1. Tool awaiting approval
 * 2. Failed
 * 3. Disconnected (asleep)
 * 4. Busy: running tool -> speaking (if last part is text) -> thinking
 * 5. Reading aloud (speaking) or idle
 */
fun threadPresence(
    last: UIMessage?,
    busy: Boolean,
    failed: Boolean,
    connected: Boolean,
    readingAloud: Boolean = false,
): Presence {
    val call = openToolCall(last)
    if (call?.state == PersonaState.APPROVAL) return call
    if (failed) return Presence(PersonaState.ERROR)
    if (!connected) return Presence(PersonaState.ASLEEP)
    if (busy) {
        if (call != null) return call
        val answering = last?.role == MessageRole.ASSISTANT &&
            last.parts.lastOrNull()?.get("type")?.asString == "text"
        return Presence(if (answering) PersonaState.SPEAKING else PersonaState.THINKING)
    }
    return Presence(if (readingAloud) PersonaState.SPEAKING else PersonaState.IDLE)
}
