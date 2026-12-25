// Wire format of the Gemini Live API's BidiGenerateContent WebSocket, as streaming speech-to-text uses it
// (https://ai.google.dev/gemini-api/docs/live-api/live-transcribe). Pure: no sockets, no timers.
import { Buffer } from 'node:buffer'

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const LIVE_PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

/** What one server frame means to a transcription session; a frame can carry several. */
export type GeminiLiveEvent =
	| { type: 'ready' }
	/** The current hypothesis for speech in progress; replaces the last one. */
	| { type: 'interim'; text: string }
	/** One finished segment; segments append. */
	| { type: 'final'; text: string }
	/** The server finished the turn. Not ordered against `final`. */
	| { type: 'turn-end' }
	/** The server will close this connection soon. */
	| { type: 'go-away' }

/** The org's base URL cannot be used. The message is safe to log: it names neither the URL nor the key. */
export class BaseUrlError extends Error {
	override name = 'BaseUrlError'
}

/** The WebSocket upgrade URL. It carries the API key, so it must never reach a log or an error message. */
export function geminiLiveUrl(options: { apiKey: string; baseUrl?: string | null }): string {
	const base = parseBaseUrl(options.baseUrl?.trim() || DEFAULT_BASE_URL)
	// Base URLs are stored in the AI SDK's form, which ends in the REST API version; the socket path has its own.
	const prefix = base.pathname
		.replace(/\/+$/, '')
		.replace(/\/v1(?:alpha|beta)$/, '')
		.replace(/\/+$/, '')
	// Workers open outbound sockets with `fetch`, which takes https: and not wss:.
	return `https://${base.host}${prefix}${LIVE_PATH}?key=${encodeURIComponent(options.apiKey)}`
}

function parseBaseUrl(baseUrl: string): URL {
	const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null
	// Any other scheme would send the key in clear. The URL stays out of the message: it can hold credentials.
	if (url?.protocol !== 'https:' && url?.protocol !== 'wss:') {
		throw new BaseUrlError('The Google base URL must be a valid https:// or wss:// URL.')
	}
	return url
}

/** The first message on a connection; nothing else may be sent until `ready`. */
export function setupFrame(options: {
	/** Vendor model id without the `google/` prefix. */
	model: string
	keyterms?: readonly string[]
}): string {
	return JSON.stringify({
		setup: {
			model: `models/${options.model}`,
			generationConfig: { responseModalities: ['TEXT'] },
			inputAudioTranscription: options.keyterms?.length
				? { customVocabulary: options.keyterms }
				: {},
		},
	})
}

/** One chunk of 16 kHz mono 16-bit little-endian PCM. */
export function audioFrame(pcm: ArrayBuffer): string {
	return JSON.stringify({
		realtimeInput: {
			audio: { data: Buffer.from(pcm).toString('base64'), mimeType: 'audio/pcm;rate=16000' },
		},
	})
}

/** Tells the server the microphone paused, so it finalizes what it heard. The next audio reopens the stream. */
export function audioStreamEndFrame(): string {
	return JSON.stringify({ realtimeInput: { audioStreamEnd: true } })
}

/** The events in one server frame (text, or JSON in a binary frame). Unknown or malformed frames give none. */
export function parseServerFrame(data: string | ArrayBuffer): GeminiLiveEvent[] {
	const frame = parseJson(typeof data === 'string' ? data : new TextDecoder().decode(data))
	if (!isRecord(frame)) return []
	const events: GeminiLiveEvent[] = []
	if (isRecord(frame.setupComplete)) events.push({ type: 'ready' })
	if (isRecord(frame.serverContent)) {
		const content = frame.serverContent
		const interim = transcriptText(content.interimInputTranscription)
		if (interim) events.push({ type: 'interim', text: interim })
		// After the interim it supersedes and before the turn end, so a consumer can handle events in order.
		const final = transcriptText(content.inputTranscription)
		if (final) events.push({ type: 'final', text: final })
		if (content.turnComplete === true || content.generationComplete === true) {
			events.push({ type: 'turn-end' })
		}
	}
	if (isRecord(frame.goAway)) events.push({ type: 'go-away' })
	return events
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return null
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function transcriptText(transcription: unknown): string {
	return isRecord(transcription) && typeof transcription.text === 'string' ? transcription.text : ''
}
