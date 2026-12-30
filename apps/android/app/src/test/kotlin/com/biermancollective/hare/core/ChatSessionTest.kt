package com.biermancollective.hare.core

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeChatSocket : ChatSocket {
    val sent = mutableListOf<String>()
    var closed = false

    override suspend fun send(text: String) {
        sent.add(text)
    }

    override suspend fun receive(): String = error("unused in frame-driven test")

    override fun close() {
        closed = true
    }
}

class ChatSessionTest {
    @Test
    fun sendStreamStopAndErrorWithFakeSocket() = runTest {
        val socket = FakeChatSocket()
        val session = ChatSession(agentId = "a1", connector = { socket })
        session.attachSocketForTesting(socket)

        // Connected
        session.handle("""{"type":"cf_agent_identity","name":"a1.u1","agent":"hare-chat"}""")
        assertEquals(ConnectionStatus.CONNECTED, session.state.value.status)

        // Send message
        val sentOk = session.send("Hello Hare")
        assertTrue(sentOk)
        assertEquals(1, session.state.value.messages.size)
        assertEquals("Hello Hare", session.state.value.messages[0].text)
        val sentFrame = HareJson.parseToJsonElement(socket.sent.last()).asObject!!
        assertEquals("cf_agent_use_chat_request", sentFrame["type"]?.asString)
        assertTrue(socket.sent.last().contains("submit-message"))
        val reqId = sentFrame["id"]?.asString!!

        // Stream reply chunks for that request id
        session.handle(
            """{"type":"cf_agent_use_chat_response","id":"$reqId","body":"{\"type\":\"start\",\"messageId\":\"m-asst\"}","done":false}""",
        )
        session.handle(
            """{"type":"cf_agent_use_chat_response","id":"$reqId","body":"{\"type\":\"text-start\",\"id\":\"t1\"}","done":false}""",
        )
        session.handle(
            """{"type":"cf_agent_use_chat_response","id":"$reqId","body":"{\"type\":\"text-delta\",\"id\":\"t1\",\"delta\":\"Hi \"}","done":false}""",
        )
        assertTrue(session.state.value.isBusy)
        assertEquals("Hi ", session.state.value.streaming?.text)

        // Stop sends cancel frame
        session.stop()
        assertTrue(socket.sent.last().contains("cf_agent_chat_request_cancel"))
        assertTrue(socket.sent.last().contains(reqId))

        // Complete stream
        session.handle(
            """{"type":"cf_agent_use_chat_response","id":"$reqId","body":"{\"type\":\"text-delta\",\"id\":\"t1\",\"delta\":\"there!\"}","done":false}""",
        )
        session.handle(
            """{"type":"cf_agent_use_chat_response","id":"$reqId","body":"{\"type\":\"text-end\",\"id\":\"t1\"}","done":true}""",
        )
        assertNull(session.state.value.streaming)
        assertFalse(session.state.value.isBusy)
        assertEquals("Hi there!", session.state.value.shown.last().text)

        // Error frame
        session.handle("""{"type":"cf_agent_use_chat_response","id":"req-2","body":"boom","done":true,"error":true}""")
        assertEquals("boom", session.state.value.errorText)
    }

    @Test
    fun threadReplacementUpdatesStoredMessages() = runTest {
        val socket = FakeChatSocket()
        val session = ChatSession(agentId = "a1", connector = { socket })
        session.attachSocketForTesting(socket)

        session.handle(
            """{"type":"cf_agent_chat_messages","messages":[{"id":"m1","role":"user","parts":[{"type":"text","text":"Old"}]}]}""",
        )
        assertEquals(1, session.state.value.messages.size)
        assertEquals("Old", session.state.value.messages[0].text)

        session.handle(
            """{"type":"cf_agent_chat_messages","messages":[{"id":"m2","role":"user","parts":[{"type":"text","text":"New"}]}]}""",
        )
        assertEquals(1, session.state.value.messages.size)
        assertEquals("m2", session.state.value.messages[0].id)
        assertEquals("New", session.state.value.messages[0].text)
    }
}
