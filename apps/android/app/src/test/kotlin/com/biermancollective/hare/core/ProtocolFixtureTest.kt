package com.biermancollective.hare.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ProtocolFixtureTest {
    private val fixturesDir: File by lazy {
        val prop = System.getProperty("hare.protocolFixturesDir")
        assertNotNull("hare.protocolFixturesDir system property must be set", prop)
        File(prop!!)
    }

    private val chatScenarios = listOf(
        "text",
        "tool-call",
        "reasoning",
        "error",
        "regenerate",
        "queue",
        "stop",
        "resume",
        "history",
        "approval",
        "sub-agent",
    )

    private fun loadFixture(name: String): JsonObject {
        val file = File(fixturesDir, "$name.json")
        assertTrue("Missing fixture file: ${file.absolutePath}", file.isFile)
        return HareJson.parseToJsonElement(file.readText()).asObject!!
    }

    private fun incomingFrames(fixture: JsonObject): List<JsonObject> =
        (fixture["frames"]?.asArray ?: JsonArray(emptyList()))
            .filter { it["dir"]?.asString == "in" }
            .mapNotNull { it["frame"]?.asObject }

    @Test
    fun reducerMatchesRecordedRepliesForAllChatFixtures() {
        for (scenario in chatScenarios) {
            val fixture = loadFixture(scenario)
            val reducers = mutableMapOf<String, MessageStreamReducer>()
            val order = mutableListOf<String>()

            for (frame in incomingFrames(fixture)) {
                if (frame["type"]?.asString != "cf_agent_use_chat_response") continue
                if (frame["error"]?.asBoolean == true) continue
                if (frame["continuation"]?.asBoolean == true) continue
                val id = frame["id"]?.asString ?: continue
                val body = frame["body"]?.asString ?: continue
                val chunk = parseJsonOrNull(body) ?: continue
                if (id !in reducers) {
                    order.add(id)
                    reducers[id] = MessageStreamReducer()
                }
                reducers.getValue(id).apply(chunk)
            }

            val expected = fixture["replies"]?.asArray ?: JsonArray(emptyList())
            assertEquals("$scenario request order", expected.mapNotNull { it["request"]?.asString }, order)
            for (reply in expected) {
                val request = reply["request"]?.asString ?: error("$scenario missing request id")
                val expectedMsg = reply["message"]
                val actualMsg = reducers.getValue(request).message.toJson()
                assertEquals("$scenario $request", expectedMsg, actualMsg)
            }
        }
    }

    @Test
    fun sessionEndsWithLastSentThread() {
        val threadScenarios = listOf(
            "text", "tool-call", "reasoning", "regenerate", "queue", "stop", "resume", "approval", "sub-agent",
        )
        for (scenario in threadScenarios) {
            val fixture = loadFixture(scenario)
            val session = ChatSession(
                agentId = "fixture-$scenario",
                connector = { error("not used") },
            )
            val frames = incomingFrames(fixture)
            for (frame in frames) {
                session.handle(frame.toString())
            }
            val lastMessages = frames.lastOrNull { it["type"]?.asString == "cf_agent_chat_messages" }
                ?.get("messages")?.asArray
            assertNotNull("$scenario last cf_agent_chat_messages", lastMessages)
            assertEquals(
                "$scenario thread",
                lastMessages!!.toList(),
                session.state.value.shown.map { it.toJson() },
            )
            assertNull("$scenario streaming cleared", session.state.value.streaming)
            assertNull("$scenario errorText cleared", session.state.value.errorText)
        }
    }

    @Test
    fun errorFixtureEndsTurnWithErrorMessage() {
        val fixture = loadFixture("error")
        val session = ChatSession(agentId = "fixture-error", connector = { error("not used") })
        for (frame in incomingFrames(fixture)) {
            session.handle(frame.toString())
        }
        assertEquals("stub model failure", session.state.value.errorText)
        assertNull(session.state.value.streaming)
    }

    @Test
    fun unknownPartPreservesRawJson() {
        val raw: JsonElement = buildJsonObject {
            put("type", "future-widget")
            put("spec", buildJsonObject { put("rows", 3) })
        }
        val parsed = UIPart.fromJson(raw)
        assertEquals(UIPart.Unknown("future-widget", raw), parsed)

        val textWithoutText = buildJsonObject { put("type", "text") }
        assertEquals(UIPart.Unknown("text", textWithoutText), UIPart.fromJson(textWithoutText))
    }
}
