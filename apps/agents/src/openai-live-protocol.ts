// Wire format of the OpenAI Realtime API WebSocket, pure: no sockets, no timers.
// Supports `gpt-realtime-*` and `gpt-4o-realtime-*` models.
import { Buffer } from 'node:buffer'
import { DEFAULT_REALTIME_TRANSCRIPTION_MODEL } from '@hare/kit/browser'
import { BaseUrlError } from './google-live-protocol'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const TRAILING_SLASH_RE = /\/+$/
const BETA_MODEL_RE = /(?:^|-)preview(?:$|-)/i
const OPENAI_AUDIO_APPEND_PREFIX = '{"type":"input_audio_buffer.append","audio":"'
const OPENAI_AUDIO_APPEND_SUFFIX = '"}'
const RESPONSE_CREATE_FRAME = '{"type":"response.create"}'
const RESPONSE_CANCEL_FRAME = '{"type":"response.cancel"}'
const textDecoder = new TextDecoder()

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	if (bytes.buffer instanceof ArrayBuffer) {
		return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
			? bytes.buffer
			: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
	}
	return new Uint8Array(bytes).buffer
}

export interface OpenAIRealtimeTool {
	type: 'function'
	name: string
	description?: string
	parameters?: Record<string, unknown>
}

export type OpenAILiveEvent =
	| { type: 'ready' }
	| { type: 'speech-started' }
	/** The server took the caller's audio as a message; its transcript follows later. */
	| { type: 'input-committed'; itemId: string }
	| { type: 'input-transcript'; itemId: string; text: string }
	| { type: 'audio'; data: ArrayBuffer }
	| { type: 'output-transcript-delta'; text: string }
	| { type: 'output-transcript-done'; text: string }
	| { type: 'tool-call'; callId: string; name: string; args: Record<string, unknown> }
	| { type: 'turn-end' }
	| { type: 'error'; message: string; code?: string }

/**
 * WebSocket upgrade URL for OpenAI Realtime. Workers open outbound sockets with `fetch`, which takes `https:`.
 * Never include credentials in this URL; pass `Authorization: Bearer <key>` as a header.
 */
export function openaiRealtimeUrl(options: {
	/** Vendor model id without the `openai/` prefix. */
	model: string
	baseUrl?: string | null
}): string {
	const raw = options.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL
	const url = URL.canParse(raw) ? new URL(raw) : null
	if (url?.protocol !== 'https:' && url?.protocol !== 'wss:') {
		throw new BaseUrlError('The OpenAI base URL must be a valid https:// or wss:// URL.')
	}
	const trimmedPath = url.pathname.replace(TRAILING_SLASH_RE, '')
	const path = trimmedPath.endsWith('/realtime')
		? trimmedPath
		: trimmedPath.endsWith('/v1')
			? `${trimmedPath}/realtime`
			: `${trimmedPath}/v1/realtime`
	return `https://${url.host}${path}?model=${encodeURIComponent(options.model)}`
}

export interface OpenAIRealtimeVadConfig {
	mode: 'server_vad' | 'semantic_vad' | 'disabled'
	threshold?: number
	silenceDurationMs?: number
	prefixPaddingMs?: number
	interruptOnSpeech?: boolean
}

export interface OpenAIRealtimeTranscriptionConfig {
	enabled: boolean
	model?: string
}

/** Legacy `-preview` Realtime models (e.g. `gpt-4o-realtime-preview`) require the beta header and flat session schema. */
export function isOpenAIRealtimeBetaModel(model: string): boolean {
	return BETA_MODEL_RE.test(model)
}

