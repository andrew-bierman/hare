// Wire format of the Gemini Live API's BidiGenerateContent WebSocket, as streaming speech-to-text uses it
// (https://ai.google.dev/gemini-api/docs/live-api/live-transcribe). Pure: no sockets, no timers.
import { Buffer } from 'node:buffer'

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const LIVE_PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const AUDIO_FRAME_PREFIX = '{"realtimeInput":{"audio":{"data":"'
const AUDIO_FRAME_SUFFIX = '","mimeType":"audio/pcm;rate=16000"}}}'
const AUDIO_STREAM_END_FRAME = '{"realtimeInput":{"audioStreamEnd":true}}'
const textDecoder = new TextDecoder()

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	if (bytes.buffer instanceof ArrayBuffer) {
		return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
			? bytes.buffer
			: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
	}
	return new Uint8Array(bytes).buffer
}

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

/** The WebSocket upgrade URL. It carries the API key when set, so it must never reach a log or an error message. */
export function geminiLiveUrl(options: {
	apiKey?: string | null
	baseUrl?: string | null
}): string {
	const base = parseBaseUrl(options.baseUrl?.trim() || DEFAULT_BASE_URL)
	// Base URLs are stored in the AI SDK's form, which ends in the REST API version; the socket path has its own.
	const prefix = base.pathname
		.replace(/\/+$/, '')
		.replace(/\/v1(?:alpha|beta)$/, '')
		.replace(/\/+$/, '')
	const query = options.apiKey ? `?key=${encodeURIComponent(options.apiKey)}` : ''
	// Workers open outbound sockets with `fetch`, which takes https: and not wss:.
	return `https://${base.host}${prefix}${LIVE_PATH}${query}`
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
	// Base64 output contains only [A-Za-z0-9+/=], so direct string framing avoids per-chunk JSON serialization.
	return `${AUDIO_FRAME_PREFIX}${Buffer.from(pcm).toString('base64')}${AUDIO_FRAME_SUFFIX}`
}

/** Tells the server the microphone paused, so it finalizes what it heard. The next audio reopens the stream. */
export function audioStreamEndFrame(): string {
	return AUDIO_STREAM_END_FRAME
}

