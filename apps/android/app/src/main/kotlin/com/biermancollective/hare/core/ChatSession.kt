package com.biermancollective.hare.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

enum class ConnectionStatus {
    CONNECTING,
    CONNECTED,
    RECONNECTING,
}

data class ChatState(
    val status: ConnectionStatus = ConnectionStatus.CONNECTING,
    val messages: List<UIMessage> = emptyList(),
    val queuedIds: Set<String> = emptySet(),
    val streaming: UIMessage? = null,
    val errorText: String? = null,
    val connectionError: String? = null,
    val hasThread: Boolean = false,
    val isBusy: Boolean = false,
) {
    /** The thread to draw: stored messages with the streaming reply merged in ahead of queued messages. */
    val shown: List<UIMessage>
        get() {
            val stream = streaming ?: return messages
            val idx = messages.indexOfFirst { it.id == stream.id }
            return if (idx >= 0) {
                messages.toMutableList().apply { set(idx, stream) }
            } else {
                val insertAt = messages.indexOfFirst { it.id in queuedIds }.takeIf { it >= 0 } ?: messages.size
                messages.toMutableList().apply { add(insertAt, stream) }
            }
        }
}

/**
 * One member's thread with an agent over the agent WebSocket (`docs/revamp/05-client-protocol.md`).
 * Pure Kotlin (no Android imports) so it can be unit-tested with a fake [ChatSocket].
 */
