package com.biermancollective.hare.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

val HareJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

fun parseJsonOrNull(text: String): JsonElement? =
    try {
        HareJson.parseToJsonElement(text)
    } catch (_: Exception) {
        null
    }

val JsonElement.asObject: JsonObject?
    get() = this as? JsonObject

val JsonElement.asArray: JsonArray?
    get() = this as? JsonArray

val JsonElement.asString: String?
    get() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

val JsonElement.asBoolean: Boolean?
    get() = (this as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull

val JsonElement.asDouble: Double?
    get() = (this as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull

val JsonElement.isJsonNull: Boolean
    get() = this is JsonNull

operator fun JsonElement.get(key: String): JsonElement? = asObject?.get(key)

fun JsonObject.withField(key: String, value: JsonElement?): JsonObject =
    if (value == null) {
        JsonObject(this - key)
    } else {
        JsonObject(this + (key to value))
    }

fun JsonObject.withString(key: String, value: String): JsonObject =
    JsonObject(this + (key to JsonPrimitive(value)))

fun JsonObject.withBoolean(key: String, value: Boolean): JsonObject =
    JsonObject(this + (key to JsonPrimitive(value)))

fun JsonObject.appendString(key: String, delta: String): JsonObject {
    val existing = get(key)?.asString ?: ""
    return withString(key, existing + delta)
}

fun JsonElement.deepMerge(other: JsonElement): JsonElement {
    val left = this as? JsonObject ?: return other
    val right = other as? JsonObject ?: return other
    val merged = left.toMutableMap()
    for ((k, v) in right) {
        val prev = merged[k]
        merged[k] = if (prev != null && prev is JsonObject && v is JsonObject) {
            prev.deepMerge(v)
        } else {
            v
        }
    }
    return JsonObject(merged)
}

fun JsonElement.toPrettyJson(): String =
    Json { prettyPrint = true }.encodeToString(JsonElement.serializer(), this)

/**
 * Best-effort parse of a JSON prefix (a tool's input while it streams):
 * closes open strings, arrays and objects. Null when even that doesn't parse.
 */
object PartialJson {
    fun parse(text: String): JsonElement? {
        parseJsonOrNull(text)?.let { return it }
        val closers = ArrayDeque<Char>()
        var inString = false
        var escaped = false
        for (ch in text) {
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (ch == '\\') {
                    escaped = true
                } else if (ch == '"') {
                    inString = false
                }
                continue
            }
            when (ch) {
                '"' -> inString = true
                '{' -> closers.addLast('}')
                '[' -> closers.addLast(']')
                '}', ']' -> if (closers.isNotEmpty()) closers.removeLast()
            }
        }
        val sb = StringBuilder(text)
        if (inString) sb.append(if (escaped) "\\\"" else "\"")
        while (sb.isNotEmpty() && (sb.last() == ',' || sb.last() == ':' || sb.last().isWhitespace())) {
            sb.deleteCharAt(sb.length - 1)
        }
        while (closers.isNotEmpty()) {
            sb.append(closers.removeLast())
        }
        return parseJsonOrNull(sb.toString())
    }
}
