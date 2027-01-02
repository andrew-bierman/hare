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

	it('shows a task still running after the voice said it is on it, and generation ending is not the turn ending', async () => {
		const upstream = new FakeWebSocket()
		const { connection, json } = makeConnection()
		let finish: (value: unknown) => void = () => {}
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-live-1',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			leg: { kind: 'byok', provider: 'google', apiKey: 'AIza-secret' },
			connection,
			tools: [],
			onToolCall: () => new Promise((resolve) => (finish = resolve)),
			connect: async () => upstream as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		const receive = (frame: unknown) => upstream.emit('message', { data: JSON.stringify(frame) })
		const audio = {
			inlineData: {
				mimeType: 'audio/pcm;rate=24000',
				data: Buffer.from([1, 2]).toString('base64'),
			},
		}
		receive({ setupComplete: {} })
		receive({ serverContent: { modelTurn: { parts: [audio] } } })
		receive({ serverContent: { generationComplete: true } })
		expect(json.at(-1)).toEqual({ type: 'status', status: 'speaking' })
		receive({ toolCall: { functionCalls: [{ id: 't', name: DELEGATE_TOOL_NAME, args: {} }] } })
		receive({ serverContent: { turnComplete: true } })
		expect(json.at(-1)).toEqual({ type: 'status', status: 'thinking' })

		finish({ answer: 'Done.' })
		await vi.waitFor(() => expect(JSON.parse(upstream.sent.at(-1)!).toolResponse).toBeTruthy())
		receive({ serverContent: { modelTurn: { parts: [audio] } } })
		receive({ serverContent: { turnComplete: true } })
		expect(json.at(-1)).toEqual({ type: 'status', status: 'listening' })
		session.close()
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

	const start = async (api: 'google-live' | 'openai-realtime') => {
		const upstream = new FakeWebSocket()
		const { connection, json, binary } = makeConnection()
		const commits: string[] = []
		const session = new LiveVoiceSession({
			api,
			model: 'm',
			speaker: 's',
			instructions: 'Be brief.',
			leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-secret' },
			connection,
			tools: [],
			onTranscriptCommit: (role, text) => commits.push(`${role}: ${text}`),
			onToolCall: async () => ({}),
			connect: async () => upstream as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		const send = (frame: unknown) => upstream.emit('message', { data: JSON.stringify(frame) })
		send(api === 'google-live' ? { setupComplete: {} } : { type: 'session.created' })
		return { session, upstream, send, json, binary, commits }
	}
	const AUDIO = Buffer.from(new Uint8Array([1, 2])).toString('base64')

	it.each(['its own late check', 'the dropped caller ending the call'])(
		'logs a stall of the whole object once, found by %s',
		async (foundBy) => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
			try {
				const { session } = await start('google-live')
				vi.advanceTimersByTime(10_000)
				expect(warn).not.toHaveBeenCalled()
				// Time passes and no timer runs, as when the object is stopped from outside.
				vi.setSystemTime(Date.now() + 128_000)
				if (foundBy === 'its own late check') vi.advanceTimersByTime(1_000)
				session.close()
				expect(warn.mock.calls).toEqual([
					['Voice call stalled', { model: 'm', ms: expect.any(Number), since: expect.any(String) }],
				])
				const { ms } = warn.mock.calls[0]![1] as { ms: number }
				expect(ms).toBeGreaterThanOrEqual(128_000)
			} finally {
				warn.mockRestore()
				vi.useRealTimers()
			}
		},
	)

	it('saves one Gemini message per turn, however many pieces the transcript came in', async () => {
		const { send, json, commits } = await start('google-live')
		send({ serverContent: { inputTranscription: { text: 'What is' } } })
		send({ serverContent: { inputTranscription: { text: ' the weather' } } })
		send({ serverContent: { outputTranscription: { text: 'Sunny.' } } })
		send({ serverContent: { inputTranscription: { text: ' today?' } } })
		send({ serverContent: { turnComplete: true } })
		expect(commits).toEqual(['user: What is the weather today?', 'assistant: Sunny.'])
		expect(json.filter((f) => f.type === 'transcript' && f.role === 'user')).toEqual([
			{ type: 'transcript', role: 'user', text: 'What is the weather' },
		])
	})

	it('saves an OpenAI question before its answer when the transcript arrives last', async () => {
		const { send, json, commits } = await start('openai-realtime')
		send({ type: 'input_audio_buffer.committed', item_id: 'i1' })
		send({ type: 'response.output_audio.delta', delta: AUDIO })
		send({ type: 'response.output_audio_transcript.delta', delta: 'Sunny.' })
		send({ type: 'response.done', response: { status: 'completed' } })
		expect(commits).toEqual([])
		send({
			type: 'conversation.item.input_audio_transcription.completed',
			item_id: 'i1',
			transcript: 'Weather?',
		})
		expect(commits).toEqual(['user: Weather?', 'assistant: Sunny.'])
		expect(json).toContainEqual({ type: 'transcript', role: 'user', text: 'Weather?', late: true })
	})

	it('keeps an OpenAI call through cancel races, and asks again for a refused response', async () => {
		const { session, upstream, send, json } = await start('openai-realtime')
		session.interrupt()
		send({ type: 'error', error: { code: 'response_cancel_not_active', message: 'no' } })
		send({ type: 'error', error: { code: 'conversation_already_has_active_response' } })
		expect(session.ended).toBe(false)
		expect(json.some((f) => f.type === 'error')).toBe(false)
		const before = upstream.sent.length
		send({ type: 'response.done', response: { status: 'completed' } })
		expect(upstream.sent.slice(before)).toEqual(['{"type":"response.create"}'])
	})

	it('drops the rest of a reply the caller interrupted, and plays the next one', async () => {
		const { session, send, binary } = await start('google-live')
		const audio = {
			serverContent: {
				modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: AUDIO } }] },
			},
		}
		send(audio)
		session.interrupt()
		send(audio)
		expect(binary).toHaveLength(1)
		send({ serverContent: { turnComplete: true } })
		send(audio)
		expect(binary).toHaveLength(2)
	})

	it('holds a notice from the app until the reply being spoken has ended', async () => {
		const upstream = new FakeWebSocket()
		const { connection } = makeConnection()
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-live-1',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			leg: { kind: 'byok', provider: 'google', apiKey: 'AIza-secret' },
			connection,
			tools: [],
			onToolCall: async () => ({}),
			connect: async () => upstream as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		const server = (payload: unknown) => upstream.emit('message', { data: JSON.stringify(payload) })
		server({ setupComplete: {} })
		server({ serverContent: { outputTranscription: { text: 'On it.' } } })

		session.sendProgress('still running')
		session.sendText('the result')
		await new Promise((resolve) => setTimeout(resolve, 400))
		expect(upstream.sent.filter((f) => f.includes('clientContent'))).toEqual([])

		server({ serverContent: { turnComplete: true } })
		await vi.waitFor(() =>
			expect(upstream.sent.filter((f) => f.includes('clientContent'))).toHaveLength(1),
		)
		// The stale progress note is dropped; only the result is said.
		expect(upstream.sent.at(-1)).toContain('the result')
		session.close()
	})

	it('does not save a reply that only passes on a notice, and saves the next one', async () => {
		const upstream = new FakeWebSocket()
		const { connection, json } = makeConnection()
		const commits: string[] = []
		const session = new LiveVoiceSession({
			api: 'google-live',
			model: 'gemini-live-1',
			speaker: 'Aoede',
			instructions: 'Be brief.',
			leg: { kind: 'byok', provider: 'google', apiKey: 'AIza-secret' },
			connection,
			tools: [],
			onTranscriptCommit: (role, text) => commits.push(`${role}: ${text}`),
			onToolCall: async () => ({}),
			connect: async () => upstream as unknown as WebSocket,
		})
		await vi.waitFor(() => expect(upstream.sent.length).toBe(1))
		const server = (payload: unknown) => upstream.emit('message', { data: JSON.stringify(payload) })
		const reply = (text: string) => {
			server({ serverContent: { outputTranscription: { text } } })
			server({ serverContent: { turnComplete: true } })
		}
		server({ setupComplete: {} })

		session.sendProgress('still running')
		reply('Still on it.')
		session.sendText('the result')
		reply('The answer is 42.')
		// Still shown to the caller as it is said.
		expect(json).toContainEqual({ type: 'transcript_end', text: 'Still on it.' })
		expect(commits).toEqual([])

		server({ serverContent: { inputTranscription: { text: 'Thanks.' } } })
		reply('You are welcome.')
		// The caller spoke before the notice was answered, so the reply is to them.
		session.sendProgress('still running')
		server({ serverContent: { inputTranscription: { text: 'Are you done?' } } })
		reply('Not yet.')
		expect(commits).toEqual([
			'user: Thanks.',
			'assistant: You are welcome.',
			'user: Are you done?',
			'assistant: Not yet.',
		])
		session.close()
	})

	describe('when Gemini says go-away', () => {
		const GO_AWAY = { goAway: { timeLeft: '180s' } }
		const handle = (newHandle: string) => ({
			sessionResumptionUpdate: { newHandle, resumable: true },
		})
		const LOUD = new Int16Array(160).fill(8_000).buffer

		const startCall = async (
			onToolCall: () => Promise<unknown> = async () => ({}),
			connectAgain: () => Promise<void> = async () => {},
		) => {
			const sockets: FakeWebSocket[] = []
			const { connection, json, binary } = makeConnection()
			const commits: string[] = []
			const onFatalError = vi.fn()
			const session = new LiveVoiceSession({
				api: 'google-live',
				model: 'gemini-live-1',
				speaker: 'Aoede',
				instructions: 'Be brief.',
				leg: { kind: 'byok', provider: 'google', apiKey: 'AIza-secret' },
				connection,
				tools: [],
				onTranscriptCommit: (role, text) => commits.push(`${role}: ${text}`),
				onToolCall,
				onFatalError,
				connect: async () => {
					if (sockets.length > 0) await connectAgain()
					const socket = new FakeWebSocket()
					sockets.push(socket)
					return socket as unknown as WebSocket
				},
			})
			const receive = (index: number, frame: unknown) =>
				sockets[index]!.emit('message', { data: JSON.stringify(frame) })
			const sent = (index: number) => sockets[index]!.sent.map((frame) => JSON.parse(frame))
			/** Waits for connection `index` to have been sent its setup, and returns that. */
			const setup = async (index: number) => {
				await vi.waitFor(() => expect(sockets[index]?.sent.length ?? 0).toBeGreaterThan(0))
				return sent(index)[0].setup
			}
			const expectNoError = () => {
				expect(session.ended).toBe(false)
				expect(onFatalError).not.toHaveBeenCalled()
				expect(json.filter((f) => f.type === 'error')).toEqual([])
			}
			expect((await setup(0)).sessionResumption).toEqual({})
			receive(0, { setupComplete: {} })
			return {
				session,
				sockets,
				json,
				binary,
				commits,
				onFatalError,
				receive,
				sent,
				setup,
				expectNoError,
			}
		}
		const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

		it('carries the call on over a new connection with the latest handle', async () => {
			const call = await startCall()
			call.receive(0, handle('h1'))
			call.receive(0, handle('h2'))
			call.receive(0, GO_AWAY)
			expect(call.sockets[0]!.closed).toBe(true)
			// Said and typed before the new connection is ready.
			call.session.sendAudio(LOUD)
			call.session.sendText('typed', 'caller')
			const setup = await call.setup(1)
			expect(setup.sessionResumption).toEqual({ handle: 'h2' })
			expect(setup.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] })
			expect(call.sent(1)).toHaveLength(1)

			// What the old socket still does no longer matters.
			call.receive(0, { serverContent: { outputTranscription: { text: 'stale' } } })
			call.sockets[0]!.emit('error', {})
			call.sockets[0]!.emit('close', { code: 1006 })
			call.expectNoError()

			call.receive(1, { setupComplete: {} })
			const [, audio, text] = call.sent(1)
			expect(audio.realtimeInput.audio.data).toBe(Buffer.from(LOUD).toString('base64'))
			expect(text.clientContent.turns[0].parts).toEqual([{ text: 'typed' }])
			call.receive(1, {
				serverContent: {
					outputTranscription: { text: 'Still here.' },
					modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: AUDIO } }] },
				},
			})
			call.receive(1, { serverContent: { turnComplete: true } })
			expect(call.commits).toEqual(['assistant: Still here.'])
			expect(call.json.filter((f) => f.type === 'audio_config')).toHaveLength(1)
			expect(JSON.stringify(call.json)).not.toContain('stale')

			// The next connection ends the same way an hour later.
			call.receive(1, handle('h3'))
			call.receive(1, GO_AWAY)
			expect((await call.setup(2)).sessionResumption).toEqual({ handle: 'h3' })
			call.expectNoError()
			call.session.close()
		})

		it('first lets the reply end, and its turn be covered by a handle', async () => {
			const call = await startCall()
			call.receive(0, handle('h1'))
			call.receive(0, { serverContent: { inputTranscription: { text: 'Weather?' } } })
			call.receive(0, GO_AWAY)
			call.receive(0, { serverContent: { outputTranscription: { text: 'Sunny.' } } })
			call.receive(0, { serverContent: { turnComplete: true } })
			await settle()
			expect(call.sockets).toHaveLength(1)
			call.receive(0, handle('h2'))
			expect((await call.setup(1)).sessionResumption).toEqual({ handle: 'h2' })
			expect(call.commits).toEqual(['user: Weather?', 'assistant: Sunny.'])
			call.expectNoError()
			call.session.close()
		})

		it('waits for a caller who is talking to fall quiet', async () => {
			const call = await startCall()
			call.receive(0, handle('h1'))
			call.session.sendAudio(LOUD)
			call.receive(0, GO_AWAY)
			await settle()
			expect(call.sockets).toHaveLength(1)
			call.receive(0, handle('h2'))
			call.session.sendAudio(new ArrayBuffer(320))
			expect(call.sockets[0]!.closed).toBe(false)
			vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1_300 })
			try {
				call.session.sendAudio(new ArrayBuffer(320))
			} finally {
				vi.useRealTimers()
			}
			expect((await call.setup(1)).sessionResumption).toEqual({ handle: 'h2' })
			call.expectNoError()
			call.session.close()
		})

		it('answers a tool call on its own connection before switching', async () => {
			let finish: (value: unknown) => void = () => {}
			const call = await startCall(() => new Promise((resolve) => (finish = resolve)))
			call.receive(0, handle('h1'))
			call.receive(0, { toolCall: { functionCalls: [{ id: 't', name: 'weather', args: {} }] } })
			call.receive(0, { serverContent: { turnComplete: true } })
			call.receive(0, GO_AWAY)
			call.receive(0, handle('h2'))
			await settle()
			expect(call.sockets).toHaveLength(1)
			finish({ answer: 'Sunny' })
			await vi.waitFor(() => expect(call.sent(0).at(-1).toolResponse).toBeTruthy())
			call.receive(0, handle('h3'))
			expect((await call.setup(1)).sessionResumption).toEqual({ handle: 'h3' })
			call.expectNoError()
			call.session.close()
		})

		it.each(['close', 'error'])(
			'resumes mid-reply when the old socket ends first (%s), and passes on the tool result',
			async (ending) => {
				let finish: (value: unknown) => void = () => {}
				const call = await startCall(() => new Promise((resolve) => (finish = resolve)))
				call.receive(0, handle('h1'))
				call.receive(0, { serverContent: { inputTranscription: { text: 'Weather?' } } })
				call.receive(0, GO_AWAY)
				call.receive(0, { serverContent: { outputTranscription: { text: 'Let me' } } })
				call.receive(0, { toolCall: { functionCalls: [{ id: 't', name: 'weather', args: {} }] } })
				call.receive(0, { sessionResumptionUpdate: { resumable: false } })
				call.sockets[0]!.emit(ending, { code: 1006 })
				expect((await call.setup(1)).sessionResumption).toEqual({ handle: 'h1' })
				expect(call.commits).toEqual(['user: Weather?', 'assistant: Let me'])
				expect(call.json.at(-1)).toEqual({ type: 'status', status: 'thinking' })

				// The tool ends while the new connection is still being set up.
				finish({ answer: 'Sunny' })
				await settle()
				expect(call.sent(1)).toHaveLength(1)
				call.receive(1, { setupComplete: {} })
				const result = call.sent(1)[1]
				expect(result.toolResponse).toBeUndefined()
				expect(result.clientContent.turns[0].parts[0].text).toContain('{"answer":"Sunny"}')
				// The answer belongs in the thread like any other.
				call.receive(1, { serverContent: { outputTranscription: { text: 'Sunny.' } } })
				call.receive(1, { serverContent: { turnComplete: true } })
				expect(call.commits.at(-1)).toBe('assistant: Sunny.')
				call.expectNoError()
				call.session.close()
			},
		)

		it('keeps audio that the closing socket refused', async () => {
			const call = await startCall()
			call.receive(0, handle('h1'))
			call.receive(0, { serverContent: { inputTranscription: { text: 'So' } } })
			call.receive(0, GO_AWAY)
			call.sockets[0]!.send = () => {
				throw new Error('closed')
			}
			call.session.sendAudio(LOUD)
			await call.setup(1)
			call.receive(1, { setupComplete: {} })
			expect(call.sent(1)[1].realtimeInput.audio.data).toBe(Buffer.from(LOUD).toString('base64'))
			call.expectNoError()
			call.session.close()
		})

		it('ends the call when there is no handle, the new connection fails, or no go-away came', async () => {
			const noHandle = await startCall()
			noHandle.receive(0, GO_AWAY)
			expect(noHandle.session.ended).toBe(false)
			noHandle.sockets[0]!.emit('close', { code: 1000 })
			expect(noHandle.onFatalError).toHaveBeenCalledTimes(1)

			const refused = await startCall(undefined, async () => {
				throw new Error('refused')
			})
			refused.receive(0, handle('h1'))
			refused.receive(0, GO_AWAY)
			await vi.waitFor(() => expect(refused.onFatalError).toHaveBeenCalledTimes(1))

			const unannounced = await startCall()
			unannounced.receive(0, handle('h1'))
			unannounced.sockets[0]!.emit('close', { code: 1011 })
			expect(unannounced.onFatalError).toHaveBeenCalledTimes(1)
			expect(unannounced.sockets).toHaveLength(1)
		})

		it('hangs up cleanly while the new connection is opening', async () => {
			let open: () => void = () => {}
			const call = await startCall(undefined, () => new Promise((resolve) => (open = resolve)))
			call.receive(0, handle('h1'))
			call.receive(0, GO_AWAY)
			call.session.close()
			open()
			await vi.waitFor(() => expect(call.sockets[1]?.closed).toBe(true))
			expect(call.sockets[1]!.sent).toEqual([])
			expect(call.onFatalError).not.toHaveBeenCalled()
		})
	})
})