/** Session configuration frame sent right after the OpenAI Realtime WebSocket connects. */
export function openaiSessionUpdateFrame(options: {
	/** Vendor model id without the `openai/` prefix; defaults to GA Realtime protocol unless `-preview`. */
	model?: string
	voice?: string
	instructions?: string
	tools?: readonly OpenAIRealtimeTool[]
	vad?: OpenAIRealtimeVadConfig
	transcription?: OpenAIRealtimeTranscriptionConfig
	transcriptionModel?: string
}): string {
	const vad = options.vad
	const turnDetection =
		vad?.mode === 'disabled'
			? null
			: vad?.mode === 'semantic_vad'
				? {
						type: 'semantic_vad',
						create_response: true,
						interrupt_response: vad.interruptOnSpeech ?? false,
					}
				: {
						type: 'server_vad',
						threshold: vad?.threshold ?? 0.5,
						silence_duration_ms: vad?.silenceDurationMs ?? 500,
						prefix_padding_ms: vad?.prefixPaddingMs ?? 300,
						create_response: true,
						interrupt_response: vad?.interruptOnSpeech ?? false,
					}
	const transcriptionEnabled = options.transcription?.enabled ?? true
	const transcriptionModel =
		options.transcription?.model ??
		options.transcriptionModel ??
		DEFAULT_REALTIME_TRANSCRIPTION_MODEL

	if (isOpenAIRealtimeBetaModel(options.model ?? '')) {
		return JSON.stringify({
			type: 'session.update',
			session: {
				modalities: ['audio', 'text'],
				...(options.voice ? { voice: options.voice } : {}),
				...(options.instructions ? { instructions: options.instructions } : {}),
				input_audio_format: 'pcm16',
				output_audio_format: 'pcm16',
				...(transcriptionEnabled
					? { input_audio_transcription: { model: transcriptionModel } }
					: {}),
				turn_detection: turnDetection,
				...(options.tools && options.tools.length > 0 ? { tools: options.tools } : {}),
			},
		})
	}

	// GA OpenAI Realtime schema (`gpt-realtime`, `gpt-realtime-mini`, etc.), matching `packages/core/src/live-session.ts`.
	return JSON.stringify({
		type: 'session.update',
		session: {
			type: 'realtime',
			output_modalities: ['audio'],
			...(options.instructions ? { instructions: options.instructions } : {}),
			audio: {
				input: {
					format: { type: 'audio/pcm', rate: 24_000 },
					...(transcriptionEnabled ? { transcription: { model: transcriptionModel } } : {}),
					turn_detection: turnDetection,
				},
				output: {
					format: { type: 'audio/pcm', rate: 24_000 },
					...(options.voice ? { voice: options.voice } : {}),
				},
			},
			...(options.tools && options.tools.length > 0 ? { tools: options.tools } : {}),
		},
	})
}

/**
 * Linearly resamples 16 kHz mono 16-bit LE PCM (from `agents/voice` mic capture) to 24 kHz mono 16-bit LE PCM
 * expected by OpenAI Realtime `pcm16`.
 */
export function resample16kTo24k(pcm16k: ArrayBuffer): ArrayBuffer {
	const inputSamples = pcm16k.byteLength >>> 1
	if (inputSamples === 0) return new ArrayBuffer(0)
	const input = new Int16Array(pcm16k, 0, inputSamples)
	const outputSamples = Math.floor((inputSamples * 3) / 2)
	const output = new Int16Array(outputSamples)
	// Exact 2:3 ratio: every pair of 16 kHz samples maps to 3 output samples at phases 0, 2/3, 1/3.
	let inIdx = 0
	let outIdx = 0
	const lastPairLimit = inputSamples - 2
	while (inIdx < lastPairLimit) {
		const s0 = input[inIdx]
		const s1 = input[inIdx + 1]
		const s2 = input[inIdx + 2]
		output[outIdx] = s0
		output[outIdx + 1] = Math.round((s0 + s1 * 2) / 3)
		output[outIdx + 2] = Math.round((s1 * 2 + s2) / 3)
		inIdx += 2
		outIdx += 3
	}
	if (inIdx === lastPairLimit) {
		// Final complete pair: phase 1/3 clamps to the last input sample.
		const s0 = input[inIdx]
		const s1 = input[inIdx + 1]
		output[outIdx] = s0
		output[outIdx + 1] = Math.round((s0 + s1 * 2) / 3)
		output[outIdx + 2] = s1
	} else if (inIdx < inputSamples) {
		// Odd trailing sample: phase 0 only.
		output[outIdx] = input[inIdx]
	}
	return output.buffer
}

/** Encodes a 16 kHz PCM16 mic chunk into OpenAI Realtime `input_audio_buffer.append` (resampled to 24 kHz). */
export function openaiAudioAppendFrame(pcm16k: ArrayBuffer): string {
	const resampled = resample16kTo24k(pcm16k)
	// Base64 output contains only [A-Za-z0-9+/=], so direct string framing avoids per-chunk JSON serialization.
	return `${OPENAI_AUDIO_APPEND_PREFIX}${Buffer.from(resampled).toString('base64')}${OPENAI_AUDIO_APPEND_SUFFIX}`
}

