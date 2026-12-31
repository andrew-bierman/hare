import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { BaseUrlError } from '../src/google-live-protocol'
import {
	isOpenAIRealtimeBetaModel,
	openaiAudioAppendFrame,
	openaiCancelResponseFrame,
	openaiRealtimeUrl,
	openaiSessionUpdateFrame,
	openaiTextMessageFrames,
	openaiToolOutputFrames,
	parseOpenAIServerFrame,
	resample16kTo24k,
} from '../src/openai-live-protocol'

describe('openai-live-protocol', () => {
	it('builds https:// WebSocket upgrade URLs and rejects invalid/non-TLS base URLs', () => {
		expect(openaiRealtimeUrl({ model: 'gpt-realtime' })).toBe(
			'https://api.openai.com/v1/realtime?model=gpt-realtime',
		)
		expect(
			openaiRealtimeUrl({ model: 'gpt-realtime-mini', baseUrl: 'wss://gw.example.com/custom/' }),
		).toBe('https://gw.example.com/custom/v1/realtime?model=gpt-realtime-mini')
		expect(
			openaiRealtimeUrl({ model: 'gpt-realtime', baseUrl: 'https://gw.example.com/v1/realtime' }),
		).toBe('https://gw.example.com/v1/realtime?model=gpt-realtime')
		expect(() =>
			openaiRealtimeUrl({ model: 'gpt-realtime', baseUrl: 'http://insecure.local' }),
		).toThrow(BaseUrlError)
		expect(() => openaiRealtimeUrl({ model: 'gpt-realtime', baseUrl: 'not a url' })).toThrow(
			BaseUrlError,
		)
	})

	it('distinguishes preview beta models from GA realtime models and builds matching session frames', () => {
		expect(isOpenAIRealtimeBetaModel('gpt-4o-realtime-preview')).toBe(true)
		expect(isOpenAIRealtimeBetaModel('gpt-4o-realtime-preview-2024-12-17')).toBe(true)
		expect(isOpenAIRealtimeBetaModel('gpt-realtime')).toBe(false)

		const betaFrame = JSON.parse(
			openaiSessionUpdateFrame({
				model: 'gpt-4o-realtime-preview',
				voice: 'alloy',
				instructions: 'Be concise.',
				vad: { mode: 'disabled' },
				transcription: { enabled: false },
			}),
		)
		expect(betaFrame.session.modalities).toEqual(['audio', 'text'])
		expect(betaFrame.session.turn_detection).toBeNull()
		expect(betaFrame.session.input_audio_transcription).toBeUndefined()

		const gaFrame = JSON.parse(
			openaiSessionUpdateFrame({
				model: 'gpt-realtime',
				voice: 'verse',
				vad: { mode: 'semantic_vad', interruptOnSpeech: true },
				tools: [{ type: 'function', name: 'lookup' }],
			}),
		)
		expect(gaFrame.session.type).toBe('realtime')
		expect(gaFrame.session.audio.input.turn_detection).toEqual({
			type: 'semantic_vad',
			create_response: true,
			interrupt_response: true,
		})
		expect(gaFrame.session.audio.output.voice).toBe('verse')
		expect(gaFrame.session.tools).toHaveLength(1)
	})

	it('resamples 16kHz PCM to 24kHz and builds audio, text, cancel, and tool frames', () => {
		expect(resample16kTo24k(new ArrayBuffer(0)).byteLength).toBe(0)
		const input = new Int16Array([0, 1000]).buffer
		const resampled = new Int16Array(resample16kTo24k(input))
		expect(resampled.length).toBe(3)
		expect(resampled[0]).toBe(0)
		expect(resampled[1]).toBe(667)
		expect(resampled[2]).toBe(1000)

		// Verify odd, even, negative, full-scale, and 20ms (320-sample) chunks match exact linear interpolation.
		for (const length of [1, 2, 3, 4, 5, 319, 320]) {
			const pcm = new Int16Array(length)
			for (let i = 0; i < length; i++) {
				pcm[i] = i % 3 === 0 ? -32768 + ((i * 211) % 65535) : 32767 - ((i * 197) % 65535)
			}
			const actual = new Int16Array(resample16kTo24k(pcm.buffer))
			const expectedLen = Math.floor((length * 3) / 2)
			expect(actual.length).toBe(expectedLen)
			for (let i = 0; i < expectedLen; i++) {
				const idx = Math.floor((i * 2) / 3)
				const s0 = pcm[idx]
				const s1 = idx < length - 1 ? pcm[idx + 1] : s0
				const rem = (i * 2) % 3
				const expected =
					rem === 0 ? s0 : rem === 2 ? Math.round((s0 + s1 * 2) / 3) : Math.round((s0 * 2 + s1) / 3)
				expect(actual[i]).toBe(expected)
			}
		}

		const append = JSON.parse(openaiAudioAppendFrame(input))
		expect(append.type).toBe('input_audio_buffer.append')
		expect(Buffer.from(append.audio, 'base64').byteLength).toBe(6)

		const [itemFrame, createFrame] = openaiTextMessageFrames('hello')
		expect(JSON.parse(itemFrame).item.content[0]).toEqual({ type: 'input_text', text: 'hello' })
		expect(JSON.parse(createFrame)).toEqual({ type: 'response.create' })
		expect(JSON.parse(openaiCancelResponseFrame())).toEqual({ type: 'response.cancel' })

		const [objOut] = openaiToolOutputFrames({ callId: 'c1', output: { ok: true } })
		expect(JSON.parse(objOut).item.output).toBe('{"ok":true}')
		const [nullOut] = openaiToolOutputFrames({ callId: 'c2', output: undefined })
		expect(JSON.parse(nullOut).item.output).toBe('null')
	})

	it('parses GA and beta server frames including audio, transcripts, tool calls, failed response.done, and errors', () => {
		expect(parseOpenAIServerFrame(JSON.stringify({ type: 'session.created' }))).toEqual([
			{ type: 'ready' },
		])
		expect(
			parseOpenAIServerFrame(JSON.stringify({ type: 'input_audio_buffer.speech_started' })),
		).toEqual([{ type: 'speech-started' }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'conversation.item.input_audio_transcription.completed',
					transcript: '   ',
				}),
			),
		).toEqual([{ type: 'input-transcript', itemId: '', text: '' }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'conversation.item.input_audio_transcription.completed',
					transcript: 'hi there',
				}),
			),
		).toEqual([{ type: 'input-transcript', itemId: '', text: 'hi there' }])

		const audioEvents = parseOpenAIServerFrame(
			JSON.stringify({
				type: 'response.output_audio.delta',
				delta: Buffer.from([1, 2, 3, 4]).toString('base64'),
			}),
		)
		expect(audioEvents[0]?.type).toBe('audio')
		if (audioEvents[0]?.type === 'audio') {
			expect(Array.from(new Uint8Array(audioEvents[0].data))).toEqual([1, 2, 3, 4])
		}

		expect(
			parseOpenAIServerFrame(
				JSON.stringify({ type: 'response.output_audio_transcript.delta', delta: 'Hel' }),
			),
		).toEqual([{ type: 'output-transcript-delta', text: 'Hel' }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({ type: 'response.audio_transcript.done', transcript: 'Hello' }),
			),
		).toEqual([{ type: 'output-transcript-done', text: 'Hello' }])

		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'response.function_call_arguments.done',
					call_id: 'call_1',
					name: 'weather',
					arguments: '{"city":"Denver"}',
				}),
			),
		).toEqual([{ type: 'tool-call', callId: 'call_1', name: 'weather', args: { city: 'Denver' } }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'response.function_call_arguments.done',
					call_id: 'call_2',
					name: 'weather',
					arguments: '{bad-json',
				}),
			),
		).toEqual([{ type: 'tool-call', callId: 'call_2', name: 'weather', args: {} }])

		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'response.done',
					response: {
						status: 'failed',
						status_details: { error: { code: 'rate_limit', message: 'Slow down' } },
					},
				}),
			),
		).toEqual([{ type: 'error', code: 'rate_limit', message: 'Slow down' }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({ type: 'response.done', response: { status: 'completed' } }),
			),
		).toEqual([{ type: 'turn-end' }])

		const encoded = new TextEncoder().encode(
			JSON.stringify({ type: 'error', error: { message: 'Boom', code: 'server_error' } }),
		).buffer
		expect(parseOpenAIServerFrame(encoded)).toEqual([
			{ type: 'error', message: 'Boom', code: 'server_error' },
		])
		expect(parseOpenAIServerFrame('not-json')).toEqual([])
	})
})
