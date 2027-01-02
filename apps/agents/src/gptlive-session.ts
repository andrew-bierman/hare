// Full-duplex voice call over OpenAI GPT-Live, speaking `agents/voice` protocol v1 to Hare's clients.
// GPT-Live holds the conversation; anything that needs tools or thought it delegates, and Hare answers the
// delegation from Think. It sends no turn boundaries and no end of speech, so both are worked out here.
import { cloudflareGatewayHeaders } from '@hare/definition'
import type { Connection } from 'agents'
import { VoiceProviderError } from 'agents/voice/errors'
import { type OwnKeyLeg } from './byok'
import {
	gptLiveAppendFrame,
	gptLiveAudioAppendFrame,
	gptLiveCloseFrame,
	gptLiveStartFrame,
	gptLiveUrl,
	parseGptLiveServerFrame,
	splitForAppend,
} from './gptlive-protocol'
import type { LiveSocketConnect } from './live-voice-session'
import { watchForStalls } from './voice-timing'
import { describeError } from './describe-error'

const SETUP_TIMEOUT_MS = 10_000
/** How long `session.closed`, which carries the final usage, is waited for after hanging up. */
const CLOSE_TIMEOUT_MS = 5_000
/** A speaker quiet for this long has finished a turn. GPT-Live marks none. */
const TURN_GAP_MS = 1_200
/** Output audio quiet for this long means the model stopped speaking. GPT-Live sends no end of speech. */
const SPEECH_GAP_MS = 600
/** A delegation arrives before the words that asked for it are all transcribed; they are waited for. */
const REQUEST_SETTLE_MS = 600
const REQUEST_SETTLE_TRIES = 4
/** After an interrupt, the longest the reply still arriving is dropped for. */
const DISCARD_MAX_MS = 3_000
const NORMAL_CLOSURE = 1000
const AUDIO_CONFIG_FRAME = '{"type":"audio_config","format":"pcm16","sampleRate":24000}'
const PLAYBACK_INTERRUPT_FRAME = '{"type":"playback_interrupt"}'
const TRANSCRIPT_START_ASSISTANT_FRAME = '{"type":"transcript_start","role":"assistant"}'
const STATUS_FRAMES = {
	idle: '{"type":"status","status":"idle"}',
	listening: '{"type":"status","status":"listening"}',
	speaking: '{"type":"status","status":"speaking"}',
} as const
const CLOSE_REASONS: Record<string, string> = {
	expired: 'The live voice session reached its time limit',
	content: 'The live voice session was ended by a safety filter',
	remote_hangup: 'The live voice session was ended by the provider',
	connection_lost: 'The live voice connection was lost',
}

/** Added to the agent's instructions: GPT-Live has no tools of its own, only the hand-off. */
export const GPT_LIVE_DELEGATION_INSTRUCTIONS =
	'You are the voice of this agent. Answer small talk yourself. For anything that needs tools, memory, files, the web, or careful thought, delegate to the backend, tell the caller briefly that you are on it, and keep talking with them while it works. Never invent a result: say only what the backend returned.'

/** A live call as `HareChat` drives it, whichever provider is on the other end. */
export interface LiveCall {
	readonly ended: boolean
	sendAudio(pcm16k: ArrayBuffer): void
	/** Text from the caller's keyboard, or, by default, from the app for the model to act on. */
	sendText(text: string, from?: 'caller' | 'app'): void
	/** How a handed-off task is going; dropped rather than said over someone. */
	sendProgress(text: string): void
	interrupt(): void
	close(): void
}

export interface GptLiveSessionOptions {
	/** Vendor model id without the `openai/` prefix. */
	model: string
	speaker: string
	instructions: string
	leg: OwnKeyLeg
	connection: Connection
	/**
	 * Does what the caller asked for and resolves with what to tell them. It is not cancelled when the
	 * caller talks, interrupts or hangs up: a task outlives the call.
	 */
	onDelegate: (request: string) => Promise<string>
	onActivity?: () => void
	onTranscriptCommit?: (role: 'user' | 'assistant', text: string) => void
	onFatalError?: (error: Error) => void
	connect?: LiveSocketConnect
	/** Test seams for the gaps above. */
	timing?: { turnGapMs?: number; speechGapMs?: number; requestSettleMs?: number }
}

