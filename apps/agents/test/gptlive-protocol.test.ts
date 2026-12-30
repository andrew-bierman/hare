import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
	GPT_LIVE_APPEND_CHARS,
	gptLiveAppendFrame,
	gptLiveAudioAppendFrame,
	gptLiveCloseFrame,
	gptLiveStartFrame,
	gptLiveUrl,
	parseGptLiveServerFrame,
	splitForAppend,
} from '../src/gptlive-protocol'

describe('gptLiveUrl', () => {
	it.each([
		[undefined, 'https://api.openai.com/v1/live/sessions'],
		['https://api.openai.com/v1/', 'https://api.openai.com/v1/live/sessions'],
		['wss://api.openai.com/v1/live/sessions', 'https://api.openai.com/v1/live/sessions'],
		['https://proxy.example.com/openai', 'https://proxy.example.com/openai/v1/live/sessions'],
	])('%s → %s, with no query', (baseUrl, url) => {
		expect(gptLiveUrl({ baseUrl })).toBe(url)
	})

	it('refuses a base URL that is not https or wss', () => {
		expect(() => gptLiveUrl({ baseUrl: 'ftp://example.com' })).toThrow(/https/)
	})
})

describe('GPT-Live client frames', () => {
	it('starts a session in client delegation mode with PCM at 24 kHz', () => {
		expect(
			JSON.parse(
				gptLiveStartFrame({ model: 'gpt-live-1.2', voice: 'marin', instructions: 'Be brief.' }),
			),
		).toEqual({
			type: 'session.start',
			session: {
				model: 'gpt-live-1.2',
				instructions: 'Be brief.',
				audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: 'marin' } },
				delegation: { type: 'client' },
			},
		})
	})

	it('leaves the voice and instructions out when there are none', () => {
		const { session } = JSON.parse(gptLiveStartFrame({ model: 'gpt-live-1.2' }))
		expect(session.audio).toEqual({ format: { type: 'audio/pcm', rate: 24_000 } })
		expect(session).not.toHaveProperty('instructions')
	})

	it('resamples 16 kHz mic audio to the 24 kHz the session was started with', () => {
		const frame = JSON.parse(gptLiveAudioAppendFrame(new Int16Array(320).fill(1_000).buffer))
		expect(frame.type).toBe('session.input_audio.append')
		const pcm = Buffer.from(frame.audio, 'base64')
		expect(pcm.byteLength).toBe(960)
		expect(pcm.readInt16LE(0)).toBe(1_000)
	})

	it('always sends delegation_id on an append, null for the session as a whole', () => {
		expect(
			JSON.parse(gptLiveAppendFrame({ kind: 'thinking', content: 'Looking.', delegationId: null })),
		).toEqual({ type: 'session.thinking.append', delegation_id: null, content: 'Looking.' })
		expect(
			JSON.parse(
				gptLiveAppendFrame({
					kind: 'commentary',
					content: 'It shipped.',
					delegationId: 'item_1',
					eventId: 'result_1',
				}),
			),
		).toEqual({
			type: 'session.commentary.append',
			event_id: 'result_1',
			delegation_id: 'item_1',
			content: 'It shipped.',
		})
	})

	it('closes with session.close', () => {
		expect(JSON.parse(gptLiveCloseFrame())).toEqual({ type: 'session.close' })
	})
})

describe('splitForAppend', () => {
	it('keeps a short result whole', () => {
		expect(splitForAppend('  Done.  ')).toEqual(['Done.'])
		expect(splitForAppend('   ')).toEqual([])
	})

	it('cuts a long one at sentence ends, each piece within the limit, and stops at maxParts', () => {
		const sentence = 'The order shipped today and should arrive tomorrow. '
		const parts = splitForAppend(sentence.repeat(200))
		expect(parts).toHaveLength(3)
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(GPT_LIVE_APPEND_CHARS)
			expect(part.endsWith('tomorrow.')).toBe(true)
		}
	})

	it('still cuts text with nowhere to break', () => {
		const parts = splitForAppend('x'.repeat(3_000), { maxChars: 1_000 })
		expect(parts.map((p) => p.length)).toEqual([1_000, 1_000, 1_000])
	})
})

describe('parseGptLiveServerFrame', () => {
	const parse = (frame: unknown) => parseGptLiveServerFrame(JSON.stringify(frame))

	it('reads session.started', () => {
		expect(
			parse({ type: 'session.started', session: { id: 'live_123', status: 'active' } }),
		).toEqual([{ type: 'started', sessionId: 'live_123' }])
	})

	it('decodes output audio', () => {
		const [event] = parse({
			type: 'session.output_audio.delta',
			delta: Buffer.from([1, 2, 3, 4]).toString('base64'),
		})
		expect(event?.type).toBe('audio')
		expect([...new Uint8Array((event as { data: ArrayBuffer }).data)]).toEqual([1, 2, 3, 4])
	})

	it('keeps transcript fragments exactly as sent, with their place on the timeline', () => {
		expect(
			parse({
				type: 'session.input_transcript.delta',
				delta: ' to change',
				start_ms: 1_000,
				end_ms: 1_200,
			}),
		).toEqual([{ type: 'input-transcript', text: ' to change', startMs: 1_000, endMs: 1_200 }])
		expect(
			parse({
				type: 'session.output_transcript.delta',
				delta: 'Sure',
				start_ms: 1_300,
				end_ms: 1_400,
			}),
		).toEqual([{ type: 'output-transcript', text: 'Sure', startMs: 1_300, endMs: 1_400 }])
	})

	it('reads a client delegation and ignores one OpenAI runs itself', () => {
		expect(
			parse({
				type: 'session.delegation.created',
				offset_ms: 1_000,
				delegation: { id: 'item_9', type: 'delegation', target: 'client' },
			}),
		).toEqual([{ type: 'delegation', id: 'item_9', offsetMs: 1_000 }])
		expect(
			parse({
				type: 'session.delegation.created',
				delegation: {
					id: 'item_9',
					type: 'delegation',
					target: 'responses',
					response_id: 'resp_1',
				},
			}),
		).toEqual([])
	})

	it.each(['commentary', 'thinking', 'instructions'])('reads the %s acknowledgment', (kind) => {
		expect(parse({ type: `session.${kind}.appended`, client_event_id: 'e1' })).toEqual([
			{ type: 'appended', clientEventId: 'e1' },
		])
	})

	it('reads running and final usage', () => {
		expect(parse({ type: 'session.usage.updated', usage: { seconds: 12 } })).toEqual([
			{ type: 'usage', seconds: 12 },
		])
		expect(
			parse({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 15 } }),
		).toEqual([{ type: 'closed', reason: 'close_requested', seconds: 15 }])
	})

	it('reads an error and the command it refused', () => {
		expect(
			parse({
				type: 'error',
				error: {
					type: 'invalid_request_error',
					code: 'immutable_field_update',
					message: 'The delegation type cannot change after session startup.',
					client_event_id: 'event_update',
				},
			}),
		).toEqual([
			{
				type: 'error',
				message: 'The delegation type cannot change after session startup.',
				code: 'immutable_field_update',
				clientEventId: 'event_update',
			},
		])
		expect(parse({ type: 'error', error: { code: null } })).toEqual([
			{ type: 'error', message: 'GPT-Live error' },
		])
	})

	it('ignores Realtime events, nested Responses events and junk', () => {
		expect(parse({ type: 'response.output_audio.delta', delta: 'AAAA' })).toEqual([])
		expect(parse({ type: 'response.event', event: { type: 'response.completed' } })).toEqual([])
		expect(parseGptLiveServerFrame('not json')).toEqual([])
	})
})
