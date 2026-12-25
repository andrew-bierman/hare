import { describe, expect, it } from 'vitest'
import {
	audioFrame,
	audioStreamEndFrame,
	geminiLiveUrl,
	parseServerFrame,
	setupFrame,
} from '../src/google-live-protocol'

const LIVE_PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const GOOGLE_URL = `https://generativelanguage.googleapis.com${LIVE_PATH}?key=test-key`

function errorFrom(run: () => unknown): Error {
	try {
		run()
	} catch (error) {
		if (error instanceof Error) return error
	}
	throw new Error('Expected an Error to be thrown.')
}

describe('geminiLiveUrl', () => {
	it.each([undefined, null, '', '  '])('should use Google when the base URL is %j', (baseUrl) => {
		expect(geminiLiveUrl({ apiKey: 'test-key', baseUrl })).toBe(GOOGLE_URL)
	})

	it.each([
		[
			'https://generativelanguage.googleapis.com/v1beta',
			'https://generativelanguage.googleapis.com',
		],
		['https://proxy.test', 'https://proxy.test'],
		['https://proxy.test/', 'https://proxy.test'],
		['https://proxy.test/v1beta/', 'https://proxy.test'],
		['https://proxy.test/v1alpha', 'https://proxy.test'],
		['https://proxy.test:8443/google/v1beta', 'https://proxy.test:8443/google'],
		['https://proxy.test/google/', 'https://proxy.test/google'],
		['https://proxy.test/v1beta/google', 'https://proxy.test/v1beta/google'],
		['https://proxy.test/my-v1beta', 'https://proxy.test/my-v1beta'],
		['wss://proxy.test/google/v1beta', 'https://proxy.test/google'],
		['https://proxy.test/v1beta?key=other&x=1#part', 'https://proxy.test'],
	])('should resolve base URL %s to %s', (baseUrl, expected) => {
		expect(geminiLiveUrl({ apiKey: 'test-key', baseUrl })).toBe(
			`${expected}${LIVE_PATH}?key=test-key`,
		)
	})

	it('should encode the key so it cannot change the URL', () => {
		const apiKey = 'a&b=c#d/e?f+g h%'
		const url = new URL(geminiLiveUrl({ apiKey }))
		expect([...url.searchParams]).toEqual([['key', apiKey]])
		expect(url.hash).toBe('')
		expect(url.pathname).toBe(LIVE_PATH)
	})

	it.each([
		'http://proxy.test/v1beta',
		'ws://proxy.test/v1beta',
		'ftp://proxy.test',
		'proxy.test/v1beta',
		'https://',
	])('should refuse %s without leaking the key or the URL', (baseUrl) => {
		const error = errorFrom(() => geminiLiveUrl({ apiKey: 'secret-key', baseUrl }))
		expect(error.message).toBe('The Google base URL must be a valid https:// or wss:// URL.')
		// A cause would be logged along with the error.
		expect(error.cause).toBeUndefined()
	})
})

describe('client frames', () => {
	it.each([undefined, []])(
		'should send an empty transcription config for keyterms %j',
		(keyterms) => {
			expect(JSON.parse(setupFrame({ model: 'test-live', keyterms }))).toEqual({
				setup: {
					model: 'models/test-live',
					generationConfig: { responseModalities: ['TEXT'] },
					inputAudioTranscription: {},
				},
			})
		},
	)

	it('should send keyterms as custom vocabulary', () => {
		const frame = setupFrame({ model: 'test-live', keyterms: ['Hare', 'Durable "Object"'] })
		expect(JSON.parse(frame)).toEqual({
			setup: {
				model: 'models/test-live',
				generationConfig: { responseModalities: ['TEXT'] },
				inputAudioTranscription: { customVocabulary: ['Hare', 'Durable "Object"'] },
			},
		})
	})

	it('should send audio as base64 PCM at 16 kHz', () => {
		const pcm = new Uint8Array([0, 1, 254, 255]).buffer
		expect(JSON.parse(audioFrame(pcm))).toEqual({
			realtimeInput: { audio: { data: 'AAH+/w==', mimeType: 'audio/pcm;rate=16000' } },
		})
	})

	it.each([0, 1, 3200, 1_000_003])('should round trip a chunk of %i bytes', (size) => {
		const pcm = Uint8Array.from({ length: size }, (_, index) => (index * 31) % 256)
		const frame = JSON.parse(audioFrame(pcm.buffer)) as {
			realtimeInput: { audio: { data: string } }
		}
		const { data } = frame.realtimeInput.audio
		const decoded = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
		expect(decoded.length).toBe(size)
		// `toEqual` on a million elements takes seconds.
		expect(decoded.every((byte, index) => byte === pcm[index])).toBe(true)
	})

	it('should send the audio stream end', () => {
		expect(JSON.parse(audioStreamEndFrame())).toEqual({ realtimeInput: { audioStreamEnd: true } })
	})
})

