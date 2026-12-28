// Speech for voice calls beyond Workers AI's streaming models: text-to-speech on the organization's own provider
// key, and speech-to-text for models that take one recorded utterance at a time.
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { SpeechModelV4, TranscriptionModelV4 } from '@ai-sdk/provider'
import { byokSpeechApi, cloudflareGatewayHeaders } from '@hare/definition'
import type {
	Transcriber,
	TranscriberSession,
	TranscriberSessionOptions,
	TTSProvider,
} from 'agents/voice'
import { VoiceProviderError } from 'agents/voice/errors'
import {
	DEFAULT_MINIMAX_BASE_URL,
	type OwnKeyLeg,
	vendorClientSettings,
	vendorModelId,
} from './byok'

interface ByokSpeechOptions {
	/** `<provider>/<model>`, as the definition stores it. */
	modelId: string
	leg: OwnKeyLeg
	/** Replaced in tests; production uses the global `fetch`. */
	fetch?: typeof fetch
}

/** Decodes a MiniMax hex-encoded audio string into raw bytes, or throws on malformed hex. */
function decodeHexAudio(hex: string): Uint8Array {
	if (hex.length === 0) return new Uint8Array(0)
	if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
		throw new Error('Malformed MiniMax hex audio payload')
	}
	const bytes = new Uint8Array(hex.length / 2)
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
	}
	return bytes
}

interface MiniMaxT2AResponse {
	data?: { audio?: unknown } | null
	base_resp?: { status_code?: unknown } | null
}

/** Synthesizes speech via MiniMax's native `POST /v1/t2a_v2` endpoint. */
async function synthesizeMiniMax(options: {
	modelId: string
	speaker: string
	text: string
	leg: OwnKeyLeg
	fetch?: typeof fetch
	signal?: AbortSignal
}): Promise<Uint8Array> {
	const base = (options.leg.baseUrl?.trim() || DEFAULT_MINIMAX_BASE_URL).replace(/\/+$/, '')
	const send = options.fetch ?? ((input, init) => fetch(input, init))
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		...(options.leg.apiKey && { authorization: `Bearer ${options.leg.apiKey}` }),
		...cloudflareGatewayHeaders({
			baseUrl: options.leg.baseUrl,
			gatewayToken: options.leg.gatewayToken,
		}),
	}
	const response = await send(`${base}/t2a_v2`, {
		method: 'POST',
		headers,
		signal: options.signal,
		body: JSON.stringify({
			model: options.modelId,
			text: options.text,
			stream: false,
			voice_setting: {
				voice_id: options.speaker,
				speed: 1,
				vol: 1,
				pitch: 0,
			},
			audio_setting: {
				sample_rate: 32_000,
				bitrate: 128_000,
				format: 'mp3',
				channel: 1,
			},
			output_format: 'hex',
		}),
	})
	if (!response.ok) {
		await response.body?.cancel().catch(() => {})
		throw Object.assign(new Error('MiniMax TTS HTTP error'), { statusCode: response.status })
	}
	const payload = (await response.json()) as MiniMaxT2AResponse
	const code = payload.base_resp?.status_code
	if (typeof code === 'number' && code !== 0) {
		// 1004 / 2049 indicate MiniMax authentication/key rejection.
		const statusCode = code === 1004 || code === 2049 ? 401 : undefined
		throw Object.assign(new Error('MiniMax TTS API error'), statusCode ? { statusCode } : {})
	}
	const hex = payload.data?.audio
	if (hex === undefined || hex === null || hex === '') return new Uint8Array(0)
	if (typeof hex !== 'string') throw new Error('Unexpected MiniMax audio payload')
	return decodeHexAudio(hex)
}

/** Text-to-speech on the organization's own key. */
export class ByokTTS implements TTSProvider {
	readonly #synthesize: (text: string, signal?: AbortSignal) => Promise<Uint8Array>
	readonly #label: string

	constructor(options: ByokSpeechOptions & { speaker: string }) {
		const { modelId, leg, speaker } = options
		const id = vendorModelId(modelId)
		const generate = (model: SpeechModelV4) => async (text: string, signal?: AbortSignal) => {
			const { audio } = await model.doGenerate({
				text,
				voice: speaker,
				abortSignal: signal,
			})
			return typeof audio === 'string'
				? Uint8Array.from(atob(audio), (c) => c.charCodeAt(0))
				: audio
		}
		switch (byokSpeechApi({ kind: 'tts', modelId, baseUrl: leg.baseUrl })) {
			case 'openai':
				this.#synthesize = generate(createOpenAI(vendorClientSettings(options)).speech(id))
				break
			case 'google':
				this.#synthesize = generate(
					createGoogleGenerativeAI(vendorClientSettings(options)).speech(id),
				)
				break
			case 'minimax':
				this.#synthesize = (text, signal) =>
					synthesizeMiniMax({ modelId: id, speaker, text, leg, fetch: options.fetch, signal })
				break
			default:
				throw new VoiceProviderError(`${modelId} cannot be used for text-to-speech`)
		}
		this.#label = `Text-to-speech with ${modelId}`
	}

	async synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
		try {
			const bytes = await this.#synthesize(text, signal)
			return bytes.byteLength > 0 ? new Uint8Array(bytes).buffer : null
		} catch (error) {
			if (signal?.aborted) throw error
			throw speechError({ label: this.#label, error })
		}
	}
}

