package com.biermancollective.hare.core

import kotlinx.coroutines.channels.Channel
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException

/** A text WebSocket to an agent (`OkHttpChatSocket` in the app, a fake in tests). */
interface ChatSocket {
    suspend fun send(text: String)
    suspend fun receive(): String
    fun close()
}

/** Opens a new socket with a fresh connect token (called on every connect and reconnect). */
typealias ChatConnector = suspend () -> ChatSocket

/**
 * OkHttp WebSocket implementation for the Hare agent protocol.
 * Native clients send no `Origin` header, and URLs containing `hare_token` are never logged.
 */
class OkHttpChatSocket private constructor(
    private val socket: WebSocket,
    private val incoming: Channel<String>,
) : ChatSocket {

    override suspend fun send(text: String) {
        if (!socket.send(text)) {
            throw IOException("WebSocket is not open")
        }
    }

    override suspend fun receive(): String {
        val result = incoming.receiveCatching()
        return result.getOrNull() ?: throw (result.exceptionOrNull() ?: IOException("WebSocket closed"))
    }

    override fun close() {
        socket.close(1000, null)
        incoming.close()
    }

    companion object {
        fun url(baseUrl: HttpUrl, token: ConnectToken): HttpUrl {
            val scheme = if (baseUrl.scheme.equals("http", ignoreCase = true)) "ws" else "wss"
            return baseUrl.newBuilder()
                .scheme(if (scheme == "ws") "http" else "https")
                .encodedPath("/")
                .addPathSegment("agents")
                .addPathSegment(token.agent)
                .addPathSegment(token.name)
                .addQueryParameter("hare_token", token.token)
                .build()
        }

        fun urlString(baseUrlString: String, token: ConnectToken): String {
            val httpUrl = url(baseUrlString.trimEnd('/').toHttpUrl(), token)
            val wsScheme = if (httpUrl.scheme == "http") "ws" else "wss"
            return "$wsScheme://${httpUrl.toString().substringAfter("://")}"
        }

        fun connect(
            client: OkHttpClient,
            baseUrl: HttpUrl,
            token: ConnectToken,
        ): ChatSocket {
            val wsUrl = urlString(baseUrl.toString(), token)
            val request = Request.Builder()
                .url(wsUrl)
                .build()
            val incoming = Channel<String>(capacity = Channel.UNLIMITED)
            val listener = object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    incoming.trySend(text)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    incoming.close()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    incoming.close()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    incoming.close(t)
                }
            }
            val ws = client.newWebSocket(request, listener)
            return OkHttpChatSocket(ws, incoming)
        }
    }
}