class ChatSession(
    val agentId: String,
    private val connector: ChatConnector,
    private val scope: CoroutineScope? = null,
    private val retryDelayMs: (Int) -> Long = { attempt -> (1_000L shl attempt.coerceAtMost(4)).coerceAtMost(15_000L) },
) {
    private val _state = MutableStateFlow(ChatState())
    val state: StateFlow<ChatState> = _state.asStateFlow()

    private var socket: ChatSocket? = null
    private var connectedBefore = false
    private val reducers = mutableMapOf<String, MessageStreamReducer>()
    private var activeRequestId: String? = null
    private val openRequests = mutableListOf<Pair<String, String?>>()
    private var probedRequests: List<String> = emptyList()

    private var messages: List<UIMessage> = emptyList()
    private var queuedIds: Set<String> = emptySet()
    private var streaming: UIMessage? = null
    private var status: ConnectionStatus = ConnectionStatus.CONNECTING
    private var errorText: String? = null
    private var connectionError: String? = null
    private var hasThread: Boolean = false

    private fun publish() {
        _state.value = ChatState(
            status = status,
            messages = messages,
            queuedIds = queuedIds,
            streaming = streaming,
            errorText = errorText,
            connectionError = connectionError,
            hasThread = hasThread,
            isBusy = activeRequestId != null || openRequests.isNotEmpty(),
        )
    }

    /** Connects and reconnects with a fresh token whenever the socket drops until cancelled. */
    suspend fun run() {
        var attempt = 0
        while (true) {
            status = if (connectedBefore) ConnectionStatus.RECONNECTING else ConnectionStatus.CONNECTING
            publish()
            try {
                val sock = connector()
                socket = sock
                sock.send(resumeRequestFrame())
                while (true) {
                    val text = sock.receive()
                    attempt = 0
                    handle(text)
                }
            } catch (e: CancellationException) {
                dropSocket()
                throw e
            } catch (e: Exception) {
                connectionError = e.message ?: "Connection lost"
                publish()
                if (e is SignInError.NotSignedIn) {
                    dropSocket()
                    return
                }
            }
            dropSocket()
            attempt += 1
            delay(retryDelayMs(attempt))
        }
    }

    /** Applies one incoming JSON frame from the agent. Unknown frames are ignored, never fatal. */
    fun handle(text: String) {
        val frame = parseJsonOrNull(text)?.asObject ?: return
        val type = frame["type"]?.asString ?: return
        when (type) {
            "cf_agent_identity" -> {
                status = ConnectionStatus.CONNECTED
                connectedBefore = true
                connectionError = null
                publish()
            }
            "cf_agent_chat_messages" -> {
                frame["messages"]?.asArray?.let { list ->
                    messages = list.mapNotNull { UIMessage.fromJson(it) }
                    hasThread = true
                }
                queuedIds = frame["queuedMessageIds"]?.asArray
                    ?.mapNotNull { it.asString }
                    ?.toSet()
                    ?: emptySet()
                reconcileAfterThreadSync()
                publish()
            }
            "cf_agent_use_chat_response" -> {
                val id = frame["id"]?.asString ?: return
                handleResponse(id, frame)
                publish()
            }
            "cf_agent_message_updated" -> {
                val raw = frame["message"] ?: return
                val updated = UIMessage.fromJson(raw) ?: return
                val idx = messages.indexOfFirst { it.id == updated.id }
                messages = if (idx >= 0) {
                    messages.toMutableList().apply { set(idx, updated) }
                } else {
                    messages + updated
                }
                publish()
            }
            "cf_agent_stream_resuming" -> {
                val id = frame["id"]?.asString ?: return
                val active = activeRequestId
                if (active != null && active != id) {
                    finish(active)
                }
                reducers[id] = MessageStreamReducer()
                activeRequestId = id
                publish()
                val ack = buildJsonObject {
                    put("type", "cf_agent_stream_resume_ack")
                    put("id", id)
                }.toString()
                val sock = socket
                if (sock != null && scope != null) {
                    scope.launch { runCatching { sock.send(ack) } }
                }
            }
            "cf_agent_stream_resume_none" -> {
                val ended = probedRequests
                probedRequests = emptyList()
                for (id in ended) finish(id)
                publish()
            }
            else -> Unit
        }
    }

    private fun handleResponse(id: String, frame: JsonObject) {
        val body = (frame["body"]?.asString ?: "").trim()
        if (frame["error"]?.asBoolean == true) {
            errorText = body.ifEmpty { "The reply failed." }
            finish(id)
            return
        }
        if (body.isNotEmpty()) {
            val chunk = parseJsonOrNull(body)
            if (chunk != null) {
                if (frame["replay"]?.asBoolean == true && frame["seq"]?.asDouble == 0.0) {
                    reducers[id] = MessageStreamReducer()
                }
                var reducer = reducers[id]
                if (reducer == null) {
                    val continuing = if (frame["continuation"]?.asBoolean == true) {
                        messages.lastOrNull { it.role == MessageRole.ASSISTANT }
                    } else {
                        null
                    }
                    reducer = MessageStreamReducer(continuing = continuing)
                    reducers[id] = reducer
                } else if (frame["continuation"]?.asBoolean == true && reducer.message.parts.isEmpty()) {
                    val lastAssistant = messages.lastOrNull { it.role == MessageRole.ASSISTANT }
                    if (lastAssistant != null) {
                        reducer = MessageStreamReducer(continuing = lastAssistant)
                        reducers[id] = reducer
                    }
                }
                reducer.apply(chunk)
                activeRequestId = id
                streaming = reducer.message
                reducer.errorText?.let { errorText = it }
            }
        }
        if (frame["done"]?.asBoolean == true) {
            finish(id)
        }
    }

    private fun finish(id: String) {
        val complete = reducers.remove(id)?.message
        val reply = complete ?: if (activeRequestId == id) streaming else null
        if (reply != null && reply.parts.isNotEmpty()) {
            val idx = messages.indexOfFirst { it.id == reply.id }
            messages = if (idx >= 0) {
                if (complete != null) messages.toMutableList().apply { set(idx, reply) } else messages
            } else {
                val insertAt = messages.indexOfFirst { it.id in queuedIds }.takeIf { it >= 0 } ?: messages.size
                messages.toMutableList().apply { add(insertAt, reply) }
            }
        }
        if (activeRequestId == id) {
            activeRequestId = null
            streaming = null
        }
        openRequests.removeAll { it.first == id }
    }

    private fun reconcileAfterThreadSync() {
        val hasStreaming = activeRequestId == null && queuedIds.isEmpty() && streaming != null
        if (openRequests.isEmpty() && !hasStreaming) return
        val ids = messages.map { it.id }.toSet()
        val lastId = messages.lastOrNull()?.id
        if (openRequests.isNotEmpty()) {
            val completed = openRequests.filter { (req, msgId) ->
                msgId != null && msgId in ids && msgId !in queuedIds && lastId != msgId &&
                    (req != activeRequestId || streaming == null)
            }.map { it.first }
            for (id in completed) {
                reducers.remove(id)
                openRequests.removeAll { it.first == id }
            }
        }
        if (hasStreaming && streaming?.id in ids) {
            streaming = null
        }
    }

    /** Sends a user message using `cf_agent_use_chat_request` (`submit-message`). */
    suspend fun send(text: String): Boolean {
        val trimmed = text.trim()
        val sock = socket ?: return false
        if (trimmed.isEmpty() || status != ConnectionStatus.CONNECTED) return false
        errorText = null
        val userMessage = UIMessage.user(trimmed)
        messages = messages + userMessage
        publish()
        val ok = sendChatRequest(sock, messages, trigger = "submit-message", carrying = userMessage.id)
        if (!ok) {
            messages = messages.filterNot { it.id == userMessage.id }
            publish()
        }
        return ok
    }

    /** Retries the last user message using `cf_agent_use_chat_request` (`regenerate-message`). */
    suspend fun retry(): Boolean {
        val sock = socket ?: return false
        if (status != ConnectionStatus.CONNECTED || _state.value.isBusy) return false
        val lastUserIdx = messages.indexOfLast { it.role == MessageRole.USER }
        if (lastUserIdx < 0) return false
        errorText = null
        val replaced = messages.subList(lastUserIdx + 1, messages.size)
        messages = messages.subList(0, lastUserIdx + 1)
        publish()
        val ok = sendChatRequest(sock, messages, trigger = "regenerate-message", carrying = null)
        if (!ok) {
            messages = messages + replaced
            publish()
        }
        return ok
    }

    /** Cancels the active reply with `cf_agent_chat_request_cancel`. */
    suspend fun stop() {
        val sock = socket ?: return
        val id = activeRequestId ?: openRequests.firstOrNull()?.first ?: return
        val frame = buildJsonObject {
            put("type", "cf_agent_chat_request_cancel")
            put("id", id)
        }.toString()
        runCatching { sock.send(frame) }
    }

    /** Approves or denies a tool call waiting in `approval-requested`. */
    suspend fun answerApproval(tool: UIPart.ToolPart, approved: Boolean): Boolean {
        val sock = socket ?: return false
        val frame = buildJsonObject {
            put("type", "cf_agent_tool_approval")
            put("toolCallId", tool.toolCallId)
            put("approved", approved)
            put("autoContinue", true)
            tool.approvalId?.let { put("approvalId", it) }
        }.toString()
        return runCatching { sock.send(frame) }.isSuccess
    }

    /** For unit tests that drive frames directly against a fake socket. */
    fun attachSocketForTesting(testSocket: ChatSocket) {
        socket = testSocket
    }

    private suspend fun sendChatRequest(
        sock: ChatSocket,
        thread: List<UIMessage>,
        trigger: String,
        carrying: String?,
    ): Boolean {
        val reqId = UUID.randomUUID().toString().lowercase()
        val bodyJson = buildJsonObject {
            put("messages", JsonArray(thread.map { it.toJson() }))
            put("trigger", trigger)
        }.toString()
        val frame = buildJsonObject {
            put("type", "cf_agent_use_chat_request")
            put("id", reqId)
            put(
                "init",
                buildJsonObject {
                    put("method", "POST")
                    put("body", bodyJson)
                },
            )
        }.toString()
        openRequests.add(reqId to carrying)
        publish()
        return try {
            sock.send(frame)
            true
        } catch (e: Exception) {
            openRequests.removeAll { it.first == reqId }
            errorText = e.message ?: "Failed to send message"
            publish()
            false
        }
    }

    private fun resumeRequestFrame(): String {
        probedRequests = openRequests.map { it.first }.toMutableList().apply {
            activeRequestId?.let { if (it !in this) add(it) }
        }
        return buildJsonObject {
            put("type", "cf_agent_stream_resume_request")
            if (probedRequests.isNotEmpty()) {
                put("requestIds", JsonArray(probedRequests.map { JsonPrimitive(it) }))
            }
        }.toString()
    }

    private fun dropSocket() {
        socket?.close()
        socket = null
        reducers.clear()
        if (status == ConnectionStatus.CONNECTED) {
            status = ConnectionStatus.RECONNECTING
        }
        publish()
    }
}
