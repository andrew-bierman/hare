// Speech-to-text for a voice call over the Gemini Live API, on the organization's own Google key.
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from 'agents/voice'
import { VoiceProviderError } from 'agents/voice/errors'
import {
	audioFrame,
	audioStreamEndFrame,
	BaseUrlError,
	type GeminiLiveEvent,
	geminiLiveUrl,
	parseServerFrame,
	setupFrame,
} from './google-live-protocol'

/** 10 s of 16 kHz mono 16-bit PCM. */
const MAX_BACKLOG_BYTES = 320_000
/** Covers the connect and the setup handshake together. */
const SETUP_TIMEOUT_MS = 10_000
/** A connection open this long proved useful even if nobody spoke. */
const STABLE_MS = 30_000
/** One entry per reconnect allowed in a row before the call ends. */
const RECONNECT_DELAYS_MS = [0, 500, 1_500]
/** A final not followed by a turn end or more speech closes the utterance after this. */
const SETTLE_MS = 600
/** After a turn end, how long the final for a pending interim may take. */
const FINAL_GRACE_MS = 1_500
/** After replaying a cut-off sentence, how long the first new transcript may take. */
const REPLAY_TIMEOUT_MS = 5_000
/** How long the server's remaining events for an utterance we already emitted may trail it. */
const TRAILING_MS = 2_000
/** Silence from the client that means its microphone is muted. */
const MIC_IDLE_MS = 1_000

const NORMAL_CLOSURE = 1000
/** Before `ready`, Google closes with these for a rejected key, model or setup. */
const REJECTED_CLOSE_CODES = [1007, 1008]

/** Opens an accepted WebSocket to `url`, or throws. The error must not contain `url`: it carries the key. */
export type GeminiLiveConnect = (url: string, signal: AbortSignal) => Promise<WebSocket>

export interface GeminiLiveSTTOptions {
	apiKey: string
	/** Vendor model id without the `google/` prefix. */
	model: string
	baseUrl?: string | null
	keyterms?: readonly string[]
	/** Replaced in tests; production upgrades an outbound `fetch`. */
	connect?: GeminiLiveConnect
}

export class GeminiLiveSTT implements Transcriber {
	readonly #options: GeminiLiveSTTOptions

	constructor(options: GeminiLiveSTTOptions) {
		this.#options = options
	}

	createSession(options: TranscriberSessionOptions = {}): TranscriberSession {
		return new GeminiLiveSession({ stt: this.#options, callbacks: options })
	}
}

interface Connection {
	readonly abort: AbortController
	socket: WebSocket | null
	ready: boolean
	/** The server announced it will close, and an utterance has to finish first. */
	goingAway: boolean
}

type Timer = ReturnType<typeof setTimeout>

class GeminiLiveSession implements TranscriberSession {
	readonly #stt: GeminiLiveSTTOptions
	/** Emptied when the session ends, which silences every later event. */
	#callbacks: TranscriberSessionOptions
	readonly #ready: Promise<void>
	#resolveReady!: () => void
	#rejectReady!: (error: Error) => void
	#ended = false

	/** Null between connections. Events from any other connection are stale and ignored. */
	#connection: Connection | null = null
	#wasReady = false
	/** Reconnects since a connection last proved useful. */
	#reconnects = 0
	/** The connection's current phase: reconnect delay, then setup timeout, then time to stable. */
	#phaseTimer: Timer | undefined
	#idleTimer: Timer | undefined
	readonly #backlog = new AudioBacklog()

	/** From the first transcript of an utterance until it is emitted. */
	#speaking = false
	#finals: string[] = []
	#interim = ''
	/** The text comes from a lost connection; the first transcript of the replayed audio replaces it. */
	#superseded = false
	/** The turn ended while an interim still awaited its final. */
	#turnEnded = false
	/** Emits the utterance if the server sends nothing more. */
	#flushTimer: Timer | undefined
	/** The interim the last utterance was emitted from, while its final may still arrive. */
	#owedFinal = ''
	#trailingUntil = 0

	constructor(options: { stt: GeminiLiveSTTOptions; callbacks: TranscriberSessionOptions }) {
		this.#stt = options.stt
		this.#callbacks = options.callbacks
		this.#ready = new Promise((resolve, reject) => {
			this.#resolveReady = resolve
			this.#rejectReady = reject
		})
		// A failure also goes to onFatalError, so nobody has to await this.
		this.#ready.catch(() => {})
		void this.#connect()
	}

