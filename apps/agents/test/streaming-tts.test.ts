import { describe, expect, it, vi } from 'vitest'
import { canStreamSpeech, streamWorkersAiSpeech, wavPieces } from '../src/streaming-tts'

const streamOf = (...sizes: number[]) => {
	let next = 0
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const size of sizes)
				controller.enqueue(Uint8Array.from({ length: size }, () => next++ % 256))
			controller.close()
		},
	})
}

async function collect(pieces: AsyncIterable<ArrayBuffer>) {
	const out: ArrayBuffer[] = []
	for await (const piece of pieces) out.push(piece)
	return out
}

describe('wavPieces', () => {
	it('sends complete WAV files, the first one early, without losing or splitting a sample', async () => {
		// 5,761 bytes fills the 120 ms first piece and leaves half a sample over.
		const pieces = await collect(wavPieces(streamOf(5_761, 19_201, 1_000)))
		expect(pieces.map((p) => p.byteLength - 44)).toEqual([5_760, 19_202, 1_000])
		const samples: number[] = []
		for (const piece of pieces) {
			const view = new DataView(piece)
			expect(new TextDecoder().decode(new Uint8Array(piece, 0, 4))).toBe('RIFF')
			expect(view.getUint32(24, true)).toBe(24_000)
			expect(view.getUint32(40, true)).toBe(piece.byteLength - 44)
			samples.push(...new Uint8Array(piece, 44))
		}
		expect(samples).toEqual(Array.from({ length: 25_962 }, (_, i) => i % 256))
	})
})

describe('streamWorkersAiSpeech', () => {
	const options = { model: '@cf/deepgram/aura-2-en', speaker: 'luna', text: 'Hi.' }

	it('asks for raw PCM through the named gateway', async () => {
		const run = vi.fn(async () => new Response(streamOf(100)))
		const pieces = streamWorkersAiSpeech({ ...options, ai: { run } as never, gatewayId: 'hare' })
		expect(await collect(pieces)).toHaveLength(1)
		expect(run).toHaveBeenCalledWith(
			'@cf/deepgram/aura-2-en',
			expect.objectContaining({
				text: 'Hi.',
				speaker: 'luna',
				encoding: 'linear16',
				container: 'none',
			}),
			expect.objectContaining({ gateway: { id: 'hare' }, returnRawResponse: true }),
		)
	})

	it('throws on a refused request', async () => {
		const run = async () => new Response('no', { status: 429 })
		await expect(
			collect(streamWorkersAiSpeech({ ...options, ai: { run } as never })),
		).rejects.toThrow('HTTP 429')
	})

	it('streams only the Aura models', () => {
		expect(canStreamSpeech('@cf/deepgram/aura-1')).toBe(true)
		expect(canStreamSpeech('minimax/speech-2.8-turbo')).toBe(false)
	})
})
