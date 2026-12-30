// Wire format of OpenAI's GPT-Live primary WebSocket (`/v1/live/sessions`), pure: no sockets, no timers.
// It is not the Realtime protocol: the session is fixed by one `session.start`, the model decides when to
// speak, transcripts arrive as untagged fragments, and tools run through delegations the client answers.
// https://developers.openai.com/api/reference/resources/live/primary-websocket
import { Buffer } from 'node:buffer'
import { BaseUrlError } from './google-live-protocol'
import { resample16kTo24k } from './openai-live-protocol'

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const AUDIO_APPEND_PREFIX = '{"type":"session.input_audio.append","audio":"'
const AUDIO_APPEND_SUFFIX = '"}'
const textDecoder = new TextDecoder()

/** OpenAI's limit on one append is 500 tokens; this many characters stays under it in any language. */
export const GPT_LIVE_APPEND_CHARS = 1_200

export type GptLiveEvent =
	| { type: 'started'; sessionId: string }
	| { type: 'audio'; data: ArrayBuffer }
	| { type: 'input-transcript'; text: string; startMs: number; endMs: number }
	| { type: 'output-transcript'; text: string; startMs: number; endMs: number }
	/** The model wants work done. It carries no request text: that comes from the transcript. */
	| { type: 'delegation'; id: string; offsetMs: number }
	/** An append reached the model; `clientEventId` is the `event_id` it was sent with. */
	| { type: 'appended'; clientEventId: string }
	| { type: 'usage'; seconds: number }
	| { type: 'closed'; reason: string; seconds: number | null }
	| { type: 'error'; message: string; code?: string; clientEventId?: string }

/**
 * WebSocket upgrade URL for GPT-Live. Workers open outbound sockets with `fetch`, which takes `https:`.
 * It takes no query parameters: the model goes in `session.start`, the key in `Authorization`.
 */
export function gptLiveUrl(options: { baseUrl?: string | null }): string {
	const raw = options.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL
	const url = URL.canParse(raw) ? new URL(raw) : null
	if (url?.protocol !== 'https:' && url?.protocol !== 'wss:') {
		throw new BaseUrlError('The OpenAI base URL must be a valid https:// or wss:// URL.')
	}
	const trimmedPath = url.pathname.replace(/\/+$/, '')
	const path = trimmedPath.endsWith('/live/sessions')
		? trimmedPath
		: trimmedPath.endsWith('/v1')
			? `${trimmedPath}/live/sessions`
			: `${trimmedPath}/v1/live/sessions`
	return `https://${url.host}${path}`
}

/**
 * The first message. Model, instructions, voice, audio format and delegation mode cannot change afterwards.
 * Audio is PCM16 at 24 kHz both ways, and Hare answers delegations itself (`client`).
 */
export function gptLiveStartFrame(options: {
	/** Vendor model id without the `openai/` prefix. */
	model: string
	voice?: string
	instructions?: string
}): string {
	return JSON.stringify({
		type: 'session.start',
		session: {
			model: options.model,
			...(options.instructions ? { instructions: options.instructions } : {}),
			audio: {
				format: { type: 'audio/pcm', rate: 24_000 },
				...(options.voice ? { output: { voice: options.voice } } : {}),
			},
			delegation: { type: 'client' },
		},
	})
}

/** Encodes a 16 kHz PCM16 mic chunk as `session.input_audio.append`, resampled to the session's 24 kHz. */
export function gptLiveAudioAppendFrame(pcm16k: ArrayBuffer): string {
	// Base64 holds only [A-Za-z0-9+/=], so the frame is built without serializing JSON per chunk.
	return `${AUDIO_APPEND_PREFIX}${Buffer.from(resample16kTo24k(pcm16k)).toString('base64')}${AUDIO_APPEND_SUFFIX}`
}

/**
 * Adds context to the running session. `commentary` is for the model to say (it paraphrases), `thinking` is
 * for it to know, `instructions` steers it and can cut its speech off. `delegationId` is required by the
 * API: the delegation being answered, or null for the session as a whole.
 */
export function gptLiveAppendFrame(options: {
	kind: 'commentary' | 'thinking' | 'instructions'
	content: string
	delegationId: string | null
	eventId?: string
}): string {
	return JSON.stringify({
		type: `session.${options.kind}.append`,
		...(options.eventId ? { event_id: options.eventId } : {}),
		delegation_id: options.delegationId,
		content: options.content,
	})
}