describe('parseServerFrame', () => {
	it.each([
		[{ setupComplete: {} }, [{ type: 'ready' }]],
		[
			{ serverContent: { interimInputTranscription: { text: ' hel' } } },
			[{ type: 'interim', text: ' hel' }],
		],
		[
			{ serverContent: { inputTranscription: { text: '  hello \n' } } },
			[{ type: 'final', text: '  hello \n' }],
		],
		[{ serverContent: { inputTranscription: { text: ' ' } } }, [{ type: 'final', text: ' ' }]],
		[{ serverContent: { turnComplete: true } }, [{ type: 'turn-end' }]],
		[{ serverContent: { generationComplete: true } }, [{ type: 'turn-end' }]],
		[{ serverContent: { generationComplete: true, turnComplete: true } }, [{ type: 'turn-end' }]],
		[{ goAway: { timeLeft: '10s' } }, [{ type: 'go-away' }]],
	])('should read %j from text and binary frames', (frame, events) => {
		const text = JSON.stringify(frame)
		expect(parseServerFrame(text)).toEqual(events)
		expect(parseServerFrame(new TextEncoder().encode(text).buffer)).toEqual(events)
	})

	it('should decode UTF-8 in a binary frame', () => {
		const text = JSON.stringify({ serverContent: { inputTranscription: { text: 'olá 🐇' } } })
		expect(parseServerFrame(new TextEncoder().encode(text).buffer)).toEqual([
			{ type: 'final', text: 'olá 🐇' },
		])
	})

	it('should order the events of a combined frame whatever its key order', () => {
		const frame = {
			goAway: { timeLeft: '1s' },
			serverContent: {
				turnComplete: true,
				inputTranscription: { text: 'done' },
				interimInputTranscription: { text: 'don' },
			},
			setupComplete: {},
		}
		expect(parseServerFrame(JSON.stringify(frame))).toEqual([
			{ type: 'ready' },
			{ type: 'interim', text: 'don' },
			{ type: 'final', text: 'done' },
			{ type: 'turn-end' },
			{ type: 'go-away' },
		])
	})

	it('should keep the valid parts of a partly malformed frame', () => {
		const frame = { serverContent: { inputTranscription: { text: 7 }, turnComplete: true } }
		expect(parseServerFrame(JSON.stringify(frame))).toEqual([{ type: 'turn-end' }])
	})

	it.each([
		'',
		'not json',
		'{"setupComplete":',
		'null',
		'42',
		'"setupComplete"',
		'[{"setupComplete":{}}]',
		'{}',
		'{"usageMetadata":{"totalTokenCount":3}}',
		'{"setupComplete":null}',
		'{"setupComplete":true}',
		'{"goAway":"soon"}',
		'{"serverContent":null}',
		'{"serverContent":[]}',
		'{"serverContent":"text"}',
		'{"serverContent":{"modelTurn":{"parts":[]}}}',
		'{"serverContent":{"inputTranscription":"hello"}}',
		'{"serverContent":{"inputTranscription":{}}}',
		'{"serverContent":{"inputTranscription":{"text":""}}}',
		'{"serverContent":{"interimInputTranscription":{"text":""}}}',
		'{"serverContent":{"interimInputTranscription":{"text":["a"]}}}',
		'{"serverContent":{"turnComplete":false,"generationComplete":"true"}}',
	])('should give no events for %s', (text) => {
		expect(parseServerFrame(text)).toEqual([])
		expect(parseServerFrame(new TextEncoder().encode(text).buffer)).toEqual([])
	})

	it('should give no events for bytes that are not UTF-8', () => {
		expect(parseServerFrame(new Uint8Array([0xff, 0xfe, 0x00, 0x80]).buffer)).toEqual([])
	})
})
