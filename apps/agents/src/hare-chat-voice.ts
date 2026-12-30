import type { SpendGateDecision } from '@hare/data'
import { byokSpeechApi } from '@hare/definition'
import {
	DEFAULT_STT_MODEL_ID,
	NOVA3_STT_MODEL_ID,
	speakable,
	streamTurnText,
	type TurnOrigin,
} from '@hare/kit'
import type { Connection, WSMessage } from 'agents'
import { createAI } from 'agents/models/ai-sdk'
import {
	type Transcriber,
	type VoiceTurnContext,
	WorkersAIFluxSTT,
	WorkersAINova3STT,
	WorkersAITTS,
} from 'agents/voice'
import type { ToolSet, UIMessage } from 'ai'
import { ByokError, type ByokLeg, byokProviderOf, vendorModelId } from './byok'
import { type GeminiLiveConnect, GeminiLiveSTT } from './google-live'
import { type LedgerChargeInput, meterFinishedVoiceCall } from './hare-chat-billing'
import { AgentUnavailableError } from './hare-chat-errors'
import {
	type CallMeter,
	type CallSetup,
	DEFAULTS,
	type Loaded,
	parseVoiceControl,
	VOICE_IDLE_MS,
} from './hare-chat-helpers'
import { type PendingLiveStart, startLiveVoiceCall } from './hare-chat-voice-live'
import type { LiveSocketConnect, LiveVoiceSession } from './live-voice-session'
import { ByokTTS, byokTranscription, UtteranceSTT } from './speech'

export interface HareVoiceDeps {
	getLoaded: () => Loaded | undefined
	load: () => Promise<Loaded>
	isSubAgent: () => boolean
	gate: (loaded: Loaded, origin: TurnOrigin) => Promise<SpendGateDecision>
	byokLeg: (orgId: string, modelId: string) => Promise<ByokLeg>
	billingFor: (
		loaded: Loaded,
		models: string[],
	) => Promise<{ markupBps: number; prices: Map<string, Record<string, number>> }>
	charge: (loaded: Loaded, input: LedgerChargeInput) => Promise<number>
	getAIBinding: () => Ai
	speechFetch: () => typeof fetch | undefined
	geminiLiveConnect: () => GeminiLiveConnect | undefined
	liveSocketConnect: () => LiveSocketConnect | undefined
	getTools: () => ToolSet
	forceEndCall: (connection: Connection) => void
	addMessages: (messages: UIMessage[]) => Promise<void>
	runVoiceTurn: (
		input: string,
		callback: Parameters<Parameters<typeof streamTurnText>[0]>[0],
		signal?: AbortSignal,
	) => Promise<void>
	onAllCallsEnded: () => void
}

/**
 * Manages HareChat's voice call lifecycle: pipeline STT/TTS setup, full-duplex Live Agent sessions,
 * idle timeouts, transcript/tool bridging, and call-end voice metering.
 */
export class HareVoiceController {
	readonly #deps: HareVoiceDeps
	/** Active voice calls, keyed by connection id. */
	#calls = new Map<string, CallMeter>()
	/** Active full-duplex Live Agent voice sessions, keyed by connection id. */
	#liveCalls = new Map<string, LiveVoiceSession>()
	/** In-flight `start_call` setups, keyed by connection id, buffering early audio/controls until ready. */
	#pendingLiveStarts = new Map<string, PendingLiveStart>()
	/** Generation counter per connection id so an `end_call` during async setup cancels `start_call`. */
	#liveStartGen = new Map<string, number>()
	/** Calls being set up, keyed by connection id; removed when the call starts, fails to, or its socket closes. */
	#callSetups = new Map<string, CallSetup>()
	/** Connections whose call is still being set up. */
	#startingCalls = new Set<string>()

	constructor(deps: HareVoiceDeps) {
		this.#deps = deps
	}

	hasActiveCalls(): boolean {
		return this.#calls.size > 0
	}