type Timer = ReturnType<typeof setTimeout>

export class GptLiveSession implements LiveCall {
	readonly #opts: GptLiveSessionOptions
	readonly #abort = new AbortController()
	#socket: WebSocket | null = null
	#ready = false
	#ended = false
	/** `session.close` was sent and `session.closed` has not come yet. */
	#closing = false
	readonly #stopWatching: () => void
	#setupTimer: Timer | undefined
	#closeTimer: Timer | undefined
	#speechTimer: Timer | undefined
	#userTimer: Timer | undefined
	#assistantTimer: Timer | undefined
	#discardTimer: Timer | undefined
	#pendingAudio: ArrayBuffer[] = []
	#userText = ''
	#assistantText = ''
	#assistantTurnOpen = false
	/** A notice was sent and the reply to it has not begun. */
	#noticeUnanswered = false
	/** The reply being spoken passes on a notice. It is not saved: a thread full of them makes Think repeat itself. */
	#relaying = false
	/** What the caller has said since the last delegation was taken up: the request for the next one. */
	#unclaimed = ''
	#lastUserTurn = ''
	/** Set by an interrupt: what is still arriving of the cut-off reply is dropped. */
	#discardReply = false
	#interruptEventId: string | undefined
	#status: keyof typeof STATUS_FRAMES = 'idle'
	#usageSeconds = 0
	#eventSeq = 0

	constructor(opts: GptLiveSessionOptions) {
		this.#opts = opts
		this.#stopWatching = watchForStalls(opts.model)
		void this.#connect()
	}

	get ready(): boolean {
		return this.#ready
	}

	/** True once the call is over for the client, even while the upstream session is still finalizing. */
	get ended(): boolean {
		return this.#ended
	}

	/** Voice seconds OpenAI has billed so far: a running total, final once the session has closed. */
	get usageSeconds(): number {
		return this.#usageSeconds
	}

