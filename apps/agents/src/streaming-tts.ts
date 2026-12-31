// Workers AI speech sent on as it is generated, so a sentence starts playing before all of it is synthesized.
import { VoiceProviderError } from 'agents/voice/errors'
import { DEFAULT_GATEWAY_HEADERS } from './gateway'

const SAMPLE_RATE = 24_000
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1_000
/** The first piece is short so speech starts early; the rest are longer, so a slow network has audio in hand. */
const FIRST_PIECE_BYTES = 120 * BYTES_PER_MS
const PIECE_BYTES = 400 * BYTES_PER_MS

/** Deepgram's Aura models can return raw PCM while they synthesize. */
export function canStreamSpeech(model: string): boolean {
	return /^@cf\/deepgram\/aura-/.test(model)
}

/**
 * Speech for `text` as a series of small WAV files. Each is complete, because both clients decode every message
 * on its own and go by its header, whatever format the call announced.
 */
export async function* streamWorkersAiSpeech(options: {
	ai: Ai
	model: string
	speaker: string
	text: string
	gatewayId?: string
	signal?: AbortSignal
}): AsyncGenerator<ArrayBuffer> {
	const { ai, model, speaker, text, gatewayId, signal } = options
	const binding = ai as unknown as {
		run(
			model: string,
			inputs: Record<string, unknown>,
			options: Record<string, unknown>,
		): Promise<Response>
	}
	const response = await binding.run(
		model,
		{ text, speaker, encoding: 'linear16', container: 'none', sample_rate: SAMPLE_RATE },
		{
			returnRawResponse: true,
			...(signal && { signal }),
			...(gatewayId && { gateway: { id: gatewayId }, extraHeaders: DEFAULT_GATEWAY_HEADERS }),
		},
	)
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => {})
		throw new VoiceProviderError(`Text-to-speech with ${model} failed (HTTP ${response.status})`, {
			status: response.status,
		})
	}
	yield* wavPieces(response.body)
}

/** Cuts a stream of 24 kHz mono 16-bit PCM into WAV files, never through the middle of a sample. */
export async function* wavPieces(pcm: ReadableStream<Uint8Array>): AsyncGenerator<ArrayBuffer> {
	let held: Uint8Array[] = []
	let bytes = 0
	let target = FIRST_PIECE_BYTES
	// Leaving the loop early (the caller talked over it) cancels the stream.
	for await (const chunk of pcm) {
		held.push(chunk)
		bytes += chunk.byteLength
		if (bytes < target) continue
		const { file, rest } = wavFile(held, bytes)
		yield file
		held = rest ? [rest] : []
		bytes = rest?.byteLength ?? 0
		target = PIECE_BYTES
	}
	if (bytes >= 2) yield wavFile(held, bytes).file
}

function wavFile(chunks: readonly Uint8Array[], bytes: number) {
	const size = bytes & ~1
	const joined = new Uint8Array(44 + bytes)
	let offset = 44
	for (const chunk of chunks) {
		joined.set(chunk, offset)
		offset += chunk.byteLength
	}
	const view = new DataView(joined.buffer)
	view.setUint32(0, 0x52494646) // "RIFF"
	view.setUint32(4, 36 + size, true)
	view.setUint32(8, 0x57415645) // "WAVE"
	view.setUint32(12, 0x666d7420) // "fmt "
	view.setUint32(16, 16, true)
	view.setUint16(20, 1, true)
	view.setUint16(22, 1, true)
	view.setUint32(24, SAMPLE_RATE, true)
	view.setUint32(28, SAMPLE_RATE * 2, true)
	view.setUint16(32, 2, true)
	view.setUint16(34, 16, true)
	view.setUint32(36, 0x64617461) // "data"
	view.setUint32(40, size, true)
	return {
		file: joined.buffer.slice(0, 44 + size),
		rest: bytes > size ? joined.slice(44 + size) : null,
	}
}
