import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
	clientTextFrame,
	liveSetupFrame,
	parseLiveServerFrame,
	toolResponseFrame,
} from '../src/google-live-protocol'
import {
	openaiAudioAppendFrame,
	openaiCancelResponseFrame,
	openaiRealtimeUrl,
	openaiSessionUpdateFrame,
	openaiTextMessageFrames,
	openaiToolOutputFrames,
	parseOpenAIServerFrame,
	resample16kTo24k,
} from '../src/openai-live-protocol'

describe('google-live full-duplex protocol', () => {
	it('builds liveSetupFrame with AUDIO modality, voice, instructions, and tools', () => {
		const parsed = JSON.parse(
			liveSetupFrame({
				model: 'gemini-2.5-flash-native-audio-preview-12-2025',
				speaker: 'Aoede',
				systemInstruction: 'Be concise.',
				tools: [{ name: 'lookup', description: 'Look up', parameters: { type: 'object' } }],
				vad: { mode: 'disabled', silenceDurationMs: 750, interruptOnSpeech: false },
				transcriptionEnabled: false,
			}),
		)
		expect(parsed.setup.model).toBe('models/gemini-2.5-flash-native-audio-preview-12-2025')
		expect(parsed.setup.generationConfig.responseModalities).toEqual(['AUDIO'])
		expect(parsed.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig).toEqual({
			voiceName: 'Aoede',
		})
		expect(parsed.setup.systemInstruction).toEqual({ parts: [{ text: 'Be concise.' }] })
		expect(parsed.setup.tools).toEqual([
			{
				functionDeclarations: [
					{ name: 'lookup', description: 'Look up', parameters: { type: 'object' } },
				],
			},
		])
		expect(parsed.setup.realtimeInputConfig).toEqual({
			automaticActivityDetection: { disabled: true },
			activityHandling: 'NO_INTERRUPTION',
		})
		expect(parsed.setup.inputAudioTranscription).toBeUndefined()
	})

	it('builds clientTextFrame and toolResponseFrame', () => {
		expect(JSON.parse(clientTextFrame('hello'))).toEqual({
			clientContent: { turns: [{ role: 'user', parts: [{ text: 'hello' }] }], turnComplete: true },
		})
		expect(JSON.parse(toolResponseFrame([{ id: 'c1', name: 'lookup', response: 'ok' }]))).toEqual({
			toolResponse: {
				functionResponses: [{ id: 'c1', name: 'lookup', response: { result: 'ok' } }],
			},
		})
	})

	it('parses audio, transcripts, barge-in, tool calls, and cancellation', () => {
		const audioB64 = Buffer.from(new Uint8Array([1, 2, 3, 4])).toString('base64')
		const events = parseLiveServerFrame(
			JSON.stringify({
				serverContent: {
					interrupted: true,
					inputTranscription: { text: 'what is the weather' },
					outputTranscription: { text: 'Sunny today.' },
					modelTurn: {
						parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioB64 } }],
					},
					turnComplete: true,
				},
				toolCall: { functionCalls: [{ id: 'call-1', name: 'weather', args: { city: 'SF' } }] },
				toolCallCancellation: { ids: ['call-0'] },
			}),
		)
		expect(events.map((e) => e.type)).toEqual([
			'interrupted',
			'input-final',
			'output-transcript',
			'audio',
			'turn-end',
			'tool-call',
			'tool-cancel',
		])
		const audioEv = events.find((e) => e.type === 'audio')
		expect(audioEv?.type === 'audio' && Array.from(new Uint8Array(audioEv.data))).toEqual([
			1, 2, 3, 4,
		])
	})
})

describe('openai-live protocol', () => {
	it('builds realtime WebSocket URLs and rejects insecure schemes', () => {
		expect(openaiRealtimeUrl({ model: 'gpt-realtime' })).toBe(
			'https://api.openai.com/v1/realtime?model=gpt-realtime',
		)
		expect(
			openaiRealtimeUrl({ model: 'gpt-realtime', baseUrl: 'https://proxy.example.com/custom' }),
		).toBe('https://proxy.example.com/custom/v1/realtime?model=gpt-realtime')
		expect(() =>
			openaiRealtimeUrl({ model: 'gpt-realtime', baseUrl: 'http://bad.local' }),
		).toThrow()
	})

	it('resamples 16kHz PCM16 to 24kHz PCM16 at 3:2 ratio', () => {
		const input = new Int16Array([0, 1000, 2000, 3000])
		const resampled = new Int16Array(resample16kTo24k(input.buffer))
		expect(resampled.length).toBe(6)
		expect(resampled[0]).toBe(0)
	})

	it('builds session.update, audio append, text message, cancel, and tool output frames', () => {
		const update = JSON.parse(
			openaiSessionUpdateFrame({
				voice: 'alloy',
				instructions: 'Help.',
				tools: [{ type: 'function', name: 'ping', parameters: { type: 'object' } }],
				vad: {
					mode: 'semantic_vad',
					interruptOnSpeech: false,
				},
				transcription: { enabled: false },
			}),
		)
		expect(update.type).toBe('session.update')
		expect(update.session.voice).toBe('alloy')
		expect(update.session.turn_detection).toEqual({
			type: 'semantic_vad',
			create_response: true,
			interrupt_response: false,
		})
		expect(update.session.input_audio_transcription).toBeUndefined()

		const audioFrame = JSON.parse(openaiAudioAppendFrame(new Int16Array([10, 20]).buffer))
		expect(audioFrame.type).toBe('input_audio_buffer.append')
		expect(typeof audioFrame.audio).toBe('string')

		expect(openaiTextMessageFrames('hi').map((f) => JSON.parse(f).type)).toEqual([
			'conversation.item.create',
			'response.create',
		])
		expect(JSON.parse(openaiCancelResponseFrame())).toEqual({ type: 'response.cancel' })
		expect(
			openaiToolOutputFrames({ callId: 'c1', output: { ok: true } }).map((f) => JSON.parse(f)),
		).toEqual([
			{
				type: 'conversation.item.create',
				item: { type: 'function_call_output', call_id: 'c1', output: '{"ok":true}' },
			},
			{ type: 'response.create' },
		])
	})

	it('parses OpenAI Realtime server events including GA and beta audio event names', () => {
		expect(parseOpenAIServerFrame(JSON.stringify({ type: 'session.created' }))).toEqual([
			{ type: 'ready' },
		])
		expect(
			parseOpenAIServerFrame(JSON.stringify({ type: 'input_audio_buffer.speech_started' })),
		).toEqual([{ type: 'speech-started' }])

		const b64 = Buffer.from(new Uint8Array([5, 6])).toString('base64')
		const gaAudio = parseOpenAIServerFrame(
			JSON.stringify({ type: 'response.output_audio.delta', delta: b64 }),
		)
		expect(gaAudio[0]?.type).toBe('audio')

		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'response.function_call_arguments.done',
					call_id: 'call_1',
					name: 'delegate_to_reasoner',
					arguments: '{"task":"summarize"}',
				}),
			),
		).toEqual([
			{
				type: 'tool-call',
				callId: 'call_1',
				name: 'delegate_to_reasoner',
				args: { task: 'summarize' },
			},
		])
	})
})