	sendAudio(pcm16k: ArrayBuffer): void {
		if (this.#ended || pcm16k.byteLength < 2) return
		this.#opts.onActivity?.()
		if (!this.#ready) {
			// Up to ~5 s of mic audio is kept while the session starts.
			if (this.#pendingAudio.length < 250) this.#pendingAudio.push(pcm16k.slice(0))
			return
		}
		this.#sendRaw(gptLiveAudioAppendFrame(pcm16k))
	}

	sendText(text: string, from: 'caller' | 'app' = 'app'): void {
		const trimmed = text.trim()
		if (this.#ended || !this.#ready || !trimmed) return
		this.#opts.onActivity?.()
		if (from === 'caller') this.#unclaimed += `${this.#unclaimed ? ' ' : ''}${trimmed}`
		this.#noticeUnanswered = from === 'app'
		// GPT-Live takes no typed turn: text reaches it as context, with a nudge to answer it aloud.
		const content =
			from === 'caller'
				? `The caller typed ${JSON.stringify(trimmed)}. Reply aloud now.`
				: `${trimmed} Reply aloud now.`
		for (const part of splitForAppend(content, { maxParts: 1 })) {
			this.#sendRaw(gptLiveAppendFrame({ kind: 'thinking', content: part, delegationId: null }))
		}
	}

	sendProgress(text: string): void {
		if (this.#status === 'speaking' || this.#userText) return
		this.sendText(text, 'app')
	}

	/**
	 * GPT-Live decides for itself when to stop, and has no cancel. So the client drops what it has queued,
	 * the model is told to stop, and what it was still sending is dropped until it goes quiet.
	 */
	interrupt(): void {
		if (this.#ended || !this.#ready) return
		this.#finishAssistantTurn()
		this.#sendClientRaw(PLAYBACK_INTERRUPT_FRAME)
		this.#setStatus('listening')
		this.#discardReply = true
		this.#interruptEventId = this.#nextEventId('interrupt')
		this.#sendRaw(
			gptLiveAppendFrame({
				kind: 'instructions',
				content: 'The caller asked you to stop. Stop speaking now and listen.',
				delegationId: null,
				eventId: this.#interruptEventId,
			}),
		)
		clearTimeout(this.#discardTimer)
		this.#discardTimer = setTimeout(() => this.#stopDiscarding(), DISCARD_MAX_MS)
	}

	/**
	 * Hangs up. The client's call ends at once; the upstream socket stays open a little longer so that
	 * `session.closed` can deliver the final usage. Delegated work is left running.
	 */
	close(): void {
		if (this.#ended) return
		this.#ended = true
		this.#stopWatching()
		this.#commitUserTurn()
		this.#commitAssistantTurn()
		this.#clearTimers()
		this.#pendingAudio = []
		this.#setStatus('idle')
		const socket = this.#socket
		if (!socket || !this.#ready) {
			// Still connecting or starting: there is no session to finalize.
			this.#abort.abort()
			this.#dropSocket()
			return
		}
		this.#closing = true
		this.#closeTimer = setTimeout(() => this.#dropSocket(), CLOSE_TIMEOUT_MS)
		try {
			socket.send(gptLiveCloseFrame())
		} catch {
			this.#dropSocket()
		}
	}

	async #connect(): Promise<void> {
		this.#setupTimer = setTimeout(() => {
			this.#fail(new VoiceProviderError('Live voice setup timed out'))
		}, SETUP_TIMEOUT_MS)

		let socket: WebSocket
		try {
			const { url, headers } = this.#upstreamTarget()
			socket = await (this.#opts.connect ?? defaultConnect)(url, this.#abort.signal, headers)
		} catch (error) {
			this.#fail(connectError(error))
			return
		}
		if (this.#ended) {
			try {
				socket.close(NORMAL_CLOSURE)
			} catch {
				// Ignore.
			}
			return
		}
		this.#socket = socket
		socket.binaryType = 'arraybuffer'
		socket.addEventListener('message', (event) => {
			if (this.#ended && !this.#closing) return
			this.#handleUpstream(event.data as string | ArrayBuffer)
		})
		socket.addEventListener('close', ({ code }) => {
			if (this.#closing) {
				this.#dropSocket()
				return
			}
			if (this.#ended) return
			this.#fail(
				new VoiceProviderError(`Live voice connection closed (code ${code})`, { closeCode: code }),
			)
		})
		socket.addEventListener('error', () => {
			if (this.#closing) {
				this.#dropSocket()
				return
			}
			if (this.#ended) return
			this.#fail(new VoiceProviderError('Live voice connection failed'))
		})

		const { model, speaker, instructions } = this.#opts
		this.#sendRaw(gptLiveStartFrame({ model, voice: speaker, instructions }))
	}

	#upstreamTarget(): { url: string; headers: Record<string, string> } {
		const { leg } = this.#opts
		if (!leg.apiKey && !leg.gatewayToken) {
			throw new VoiceProviderError('OpenAI API key is missing')
		}
		const headers: Record<string, string> = cloudflareGatewayHeaders({
			baseUrl: leg.baseUrl,
			gatewayToken: leg.gatewayToken,
		})
		if (leg.apiKey) headers.authorization = `Bearer ${leg.apiKey}`
		if (!headers['cf-aig-authorization'] && leg.gatewayToken) {
			headers['cf-aig-authorization'] = `Bearer ${leg.gatewayToken}`
		}
		return { url: gptLiveUrl({ baseUrl: leg.baseUrl }), headers }
	}

	#handleUpstream(data: string | ArrayBuffer): void {
		for (const event of parseGptLiveServerFrame(data)) {
			if (this.#closing) {
				// Only the final usage is still of interest.
				if (event.type === 'usage') this.#usageSeconds = event.seconds
				if (event.type === 'closed') {
					if (event.seconds !== null) this.#usageSeconds = event.seconds
					this.#dropSocket()
				}
				continue
			}
			if (this.#ended) return
			switch (event.type) {
				case 'started':
					this.#onReady()
					break
				case 'audio':
					this.#onOutputAudio(event.data)
					break
				case 'input-transcript':
					this.#onUserFragment(event.text)
					break
				case 'output-transcript':
					this.#onAssistantFragment(event.text)
					break
				case 'delegation':
					this.#opts.onActivity?.()
					this.#settleRequest(event.id, REQUEST_SETTLE_TRIES)
					break
				case 'appended':
					if (event.clientEventId === this.#interruptEventId) this.#stopDiscarding()
					break
				case 'usage':
					this.#usageSeconds = event.seconds
					break
				case 'closed':
					if (event.seconds !== null) this.#usageSeconds = event.seconds
					this.#fail(
						new VoiceProviderError(CLOSE_REASONS[event.reason] ?? 'The live voice session ended'),
					)
					break
				case 'error':
					// Before the session starts an error is a refused `session.start`. After, it is a refused
					// command or moderation cutting one reply short; the session carries on, and says so with
					// `session.closed` when it does not.
					if (!this.#ready) this.#fail(new VoiceProviderError(event.message))
					else console.warn('GPT-Live refused a command', describeError(event))
					break
			}
		}
	}

	#onReady(): void {
		if (this.#ready) return
		this.#ready = true
		clearTimeout(this.#setupTimer)
		this.#sendClientRaw(AUDIO_CONFIG_FRAME)
		this.#setStatus('listening')
		const buffered = this.#pendingAudio
		this.#pendingAudio = []
		for (const chunk of buffered) {
			if (!this.#sendRaw(gptLiveAudioAppendFrame(chunk))) break
		}
	}

	#onOutputAudio(data: ArrayBuffer): void {
		if (data.byteLength === 0) return
		// Each chunk pushes the quiet point back, whether it is played or dropped.
		clearTimeout(this.#speechTimer)
		this.#speechTimer = setTimeout(() => {
			this.#stopDiscarding()
			if (!this.#ended) this.#setStatus('listening')
		}, this.#opts.timing?.speechGapMs ?? SPEECH_GAP_MS)
		if (this.#discardReply) return
		this.#opts.onActivity?.()
		this.#setStatus('speaking')
		try {
			this.#opts.connection.send(data)
		} catch {
			// Connection may have closed.
		}
	}

	#onUserFragment(text: string): void {
		this.#opts.onActivity?.()
		this.#userText += text
		this.#unclaimed += text
		this.#sendClientJson({ type: 'transcript_interim', text: this.#userText.trim() })
		clearTimeout(this.#userTimer)
		this.#userTimer = setTimeout(
			() => this.#commitUserTurn(),
			this.#opts.timing?.turnGapMs ?? TURN_GAP_MS,
		)
	}

	#onAssistantFragment(text: string): void {
		if (this.#discardReply) return
		if (!this.#assistantTurnOpen) {
			// The reply starting is what ends the caller's turn, so it is shown and saved first.
			this.#relaying = this.#noticeUnanswered && !this.#userText.trim()
			this.#noticeUnanswered = false
			this.#commitUserTurn()
			this.#assistantTurnOpen = true
			this.#sendClientRaw(TRANSCRIPT_START_ASSISTANT_FRAME)
		}
		this.#assistantText += text
		this.#sendClientJson({ type: 'transcript_delta', text })
		clearTimeout(this.#assistantTimer)
		this.#assistantTimer = setTimeout(
			() => this.#finishAssistantTurn(),
			this.#opts.timing?.turnGapMs ?? TURN_GAP_MS,
		)
	}

	#commitUserTurn(): void {
		clearTimeout(this.#userTimer)
		const text = this.#userText.trim()
		this.#userText = ''
		if (!text) return
		this.#lastUserTurn = text
		this.#sendClientJson({ type: 'transcript', role: 'user', text })
		this.#opts.onTranscriptCommit?.('user', text)
	}

	#finishAssistantTurn(): void {
		if (!this.#assistantTurnOpen) return
		this.#sendClientJson({ type: 'transcript_end', text: this.#assistantText.trim() })
		this.#commitAssistantTurn()
	}

	#commitAssistantTurn(): void {
		clearTimeout(this.#assistantTimer)
		const text = this.#assistantText.trim()
		this.#assistantText = ''
		this.#assistantTurnOpen = false
		if (text && !this.#relaying) this.#opts.onTranscriptCommit?.('assistant', text)
	}

	/** Waits for the caller's words to stop arriving, then hands them to Think as the request. */
	#settleRequest(delegationId: string, triesLeft: number): void {
		const before = this.#unclaimed
		setTimeout(() => {
			if (this.#ended) return
			const settled = this.#unclaimed === before
			if (triesLeft > 1 && (!settled || !before.trim())) {
				this.#settleRequest(delegationId, triesLeft - 1)
				return
			}
			// Nothing new was heard: the model is acting on what was said last.
			const request = this.#unclaimed.trim() || this.#lastUserTurn
			this.#unclaimed = ''
			void this.#runDelegation(delegationId, request)
		}, this.#opts.timing?.requestSettleMs ?? REQUEST_SETTLE_MS)
	}

	async #runDelegation(delegationId: string, request: string): Promise<void> {
		let result: string
		try {
			result = request
				? (await this.#opts.onDelegate(request)).trim() || 'Done.'
				: 'The request was not heard clearly. Ask the caller to say it again.'
		} catch (error) {
			const message = error instanceof Error ? error.message : 'unknown error'
			result = `That did not work: ${message}. Nothing was changed unless the caller was told so.`
		}
		// The task ran to its end whatever happened to the call; only the telling is skipped.
		if (this.#ended) return
		this.#opts.onActivity?.()
		for (const content of splitForAppend(result)) {
			this.#sendRaw(gptLiveAppendFrame({ kind: 'commentary', content, delegationId }))
		}
	}

	#stopDiscarding(): void {
		clearTimeout(this.#discardTimer)
		this.#discardReply = false
		this.#interruptEventId = undefined
	}

	#nextEventId(kind: string): string {
		this.#eventSeq += 1
		return `hare_${kind}_${this.#eventSeq}`
	}

	#clearTimers(): void {
		clearTimeout(this.#setupTimer)
		clearTimeout(this.#speechTimer)
		clearTimeout(this.#userTimer)
		clearTimeout(this.#assistantTimer)
		clearTimeout(this.#discardTimer)
	}

	#dropSocket(): void {
		clearTimeout(this.#closeTimer)
		this.#closing = false
		const socket = this.#socket
		this.#socket = null
		if (!socket) return
		try {
			socket.close(NORMAL_CLOSURE)
		} catch {
			// Ignore already-closed sockets.
		}
	}

	#setStatus(status: keyof typeof STATUS_FRAMES): void {
		if (this.#status === status) return
		this.#status = status
		this.#sendClientRaw(STATUS_FRAMES[status])
	}

	#sendClientRaw(frame: string): void {
		try {
			this.#opts.connection.send(frame)
		} catch {
			// Ignore closed client sockets.
		}
	}

	#sendClientJson(payload: Record<string, unknown>): void {
		this.#sendClientRaw(JSON.stringify(payload))
	}

	#sendRaw(frame: string): boolean {
		try {
			this.#socket?.send(frame)
			return true
		} catch {
			this.#fail(new VoiceProviderError('Live voice socket send failed'))
			return false
		}
	}

	#fail(error: Error): void {
		if (this.#ended) return
		this.close()
		// The session is already over upstream, so there is no `session.closed` left to wait for.
		this.#dropSocket()
		this.#sendClientJson({ type: 'error', message: error.message, retryable: false })
		this.#opts.onFatalError?.(error)
	}
}

async function defaultConnect(
	url: string,
	signal: AbortSignal,
	headers?: Record<string, string>,
): Promise<WebSocket> {
	const response = await fetch(url, { headers: { Upgrade: 'websocket', ...headers }, signal })
	const socket = response.webSocket
	if (!socket) throw new VoiceProviderError(`Live voice handshake failed (HTTP ${response.status})`)
	socket.accept()
	return socket
}

function connectError(error: unknown): Error {
	if (error instanceof VoiceProviderError) return error
	const status =
		error instanceof Error && 'status' in error && typeof error.status === 'number'
			? error.status
			: undefined
	return status === undefined
		? new VoiceProviderError('Live voice connection failed')
		: new VoiceProviderError(`Live voice connection failed (HTTP ${status})`, { status })
}