/** The transcription model of an OpenAI-compatible provider, on the organization's own key. */
export function byokTranscription(options: ByokSpeechOptions): TranscriptionModelV4 {
	const { modelId, leg } = options
	if (byokSpeechApi({ kind: 'stt', modelId, baseUrl: leg.baseUrl }) !== 'openai')
		throw new VoiceProviderError(`${modelId} cannot be used for speech-to-text`)
	return createOpenAI(vendorClientSettings(options)).transcription(vendorModelId(modelId))
}

/** Keeps only the HTTP status of a failure: a provider's own words can echo the key. */
function speechError(options: { label: string; error: unknown }): VoiceProviderError {
	const { label, error } = options
	const status =
		error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
			? error.statusCode
			: undefined
	return status === undefined
		? new VoiceProviderError(`${label} failed`)
		: new VoiceProviderError(`${label} failed (HTTP ${status})`, { status })
}

const SAMPLE_RATE = 16_000
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000
/** Root-mean-square loudness, 0–1, above which audio counts as speech; it rises with the background noise. */
const MIN_SPEECH_LEVEL = 0.01
const MAX_SPEECH_LEVEL = 0.04
const SPEECH_OVER_NOISE = 3
/** Speech this long starts an utterance; anything shorter is a click or a cough. */
const START_MS = 120
/** Audio kept from before the start, so its first sound is not cut off. */
const PRE_ROLL_MS = 300
/** Silence this long ends the utterance. */
const END_SILENCE_MS = 700
/** A longer utterance is transcribed in pieces. */
const MAX_UTTERANCE_MS = 60_000
/** No audio at all for this long also ends it: a muted microphone sends nothing. */
const MIC_IDLE_MS = 1_000
/** Failures in a row before the call ends instead of dropping what was said. */
const MAX_FAILURES = 3

/**
 * Speech-to-text for models that transcribe a finished recording instead of a stream: it finds where each
 * utterance starts and ends by loudness, and sends it as one WAV file.
 */
export class UtteranceSTT implements Transcriber {
	readonly #options: { modelId: string; model: TranscriptionModelV4; keyterms?: readonly string[] }

	constructor(options: {
		modelId: string
		model: TranscriptionModelV4
		keyterms?: readonly string[]
	}) {
		this.#options = options
	}

	createSession(callbacks: TranscriberSessionOptions = {}): TranscriberSession {
		const { modelId, model, keyterms = [] } = this.#options
		return new UtteranceSession({
			callbacks,
			label: `Speech-to-text with ${modelId}`,
			transcribe: async (audio, abortSignal) => {
				const { text } = await model.doGenerate({
					audio,
					mediaType: 'audio/wav',
					abortSignal,
					...(model.provider.startsWith('openai') &&
						keyterms.length > 0 && {
							providerOptions: { openai: { prompt: keyterms.join(', ') } },
						}),
				})
				return text
			},
		})
	}
}

class UtteranceSession implements TranscriberSession {
	readonly #label: string
	readonly #transcribe: (audio: Uint8Array, signal: AbortSignal) => Promise<string>
	readonly #abort = new AbortController()
	/** Emptied when the session ends, which silences transcriptions still running. */
	#callbacks: TranscriberSessionOptions
	#chunks: Uint8Array[] = []
	#bytes = 0
	#speaking = false
	/** Speech heard before the utterance starts, then silence heard since it was last spoken. */
	#voicedMs = 0
	#silentMs = 0
	#noise = 0
	#idleTimer: ReturnType<typeof setTimeout> | undefined
	/** Transcriptions run one at a time, so utterances arrive in the order they were spoken. */
	#queue = Promise.resolve()
	#failures = 0

	constructor(options: {
		callbacks: TranscriberSessionOptions
		label: string
		transcribe: (audio: Uint8Array, signal: AbortSignal) => Promise<string>
	}) {
		this.#callbacks = options.callbacks
		this.#label = options.label
		this.#transcribe = options.transcribe
	}

