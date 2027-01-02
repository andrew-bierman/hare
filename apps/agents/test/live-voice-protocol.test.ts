import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
	clientTextFrame,
	geminiLiveUrl,
	liveSetupFrame,
	parseLiveServerFrame,
	sanitizeGeminiSchema,
	toolResponseFrame,
} from '../src/google-live-protocol'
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

		// Default (omitted vad) must also disable barge-in; explicit opt-in enables it.
		const defaultSetup = JSON.parse(
			liveSetupFrame({ model: 'gemini-2.5-flash-native-audio-preview-12-2025' }),
		)
		expect(defaultSetup.setup.realtimeInputConfig).toEqual({
			activityHandling: 'NO_INTERRUPTION',
		})

		const optInSetup = JSON.parse(
			liveSetupFrame({
				model: 'gemini-2.5-flash-native-audio-preview-12-2025',
				vad: { mode: 'server_vad', silenceDurationMs: 500, interruptOnSpeech: true },
			}),
		)
		expect(optInSetup.setup.realtimeInputConfig).toEqual({
			automaticActivityDetection: { disabled: false, silenceDurationMs: 500 },
			activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
		})
	})

	it('sanitizes Zod v4 JSON Schema keywords in functionDeclarations and omits ?key when apiKey is null', () => {
		const rawSchema = {
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			type: 'object',
			additionalProperties: false,
			title: 'SearchInput',
			properties: {
				query: { type: 'string', description: 'Search query', default: 'news', format: 'uri' },
				title: { type: ['string', 'null'], description: 'Filter by title' },
				default: { anyOf: [{ type: 'number', minimum: 1 }, { type: 'null' }] },
				tags: {
					type: 'array',
					items: { type: 'string', additionalProperties: false },
					maxItems: 5,
				},
			},
			required: ['query', 'missing_prop'],
		}
		expect(sanitizeGeminiSchema(rawSchema)).toEqual({
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Search query' },
				title: { type: 'string', description: 'Filter by title', nullable: true },
				default: { type: 'number', minimum: 1, nullable: true },
				tags: { type: 'array', items: { type: 'string' }, maxItems: 5 },
			},
			required: ['query'],
		})

		const setup = JSON.parse(
			liveSetupFrame({
				model: 'gemini-2.5-flash-native-audio-preview-12-2025',
				tools: [{ name: 'search', description: 'Search web', parameters: rawSchema }],
			}),
		)
		const serialized = JSON.stringify(setup.setup.tools)
		expect(serialized).not.toContain('$schema')
		expect(serialized).not.toContain('additionalProperties')

		expect(
			geminiLiveUrl({
				apiKey: null,
				baseUrl:
					'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/google-ai-studio',
			}),
		).toBe(
			'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/google-ai-studio/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
		)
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

	it('asks for resumption handles, and resumes with one', () => {
		const resumption = (resumptionHandle?: string | null) =>
			JSON.parse(liveSetupFrame({ model: 'gemini-live-1', resumptionHandle })).setup
				.sessionResumption
		expect(resumption()).toEqual({})
		expect(resumption(null)).toEqual({})
		expect(resumption('h1')).toEqual({ handle: 'h1' })
	})

	it.each([
		[{ newHandle: 'h1', resumable: true }, 'h1'],
		[{ newHandle: '', resumable: false }, null],
		[{ newHandle: 'h1' }, null],
		[{ resumable: true }, null],
		[{ newHandle: 7, resumable: true }, null],
	])('reads the resumption update %j before a go-away in the same frame', (update, handle) => {
		const frame = { goAway: { timeLeft: '180s' }, sessionResumptionUpdate: update }
		expect(parseLiveServerFrame(JSON.stringify(frame))).toEqual([
			{ type: 'resumption', handle },
			{ type: 'go-away' },
		])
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

	it('builds GA session.update for gpt-realtime and legacy beta session.update for -preview models', () => {
		expect(isOpenAIRealtimeBetaModel('gpt-realtime')).toBe(false)
		expect(isOpenAIRealtimeBetaModel('gpt-realtime-mini')).toBe(false)
		expect(isOpenAIRealtimeBetaModel('gpt-4o-realtime-preview')).toBe(true)

		const gaUpdate = JSON.parse(
			openaiSessionUpdateFrame({
				model: 'gpt-realtime',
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
		expect(gaUpdate.type).toBe('session.update')
		expect(gaUpdate.session.type).toBe('realtime')
		expect(gaUpdate.session.output_modalities).toEqual(['audio'])
		expect(gaUpdate.session.modalities).toBeUndefined()
		expect(gaUpdate.session.audio).toEqual({
			input: {
				format: { type: 'audio/pcm', rate: 24_000 },
				turn_detection: {
					type: 'semantic_vad',
					create_response: true,
					interrupt_response: false,
				},
			},
			output: {
				format: { type: 'audio/pcm', rate: 24_000 },
				voice: 'alloy',
			},
		})

		const betaUpdate = JSON.parse(
			openaiSessionUpdateFrame({
				model: 'gpt-4o-realtime-preview',
				voice: 'alloy',
				instructions: 'Help.',
				vad: { mode: 'semantic_vad', interruptOnSpeech: false },
				transcription: { enabled: false },
			}),
		)
		expect(betaUpdate.session.modalities).toEqual(['audio', 'text'])
		expect(betaUpdate.session.voice).toBe('alloy')
		expect(betaUpdate.session.input_audio_format).toBe('pcm16')
		expect(betaUpdate.session.turn_detection).toEqual({
			type: 'semantic_vad',
			create_response: true,
			interrupt_response: false,
		})
		expect(betaUpdate.session.input_audio_transcription).toBeUndefined()

		// Default (omitted vad) disables barge-in in both GA and beta; explicit opt-in enables it.
		const defaultGa = JSON.parse(openaiSessionUpdateFrame({ model: 'gpt-realtime' }))
		expect(defaultGa.session.audio.input.turn_detection.interrupt_response).toBe(false)
		const defaultBeta = JSON.parse(openaiSessionUpdateFrame({ model: 'gpt-4o-realtime-preview' }))
		expect(defaultBeta.session.turn_detection.interrupt_response).toBe(false)
		const optInGa = JSON.parse(
			openaiSessionUpdateFrame({
				model: 'gpt-realtime',
				vad: { mode: 'server_vad', interruptOnSpeech: true },
			}),
		)
		expect(optInGa.session.audio.input.turn_detection.interrupt_response).toBe(true)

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
					name: 'delegate_to_think',
					arguments: '{"task":"summarize"}',
				}),
			),
		).toEqual([
			{
				type: 'tool-call',
				callId: 'call_1',
				name: 'delegate_to_think',
				args: { task: 'summarize' },
			},
		])
	})

	it('reports a failed OpenAI response as an error, and a cancelled one as the turn ending', () => {
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({
					type: 'response.done',
					response: {
						status: 'failed',
						status_details: { error: { code: 'server_error', message: 'Upstream exploded' } },
					},
				}),
			),
		).toEqual([{ type: 'error', message: 'Upstream exploded', code: 'server_error' }])
		expect(
			parseOpenAIServerFrame(
				JSON.stringify({ type: 'response.done', response: { status: 'failed' } }),
			),
		).toEqual([{ type: 'error', message: 'The OpenAI Realtime response failed' }])
		const endings = [
			{ status: 'cancelled' },
			{ status: 'completed' },
			{ status: 'incomplete' },
			undefined,
		]
		for (const response of endings) {
			expect(parseOpenAIServerFrame(JSON.stringify({ type: 'response.done', response }))).toEqual([
				{ type: 'turn-end' },
			])
		}
	})
})