	/** Synthesizes one spoken reply using the current definition's TTS model and BYOK/Workers AI provider. */
	async synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
		const loaded = this.#deps.getLoaded() ?? (await this.#deps.load())
		const { model, speaker } = loaded.def.voice.tts
		const leg = await this.#deps.byokLeg(loaded.row.organizationId, model)
		const tts =
			leg.kind === 'byok'
				? new ByokTTS({ modelId: model, speaker, leg, fetch: this.#deps.speechFetch() })
				: new WorkersAITTS(this.#deps.getAIBinding(), { model, speaker })
		return tts.synthesize(text, signal)
	}

	/** Intercepts live-voice WebSocket frames before falling back to `withVoice`'s pipeline `onMessage`. */
	dispatchMessage(
		connection: Connection,
		message: WSMessage,
		fallback: (connection: Connection, message: WSMessage) => void | Promise<void>,
	): void | Promise<void> {
		const live = this.#liveCalls.get(connection.id)
		if (live) {
			if (message instanceof ArrayBuffer) {
				live.sendAudio(message)
				return
			}
			if (typeof message === 'string') {
				const parsed = parseVoiceControl(message)
				if (parsed) {
					switch (parsed.type) {
						case 'hello':
						case 'start_of_speech':
						case 'end_of_speech':
							return
						case 'end_call':
							this.#liveStartGen.set(
								connection.id,
								(this.#liveStartGen.get(connection.id) ?? 0) + 1,
							)
							void this.#endLiveCall(connection.id)
							return
						case 'interrupt':
							live.interrupt()
							return
						case 'text_message':
							if (typeof parsed.text === 'string') live.sendText(parsed.text)
							return
					}
				}
			}
			return fallback(connection, message)
		}
		if (typeof message === 'string') {
			const parsed = parseVoiceControl(message)
			if (parsed?.type === 'start_call') {
				if (this.#deps.getLoaded()?.def.voice.mode === 'pipeline') {
					return fallback(connection, message)
				}
				const gen = (this.#liveStartGen.get(connection.id) ?? 0) + 1
				this.#liveStartGen.set(connection.id, gen)
				this.#pendingLiveStarts.set(connection.id, {
					gen,
					audio: [],
					pendingText: [],
					interrupted: false,
				})
				void this.#handleStartCallMessage(connection, message, gen, fallback)
				return
			}
			if (parsed?.type === 'end_call') {
				this.#liveStartGen.set(connection.id, (this.#liveStartGen.get(connection.id) ?? 0) + 1)
				if (this.#pendingLiveStarts.delete(connection.id)) return
			}
		}
		const pending = this.#pendingLiveStarts.get(connection.id)
		if (pending) {
			if (message instanceof ArrayBuffer) {
				if (pending.audio.length < 250) pending.audio.push(message.slice(0))
				return
			}
			if (typeof message === 'string') {
				const parsed = parseVoiceControl(message)
				if (parsed) {
					switch (parsed.type) {
						case 'hello':
						case 'start_of_speech':
						case 'end_of_speech':
							return
						case 'interrupt':
							pending.interrupted = true
							return
						case 'text_message':
							if (typeof parsed.text === 'string' && pending.pendingText.length < 20) {
								pending.pendingText.push(parsed.text)
							}
							return
					}
				}
			}
		}
		return fallback(connection, message)
	}

	/** Speech-to-text for a new call, on the model `beforeCallStart` settled. */
	createTranscriber(connection: Connection): Transcriber | null {
		const def = this.#deps.getLoaded()?.def ?? DEFAULTS
		const setup = this.#callSetups.get(connection.id)
		const model = setup?.sttModel ?? def.voice.stt.model
		const options = { keyterms: [...def.voice.keyterms] }
		const provider = byokProviderOf(model)
		if (provider) {
			const leg = setup?.byok
			if (leg?.kind !== 'byok') throw new ByokError(provider, 'missing')
			// Used once: from here only the transcriber holds the plaintext key.
			delete setup?.byok
			if (byokSpeechApi({ kind: 'stt', modelId: model, baseUrl: leg.baseUrl }) === 'google-live') {
				if (!leg.apiKey) throw new ByokError(provider, 'missing')
				return new GeminiLiveSTT({
					...options,
					apiKey: leg.apiKey,
					model: vendorModelId(model),
					baseUrl: leg.baseUrl,
					connect: this.#deps.geminiLiveConnect(),
				})
			}
			return new UtteranceSTT({
				...options,
				modelId: model,
				model: byokTranscription({ modelId: model, leg, fetch: this.#deps.speechFetch() }),
			})
		}
		const ai = this.#deps.getAIBinding()
		if (model === DEFAULT_STT_MODEL_ID) return new WorkersAIFluxSTT(ai, options)
		if (model === NOVA3_STT_MODEL_ID) return new WorkersAINova3STT(ai, options)
		// Whisper and the like transcribe recordings, not streams.
		return new UtteranceSTT({
			...options,
			modelId: model,
			model: createAI({ binding: ai }).transcription(model as `@cf/${string}`),
		})
	}

	/**
	 * Refuses the call before STT starts when the agent/org may not run, is a sub-agent, or voice is disabled.
	 * An unusable key for a BYOK speech model throws instead so the voice library logs the `ByokError`.
	 */
	async beforeCallStart(connection: Connection): Promise<boolean> {
		if (this.#deps.isSubAgent()) return false
		// Registered before anything is awaited: a hang-up meanwhile removes it, and the key with it.
		const setup: CallSetup = {}
		this.#callSetups.set(connection.id, setup)
		let allowed = false
		try {
			let loaded: Loaded
			try {
				loaded = await this.#deps.load()
			} catch {
				return false
			}
			if (!loaded.def.voice.enabled || !loaded.row.voiceEnabled) return false
			// Speech-to-text is charged from the call's first second, before any turn reaches the turn gate.
			if ((await this.#deps.gate(loaded, 'user')).action === 'refuse') return false
			const { stt, tts } = loaded.def.voice
			const orgId = loaded.row.organizationId
			// Checked now, though each reply reads the key again: a call that cannot answer should not start.
			const [, sttLeg] = await Promise.all([
				this.#deps.byokLeg(orgId, tts.model),
				this.#deps.byokLeg(orgId, stt.model),
			])
			// Connection closed while awaiting setup: do not start a call or re-populate a deleted entry.
			if (this.#callSetups.get(connection.id) !== setup) return false
			setup.byok = sttLeg
			setup.sttModel = stt.model
			allowed = true
			return true
		} finally {
			if (!allowed && this.#callSetups.get(connection.id) === setup) {
				this.#callSetups.delete(connection.id)
			}
		}
	}

	/**
	 * Guards direct calls and records call start. Refuses when the definition has
	 * voice disabled, the org has voice disabled, this is a sub-agent, or the agent/org may not run.
	 */
	async onCallStart(connection: Connection): Promise<void> {
		const sttModel = this.#callSetups.get(connection.id)?.sttModel
		this.#callSetups.delete(connection.id)
		if (this.#deps.isSubAgent()) {
			this.#deps.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for sub-agents')
		}
		this.#startingCalls.add(connection.id)
		let ended: boolean
		let loaded: Loaded
		try {
			loaded = await this.#deps.load()
		} catch (error) {
			// The voice library keeps the call open when this throws: it would transcribe on, unmetered and with no
			// idle timer. A call that was hung up meanwhile has nothing to end.
			if (this.#startingCalls.has(connection.id)) this.#deps.forceEndCall(connection)
			throw error
		} finally {
			ended = !this.#startingCalls.delete(connection.id)
		}
		// Hung up while the agent loaded: recording the call now would leave one that never ends.
		if (ended) return
		if (!loaded.def.voice.enabled) {
			this.#deps.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for this agent')
		}
		if (!loaded.row.voiceEnabled) {
			this.#deps.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for this organization')
		}
		const call: CallMeter = {
			startedAt: Date.now(),
			lastActivity: Date.now(),
			sttModel: sttModel ?? loaded.def.voice.stt.model,
			ttsChars: new Map(),
			connection,
			idleTimer: undefined,
		}
		this.#calls.set(connection.id, call)
		this.#touchCall(call)
	}

	async onCallEnd(connection: Connection): Promise<void> {
		await this.#endCall(connection.id)
	}

	/** Cleans up pending live starts, runs the base socket close handler, and ends/meters any active call. */
	async onClose(connection: Connection, superOnClose: () => void | Promise<void>): Promise<void> {
		this.#liveStartGen.delete(connection.id)
		this.#pendingLiveStarts.delete(connection.id)
		await superOnClose()
		await this.#endLiveCall(connection.id).catch((error: unknown) =>
			console.error('Charging a dropped voice call failed', error),
		)
	}

	/**
	 * Speaks replies without markdown or emoji when `voice.plainSpeech` is on, and meters spoken characters
	 * per TTS model on the active call.
	 */
	beforeSynthesize(text: string, connection: Connection): string | null {
		const voice = (this.#deps.getLoaded()?.def ?? DEFAULTS).voice
		const spoken = voice.plainSpeech ? speakable(text) : text
		const call = this.#calls.get(connection.id)
		if (call && spoken) {
			const { model } = voice.tts
			call.ttsChars.set(model, (call.ttsChars.get(model) ?? 0) + spoken.length)
			this.#touchCall(call)
		}
		return spoken
	}

	/** Streams a spoken turn through Think on the voice channel while refreshing the call's idle timer. */
	async onTurn(transcript: string, context: VoiceTurnContext) {
		const call = this.#calls.get(context.connection.id)
		if (call) this.#touchCall(call)
		// The turn gate refuses the reply, but speech-to-text is charged until the call ends.
		try {
			await this.#deps.load()
		} catch (error) {
			if (error instanceof AgentUnavailableError) this.#deps.forceEndCall(context.connection)
			throw error
		}
		return streamTurnText((callback) =>
			this.#deps.runVoiceTurn(transcript, callback, context.signal),
		)
	}

	afterTranscribe(transcript: string, connection: Connection): string | null {
		const call = this.#calls.get(connection.id)
		if (call) this.#touchCall(call)
		const min =
			this.#deps.getLoaded()?.def.voice.minTranscriptChars ?? DEFAULTS.voice.minTranscriptChars
		return transcript.trim().length < min ? null : transcript
	}

	#takePendingLiveStart(connectionId: string, gen: number): PendingLiveStart | undefined {
		const pending = this.#pendingLiveStarts.get(connectionId)
		if (!pending || pending.gen !== gen) return undefined
		this.#pendingLiveStarts.delete(connectionId)
		return pending
	}

	async #handleStartCallMessage(
		connection: Connection,
		rawMessage: string,
		gen: number,
		fallback: (connection: Connection, message: WSMessage) => void | Promise<void>,
	): Promise<void> {
		let loaded: Loaded
		try {
			loaded = await this.#deps.load()
		} catch {
			const pending = this.#takePendingLiveStart(connection.id, gen)
			if (this.#liveStartGen.get(connection.id) !== gen) return
			await fallback(connection, rawMessage)
			if (pending && this.#liveStartGen.get(connection.id) === gen) {
				for (const chunk of pending.audio) await fallback(connection, chunk)
			}
			return
		}
		if (this.#liveStartGen.get(connection.id) !== gen) {
			this.#takePendingLiveStart(connection.id, gen)
			return
		}
		if (loaded.def.voice.mode === 'pipeline') {
			const pending = this.#takePendingLiveStart(connection.id, gen)
			await fallback(connection, rawMessage)
			if (pending && this.#liveStartGen.get(connection.id) === gen) {
				for (const chunk of pending.audio) await fallback(connection, chunk)
			}
			return
		}
		try {
			await startLiveVoiceCall(
				{
					isSubAgent: this.#deps.isSubAgent,
					gate: this.#deps.gate,
					byokLeg: this.#deps.byokLeg,
					liveSocketConnect: this.#deps.liveSocketConnect,
					getTools: this.#deps.getTools,
					addMessages: this.#deps.addMessages,
					runVoiceTurn: this.#deps.runVoiceTurn,
					isCurrentGen: (connectionId, g) => this.#liveStartGen.get(connectionId) === g,
					registerCall: (connectionId, call) => {
						this.#calls.set(connectionId, call)
						this.#touchCall(call)
					},
					touchActiveCall: (connectionId) => {
						const active = this.#calls.get(connectionId)
						if (active) this.#touchCall(active)
					},
					registerLiveSession: (connectionId, session) => {
						this.#liveCalls.set(connectionId, session)
					},
					takePendingLiveStart: (connectionId, g) => this.#takePendingLiveStart(connectionId, g),
					endLiveCall: (connectionId) => this.#endLiveCall(connectionId),
				},
				connection,
				loaded,
				gen,
			)
		} finally {
			this.#takePendingLiveStart(connection.id, gen)
		}
	}

	async #endLiveCall(connectionId: string): Promise<void> {
		const session = this.#liveCalls.get(connectionId)
		if (session) {
			this.#liveCalls.delete(connectionId)
			session.close()
		}
		await this.#endCall(connectionId)
	}

	/** Refreshes a call's idle timer; hangs up via `forceEndCall` after `VOICE_IDLE_MS` of silence. */
	#touchCall(call: CallMeter) {
		call.lastActivity = Date.now()
		if (call.idleTimer !== undefined) clearTimeout(call.idleTimer)
		call.idleTimer = setTimeout(() => {
			try {
				if (!this.#calls.has(call.connection.id)) return
				if (this.#liveCalls.has(call.connection.id)) {
					void this.#endLiveCall(call.connection.id)
				} else {
					this.#deps.forceEndCall(call.connection)
				}
			} catch (error) {
				console.error('Ending an idle voice call failed', error)
			}
		}, VOICE_IDLE_MS)
	}

	/**
	 * Charges a finished call once (voice_sec): its seconds at the catalog price of the STT model it ran with, plus
	 * the characters spoken at the price of the TTS model that spoke them. A model on the org's own provider key is
	 * recorded but costs no credits: its provider bills the org.
	 */
	async #endCall(connectionId: string) {
		this.#startingCalls.delete(connectionId)
		const call = this.#calls.get(connectionId)
		this.#calls.delete(connectionId)
		this.#callSetups.delete(connectionId)
		if (call?.idleTimer !== undefined) {
			clearTimeout(call.idleTimer)
			call.idleTimer = undefined
		}
		if (this.#calls.size === 0) {
			this.#deps.onAllCallsEnded()
		}
		const loaded = this.#deps.getLoaded()
		if (!call || !loaded) return
		await meterFinishedVoiceCall({
			connectionId,
			startedAt: call.startedAt,
			sttModel: call.sttModel,
			ttsChars: call.ttsChars,
			loaded,
			billingFor: this.#deps.billingFor,
			charge: this.#deps.charge,
		})
	}
}
