// Full-duplex Live Agent voice session over Gemini Live or OpenAI Realtime,
// speaking `agents/voice` protocol v1 to Hare's web and Apple clients.
import { type ByokLiveApi, cloudflareGatewayHeaders } from '@hare/definition'
import type { Connection } from 'agents'
import { VoiceProviderError } from 'agents/voice/errors'
import { type OwnKeyLeg } from './byok'
import {
	audioFrame as googleAudioFrame,
	audioStreamEndFrame as googleAudioStreamEndFrame,
	clientTextFrame as googleClientTextFrame,
	geminiLiveUrl,
	liveSetupFrame as googleLiveSetupFrame,
	parseLiveServerFrame,
	toolResponseFrame as googleToolResponseFrame,
} from './google-live-protocol'
import {
	isOpenAIRealtimeBetaModel,
	openaiAudioAppendFrame,
	openaiCancelResponseFrame,
	openaiCreateResponseFrame,
	type OpenAIRealtimeTool,
	openaiRealtimeUrl,
	openaiSessionUpdateFrame,
	openaiTextMessageFrames,
	openaiToolOutputFrames,
	parseOpenAIServerFrame,
} from './openai-live-protocol'
import { loudness } from './speech'
import { warnIfSlow, watchForStalls } from './voice-timing'

const SETUP_TIMEOUT_MS = 10_000
const MIC_IDLE_MS = 1_000
const NORMAL_CLOSURE = 1000
const SPEECH_LEVEL = 0.01
/** A notice from the app is held while someone is talking: sent any sooner it cuts the reply off. */
const NOTICE_RETRY_MS = 250
const CALLER_QUIET_MS = 1_200
/** A result is said by now whatever the socket claims, so a turn that never ends cannot swallow it. */
const NOTICE_MAX_WAIT_MS = 20_000
const OUTPUT_SAMPLE_RATE = 24_000
const AUDIO_CONFIG_FRAME = JSON.stringify({
	type: 'audio_config',
	format: 'pcm16',
	sampleRate: OUTPUT_SAMPLE_RATE,
})
const PLAYBACK_INTERRUPT_FRAME = '{"type":"playback_interrupt"}'
const TRANSCRIPT_START_ASSISTANT_FRAME = '{"type":"transcript_start","role":"assistant"}'
const TRANSCRIPT_DELTA_PREFIX = '{"type":"transcript_delta","text":'
const TRANSCRIPT_DELTA_SUFFIX = '}'
const STATUS_FRAMES = {
	idle: '{"type":"status","status":"idle"}',
	listening: '{"type":"status","status":"listening"}',
	thinking: '{"type":"status","status":"thinking"}',
	speaking: '{"type":"status","status":"speaking"}',
} as const

export const DELEGATE_TOOL_NAME = 'delegate_to_think'

export interface LiveToolDeclaration {
	name: string
	description: string
	parameters: Record<string, unknown>
}

export type LiveSocketConnect = (
	url: string,
	signal: AbortSignal,
	headers?: Record<string, string>,
) => Promise<WebSocket>

export interface LiveVoiceSessionOptions {
	/** GPT-Live (`openai-live`) is another protocol altogether, run by `GptLiveSession`. */
	api: Exclude<ByokLiveApi, 'openai-live'>
	/** Vendor model id without the `<provider>/` prefix. */
	model: string
	speaker: string
	instructions: string
	leg: OwnKeyLeg
	connection: Connection
	tools: readonly LiveToolDeclaration[]
	vad?: {
		mode: 'server_vad' | 'semantic_vad' | 'disabled'
		threshold: number
		silenceDurationMs: number
		prefixPaddingMs: number
		interruptOnSpeech: boolean
	}
	transcription?: {
		enabled: boolean
		model: string
	}
	onToolCall: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
	onActivity?: () => void
	onTranscriptCommit?: (role: 'user' | 'assistant', text: string) => void
	onFatalError?: (error: Error) => void
	connect?: LiveSocketConnect
}