/** Asks the session to end. `session.closed` follows with the final usage; keep reading until it does. */
export function gptLiveCloseFrame(): string {
	return '{"type":"session.close"}'
}

/**
 * Cuts text into pieces one append can carry, at sentence ends where it can. No more than `maxParts` are
 * returned: the rest is dropped, and the whole text is in the thread.
 */
export function splitForAppend(
	text: string,
	options: { maxChars?: number; maxParts?: number } = {},
): string[] {
	const { maxChars = GPT_LIVE_APPEND_CHARS, maxParts = 3 } = options
	const parts: string[] = []
	let rest = text.trim()
	while (rest && parts.length < maxParts) {
		if (rest.length <= maxChars) {
			parts.push(rest)
			break
		}
		const window = rest.slice(0, maxChars)
		const sentenceEnd = Math.max(
			window.lastIndexOf('. '),
			window.lastIndexOf('? '),
			window.lastIndexOf('! '),
			window.lastIndexOf('\n'),
		)
		const space = window.lastIndexOf(' ')
		const cut = sentenceEnd > maxChars / 2 ? sentenceEnd + 1 : space > 0 ? space : maxChars
		parts.push(rest.slice(0, cut).trim())
		rest = rest.slice(cut).trim()
	}
	return parts
}

/** Parses one GPT-Live server frame into typed events. Frames Hare has no use for parse to nothing. */
export function parseGptLiveServerFrame(data: string | ArrayBuffer): GptLiveEvent[] {
	const frame = parseJson(typeof data === 'string' ? data : textDecoder.decode(data))
	if (!isRecord(frame) || typeof frame.type !== 'string') return []
	switch (frame.type) {
		case 'session.started': {
			const session = isRecord(frame.session) ? frame.session : {}
			return [{ type: 'started', sessionId: typeof session.id === 'string' ? session.id : '' }]
		}
		case 'session.output_audio.delta': {
			if (typeof frame.delta !== 'string' || frame.delta.length === 0) return []
			const bytes = Buffer.from(frame.delta, 'base64')
			return [
				{
					type: 'audio',
					data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
				},
			]
		}
		case 'session.input_transcript.delta':
		case 'session.output_transcript.delta':
			// Fragments are appended exactly as sent, spaces included, so nothing is trimmed here.
			return typeof frame.delta === 'string' && frame.delta.length > 0
				? [
						{
							type:
								frame.type === 'session.input_transcript.delta'
									? 'input-transcript'
									: 'output-transcript',
							text: frame.delta,
							startMs: numberOr(frame.start_ms, 0),
							endMs: numberOr(frame.end_ms, 0),
						},
					]
				: []
		case 'session.delegation.created': {
			const delegation = isRecord(frame.delegation) ? frame.delegation : {}
			// A `responses` delegation is run by OpenAI; Hare only ever starts sessions in `client` mode.
			if (typeof delegation.id !== 'string' || delegation.target !== 'client') return []
			return [{ type: 'delegation', id: delegation.id, offsetMs: numberOr(frame.offset_ms, 0) }]
		}
		case 'session.commentary.appended':
		case 'session.thinking.appended':
		case 'session.instructions.appended':
			return typeof frame.client_event_id === 'string'
				? [{ type: 'appended', clientEventId: frame.client_event_id }]
				: []
		case 'session.usage.updated': {
			const usage = isRecord(frame.usage) ? frame.usage : {}
			return typeof usage.seconds === 'number' ? [{ type: 'usage', seconds: usage.seconds }] : []
		}
		case 'session.closed': {
			const usage = isRecord(frame.usage) ? frame.usage : {}
			return [
				{
					type: 'closed',
					reason: typeof frame.reason === 'string' ? frame.reason : 'connection_lost',
					seconds: typeof usage.seconds === 'number' ? usage.seconds : null,
				},
			]
		}
		case 'error': {
			const err = isRecord(frame.error) ? frame.error : {}
			return [
				{
					type: 'error',
					message: typeof err.message === 'string' ? err.message : 'GPT-Live error',
					...(typeof err.code === 'string' ? { code: err.code } : {}),
					...(typeof err.client_event_id === 'string'
						? { clientEventId: err.client_event_id }
						: {}),
				},
			]
		}
		default:
			return []
	}
}

function numberOr(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback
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
