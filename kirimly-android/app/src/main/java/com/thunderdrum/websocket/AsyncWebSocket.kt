package com.thunderdrum.websocket

import okhttp3.*
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit

enum class MessageType {
    TEXT, BINARY
}

class AsyncWebSocket(private val url: String) {
    private val client = OkHttpClient.Builder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    
    private var webSocket: WebSocket? = null
    private var listener: Listener? = null

    interface Listener {
        fun onConnected()
        fun onDisconnected()
        fun onStringMessage(message: String?, type: MessageType?)
        fun onBinaryMessage(data: ByteBuffer?, type: MessageType?)
        fun onError(error: Throwable?)
    }

    fun addListener(listener: Listener) {
        this.listener = listener
    }

    fun connect() {
        val request = Request.Builder().url(url).build()
        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                listener?.onConnected()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                listener?.onStringMessage(text, MessageType.TEXT)
            }

            override fun onMessage(webSocket: WebSocket, bytes: okio.ByteString) {
                listener?.onBinaryMessage(ByteBuffer.wrap(bytes.toByteArray()), MessageType.BINARY)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                listener?.onDisconnected()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                this@AsyncWebSocket.webSocket = null
                listener?.onError(t)
                listener?.onDisconnected()
            }
        })
    }

    fun disconnect() {
        webSocket?.close(1000, "Disconnect")
        webSocket = null
    }

    fun sendText(text: String) {
        webSocket?.send(text)
    }
}
