package com.biermancollective.hare.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Builds the assistant message a stream of AI SDK `UIMessageChunk`s describes: a port of
 * `MessageStreamReducer.swift` / `ai`'s `processUIMessageStream` (7.1).
 */
class MessageStreamReducer(
    messageId: String = "",
    continuing: UIMessage? = null,
) {
    var message: UIMessage = continuing ?: UIMessage(
        id = messageId,
        role = MessageRole.ASSISTANT,
        parts = emptyList(),
    )
        private set

    var finishReason: String? = null
        private set

    var errorText: String? = null
        private set

    private val parts = message.parts.toMutableList()
    private val activeText = mutableMapOf<String, Int>()
    private val activeReasoning = mutableMapOf<String, Int>()
    private val partialToolCalls = mutableMapOf<String, PartialToolCall>()
    private var currentStepStart = 0
    private val currentStepTools = mutableMapOf<String, Int>()
    private val allTools = mutableMapOf<String, Int>()

    private data class PartialToolCall(
        var text: String,
        val toolName: String,
        val dynamic: Boolean,
        val inputEncoding: JsonElement?,
        val title: JsonElement?,
        val toolMetadata: JsonElement?,
    )

    init {
        if (continuing != null) {
            rebuildToolIndexes()
        }
    }

    fun apply(chunk: JsonElement) {
        val obj = chunk.asObject ?: return
        val type = obj["type"]?.asString ?: return
        val id = obj["id"]?.asString ?: ""
        when (type) {
            "start" -> {
                obj["messageId"]?.asString?.let { message = message.copy(id = it) }
                mergeMetadata(obj["messageMetadata"])
            }
            "finish" -> {
                obj["finishReason"]?.asString?.let { finishReason = it }
                mergeMetadata(obj["messageMetadata"])
            }
            "message-metadata" -> mergeMetadata(obj["messageMetadata"])
            "error" -> errorText = obj["errorText"]?.asString
            "start-step" -> {
                parts.add(buildJsonObject { put("type", "step-start") })
                currentStepStart = parts.size
                currentStepTools.clear()
            }
            "finish-step" -> Unit
            "reset-step" -> {
                activeText.clear()
                activeReasoning.clear()
                partialToolCalls.clear()
                while (parts.size > currentStepStart) {
                    parts.removeAt(parts.lastIndex)
                }
                rebuildToolIndexes()
            }
            "text-start", "reasoning-start" -> {
                val isText = type == "text-start"
                val kind = if (isText) "text" else "reasoning"
                var part = buildJsonObject {
                    put("type", kind)
                    put("text", "")
                    put("state", "streaming")
                    if (!isText) put("id", id)
                }
                obj["providerMetadata"]?.let { part = part.withField("providerMetadata", it) }
                val idx = parts.size
                if (isText) activeText[id] = idx else activeReasoning[id] = idx
                parts.add(part)
            }
            "text-delta", "reasoning-delta" -> {
                val idx = (if (type == "text-delta") activeText[id] else activeReasoning[id]) ?: return
                val partObj = parts[idx].asObject ?: return
                var updated = partObj
                val delta = obj["delta"]?.asString
                if (!delta.isNullOrEmpty()) {
                    updated = updated.appendString("text", delta)
                }
                obj["providerMetadata"]?.let { updated = updated.withField("providerMetadata", it) }
                parts[idx] = updated
            }
            "text-end", "reasoning-end" -> {
                val isText = type == "text-end"
                val idx = (if (isText) activeText[id] else activeReasoning[id]) ?: return
                var updated = (parts[idx].asObject ?: return).withString("state", "done")
                if (isText) obj["citations"]?.let { updated = updated.withField("citations", it) }
                obj["providerMetadata"]?.let { updated = updated.withField("providerMetadata", it) }
                parts[idx] = updated
                if (isText) activeText.remove(id) else activeReasoning.remove(id)
            }
            "custom" -> {
                var part = buildJsonObject { put("type", "custom") }
                obj["kind"]?.let { part = part.withField("kind", it) }
                obj["providerMetadata"]?.let { part = part.withField("providerMetadata", it) }
                parts.add(part)
            }
            "file", "reasoning-file" -> {
                var part = buildJsonObject { put("type", type) }
                obj["mediaType"]?.let { part = part.withField("mediaType", it) }
                obj["url"]?.let { part = part.withField("url", it) }
                if (type == "file") obj["filename"]?.let { part = part.withField("filename", it) }
                obj["providerMetadata"]?.let { part = part.withField("providerMetadata", it) }
                parts.add(part)
            }
            "source-url", "source-document" -> {
                var part = buildJsonObject { put("type", type) }
                val keys = if (type == "source-url") {
                    listOf("sourceId", "url", "title", "providerMetadata")
                } else {
                    listOf("sourceId", "mediaType", "title", "filename", "providerMetadata")
                }
                for (k in keys) {
                    obj[k]?.let { part = part.withField(k, it) }
                }
                parts.add(part)
            }
            "steering-message" -> {
                var part = buildJsonObject { put("type", "steering-message") }
                obj["id"]?.let { part = part.withField("id", it) }
                obj["parts"]?.let { part = part.withField("parts", it) }
                parts.add(part)
            }
            "tool-input-start" -> applyToolInputStart(obj)
            "tool-input-delta" -> applyToolInputDelta(obj)
            "tool-input-available", "tool-input-error" -> applyToolInputResult(obj, available = type == "tool-input-available")
            "tool-approval-request" -> applyToolApprovalRequest(obj)
            "tool-approval-response" -> applyToolApprovalResponse(obj)
            "tool-output-denied" -> {
                val idx = toolIndex(obj["toolCallId"]?.asString) ?: return
                parts[idx] = (parts[idx].asObject ?: return).withString("state", "output-denied")
            }
            "tool-output-available", "tool-output-error" -> applyToolOutput(obj, available = type == "tool-output-available")
            else -> {
                if (!type.startsWith("data-")) return
                if (obj["transient"]?.asBoolean == true) return
                val dataId = obj["id"]
                val existing = if (dataId != null) {
                    parts.indexOfFirst { it["type"]?.asString == type && it["id"] == dataId }
                } else {
                    -1
                }
                if (existing >= 0) {
                    parts[existing] = (parts[existing].asObject ?: return).withField("data", obj["data"])
                } else {
                    parts.add(obj)
                }
            }
        }
        message = message.copy(parts = parts.toList())
    }

    private fun applyToolInputStart(obj: JsonObject) {
        val toolCallId = obj["toolCallId"]?.asString ?: return
        val toolName = obj["toolName"]?.asString ?: return
        val dynamic = obj["dynamic"]?.asBoolean ?: false
        partialToolCalls[toolCallId] = PartialToolCall(
            text = "", toolName = toolName, dynamic = dynamic,
            inputEncoding = obj["inputEncoding"], title = obj["title"], toolMetadata = obj["toolMetadata"],
        )
        updateTool(
            dynamic = dynamic, toolCallId = toolCallId, toolName = toolName, state = "input-streaming",
            fields = mapOf(
                "inputEncoding" to obj["inputEncoding"],
                "providerExecuted" to obj["providerExecuted"],
                "providerMetadata" to obj["providerMetadata"],
            ),
            title = obj["title"], toolMetadata = obj["toolMetadata"],
        )
    }

    private fun applyToolInputDelta(obj: JsonObject) {
        val toolCallId = obj["toolCallId"]?.asString ?: return
        val partial = partialToolCalls[toolCallId] ?: return
        partial.text += obj["inputTextDelta"]?.asString ?: ""
        val input = if (partial.inputEncoding?.asString == "text") {
            JsonPrimitive(partial.text)
        } else {
            PartialJson.parse(partial.text)
        }
        updateTool(
            dynamic = partial.dynamic, toolCallId = toolCallId, toolName = partial.toolName,
            state = "input-streaming",
            fields = mapOf(
                "inputEncoding" to partial.inputEncoding,
                "input" to input,
                "rawInput" to JsonPrimitive(partial.text),
            ),
            title = partial.title, toolMetadata = partial.toolMetadata,
        )
    }

    private fun applyToolInputResult(obj: JsonObject, available: Boolean) {
        val toolCallId = obj["toolCallId"]?.asString ?: return
        val toolName = obj["toolName"]?.asString ?: return
        val dynamic = when {
            available -> obj["dynamic"]?.asBoolean ?: false
            currentStepTools[toolCallId] != null -> parts[currentStepTools.getValue(toolCallId)]["type"]?.asString == "dynamic-tool"
            else -> obj["dynamic"]?.asBoolean ?: false
        }
        updateTool(
            dynamic = dynamic, toolCallId = toolCallId, toolName = toolName,
            state = if (available) "input-available" else "output-error",
            fields = mapOf(
                "input" to obj["input"],
                "errorText" to obj["errorText"],
                "providerExecuted" to obj["providerExecuted"],
                "providerMetadata" to obj["providerMetadata"],
            ),
            title = if (available) obj["title"] else null,
            toolMetadata = obj["toolMetadata"],
        )
    }

    private fun applyToolApprovalRequest(obj: JsonObject) {
        val idx = toolIndex(obj["toolCallId"]?.asString) ?: return
        var approval = buildJsonObject { put("id", obj["approvalId"] ?: JsonNull) }
        obj["approvalDescriptor"]?.let { approval = approval.withField("descriptor", it) }
        obj["inputSchemaInput"]?.let { approval = approval.withField("inputSchemaInput", it) }
        obj["reason"]?.let { approval = approval.withField("requestReason", it) }
        if (obj["isAutomatic"]?.asBoolean == true) approval = approval.withBoolean("isAutomatic", true)
        obj["signature"]?.let { approval = approval.withField("signature", it) }
        parts[idx] = (parts[idx].asObject ?: return)
            .withString("state", "approval-requested")
            .withField("approval", approval)
    }

    private fun applyToolApprovalResponse(obj: JsonObject) {
        val approvalId = obj["approvalId"] ?: return
        val idx = parts.indexOfLast { isTool(it) && it["approval"]?.get("id") == approvalId }
        if (idx < 0) return
        val partObj = parts[idx].asObject ?: return
        var approval = partObj["approval"]?.asObject ?: buildJsonObject { put("id", approvalId) }
        obj["approved"]?.let { approval = approval.withField("approved", it) }
        obj["reason"]?.let { approval = approval.withField("reason", it) }
        var updated = partObj.withString("state", "approval-responded").withField("approval", approval)
        obj["providerExecuted"]?.let { updated = updated.withField("providerExecuted", it) }
        obj["providerMetadata"]?.let { updated = updated.withField("callProviderMetadata", it) }
        parts[idx] = updated
    }

    private fun applyToolOutput(obj: JsonObject, available: Boolean) {
        val toolCallId = obj["toolCallId"]?.asString ?: return
        val idx = toolIndex(toolCallId) ?: return
        val part = parts[idx].asObject ?: return
        val dynamic = part["type"]?.asString == "dynamic-tool"
        val toolName = if (dynamic) {
            part["toolName"]?.asString ?: ""
        } else {
            (part["type"]?.asString ?: "").removePrefix("tool-")
        }
        val fields = mutableMapOf<String, JsonElement?>(
            "input" to part["input"],
            "providerExecuted" to obj["providerExecuted"],
            "providerMetadata" to obj["providerMetadata"],
        )
        if (available) {
            fields["output"] = obj["output"]
            fields["preliminary"] = obj["preliminary"]
        } else {
            fields["errorText"] = obj["errorText"]
            if (!dynamic) fields["rawInput"] = part["rawInput"]
        }
        updateTool(
            dynamic = dynamic, toolCallId = toolCallId, toolName = toolName,
            state = if (available) "output-available" else "output-error",
            fields = fields, title = part["title"],
            toolMetadata = obj["toolMetadata"] ?: part["toolMetadata"], existing = idx,
        )
    }

    private fun updateTool(
        dynamic: Boolean,
        toolCallId: String,
        toolName: String,
        state: String,
        fields: Map<String, JsonElement?>,
        title: JsonElement?,
        toolMetadata: JsonElement?,
        existing: Int? = null,
    ) {
        val providerMetadata = fields["providerMetadata"]
        val isResult = state == "output-available" || state == "output-error"
        val idx = existing ?: findToolInCurrentStep(dynamic, toolCallId)
        val keys = listOf("input", "inputEncoding", "output", "rawInput", "errorText", "preliminary")
        if (idx != null) {
            var part = (parts[idx].asObject ?: return)
                .withString("state", state)
                .let { if (dynamic) it.withString("toolName", toolName) else it.withString("type", "tool-$toolName") }
            for (k in keys) part = part.withField(k, fields[k])
            if (title != null) part = part.withField("title", title)
            if (toolMetadata != null) part = part.withField("toolMetadata", toolMetadata)
            val executed = fields["providerExecuted"] ?: part["providerExecuted"]
            part = part.withField("providerExecuted", executed)
            if (providerMetadata != null) {
                part = part.withField(if (isResult) "resultProviderMetadata" else "callProviderMetadata", providerMetadata)
            }
            parts[idx] = part
        } else {
            var part = buildJsonObject {
                put("type", if (dynamic) "dynamic-tool" else "tool-$toolName")
                put("toolCallId", toolCallId)
                put("state", state)
                if (dynamic) put("toolName", toolName)
            }
            part = part.withField("title", title).withField("toolMetadata", toolMetadata)
            for (k in keys + "providerExecuted") part = part.withField(k, fields[k])
            if (providerMetadata != null) {
                part = part.withField(if (isResult) "resultProviderMetadata" else "callProviderMetadata", providerMetadata)
            }
            val newIdx = parts.size
            parts.add(part)
            currentStepTools.putIfAbsent(toolCallId, newIdx)
            allTools[toolCallId] = newIdx
        }
    }

    private fun findToolInCurrentStep(dynamic: Boolean, toolCallId: String): Int? {
        val cached = currentStepTools[toolCallId] ?: return null
        val t = parts[cached]["type"]?.asString ?: ""
        if (if (dynamic) t == "dynamic-tool" else t.startsWith("tool-")) return cached
        return (currentStepStart until parts.size).firstOrNull { i ->
            val p = parts[i]
            val pt = p["type"]?.asString ?: ""
            (if (dynamic) pt == "dynamic-tool" else pt.startsWith("tool-")) &&
                p["toolCallId"]?.asString == toolCallId
        }
    }

    private fun toolIndex(toolCallId: String?): Int? {
        if (toolCallId == null) return null
        return currentStepTools[toolCallId] ?: allTools[toolCallId]
    }

    private fun rebuildToolIndexes() {
        currentStepStart = parts.indexOfLast { it["type"]?.asString == "step-start" } + 1
        currentStepTools.clear()
        allTools.clear()
        for (i in parts.indices) {
            val part = parts[i]
            if (!isTool(part)) continue
            val tcId = part["toolCallId"]?.asString ?: continue
            allTools[tcId] = i
            if (i >= currentStepStart && tcId !in currentStepTools) {
                currentStepTools[tcId] = i
            }
        }
    }

    private fun mergeMetadata(metadata: JsonElement?) {
        if (metadata == null || metadata is JsonNull) return
        val merged = message.metadata?.deepMerge(metadata) ?: metadata
        message = message.copy(metadata = merged)
    }

    companion object {
        private fun isTool(part: JsonElement): Boolean {
            val type = part["type"]?.asString ?: ""
            return type.startsWith("tool-") || type == "dynamic-tool"
        }
    }
}