type Timer = ReturnType<typeof setTimeout>

export class LiveVoiceSession {
	readonly #opts: LiveVoiceSessionOptions
	readonly #abort = new AbortController()
	#socket: WebSocket | null = null
	#ready = false
	/** The first connection became ready, so the client has its audio format. */
	#started = false
	/** Gemini: resumes the session on a new connection. */
	#resumptionHandle: string | null = null
	/** Nothing was said or done since the handle was issued, so resuming with it loses nothing. */
	#handleCurrent = false
	/** Gemini will close this connection soon. */
	#goingAway = false
	#ended = false
	readonly #stopWatching: () => void
	#setupTimer: Timer | undefined
	#idleTimer: Timer | undefined
	#pendingAudio: ArrayBuffer[] = []
	#pendingText: string[] = []
	#assistantText = ''
	#assistantTurnOpen = false
	/** Gemini: what the caller said before the reply began, and what was transcribed after. */
	#heard = ''
	#heardDuringReply = ''
	#replying = false
	#heardShown = false
	/** OpenAI: transcripts wait here so they are saved in the order they were spoken. */
	#commits: { role: 'user' | 'assistant'; itemId?: string; text?: string }[] = []
	#replyAudible = false
	/** Set by an interrupt: what is still arriving of the cut-off reply is dropped. */
	#discardReply = false
	/** OpenAI refused to start a response because one was running; ask again when it ends. */
	#responseOwed = false
	#status: 'idle' | 'listening' | 'thinking' | 'speaking' = 'idle'
	#toolAborts = new Map<string, AbortController>()
	/** When the caller was last loud enough to be talking, until a reply is heard. For the latency log. */
	#lastSpeechAt: number | null = null
	#notices: string[] = []
	#noticeSince = 0
	#noticeTimer: Timer | undefined
	/** A notice was sent and the reply to it has not begun. */
	#noticeUnanswered = false
	/** The reply being spoken passes on a notice. It is not saved: a thread full of them makes Think repeat itself. */
	#relaying = false

	constructor(opts: LiveVoiceSessionOptions) {
		this.#opts = opts
		this.#stopWatching = watchForStalls(opts.model)
		void this.#connect()
	}

	get ready(): boolean {
		return this.#ready
	}

	/** True once the session closed or failed; a setup that fails at once (no key, bad URL) ends it in the constructor. */
	get ended(): boolean {
		return this.#ended
	}