/** Sends a typed user message + triggers a response in OpenAI Realtime. */
export function openaiTextMessageFrames(text: string): [string, string] {
	return [
		JSON.stringify({
			type: 'conversation.item.create',
			item: {
				type: 'message',
				role: 'user',
				content: [{ type: 'input_text', text }],
			},
		}),
		RESPONSE_CREATE_FRAME,
	]
}

/** Asks the model to speak. */
export function openaiCreateResponseFrame(): string {
	return RESPONSE_CREATE_FRAME
}

/** Cancels the currently streaming OpenAI Realtime response (barge-in). */
export function openaiCancelResponseFrame(): string {
	return RESPONSE_CANCEL_FRAME
}

/** Sends a tool execution output back to OpenAI Realtime and requests the model to continue speaking. */
export function openaiToolOutputFrames(options: {
	callId: string
	output: unknown
}): [string, string] {
	const serialized =
		typeof options.output === 'string' ? options.output : JSON.stringify(options.output ?? null)
	return [
		JSON.stringify({
			type: 'conversation.item.create',
			item: {
				type: 'function_call_output',
				call_id: options.callId,
				output: serialized,
			},
		}),
		RESPONSE_CREATE_FRAME,
	]
}

/** Parses one OpenAI Realtime server frame into typed events. */
export function parseOpenAIServerFrame(data: string | ArrayBuffer): OpenAILiveEvent[] {
	const frame = parseJson(typeof data === 'string' ? data : textDecoder.decode(data))
	if (!isRecord(frame) || typeof frame.type !== 'string') return []
	switch (frame.type) {
		case 'session.created':
		case 'session.updated':
			return [{ type: 'ready' }]
		case 'input_audio_buffer.speech_started':
			return [{ type: 'speech-started' }]
		case 'input_audio_buffer.committed':
			return [
				{ type: 'input-committed', itemId: typeof frame.item_id === 'string' ? frame.item_id : '' },
			]
		case 'conversation.item.input_audio_transcription.completed':
		case 'conversation.item.input_audio_transcription.failed':
			// An empty one still counts: it releases what waits for it.
			return [
				{
					type: 'input-transcript',
					itemId: typeof frame.item_id === 'string' ? frame.item_id : '',
					text: typeof frame.transcript === 'string' ? frame.transcript.trim() : '',
				},
			]
		case 'response.audio.delta':
		case 'response.output_audio.delta': {
			if (typeof frame.delta !== 'string' || frame.delta.length === 0) return []
			const bytes = Buffer.from(frame.delta, 'base64')
			return [
				{
					type: 'audio',
					data: toArrayBuffer(bytes),
				},
			]
		}
		case 'response.audio_transcript.delta':
		case 'response.output_audio_transcript.delta':
			return typeof frame.delta === 'string' && frame.delta.length > 0
				? [{ type: 'output-transcript-delta', text: frame.delta }]
				: []
		case 'response.audio_transcript.done':
		case 'response.output_audio_transcript.done':
			return typeof frame.transcript === 'string' && frame.transcript.length > 0
				? [{ type: 'output-transcript-done', text: frame.transcript }]
				: []
		case 'response.function_call_arguments.done': {
			if (typeof frame.name !== 'string' || typeof frame.call_id !== 'string') return []
			const args = typeof frame.arguments === 'string' ? parseJsonRecord(frame.arguments) : {}
			return [{ type: 'tool-call', callId: frame.call_id, name: frame.name, args }]
		}
		case 'response.done': {
			// A response that failed says so only here, inside `response`; without this the session would
			// report the turn as over and wait for speech that never comes. A cancelled one is our own barge-in.
			const response = isRecord(frame.response) ? frame.response : {}
			if (response.status === 'failed') {
				const details = isRecord(response.status_details) ? response.status_details : {}
				const cause = isRecord(details.error) ? details.error : {}
				return [
					{
						type: 'error',
						message:
							typeof cause.message === 'string'
								? cause.message
								: 'The OpenAI Realtime response failed',
						...(typeof cause.code === 'string' ? { code: cause.code } : {}),
					},
				]
			}
			return [{ type: 'turn-end' }]
		}
		case 'error': {
			const err = isRecord(frame.error) ? frame.error : {}
			return [
				{
					type: 'error',
					message: typeof err.message === 'string' ? err.message : 'OpenAI Realtime error',
					...(typeof err.code === 'string' ? { code: err.code } : {}),
				},
			]
		}
		default:
			return []
	}
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return null
	}
}

function parseJsonRecord(text: string): Record<string, unknown> {
	const parsed = parseJson(text)
	return isRecord(parsed) ? parsed : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}