	waitUntilReady(): Promise<void> {
		return this.#ready
	}

	feed(chunk: ArrayBuffer): void {
		if (this.#ended) return
		this.#backlog.push(chunk)
		if (this.#connection?.ready) this.#sendBacklog(this.#connection)
	}

	close(): void {
		if (this.#ended) return
		this.#end()
		this.#resolveReady()
	}

	async #connect(): Promise<void> {
		const connection: Connection = {
			abort: new AbortController(),
			socket: null,
			ready: false,
			goingAway: false,
		}
		this.#connection = connection
		this.#phaseTimer = setTimeout(() => {
			this.#lose({ connection, error: new VoiceProviderError('Gemini Live setup timed out') })
		}, SETUP_TIMEOUT_MS)

		let socket: WebSocket
		try {
			socket = await this.#openSocket(connection.abort.signal)
		} catch (error) {
			this.#lose({ connection, error: connectError(error) })
			return
		}
		if (this.#connection !== connection) {
			closeSocket(socket)
			return
		}
		connection.socket = socket
		// The runtime's default is Blob, which can only be read asynchronously.
		socket.binaryType = 'arraybuffer'
		socket.addEventListener('message', (message) => {
			for (const event of parseServerFrame(message.data as string | ArrayBuffer)) {
				// Checked for each event: handling one can close the session or replace the connection.
				if (this.#connection === connection) this.#handle({ connection, event })
			}
		})
		socket.addEventListener('close', ({ code }) => {
			this.#lose({
				connection,
				// The server's close reason stays out: it can echo the key.
				error: new VoiceProviderError(`Gemini Live connection closed (code ${code})`, {
					closeCode: code,
				}),
				rejected: !connection.ready && REJECTED_CLOSE_CODES.includes(code),
			})
		})
		socket.addEventListener('error', () => {
			this.#lose({ connection, error: new VoiceProviderError('Gemini Live connection failed') })
		})
		this.#send({ connection, frame: setupFrame(this.#stt) })
	}

	/** Async so that an invalid base URL rejects like any other connect failure. */
	async #openSocket(signal: AbortSignal): Promise<WebSocket> {
		return (this.#stt.connect ?? connectWebSocket)(geminiLiveUrl(this.#stt), signal)
	}

	#handle({ connection, event }: { connection: Connection; event: GeminiLiveEvent }): void {
		switch (event.type) {
			case 'ready':
				if (!connection.ready) this.#onReady(connection)
				break
			case 'interim':
			case 'final':
				this.#onTranscript(event)
				break
			case 'turn-end':
				this.#onTurnEnd()
				break
			case 'go-away':
				if (this.#speaking) connection.goingAway = true
				else this.#lose({ connection, error: goAwayError() })
				break
		}
	}

	#onReady(connection: Connection): void {
		connection.ready = true
		this.#wasReady = true
		clearTimeout(this.#phaseTimer)
		this.#phaseTimer = setTimeout(() => {
			this.#reconnects = 0
		}, STABLE_MS)
		// Also when no transcript has arrived yet: the lost connection may have swallowed the start of a sentence.
		const replay = this.#backlog.rewind()
		if (this.#speaking) {
			this.#superseded = replay === 'complete'
			this.#flushAfter(REPLAY_TIMEOUT_MS)
		}
		this.#sendBacklog(connection)
		this.#resolveReady()
	}

	#sendBacklog(connection: Connection): void {
		let sentAny = false
		for (let chunk = this.#backlog.peekUnsent(); chunk; chunk = this.#backlog.peekUnsent()) {
			if (!this.#send({ connection, frame: audioFrame(chunk) })) return
			this.#backlog.sent++
			sentAny = true
		}
		if (sentAny) {
			clearTimeout(this.#idleTimer)
			this.#idleTimer = setTimeout(() => {
				this.#send({ connection, frame: audioStreamEndFrame() })
			}, MIC_IDLE_MS)
		}
	}

	#send({ connection, frame }: { connection: Connection; frame: string }): boolean {
		try {
			connection.socket?.send(frame)
			return true
		} catch {
			this.#lose({ connection, error: new VoiceProviderError('Gemini Live connection failed') })
			return false
		}
	}

	#onTranscript(event: { type: 'interim' | 'final'; text: string }): void {
		const text = event.text.trim()
		if (!text) return
		const isFinal = event.type === 'final'
		if (isFinal) {
			const owed = Date.now() < this.#trailingUntil ? this.#owedFinal : ''
			this.#owedFinal = ''
			// Already emitted, unless it fits the speech now in progress just as well.
			if (resembles(text, owed) && !resembles(text, this.#interim)) return
		} else if (this.#turnEnded && this.#interim && !resembles(text, this.#interim)) {
			// New speech, not a revision: the ended turn's final is not coming before it.
			this.#flush()
			if (this.#ended) return
		}
		if (this.#superseded) {
			this.#superseded = false
			this.#finals = []
			this.#backlog.transcribed = 0
		}
		const isStart = !this.#speaking
		this.#speaking = true
		if (isFinal) {
			this.#finals.push(text)
			this.#interim = ''
			this.#backlog.transcribed = this.#backlog.sent
			this.#flushAfter(SETTLE_MS)
		} else {
			this.#interim = text
			// Speech goes on, so only an ended turn keeps its deadline.
			if (!this.#turnEnded) clearTimeout(this.#flushTimer)
		}
		if (isStart) this.#callbacks.onSpeechStart?.()
		this.#callbacks.onInterim?.(this.#text())
		if (isFinal && this.#turnEnded) this.#flush()
	}

	#onTurnEnd(): void {
		if (!this.#speaking || this.#turnEnded) return
		if (!this.#interim && !this.#superseded) {
			this.#flush()
			return
		}
		// Soon after an utterance this may be its own late turn end, so it must not end the next one: without
		// the flag, further speech cancels the deadline.
		this.#turnEnded = Date.now() >= this.#trailingUntil
		this.#flushAfter(FINAL_GRACE_MS)
	}

	#flushAfter(delayMs: number): void {
		clearTimeout(this.#flushTimer)
		this.#flushTimer = setTimeout(() => this.#flush(), delayMs)
	}

	/** Ends the utterance in progress and emits it. */
	#flush(): void {
		const text = this.#text()
		// Only a whole utterance proves a connection useful: one that fails after each interim must run out of retries.
		if (text && !this.#superseded) this.#reconnects = 0
		this.#owedFinal = this.#interim
		this.#trailingUntil = Date.now() + TRAILING_MS
		this.#resetUtterance()
		this.#backlog.dropSent()
		if (text) this.#callbacks.onUtterance?.(text)
		// Read after the callback, which may have closed the session.
		const connection = this.#connection
		if (connection?.goingAway) this.#lose({ connection, error: goAwayError() })
	}

	#text(): string {
		if (this.#finals.length === 0) return this.#interim
		if (!this.#interim) return this.#finals.join(' ')
		return `${this.#finals.join(' ')} ${this.#interim}`
	}

	#resetUtterance(): void {
		clearTimeout(this.#flushTimer)
		this.#speaking = false
		this.#finals = []
		this.#interim = ''
		this.#superseded = false
		this.#turnEnded = false
	}

	/** Drops `connection` and replaces it, or ends the call when that is pointless. */
	#lose(options: { connection: Connection; error: Error; rejected?: boolean }): void {
		if (this.#connection !== options.connection) return
		this.#disconnect()
		// The utterance in progress stays: the next connection replays its audio.
		clearTimeout(this.#flushTimer)
		this.#turnEnded = false
		this.#owedFinal = ''
		this.#trailingUntil = 0

		const delayMs = RECONNECT_DELAYS_MS[this.#reconnects]
		if (!this.#wasReady || options.rejected || delayMs === undefined) {
			const { onFatalError } = this.#callbacks
			this.#end()
			onFatalError?.(options.error)
			this.#rejectReady(options.error)
			return
		}
		this.#reconnects++
		this.#phaseTimer = setTimeout(() => void this.#connect(), delayMs)
	}

	#disconnect(): void {
		const connection = this.#connection
		this.#connection = null
		clearTimeout(this.#phaseTimer)
		clearTimeout(this.#idleTimer)
		if (connection?.socket) closeSocket(connection.socket)
		else connection?.abort.abort()
	}

	#end(): void {
		this.#ended = true
		this.#callbacks = {}
		this.#disconnect()
		this.#resetUtterance()
		this.#backlog.clear()
	}
}

const BACKLOG_COMPACT_THRESHOLD = 64

/** The audio since the last emitted utterance, bounded by dropping the oldest in O(1) amortized time. */
class AudioBacklog {
	#chunks: Array<ArrayBuffer | undefined> = []
	#head = 0
	#bytes = 0
	/** The oldest audio was dropped, so a replay cannot reproduce the whole utterance. */
	#truncated = false
	/** How many chunks the current connection has been sent. */
	sent = 0
	/** How many chunks had been sent when the last final segment arrived. */
	transcribed = 0

	push(chunk: ArrayBuffer): void {
		this.#chunks.push(chunk)
		this.#bytes += chunk.byteLength
		while (this.#bytes > MAX_BACKLOG_BYTES && this.#head < this.#chunks.length) {
			const dropped = this.#chunks[this.#head]
			this.#chunks[this.#head] = undefined
			this.#head += 1
			this.#bytes -= dropped?.byteLength ?? 0
			this.sent = Math.max(0, this.sent - 1)
			this.transcribed = Math.max(0, this.transcribed - 1)
			this.#truncated = true
		}
		this.#maybeCompact()
	}

	peekUnsent(): ArrayBuffer | undefined {
		return this.#chunks[this.#head + this.sent]
	}

	/**
	 * Marks audio for sending again. `complete` replays the whole utterance, so its text so far must be
	 * replaced; `partial` replays only what follows the last final segment, so the finals must be kept.
	 */
	rewind(): 'complete' | 'partial' {
		this.sent = this.#truncated ? this.transcribed : 0
		return this.#truncated ? 'partial' : 'complete'
	}

	dropSent(): void {
		const count = Math.min(this.sent, this.#chunks.length - this.#head)
		for (let i = 0; i < count; i++) {
			const dropped = this.#chunks[this.#head]
			this.#chunks[this.#head] = undefined
			this.#head += 1
			this.#bytes -= dropped?.byteLength ?? 0
		}
		this.sent = 0
		this.transcribed = 0
		this.#truncated = false
		if (this.#head === this.#chunks.length) {
			this.#chunks.length = 0
			this.#head = 0
		} else {
			this.#maybeCompact()
		}
	}

	clear(): void {
		this.#chunks.length = 0
		this.#head = 0
		this.#bytes = 0
		this.sent = 0
		this.transcribed = 0
		this.#truncated = false
	}

	#maybeCompact(): void {
		if (this.#head >= BACKLOG_COMPACT_THRESHOLD && this.#head * 2 >= this.#chunks.length) {
			this.#chunks = this.#chunks.slice(this.#head)
			this.#head = 0
		}
	}
}

const WORD_PATTERN = /[\p{L}\p{N}]+/gu

/** Whether two transcripts are likely versions of the same speech: they share half the words of the shorter. */
function resembles(a: string, b: string): boolean {
	if (!a || !b) return false
	const wordsA = wordsOf(a)
	if (wordsA.size === 0) return false
	const wordsB = wordsOf(b)
	if (wordsB.size === 0) return false
	const [shorter, longer] = wordsA.size <= wordsB.size ? [wordsA, wordsB] : [wordsB, wordsA]
	const needed = Math.ceil(shorter.size / 2)
	let shared = 0
	for (const word of shorter) {
		if (longer.has(word)) {
			shared += 1
			if (shared >= needed) return true
		}
	}
	return false
}

function wordsOf(text: string): Set<string> {
	return new Set(text.toLowerCase().match(WORD_PATTERN))
}

const connectWebSocket: GeminiLiveConnect = async (url, signal) => {
	const response = await fetch(url, { headers: { Upgrade: 'websocket' }, signal })
	const socket = response.webSocket
	if (!socket) {
		throw new VoiceProviderError('Gemini Live refused the WebSocket', { status: response.status })
	}
	socket.accept()
	return socket
}

/** Keeps only the HTTP status of a connect failure: fetch errors can contain the URL, and so the key. */
function connectError(error: unknown): Error {
	if (error instanceof BaseUrlError) return error
	const status = error instanceof VoiceProviderError ? error.status : undefined
	return status === undefined
		? new VoiceProviderError('Gemini Live connection failed')
		: new VoiceProviderError(`Gemini Live connection failed (HTTP ${status})`, { status })
}

function goAwayError(): Error {
	return new VoiceProviderError('Gemini Live ended the connection')
}

function closeSocket(socket: WebSocket): void {
	try {
		socket.close(NORMAL_CLOSURE)
	} catch {
		// Already closed.
	}
}