/** The events in one server frame (text, or JSON in a binary frame). Unknown or malformed frames give none. */
export function parseServerFrame(data: string | ArrayBuffer): GeminiLiveEvent[] {
	const frame = parseJson(typeof data === 'string' ? data : textDecoder.decode(data))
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

/** One server frame event for a full-duplex Gemini Live Agent session. */
export type GeminiLiveAgentEvent =
	| { type: 'ready' }
	| { type: 'audio'; data: ArrayBuffer; mimeType: string }
	| { type: 'text'; text: string }
	| { type: 'input-interim'; text: string }
	| { type: 'input-final'; text: string }
	| { type: 'output-transcript'; text: string }
	| { type: 'interrupted' }
	| { type: 'turn-end' }
	| { type: 'tool-call'; calls: Array<{ id: string; name: string; args: Record<string, unknown> }> }
	| { type: 'tool-cancel'; ids: string[] }
	/** The handle that resumes the session as it is now; null while it cannot be resumed from this point. */
	| { type: 'resumption'; handle: string | null }
	| { type: 'go-away' }

export interface GeminiFunctionDeclaration {
	name: string
	description?: string
	parameters?: Record<string, unknown>
}

export interface GeminiLiveVadConfig {
	mode: 'server_vad' | 'semantic_vad' | 'disabled'
	silenceDurationMs: number
	interruptOnSpeech: boolean
}

const GEMINI_SCHEMA_FORMATS = new Set(['enum', 'date-time', 'int32', 'int64', 'float', 'double'])

/**
 * Converts a JSON Schema object (e.g. from Zod v4 `asSchema(...).jsonSchema`) into the strict OpenAPI 3.0
 * subset accepted by Gemini Live `BidiGenerateContent` `functionDeclarations[].parameters`.
 * Strips unsupported keywords like `$schema`, `additionalProperties`, and `default` that otherwise cause
 * Gemini Live to reject setup with WebSocket close code 1007.
 */
export function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> {
	if (!isRecord(schema)) return {}

	// Collapse Zod `.nullable()` union `{ anyOf: [T, { type: 'null' }] }` into `{ ...T, nullable: true }`.
	if (Array.isArray(schema.anyOf)) {
		const branches = schema.anyOf.filter(isRecord)
		const nonNull = branches.filter((b) => b.type !== 'null')
		const hasNull = nonNull.length < branches.length
		if (hasNull && nonNull.length === 1) {
			const collapsed = sanitizeGeminiSchema(nonNull[0])
			if (typeof schema.description === 'string' && !collapsed.description) {
				collapsed.description = schema.description
			}
			collapsed.nullable = true
			return collapsed
		}
	}

	const out: Record<string, unknown> = {}

	if (typeof schema.type === 'string') {
		out.type = schema.type
	} else if (Array.isArray(schema.type)) {
		const types = schema.type.filter((t): t is string => typeof t === 'string')
		const nonNull = types.filter((t) => t !== 'null')
		if (nonNull[0]) out.type = nonNull[0]
		if (nonNull.length < types.length) out.nullable = true
	}

	if (typeof schema.description === 'string') out.description = schema.description
	if (typeof schema.nullable === 'boolean') out.nullable = schema.nullable
	if (typeof schema.format === 'string' && GEMINI_SCHEMA_FORMATS.has(schema.format)) {
		out.format = schema.format
	}
	if (Array.isArray(schema.enum)) {
		const values = schema.enum.filter((v): v is string => typeof v === 'string')
		if (values.length > 0) out.enum = values
	} else if (typeof schema.const === 'string') {
		out.enum = [schema.const]
		if (!out.type) out.type = 'string'
	}

	if (isRecord(schema.properties)) {
		const props: Record<string, unknown> = {}
		for (const [key, value] of Object.entries(schema.properties)) {
			props[key] = sanitizeGeminiSchema(value)
		}
		out.properties = props
		if (Array.isArray(schema.required)) {
			const required = schema.required.filter(
				(r): r is string => typeof r === 'string' && Object.hasOwn(props, r),
			)
			if (required.length > 0) out.required = required
		}
	} else if (Array.isArray(schema.required)) {
		const required = schema.required.filter((r): r is string => typeof r === 'string')
		if (required.length > 0) out.required = required
	}

	if (isRecord(schema.items)) {
		out.items = sanitizeGeminiSchema(schema.items)
	}

	if (Array.isArray(schema.anyOf)) {
		const branches = schema.anyOf.filter(isRecord).map((b) => sanitizeGeminiSchema(b))
		if (branches.length > 0) out.anyOf = branches
	}

	for (const key of [
		'minItems',
		'maxItems',
		'minLength',
		'maxLength',
		'minimum',
		'maximum',
	] as const) {
		if (typeof schema[key] === 'number' && Number.isFinite(schema[key])) {
			out[key] = schema[key]
		}
	}
	if (typeof schema.pattern === 'string') out.pattern = schema.pattern

	return out
}

/** The first message on a full-duplex Gemini Live Agent connection. */
export function liveSetupFrame(options: {
	/** Vendor model id without the `google/` prefix. */
	model: string
	speaker?: string
	systemInstruction?: string
	tools?: readonly GeminiFunctionDeclaration[]
	vad?: GeminiLiveVadConfig
	transcriptionEnabled?: boolean
	/** Carries on the session this handle came from instead of starting a new one. */
	resumptionHandle?: string | null
}): string {
	const vad = options.vad
	const activityHandling =
		(vad?.interruptOnSpeech ?? false) ? 'START_OF_ACTIVITY_INTERRUPTS' : 'NO_INTERRUPTION'
	const realtimeInputConfig = {
		...(vad
			? {
					automaticActivityDetection:
						vad.mode === 'disabled'
							? { disabled: true }
							: { disabled: false, silenceDurationMs: vad.silenceDurationMs },
				}
			: {}),
		activityHandling,
	}
	const functionDeclarations = options.tools?.map((t) => ({
		name: t.name,
		...(t.description !== undefined ? { description: t.description } : {}),
		...(t.parameters !== undefined ? { parameters: sanitizeGeminiSchema(t.parameters) } : {}),
	}))
	return JSON.stringify({
		setup: {
			model: `models/${options.model}`,
			generationConfig: {
				responseModalities: ['AUDIO'],
				...(options.speaker
					? {
							speechConfig: {
								voiceConfig: {
									prebuiltVoiceConfig: { voiceName: options.speaker },
								},
							},
						}
					: {}),
			},
			...(options.systemInstruction
				? { systemInstruction: { parts: [{ text: options.systemInstruction }] } }
				: {}),
			...(functionDeclarations && functionDeclarations.length > 0
				? { tools: [{ functionDeclarations }] }
				: {}),
			realtimeInputConfig,
			...(options.transcriptionEnabled !== false ? { inputAudioTranscription: {} } : {}),
			outputAudioTranscription: {},
			// Sent even without a handle: it asks the server for handles.
			sessionResumption: options.resumptionHandle ? { handle: options.resumptionHandle } : {},
		},
	})
}

/** Sends a typed user message into an active Gemini Live Agent session. */
export function clientTextFrame(text: string): string {
	return JSON.stringify({
		clientContent: {
			turns: [{ role: 'user', parts: [{ text }] }],
			turnComplete: true,
		},
	})
}

/** Sends tool execution results back to an active Gemini Live Agent session. */
export function toolResponseFrame(
	responses: ReadonlyArray<{ id: string; name: string; response: unknown }>,
): string {
	return JSON.stringify({
		toolResponse: {
			functionResponses: responses.map((r) => ({
				id: r.id,
				name: r.name,
				response: isRecord(r.response) ? r.response : { result: r.response },
			})),
		},
	})
}

/** Parses one server frame for a full-duplex Gemini Live Agent session. */
export function parseLiveServerFrame(data: string | ArrayBuffer): GeminiLiveAgentEvent[] {
	const frame = parseJson(typeof data === 'string' ? data : textDecoder.decode(data))
	if (!isRecord(frame)) return []
	const events: GeminiLiveAgentEvent[] = []
	if (isRecord(frame.setupComplete)) events.push({ type: 'ready' })
	if (isRecord(frame.serverContent)) {
		const content = frame.serverContent
		if (content.interrupted === true) events.push({ type: 'interrupted' })
		const interim = transcriptText(content.interimInputTranscription)
		if (interim) events.push({ type: 'input-interim', text: interim })
		const inputFinal = transcriptText(content.inputTranscription)
		if (inputFinal) events.push({ type: 'input-final', text: inputFinal })
		const outputTranscript = transcriptText(content.outputTranscription)
		if (outputTranscript) events.push({ type: 'output-transcript', text: outputTranscript })
		if (isRecord(content.modelTurn) && Array.isArray(content.modelTurn.parts)) {
			for (const part of content.modelTurn.parts) {
				if (!isRecord(part)) continue
				if (
					isRecord(part.inlineData) &&
					typeof part.inlineData.data === 'string' &&
					typeof part.inlineData.mimeType === 'string' &&
					part.inlineData.mimeType.startsWith('audio/')
				) {
					const bytes = Buffer.from(part.inlineData.data, 'base64')
					events.push({
						type: 'audio',
						data: toArrayBuffer(bytes),
						mimeType: part.inlineData.mimeType,
					})
				} else if (typeof part.text === 'string' && part.text.length > 0) {
					events.push({ type: 'text', text: part.text })
				}
			}
		}
		// Not `generationComplete`: it comes while the reply is still being spoken.
		if (content.turnComplete === true) {
			events.push({ type: 'turn-end' })
		}
	}
	if (isRecord(frame.toolCall) && Array.isArray(frame.toolCall.functionCalls)) {
		const calls = frame.toolCall.functionCalls
			.filter(isRecord)
			.filter((c) => typeof c.name === 'string')
			.map((c) => ({
				id: typeof c.id === 'string' ? c.id : '',
				name: c.name as string,
				args: isRecord(c.args) ? c.args : {},
			}))
		if (calls.length > 0) events.push({ type: 'tool-call', calls })
	}
	if (isRecord(frame.toolCallCancellation) && Array.isArray(frame.toolCallCancellation.ids)) {
		const ids = frame.toolCallCancellation.ids.filter((id): id is string => typeof id === 'string')
		if (ids.length > 0) events.push({ type: 'tool-cancel', ids })
	}
	if (isRecord(frame.sessionResumptionUpdate)) {
		const { resumable, newHandle } = frame.sessionResumptionUpdate
		const handle = resumable === true && typeof newHandle === 'string' && newHandle
		events.push({ type: 'resumption', handle: handle || null })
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