	sendAudio(pcm16k: ArrayBuffer): void {
		if (this.#ended || pcm16k.byteLength < 2) return
		this.#opts.onActivity?.()
		if (this.#ready && this.#forwardAudio(pcm16k)) {
			// The microphone also streams silence, so this notices the caller falling quiet.
			this.#resumeIfSettled()
			return
		}
		// Buffer up to ~5s of 16kHz PCM16 while the upstream setup handshake finishes.
		if (!this.#ended && this.#pendingAudio.length < 250) this.#pendingAudio.push(pcm16k.slice(0))
	}

	/** Typed text goes at once; a notice from the app (`from: 'app'`) waits for a gap in the talk. */
	sendText(text: string, from: 'caller' | 'app' = 'app'): void {
		if (this.#ended || !text.trim()) return
		if (from === 'app') {
			if (this.#notices.length === 0) this.#noticeSince = Date.now()
			this.#notices.push(text)
			this.#flushNotices()
			return
		}
		this.#noticeUnanswered = false
		this.#sendTextNow(text)
	}

	/** A progress note, which is worth saying now or not at all. */
	sendProgress(text: string): void {
		if (this.#ended || this.#busy() || this.#notices.length > 0) return
		this.#noticeUnanswered = true
		this.#sendTextNow(text)
	}

	#busy(): boolean {
		return (
			!this.#ready ||
			this.#replying ||
			this.#assistantTurnOpen ||
			this.#status === 'speaking' ||
			(this.#lastSpeechAt !== null && Date.now() - this.#lastSpeechAt < CALLER_QUIET_MS)
		)
	}

	#flushNotices(): void {
		clearTimeout(this.#noticeTimer)
		if (this.#ended || this.#notices.length === 0) return
		const overdue = this.#ready && Date.now() - this.#noticeSince >= NOTICE_MAX_WAIT_MS
		if (this.#busy() && !overdue) {
			this.#noticeTimer = setTimeout(() => this.#flushNotices(), NOTICE_RETRY_MS)
			return
		}
		const text = this.#notices.join('\n\n')
		this.#notices = []
		this.#noticeUnanswered = true
		this.#sendTextNow(text)
	}

	#sendTextNow(text: string): void {
		this.#opts.onActivity?.()
		if (!this.#ready) {
			this.#pendingText.push(text)
			return
		}
		if (this.#opts.api === 'google-live') {
			this.#handleCurrent = false
			if (!this.#sendRaw(googleClientTextFrame(text)) && !this.#ended) this.#pendingText.push(text)
		} else {
			for (const frame of openaiTextMessageFrames(text)) this.#sendRaw(frame)
		}
	}

	interrupt(): void {
		if (this.#ended || !this.#started) return
		this.#discardReply = this.#assistantTurnOpen || this.#status === 'speaking'
		if (this.#opts.api === 'openai-realtime') {
			this.#sendRaw(openaiCancelResponseFrame())
		}
		this.#finishAssistantTurn()
		this.#sendClientRaw(PLAYBACK_INTERRUPT_FRAME)
		this.#setStatus('listening')
	}

	close(): void {
		if (this.#ended) return
		this.#ended = true
		this.#stopWatching()
		// Hanging up mid-reply keeps what was said.
		this.#commitHeard(this.#heard + this.#heardDuringReply)
		const assistantTrimmed = this.#assistantText.trim()
		if (assistantTrimmed && !this.#relaying) {
			this.#commits.push({ role: 'assistant', text: assistantTrimmed })
		}
		for (const entry of this.#commits) {
			if (entry.text) this.#opts.onTranscriptCommit?.(entry.role, entry.text)
		}
		this.#commits = []
		clearTimeout(this.#setupTimer)
		clearTimeout(this.#idleTimer)
		clearTimeout(this.#noticeTimer)
		this.#notices = []
		this.#abort.abort()
		for (const ctrl of this.#toolAborts.values()) ctrl.abort()
		this.#toolAborts.clear()
		this.#pendingAudio = []
		this.#pendingText = []
		this.#dropSocket()
		this.#setStatus('idle')
	}

	/** Its late events are ignored from here on. */
	#dropSocket(): void {
		const socket = this.#socket
		this.#socket = null
		try {
			socket?.close(NORMAL_CLOSURE)
		} catch {
			// Ignore already-closed sockets.
		}
	}

	/** After a go-away, moves to a new connection as soon as that cuts nothing off. */
	#resumeIfSettled(): void {
		if (!this.#goingAway || !this.#handleCurrent || this.#ended) return
		if (this.#busy() || this.#heard.trim() || this.#toolAborts.size > 0) return
		this.#resume()
	}

	/** Carries the session on over a new connection. Until it is ready, what the caller says is held. */
	#resume(): void {
		this.#ready = false
		this.#goingAway = false
		this.#handleCurrent = false
		clearTimeout(this.#idleTimer)
		this.#dropSocket()
		// A reply the old connection was still giving will not be finished.
		this.#endTurn()
		this.#noticeUnanswered = false
		void this.#connect()
	}

	/** The connection broke. Expected after a go-away; otherwise it ends the call. */
	#lose(error: Error): void {
		if (this.#goingAway && this.#ready && this.#resumptionHandle) this.#resume()
		else this.#fail(error)
	}

	async #connect(): Promise<void> {
		this.#setupTimer = setTimeout(() => {
			this.#fail(new VoiceProviderError('Live voice setup timed out'))
		}, SETUP_TIMEOUT_MS)

		let socket: WebSocket
		try {
			const { url, headers } = this.#upstreamTarget()
			socket = await (this.#opts.connect ?? defaultLiveConnect)(url, this.#abort.signal, headers)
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
			if (this.#socket !== socket) return
			this.#handleUpstream(event.data as string | ArrayBuffer)
			this.#resumeIfSettled()
		})
		socket.addEventListener('close', ({ code }) => {
			if (this.#socket !== socket) return
			this.#lose(
				new VoiceProviderError(`Live voice connection closed (code ${code})`, {
					closeCode: code,
				}),
			)
		})
		socket.addEventListener('error', () => {
			if (this.#socket !== socket) return
			this.#lose(new VoiceProviderError('Live voice connection failed'))
		})

		this.#sendInitialSetup()
	}

	#upstreamTarget(): { url: string; headers?: Record<string, string> } {
		const { api, model, leg } = this.#opts
		const gatewayHeaders = cloudflareGatewayHeaders({
			baseUrl: leg.baseUrl,
			gatewayToken: leg.gatewayToken,
		})
		const hasGatewayAuth = Boolean(gatewayHeaders['cf-aig-authorization'])
		if (api === 'google-live') {
			if (!leg.apiKey && !hasGatewayAuth) {
				throw new VoiceProviderError('Google API key is missing')
			}
			return {
				url: geminiLiveUrl({ apiKey: leg.apiKey, baseUrl: leg.baseUrl }),
				...(hasGatewayAuth ? { headers: gatewayHeaders } : {}),
			}
		}
		if (!leg.apiKey && !leg.gatewayToken) {
			throw new VoiceProviderError('OpenAI API key is missing')
		}
		const headers: Record<string, string> = { ...gatewayHeaders }
		if (isOpenAIRealtimeBetaModel(model)) {
			headers['OpenAI-Beta'] = 'realtime=v1'
		}
		if (leg.apiKey) headers.authorization = `Bearer ${leg.apiKey}`
		if (!hasGatewayAuth && leg.gatewayToken) {
			headers['cf-aig-authorization'] = `Bearer ${leg.gatewayToken}`
		}
		return {
			url: openaiRealtimeUrl({ model, baseUrl: leg.baseUrl }),
			headers,
		}
	}

	#sendInitialSetup(): void {
		const { api, model, speaker, instructions, tools, vad, transcription } = this.#opts
		if (api === 'google-live') {
			this.#sendRaw(
				googleLiveSetupFrame({
					model,
					speaker,
					systemInstruction: instructions,
					tools,
					...(vad
						? {
								vad: {
									mode: vad.mode,
									silenceDurationMs: vad.silenceDurationMs,
									interruptOnSpeech: vad.interruptOnSpeech,
								},
							}
						: {}),
					...(transcription ? { transcriptionEnabled: transcription.enabled } : {}),
					resumptionHandle: this.#resumptionHandle,
				}),
			)
			return
		}
		const openaiTools: OpenAIRealtimeTool[] = tools.map((t) => ({
			type: 'function',
			name: t.name,
			description: t.description,
			parameters: t.parameters,
		}))
		this.#sendRaw(
			openaiSessionUpdateFrame({
				model,
				voice: speaker,
				instructions,
				tools: openaiTools,
				...(vad ? { vad } : {}),
				...(transcription ? { transcription } : {}),
			}),
		)
	}

	#handleUpstream(data: string | ArrayBuffer): void {
		if (this.#opts.api === 'google-live') {
			for (const event of parseLiveServerFrame(data)) {
				if (this.#ended) return
				switch (event.type) {
					case 'ready':
						this.#onReady()
						break
					case 'audio':
						this.#handleCurrent = false
						this.#startReply()
						this.#onOutputAudio(event.data)
						break
					case 'input-interim':
						this.#sendInterim(event.text)
						break
					case 'input-final':
						this.#handleCurrent = false
						// A piece of an utterance, not the whole of it.
						if (this.#replying) this.#heardDuringReply += event.text
						else this.#heard += event.text
						this.#sendInterim('')
						break
					case 'output-transcript':
						this.#handleCurrent = false
						this.#startReply()
						this.#onAssistantDelta(event.text)
						break
					case 'interrupted':
						this.#commitHeard(this.#heard)
						// What was said over the reply opens the next turn.
						this.#heard = this.#heardDuringReply
						this.#heardDuringReply = ''
						this.#onBargeIn()
						this.#endReply()
						break
					case 'turn-end':
						this.#endTurn()
						break
					case 'tool-call':
						this.#handleCurrent = false
						this.#startReply()
						for (const call of event.calls) void this.#runToolCall(call.id, call.name, call.args)
						break
					case 'tool-cancel':
						for (const id of event.ids) {
							this.#toolAborts.get(id)?.abort()
							this.#toolAborts.delete(id)
						}
						break
					case 'resumption':
						this.#handleCurrent = event.handle !== null
						// An older handle still resumes the call, without the latest turn.
						if (event.handle) this.#resumptionHandle = event.handle
						break
					case 'go-away':
						this.#goingAway = true
						break
				}
			}
			return
		}

		for (const event of parseOpenAIServerFrame(data)) {
			if (this.#ended) return
			switch (event.type) {
				case 'ready':
					this.#onReady()
					break
				case 'speech-started':
					if (this.#opts.vad?.interruptOnSpeech) this.#onBargeIn()
					break
				case 'input-committed':
					this.#replyAudible = false
					this.#noticeUnanswered = false
					if (this.#opts.transcription?.enabled !== false) {
						this.#commits.push({ role: 'user', itemId: event.itemId })
					}
					break
				case 'input-transcript':
					this.#onInputTranscript(event.itemId, event.text)
					break
				case 'audio':
					this.#onOutputAudio(event.data)
					break
				case 'output-transcript-delta':
					this.#onAssistantDelta(event.text)
					break
				case 'output-transcript-done':
					if (!this.#assistantText && event.text) {
						this.#onAssistantDelta(event.text)
					}
					break
				case 'tool-call':
					void this.#runToolCall(event.callId, event.name, event.args)
					break
				case 'turn-end':
					this.#finishAssistantTurn()
					this.#discardReply = false
					this.#setStatus('listening')
					if (this.#responseOwed) {
						this.#responseOwed = false
						this.#sendRaw(openaiCreateResponseFrame())
					}
					break
				case 'error':
					// Both are races with a response ending or starting; the session carries on.
					if (event.code === 'response_cancel_not_active') break
					if (event.code === 'conversation_already_has_active_response') {
						this.#responseOwed = true
						break
					}
					this.#fail(new VoiceProviderError(event.message))
					break
			}
		}
	}

	#onReady(): void {
		if (this.#ready) return
		this.#ready = true
		clearTimeout(this.#setupTimer)
		if (!this.#started) {
			this.#started = true
			this.#sendClientRaw(AUDIO_CONFIG_FRAME)
			this.#setStatus('listening')
		}
		this.#flushPendingAudio()
		const texts = this.#pendingText
		this.#pendingText = []
		for (const text of texts) this.#sendTextNow(text)
	}

	#flushPendingAudio(): void {
		const buffered = this.#pendingAudio
		this.#pendingAudio = []
		let sentAny = false
		for (const chunk of buffered) {
			if (!this.#forwardAudio(chunk, { armIdleTimer: false })) break
			sentAny = true
		}
		if (sentAny && this.#opts.api === 'google-live' && !this.#ended && this.#ready) {
			this.#armIdleTimer()
		}
	}

	#armIdleTimer(): void {
		clearTimeout(this.#idleTimer)
		this.#idleTimer = setTimeout(() => {
			if (!this.#ended && this.#ready) this.#sendRaw(googleAudioStreamEndFrame())
		}, MIC_IDLE_MS)
	}

	#forwardAudio(pcm16k: ArrayBuffer, options?: { armIdleTimer?: boolean }): boolean {
		if (loudness(new Uint8Array(pcm16k)) >= SPEECH_LEVEL) {
			this.#lastSpeechAt = Date.now()
			this.#handleCurrent = false
		}
		if (this.#opts.api === 'google-live') {
			if (!this.#sendRaw(googleAudioFrame(pcm16k))) return false
			if (options?.armIdleTimer !== false) this.#armIdleTimer()
			return true
		}
		return this.#sendRaw(openaiAudioAppendFrame(pcm16k))
	}

	#sendInterim(partial: string): void {
		const text = ((this.#replying ? this.#heardDuringReply : this.#heard) + partial).trim()
		if (text) this.#sendClientJson({ type: 'transcript_interim', text })
	}

	#showHeard(late: boolean): void {
		const text = (this.#heard + this.#heardDuringReply).trim()
		if (this.#heardShown || !text) return
		this.#heardShown = true
		this.#sendClientJson({ type: 'transcript', role: 'user', text, ...(late && { late }) })
	}

	/** The model started answering, so the caller's turn is over. */
	#startReply(): void {
		if (this.#replying) return
		this.#showHeard(false)
		this.#replying = true
	}

	#endTurn(): void {
		this.#showHeard(this.#replying)
		this.#commitHeard(this.#heard + this.#heardDuringReply)
		this.#heard = ''
		this.#heardDuringReply = ''
		this.#finishAssistantTurn()
		this.#endReply()
		// It said it is on it; the task is still running.
		this.#setStatus(this.#toolAborts.size > 0 ? 'thinking' : 'listening')
	}

	#endReply(): void {
		this.#replying = false
		this.#heardShown = false
		this.#discardReply = false
	}

	#commitHeard(text: string): void {
		const trimmed = text.trim()
		if (trimmed) this.#opts.onTranscriptCommit?.('user', trimmed)
	}

	#onInputTranscript(itemId: string, text: string): void {
		if (text) {
			const late = this.#replyAudible
			this.#sendClientJson({ type: 'transcript', role: 'user', text, ...(late && { late }) })
		}
		const slot = this.#commits.find((c) => c.role === 'user' && c.itemId === itemId)
		if (slot) slot.text = text
		else this.#commits.push({ role: 'user', text })
		this.#flushCommits()
	}

	#flushCommits(): void {
		let flushed = 0
		const len = this.#commits.length
		while (flushed < len && this.#commits[flushed].text !== undefined) flushed++
		if (flushed === 0) return
		const ready = flushed === len ? this.#commits : this.#commits.slice(0, flushed)
		if (flushed === len) this.#commits = []
		else this.#commits.splice(0, flushed)
		for (const entry of ready) {
			if (entry.text) this.#opts.onTranscriptCommit?.(entry.role, entry.text)
		}
	}

	#onOutputAudio(data: ArrayBuffer): void {
		if (data.byteLength === 0 || this.#discardReply) return
		this.#replyAudible = true
		this.#opts.onActivity?.()
		if (this.#lastSpeechAt !== null && this.#status !== 'speaking') {
			warnIfSlow('live reply', {
				model: this.#opts.model,
				ms: Date.now() - this.#lastSpeechAt,
			})
			this.#lastSpeechAt = null
		}
		this.#setStatus('speaking')
		try {
			this.#opts.connection.send(data)
		} catch {
			// Connection may have closed.
		}
	}

	#onAssistantDelta(delta: string): void {
		if (!delta || this.#discardReply) return
		if (!this.#assistantTurnOpen) {
			this.#assistantTurnOpen = true
			// Said to the caller as well when they spoke first, so then it is part of the conversation.
			this.#relaying = this.#noticeUnanswered && !this.#heard.trim()
			this.#noticeUnanswered = false
			this.#sendClientRaw(TRANSCRIPT_START_ASSISTANT_FRAME)
		}
		this.#assistantText += delta
		this.#sendClientRaw(
			`${TRANSCRIPT_DELTA_PREFIX}${JSON.stringify(delta)}${TRANSCRIPT_DELTA_SUFFIX}`,
		)
	}

	#finishAssistantTurn(): void {
		if (!this.#assistantTurnOpen) return
		const text = this.#assistantText.trim()
		this.#assistantTurnOpen = false
		this.#assistantText = ''
		this.#sendClientJson({ type: 'transcript_end', text })
		if (!text || this.#relaying) return
		this.#commits.push({ role: 'assistant', text })
		this.#flushCommits()
	}

	#onBargeIn(): void {
		this.#finishAssistantTurn()
		this.#sendClientRaw(PLAYBACK_INTERRUPT_FRAME)
		this.#setStatus('listening')
	}

	async #runToolCall(callId: string, name: string, args: Record<string, unknown>): Promise<void> {
		const socket = this.#socket
		const ctrl = new AbortController()
		this.#toolAborts.set(callId, ctrl)
		const onAbort = () => ctrl.abort()
		this.#abort.signal.addEventListener('abort', onAbort, { once: true })
		try {
			const result = await this.#opts.onToolCall(name, args, ctrl.signal)
			if (this.#ended || ctrl.signal.aborted) return
			if (this.#opts.api === 'google-live') {
				this.#sendGoogleToolResult({ socket, callId, name, response: result })
			} else {
				for (const frame of openaiToolOutputFrames({ callId, output: result })) {
					this.#sendRaw(frame)
				}
			}
		} catch (error) {
			if (this.#ended || ctrl.signal.aborted) return
			const message = error instanceof Error ? error.message : 'Tool execution failed'
			if (this.#opts.api === 'google-live') {
				this.#sendGoogleToolResult({ socket, callId, name, response: { error: message } })
			} else {
				for (const frame of openaiToolOutputFrames({ callId, output: { error: message } })) {
					this.#sendRaw(frame)
				}
			}
		} finally {
			this.#abort.signal.removeEventListener('abort', onAbort)
			this.#toolAborts.delete(callId)
		}
	}

	#sendGoogleToolResult(options: {
		/** The connection the call came from. */
		socket: WebSocket | null
		callId: string
		name: string
		response: unknown
	}): void {
		const { socket, callId, name, response } = options
		this.#handleCurrent = false
		if (
			this.#socket === socket &&
			this.#sendRaw(googleToolResponseFrame([{ id: callId, name, response }]))
		) {
			return
		}
		// Gemini issues no handle while a tool runs, so the resumed session does not know this call id.
		if (this.#ended) return
		this.#sendTextNow(
			`[Result of the ${name} tool you called earlier, not said by the caller] ${JSON.stringify(response)}`,
		)
	}

	#setStatus(status: 'idle' | 'listening' | 'thinking' | 'speaking'): void {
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
			this.#lose(new VoiceProviderError('Live voice socket send failed'))
			return false
		}
	}

	#fail(error: Error): void {
		if (this.#ended) return
		this.close()
		this.#sendClientJson({ type: 'error', message: error.message, retryable: false })
		this.#opts.onFatalError?.(error)
	}
}

async function defaultLiveConnect(
	url: string,
	signal: AbortSignal,
	headers?: Record<string, string>,
): Promise<WebSocket> {
	const response = await fetch(url, {
		headers: { Upgrade: 'websocket', ...headers },
		signal,
	})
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
