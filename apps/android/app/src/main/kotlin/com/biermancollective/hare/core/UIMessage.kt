package com.biermancollective.hare.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

@Serializable
enum class MessageRole(val wireValue: String) {
    @SerialName("system") SYSTEM("system"),
    @SerialName("user") USER("user"),
    @SerialName("assistant") ASSISTANT("assistant"),
    ;

    companion object {
        fun fromWire(raw: String): MessageRole? = entries.firstOrNull { it.wireValue == raw }
    }
}

/**
 * An AI SDK `UIMessage`: what the agent stores and streams.
 * Parts stay as raw [JsonElement] so nothing the app doesn't know is dropped; [UIPart] reads them for display.
 */
data class UIMessage(
    val id: String,
    val role: MessageRole,
    val metadata: JsonElement? = null,
    val parts: List<JsonElement>,
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("id", id)
        put("role", role.wireValue)
        put("parts", JsonArray(parts))
        if (metadata != null) {
            put("metadata", metadata)
        }
    }

    val text: String
        get() = parts
            .filter { it["type"]?.asString == "text" }
            .mapNotNull { it["text"]?.asString }
            .joinToString("\n\n")

    val uiParts: List<UIPart>
        get() = parts.map { UIPart.fromJson(it) }

    companion object {
        fun fromJson(element: JsonElement): UIMessage? {
            val obj = element.asObject ?: return null
            val id = obj["id"]?.asString ?: return null
            val roleRaw = obj["role"]?.asString ?: return null
            val role = MessageRole.fromWire(roleRaw) ?: return null
            val parts = obj["parts"]?.asArray ?: return null
            val metadata = obj["metadata"]?.takeUnless { it is JsonNull }
            return UIMessage(id = id, role = role, metadata = metadata, parts = parts.toList())
        }

        fun user(text: String, id: String = UUID.randomUUID().toString().lowercase()): UIMessage =
            UIMessage(
                id = id,
                role = MessageRole.USER,
                parts = listOf(
                    buildJsonObject {
                        put("type", "text")
                        put("text", text)
                    },
                ),
            )
    }
}

/** A message part as the chat renders it. Anything unrecognized is [Unknown] with its raw JSON. */
sealed interface UIPart {
    data class Text(val text: String, val streaming: Boolean) : UIPart
    data class Reasoning(val text: String, val streaming: Boolean) : UIPart
    data class Tool(val part: ToolPart) : UIPart
    data object StepStart : UIPart
    data class Data(val name: String, val data: JsonElement) : UIPart
    data class File(val url: String, val mediaType: String, val filename: String?) : UIPart
    data class Source(val url: String?, val title: String?) : UIPart
    data class Unknown(val type: String, val raw: JsonElement) : UIPart

    data class ToolPart(
        val name: String,
        val toolCallId: String,
        val state: String,
        val input: JsonElement? = null,
        val output: JsonElement? = null,
        val errorText: String? = null,
        val approval: JsonElement? = null,
    ) {
        val needsApproval: Boolean
            get() = state == "approval-requested"

        val approved: Boolean?
            get() = if (state == "output-denied") false else approval?.get("approved")?.asBoolean

        val approvalId: String?
            get() = approval?.get("id")?.asString

        val isFinished: Boolean
            get() = state == "output-available" || state == "output-error" || state == "output-denied"

        val displayTitle: String
            get() = toolTitle(name)
    }

    companion object {
        fun fromJson(json: JsonElement): UIPart {
            val type = json["type"]?.asString ?: ""
            return when {
                type == "text" -> {
                    val text = json["text"]?.asString ?: return Unknown(type, json)
                    Text(text, streaming = json["state"]?.asString == "streaming")
                }
                type == "reasoning" -> {
                    val text = json["text"]?.asString ?: return Unknown(type, json)
                    Reasoning(text, streaming = json["state"]?.asString == "streaming")
                }
                type == "step-start" -> StepStart
                type == "dynamic-tool" || type.startsWith("tool-") -> {
                    val id = json["toolCallId"]?.asString ?: return Unknown(type, json)
                    val state = json["state"]?.asString ?: return Unknown(type, json)
                    val name = if (type == "dynamic-tool") {
                        json["toolName"]?.asString ?: "tool"
                    } else {
                        type.removePrefix("tool-")
                    }
                    Tool(
                        ToolPart(
                            name = name,
                            toolCallId = id,
                            state = state,
                            input = json["input"],
                            output = json["output"],
                            errorText = json["errorText"]?.asString,
                            approval = json["approval"],
                        ),
                    )
                }
                type.startsWith("data-") ->
                    Data(name = type.removePrefix("data-"), data = json["data"] ?: JsonNull)
                type == "file" -> {
                    val url = json["url"]?.asString ?: return Unknown(type, json)
                    val mediaType = json["mediaType"]?.asString ?: return Unknown(type, json)
                    File(url = url, mediaType = mediaType, filename = json["filename"]?.asString)
                }
                type == "source-url" || type == "source-document" ->
                    Source(url = json["url"]?.asString, title = json["title"]?.asString)
                else -> Unknown(type, json)
            }
        }

        private fun stripToolPrefix(name: String): String {
            if (!name.startsWith("tool_")) return name
            var idx = 5
            val start = idx
            while (idx < name.length && name[idx].isLetterOrDigit()) {
                idx++
            }
            if (idx > start && idx < name.length && name[idx] == '_') {
                return name.substring(idx + 1)
            }
            return name
        }

        fun toolTitle(name: String): String = stripToolPrefix(name).replace('_', ' ')
    }
}
