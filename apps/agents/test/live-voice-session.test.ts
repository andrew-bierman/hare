import { Buffer } from 'node:buffer'
import type { Connection } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { DELEGATE_TOOL_NAME, LiveVoiceSession } from '../src/live-voice-session'

class FakeWebSocket {
	binaryType = 'blob'
	sent: string[] = []
	closed = false
	#listeners = new Map<string, Array<(ev: unknown) => void>>()

	addEventListener(type: string, fn: (ev: unknown) => void) {
		const list = this.#listeners.get(type) ?? []
		list.push(fn)
		this.#listeners.set(type, list)
	}

	send(data: string) {
		this.sent.push(data)
	}

	close() {
		this.closed = true
	}

	emit(type: string, ev: unknown) {
		for (const fn of this.#listeners.get(type) ?? []) fn(ev)
	}
}

function makeConnection() {
	const json: Record<string, unknown>[] = []
	const binary: ArrayBuffer[] = []
	const connection = {
		id: 'conn-1',
		send: (data: string | ArrayBuffer) => {
			if (typeof data === 'string') json.push(JSON.parse(data) as Record<string, unknown>)
			else binary.push(data)
		},
	} as unknown as Connection
	return { connection, json, binary }
}

describe('LiveVoiceSession', () => {
	it('runs full-duplex Gemini Live audio, barge-in, and tool calls', async () => {
		const upstream = new FakeWebSocket()
		const { connection, json, binary } = makeConnection()
		const onToolCall = vi.fn(async (_name, args) => ({ weather: `Sunny in ${args.city}` }))

		const commits: Array<{ role: string; text: string }> = []
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-2.5-flash-native-audio-preview-12-2025',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			leg: { kind: 'byok', provider: 'google', apiKey: 'AIza-secret' },
			connection,
			tools: [{ name: 'weather', description: 'Weather', parameters: { type: 'object' } }],
			onTranscriptCommit: (role, text) => commits.push({ role, text }),
			onToolCall,
			connect: async () => upstream as unknown as WebSocket,
		})

		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		expect(JSON.parse(upstream.sent[0]!).setup.model).toBe(
			'models/gemini-2.5-flash-native-audio-preview-12-2025',
		)

		// Buffer mic audio before ready, then flush on setupComplete
		session.sendAudio(new Int16Array([100, 200]).buffer)
		upstream.emit('message', { data: JSON.stringify({ setupComplete: {} }) })

		expect(json).toContainEqual({ type: 'audio_config', format: 'pcm16', sampleRate: 24_000 })
		expect(json).toContainEqual({ type: 'status', status: 'listening' })
		expect(upstream.sent.some((f) => JSON.parse(f).realtimeInput?.audio?.data)).toBe(true)

		// Server sends audio + output transcript
		const audioB64 = Buffer.from(new Uint8Array([9, 8, 7, 6])).toString('base64')
		upstream.emit('message', {
			data: JSON.stringify({
				serverContent: {
					outputTranscription: { text: 'Hello there' },
					modelTurn: {
						parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioB64 } }],
					},
				},
			}),
		})
		expect(binary.length).toBe(1)
		expect(json).toContainEqual({ type: 'status', status: 'speaking' })
		expect(json).toContainEqual({ type: 'transcript_delta', text: 'Hello there' })

		// Server signals barge-in
		upstream.emit('message', { data: JSON.stringify({ serverContent: { interrupted: true } }) })
		expect(json).toContainEqual({ type: 'playback_interrupt' })
		expect(json.at(-1)).toEqual({ type: 'status', status: 'listening' })
		expect(commits).toEqual([{ role: 'assistant', text: 'Hello there' }])

		// Tool call executes and sends toolResponse upstream
		upstream.emit('message', {
			data: JSON.stringify({
				toolCall: { functionCalls: [{ id: 'tc-1', name: 'weather', args: { city: 'NYC' } }] },
			}),
		})
		await vi.waitFor(() => expect(onToolCall).toHaveBeenCalledTimes(1))
		await vi.waitFor(() => expect(upstream.sent.some((f) => JSON.parse(f).toolResponse)).toBe(true))
		const toolResp = upstream.sent.map((f) => JSON.parse(f)).find((f) => f.toolResponse)
		expect(toolResp.toolResponse.functionResponses[0]).toEqual({
			id: 'tc-1',
			name: 'weather',
			response: { weather: 'Sunny in NYC' },
		})

		session.close()
		expect(upstream.closed).toBe(true)
	})

	it('runs OpenAI Realtime dual-model delegation without blocking audio', async () => {
		const upstream = new FakeWebSocket()
		const { connection, json } = makeConnection()
		let resolveDelegate!: (value: unknown) => void
		const onToolCall = vi.fn(
			() =>
				new Promise((resolve) => {
					resolveDelegate = resolve
				}),
		)

		const session = new LiveVoiceSession({
			api: 'openai-realtime',
			model: 'gpt-realtime',
			speaker: 'alloy',
			instructions: 'Dual mode.',
			leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-secret' },
			connection,
			tools: [
				{
					name: DELEGATE_TOOL_NAME,
					description: 'Delegate to reasoner',
					parameters: { type: 'object' },
				},
			],
			onToolCall,
			connect: async (_url, _signal, headers) => {
				expect(headers?.authorization).toBe('Bearer sk-secret')
				expect(headers?.['OpenAI-Beta']).toBeUndefined()
				return upstream as unknown as WebSocket
			},
		})

		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		expect(JSON.parse(upstream.sent[0]!).session.type).toBe('realtime')
		upstream.emit('message', { data: JSON.stringify({ type: 'session.created' }) })

		// Trigger delegation tool call
		upstream.emit('message', {
			data: JSON.stringify({
				type: 'response.function_call_arguments.done',
				call_id: 'call_42',
				name: DELEGATE_TOOL_NAME,
				arguments: '{"task":"check calendar"}',
			}),
		})
		await vi.waitFor(() => expect(onToolCall).toHaveBeenCalledTimes(1))

		// Speech continues unblocked while reasoner is still running
		session.sendAudio(new Int16Array([50, 60]).buffer)
		expect(upstream.sent.some((f) => JSON.parse(f).type === 'input_audio_buffer.append')).toBe(true)

		// Reasoner resolves and sends function_call_output + response.create
		resolveDelegate({ answer: 'You are free at 3pm.' })
		await vi.waitFor(() =>
			expect(upstream.sent.some((f) => JSON.parse(f).type === 'conversation.item.create')).toBe(
				true,
			),
		)

		// Client interrupt sends response.cancel + playback_interrupt
		session.interrupt()
		expect(upstream.sent.some((f) => JSON.parse(f).type === 'response.cancel')).toBe(true)
		expect(json).toContainEqual({ type: 'playback_interrupt' })

		session.close()
	})

	it('is already ended, and has reported its failure, when setup fails inside the constructor', () => {
		const { connection, json } = makeConnection()
		const onFatalError = vi.fn()
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-2.5-flash-native-audio-preview-12-2025',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			// No key: the upstream target cannot even be built, so nothing is awaited before the failure.
			leg: { kind: 'byok', provider: 'google', apiKey: null },
			connection,
			tools: [],
			onToolCall: vi.fn(),
			onFatalError,
		})

		// The owner only learns this after construction, so it must be able to see it then.
		expect(session.ended).toBe(true)
		expect(onFatalError).toHaveBeenCalledTimes(1)
		expect(json).toContainEqual(expect.objectContaining({ type: 'error', retryable: false }))
	})

	it('connects Google Live through Cloudflare AI Gateway with gatewayToken and apiKey: null', async () => {
		const upstream = new FakeWebSocket()
		const { connection } = makeConnection()
		let seenUrl = ''
		let seenHeaders: Record<string, string> | undefined
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-2.5-flash-native-audio-preview-12-2025',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			leg: {
				kind: 'byok',
				provider: 'google',
				apiKey: null,
				gatewayToken: 'cf-gw-secret',
				baseUrl:
					'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/google-ai-studio',
			},
			connection,
			tools: [],
			onToolCall: vi.fn(),
			connect: async (url, _signal, headers) => {
				seenUrl = url
				seenHeaders = headers
				return upstream as unknown as WebSocket
			},
		})

		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		expect(seenUrl).toBe(
			'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/google-ai-studio/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
		)
		expect(seenHeaders).toEqual({ 'cf-aig-authorization': 'Bearer cf-gw-secret' })
		session.close()
	})

	it('sends OpenAI-Beta header and flat beta session.update only for legacy -preview models', async () => {
		const upstream = new FakeWebSocket()
		const { connection } = makeConnection()
		let seenHeaders: Record<string, string> | undefined
		const session = new LiveVoiceSession({
			api: 'openai-realtime',
			model: 'gpt-4o-realtime-preview',
			speaker: 'alloy',
			instructions: 'Legacy preview.',
			leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-preview' },
			connection,
			tools: [],
			onToolCall: vi.fn(),
			connect: async (_url, _signal, headers) => {
				seenHeaders = headers
				return upstream as unknown as WebSocket
			},
		})

		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		expect(seenHeaders?.['OpenAI-Beta']).toBe('realtime=v1')
		expect(JSON.parse(upstream.sent[0]!).session.modalities).toEqual(['audio', 'text'])
		session.close()
	})

	it('only interrupts playback on OpenAI speech-started when interruptOnSpeech is enabled', async () => {
		const upstreamOff = new FakeWebSocket()
		const connOff = makeConnection()
		const sessionOff = new LiveVoiceSession({
			api: 'openai-realtime',
			model: 'gpt-realtime',
			speaker: 'alloy',
			instructions: 'No barge-in.',
			leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-test' },
			connection: connOff.connection,
			tools: [],
			vad: {
				mode: 'server_vad',
				threshold: 0.5,
				silenceDurationMs: 500,
				prefixPaddingMs: 300,
				interruptOnSpeech: false,
			},
			onToolCall: vi.fn(),
			connect: async () => upstreamOff as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstreamOff.sent.length).toBe(1))
		upstreamOff.emit('message', { data: JSON.stringify({ type: 'session.created' }) })
		upstreamOff.emit('message', {
			data: JSON.stringify({ type: 'input_audio_buffer.speech_started' }),
		})
		expect(connOff.json).not.toContainEqual({ type: 'playback_interrupt' })
		sessionOff.close()

		const upstreamOn = new FakeWebSocket()
		const connOn = makeConnection()
		const sessionOn = new LiveVoiceSession({
			api: 'openai-realtime',
			model: 'gpt-realtime',
			speaker: 'alloy',
			instructions: 'Allow barge-in.',
			leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-test' },
			connection: connOn.connection,
			tools: [],
			vad: {
				mode: 'server_vad',
				threshold: 0.5,
				silenceDurationMs: 500,
				prefixPaddingMs: 300,
				interruptOnSpeech: true,
			},
			onToolCall: vi.fn(),
			connect: async () => upstreamOn as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstreamOn.sent.length).toBe(1))
		upstreamOn.emit('message', { data: JSON.stringify({ type: 'session.created' }) })
		upstreamOn.emit('message', {
			data: JSON.stringify({ type: 'input_audio_buffer.speech_started' }),
		})
		expect(connOn.json).toContainEqual({ type: 'playback_interrupt' })
		sessionOn.close()
	})
})