	feed(chunk: ArrayBuffer): void {
		if (this.#abort.signal.aborted || chunk.byteLength < 2) return
		// Copied: the caller may reuse its buffer. An odd trailing byte is not a sample.
		this.#push(new Uint8Array(chunk.slice(0, chunk.byteLength & ~1)))
		clearTimeout(this.#idleTimer)
		if (this.#speaking) this.#idleTimer = setTimeout(() => this.#finish(), MIC_IDLE_MS)
	}

	close(): void {
		clearTimeout(this.#idleTimer)
		this.#callbacks = {}
		this.#abort.abort()
		this.#reset()
	}

	#push(chunk: Uint8Array): void {
		const ms = chunk.byteLength / BYTES_PER_MS
		const level = loudness(chunk)
		const threshold = Math.min(
			MAX_SPEECH_LEVEL,
			Math.max(MIN_SPEECH_LEVEL, this.#noise * SPEECH_OVER_NOISE),
		)
		const voiced = level >= threshold
		if (!voiced) this.#noise = this.#noise * 0.95 + level * 0.05
		this.#chunks.push(chunk)
		this.#bytes += chunk.byteLength

		if (this.#speaking) {
			this.#silentMs = voiced ? 0 : this.#silentMs + ms
			const full = this.#bytes >= MAX_UTTERANCE_MS * BYTES_PER_MS
			if (full || this.#silentMs >= END_SILENCE_MS) this.#finish()
			return
		}
		this.#voicedMs = voiced ? this.#voicedMs + ms : 0
		if (this.#voicedMs >= START_MS) {
			this.#speaking = true
			this.#silentMs = 0
			this.#callbacks.onSpeechStart?.()
			return
		}
		const keep = (PRE_ROLL_MS + START_MS) * BYTES_PER_MS
		while (this.#chunks.length > 1 && this.#bytes - this.#chunks[0]!.byteLength >= keep)
			this.#bytes -= this.#chunks.shift()!.byteLength
	}

	/** Ends the utterance and queues it for transcription. */
	#finish(): void {
		if (!this.#speaking) return
		const audio = wavFile(this.#chunks)
		this.#reset()
		// A handler that throws must not leave the queue rejected, which would skip every later utterance.
		this.#queue = this.#queue
			.then(() => this.#emit(audio))
			.catch((error: unknown) => console.error(`${this.#label}: a handler failed`, error))
	}

	async #emit(audio: Uint8Array): Promise<void> {
		if (this.#abort.signal.aborted) return
		let text: string
		try {
			text = (await this.#transcribe(audio, this.#abort.signal)).trim()
			this.#failures = 0
		} catch (cause) {
			if (this.#abort.signal.aborted) return
			const error = speechError({ label: this.#label, error: cause })
			this.#failures++
			const refused = error.status === 401 || error.status === 403 || error.status === 404
			if (!refused && this.#failures < MAX_FAILURES) {
				console.error(`${error.message}; dropping an utterance`)
				return
			}
			const { onFatalError } = this.#callbacks
			this.close()
			onFatalError?.(error)
			return
		}
		if (text) this.#callbacks.onUtterance?.(text)
	}

	#reset(): void {
		clearTimeout(this.#idleTimer)
		this.#chunks = []
		this.#bytes = 0
		this.#speaking = false
		this.#voicedMs = 0
		this.#silentMs = 0
	}
}

function loudness(pcm: Uint8Array): number {
	const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
	let sum = 0
	for (let i = 0; i < pcm.byteLength; i += 2) sum += (view.getInt16(i, true) / 32_768) ** 2
	return Math.sqrt(sum / (pcm.byteLength / 2))
}

/** 16 kHz mono 16-bit PCM as a WAV file. */
function wavFile(chunks: readonly Uint8Array[]): Uint8Array {
	const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
	const file = new Uint8Array(44 + size)
	const view = new DataView(file.buffer)
	const tag = (offset: number, text: string) => file.set(new TextEncoder().encode(text), offset)
	tag(0, 'RIFF')
	view.setUint32(4, 36 + size, true)
	tag(8, 'WAVEfmt ')
	view.setUint32(16, 16, true)
	view.setUint16(20, 1, true)
	view.setUint16(22, 1, true)
	view.setUint32(24, SAMPLE_RATE, true)
	view.setUint32(28, SAMPLE_RATE * 2, true)
	view.setUint16(32, 2, true)
	view.setUint16(34, 16, true)
	tag(36, 'data')
	view.setUint32(40, size, true)
	let offset = 44
	for (const chunk of chunks) {
		file.set(chunk, offset)
		offset += chunk.byteLength
	}
	return file
}
