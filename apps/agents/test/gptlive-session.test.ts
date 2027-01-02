import { Buffer } from 'node:buffer'
import type { Connection } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { GptLiveSession, type GptLiveSessionOptions } from '../src/gptlive-session'
import type { LiveSocketConnect } from '../src/live-voice-session'
import { fakeGptLiveSocket } from './gptlive-fake-server'
import { captureLogs, PRIVATE } from './outside-error'

const TIMING = { turnGapMs: 30, speechGapMs: 30, requestSettleMs: 15 }

function startSession(overrides: Partial<GptLiveSessionOptions> = {}) {
	const upstream = fakeGptLiveSocket()
	const json: Record<string, unknown>[] = []
	const binary: ArrayBuffer[] = []
	const commits: Array<{ role: string; text: string }> = []
	const errors: Error[] = []
	const connect = vi.fn<LiveSocketConnect>(async () => upstream.socket as unknown as WebSocket)
	const session = new GptLiveSession({
		model: 'gpt-live-1.2',
		speaker: 'marin',
		instructions: 'Be brief.',
		leg: { kind: 'byok', provider: 'openai', apiKey: 'sk-secret' },
		connection: {
			id: 'conn-1',
			send: (data: string | ArrayBuffer) => {
				if (typeof data === 'string') json.push(JSON.parse(data) as Record<string, unknown>)
				else binary.push(data)
			},
		} as unknown as Connection,
		onDelegate: async (request) => `Did: ${request}`,
		onTranscriptCommit: (role, text) => commits.push({ role, text }),
		onFatalError: (error) => errors.push(error),
		connect,
		timing: TIMING,
		...overrides,
	})
	const ready = () => vi.waitFor(() => expect(session.ready).toBe(true))
	const frames = (type: string) => json.filter((f) => f.type === type)
	return { ...upstream, session, connect, json, binary, commits, errors, ready, frames }
}

const pcm = (samples: number, value = 500) => new Int16Array(samples).fill(value).buffer

describe('GptLiveSession', () => {
	it('opens /v1/live/sessions with the key in a header and starts in client delegation mode', async () => {
		const { server, connect, session, json, ready } = startSession()
		// Audio that arrives while the session is starting is kept, not sent ahead of session.start.
		session.sendAudio(pcm(320))
		await ready()

		expect(connect).toHaveBeenCalledWith(
			'https://api.openai.com/v1/live/sessions',
			expect.any(AbortSignal),
			{ authorization: 'Bearer sk-secret' },
		)
		expect(server.received[0]).toEqual({
			type: 'session.start',
			session: {
				model: 'gpt-live-1.2',
				instructions: 'Be brief.',
				audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: 'marin' } },
				delegation: { type: 'client' },
			},
		})
		expect(json.slice(0, 2)).toEqual([
			{ type: 'audio_config', format: 'pcm16', sampleRate: 24_000 },
			{ type: 'status', status: 'listening' },
		])
		// 320 samples at 16 kHz become 480 at 24 kHz.
		expect(server.audioBytes).toBe(960)
		session.sendAudio(pcm(320))
		expect(server.audioBytes).toBe(1_920)
		expect(server.refused).toEqual([])
	})

	it('sends gateway credentials when the key is held by a Cloudflare AI Gateway', async () => {
		const baseUrl =
			'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/openai'
		const { connect, ready } = startSession({
			leg: { kind: 'byok', provider: 'openai', apiKey: null, baseUrl, gatewayToken: 'cf-token' },
		})
		await ready()
		const [url, , headers = {}] = connect.mock.calls[0]!
		expect(url).toBe(`${baseUrl}/v1/live/sessions`)
		expect(headers['cf-aig-authorization']).toBe('Bearer cf-token')
		expect(headers.authorization).toBeUndefined()
	})

	it('fails at once without a key', () => {
		const { session, errors, connect } = startSession({
			leg: { kind: 'byok', provider: 'openai', apiKey: null },
		})
		expect(session.ended).toBe(true)
		expect(errors[0]?.message).toBe('OpenAI API key is missing')
		expect(connect).not.toHaveBeenCalled()
	})

	it('cuts untagged transcript fragments into turns and saves them in spoken order', async () => {
		const { server, json, commits, frames, ready } = startSession()
		await ready()

		server.userSays("I'd like", ' to change my booking')
		expect(frames('transcript_interim').at(-1)).toEqual({
			type: 'transcript_interim',
			text: "I'd like to change my booking",
		})
		// The reply starting ends the caller's turn, before any gap has passed.
		server.assistantSays('Sure,', ' which one?')
		expect(commits).toEqual([{ role: 'user', text: "I'd like to change my booking" }])
		expect(json.map((f) => f.type).slice(-4)).toEqual([
			'transcript',
			'transcript_start',
			'transcript_delta',
			'transcript_delta',
		])
		// GPT-Live never says a reply is over: a gap in its transcript does.
		await vi.waitFor(() =>
			expect(frames('transcript_end')).toEqual([
				{ type: 'transcript_end', text: 'Sure, which one?' },
			]),
		)
		server.userSays('The Thursday one.')
		await vi.waitFor(() =>
			expect(commits).toEqual([
				{ role: 'user', text: "I'd like to change my booking" },
				{ role: 'assistant', text: 'Sure, which one?' },
				{ role: 'user', text: 'The Thursday one.' },
			]),
		)
	})

	it('plays model speech and goes back to listening when it falls quiet', async () => {
		const { server, binary, frames, ready } = startSession()
		await ready()
		server.speaks(new Uint8Array([1, 2, 3, 4]))
		server.speaks(new Uint8Array([5, 6]))
		expect(binary.map((b) => [...new Uint8Array(b)])).toEqual([
			[1, 2, 3, 4],
			[5, 6],
		])
		expect(frames('status').at(-1)).toEqual({ type: 'status', status: 'speaking' })
		await vi.waitFor(() =>
			expect(frames('status').at(-1)).toEqual({ type: 'status', status: 'listening' }),
		)
	})

	it('answers a delegation from the transcript, since the event carries no request', async () => {
		const onDelegate = vi.fn(async (request: string) => `Booked: ${request}`)
		const { server, ready } = startSession({ onDelegate })
		await ready()

		server.userSays('Book the blue room')
		server.delegates('item_1')
		// The rest of the sentence is transcribed after the delegation is raised.
		server.userSays(' for Thursday.')

		await vi.waitFor(() => expect(server.sent('session.commentary.append')).toHaveLength(1))
		expect(onDelegate).toHaveBeenCalledExactlyOnceWith('Book the blue room for Thursday.')
		expect(server.sent('session.commentary.append')[0]).toEqual({
			type: 'session.commentary.append',
			delegation_id: 'item_1',
			content: 'Booked: Book the blue room for Thursday.',
		})

		// A second delegation gets only what was said since the first.
		server.userSays('And tell Sam.')
		server.delegates('item_2')
		await vi.waitFor(() => expect(onDelegate).toHaveBeenCalledTimes(2))
		expect(onDelegate).toHaveBeenLastCalledWith('And tell Sam.')
		expect(server.refused).toEqual([])
	})

	it('falls back to the last thing said when a delegation follows no new speech', async () => {
		const onDelegate = vi.fn(async () => 'Done.')
		const { server, commits, ready } = startSession({ onDelegate })
		await ready()
		server.userSays('Check my order.')
		server.delegates('item_1')
		await vi.waitFor(() => expect(onDelegate).toHaveBeenCalledWith('Check my order.'))
		await vi.waitFor(() => expect(commits).toHaveLength(1))
		// "Yes, do that" was answered by the model itself; the work it then asks for is the same order.
		server.delegates('item_2')
		await vi.waitFor(() => expect(onDelegate).toHaveBeenCalledTimes(2))
		expect(onDelegate).toHaveBeenLastCalledWith('Check my order.')
	})

	it('sends a long result as several appends, each within the limit', async () => {
		const sentence = 'The order shipped today and should arrive tomorrow. '
		const { server, ready } = startSession({ onDelegate: async () => sentence.repeat(60) })
		await ready()
		server.userSays('Where is my order?')
		server.delegates('item_1')
		await vi.waitFor(() =>
			expect(server.sent('session.commentary.append').length).toBeGreaterThan(1),
		)
		expect(server.refused).toEqual([])
	})

	it('tells the caller when the delegated work fails', async () => {
		const { server, ready } = startSession({
			onDelegate: async () => {
				throw new Error('calendar is offline')
			},
		})
		await ready()
		server.userSays('Book it.')
		server.delegates('item_1')
		await vi.waitFor(() => expect(server.sent('session.commentary.append')).toHaveLength(1))
		expect(server.sent('session.commentary.append')[0]?.content).toContain('calendar is offline')
	})

	it('keeps a delegated task running through an interrupt and a hang-up', async () => {
		let finish: (text: string) => void = () => {}
		const done = vi.fn()
		const onDelegate = vi.fn(() =>
			new Promise<string>((resolve) => {
				finish = resolve
			}).then((text) => {
				done()
				return text
			}),
		)
		const { server, session, ready } = startSession({ onDelegate })
		await ready()
		server.userSays('Write the report.')
		server.delegates('item_1')
		await vi.waitFor(() => expect(onDelegate).toHaveBeenCalled())

		session.interrupt()
		session.close()
		finish('Report written.')
		await vi.waitFor(() => expect(done).toHaveBeenCalled())
		// The work finished; with the call over there is nobody to tell.
		expect(server.sent('session.commentary.append')).toEqual([])
	})

	it('interrupts by telling the model to stop and dropping what it was still saying', async () => {
		const { server, session, binary, frames, ready } = startSession()
		await ready()
		server.speaks(new Uint8Array([1, 2]))
		server.assistantSays('Let me explain at length')

		// The fake acknowledges an append at once; hold that back to see the audio in between.
		const handle = server.handle.bind(server)
		let acknowledge = () => {}
		server.handle = (text: string) => {
			acknowledge = () => handle(text)
		}
		session.interrupt()
		server.handle = handle

		expect(frames('playback_interrupt')).toHaveLength(1)
		expect(frames('transcript_end')).toEqual([
			{ type: 'transcript_end', text: 'Let me explain at length' },
		])
		server.speaks(new Uint8Array([3, 4]))
		server.assistantSays(' and so on')
		expect(binary).toHaveLength(1)
		expect(frames('transcript_delta')).toHaveLength(1)

		acknowledge()
		const [stop] = server.sent('session.instructions.append')
		expect(stop).toMatchObject({
			delegation_id: null,
			content: expect.stringContaining('Stop speaking'),
		})
		// GPT-Live has no response.cancel: nothing from Realtime was sent.
		expect(server.refused).toEqual([])

		server.speaks(new Uint8Array([5, 6]))
		expect(binary).toHaveLength(2)
	})

	it('passes typed text to the model as context to answer aloud', async () => {
		const { server, session, ready } = startSession()
		await ready()
		session.sendText('I am not feeling "great"', 'caller')
		session.sendText('A task you were working on has finished. Tell the caller the result: 42.')
		expect(server.sent('session.thinking.append')).toEqual([
			{
				type: 'session.thinking.append',
				delegation_id: null,
				content: 'The caller typed "I am not feeling \\"great\\"". Reply aloud now.',
			},
			{
				type: 'session.thinking.append',
				delegation_id: null,
				content:
					'A task you were working on has finished. Tell the caller the result: 42. Reply aloud now.',
			},
		])
		expect(server.refused).toEqual([])
	})

	it('does not save a reply that only passes on a notice, and saves the next one', async () => {
		const { server, session, json, commits, ready } = startSession()
		await ready()
		session.sendProgress('still running')
		server.assistantSays('Still on it.')
		await vi.waitFor(() =>
			expect(json).toContainEqual({ type: 'transcript_end', text: 'Still on it.' }),
		)
		server.userSays('Thanks.')
		server.assistantSays('You are welcome.')
		await vi.waitFor(() => expect(commits).toHaveLength(2))
		expect(commits.map((c) => c.text)).toEqual(['Thanks.', 'You are welcome.'])
	})

	it('hangs up with session.close and holds the socket for the final usage', async () => {
		const { server, socket, session, commits, frames, ready } = startSession()
		await ready()
		server.userSays('Goodbye')
		server.reportsUsage(12)

		// The real server answers session.close after draining; hold its answer back as it would be.
		const handle = server.handle.bind(server)
		let finalize = () => {}
		server.handle = (text: string) => {
			finalize = () => handle(text)
		}
		session.close()

		expect(session.ended).toBe(true)
		expect(commits).toEqual([{ role: 'user', text: 'Goodbye' }])
		expect(frames('status').at(-1)).toEqual({ type: 'status', status: 'idle' })
		expect(socket.closed).toBe(false)
		expect(session.usageSeconds).toBe(12)

		server.reportsUsage(15)
		finalize()
		expect(server.sent('session.close')).toHaveLength(1)
		expect(session.usageSeconds).toBe(15)
		expect(socket.closed).toBe(true)
		// Audio after hanging up goes nowhere.
		session.sendAudio(pcm(320))
		expect(server.refused).toEqual([])
	})

	it('reports a refused session.start to the caller', async () => {
		const { session, errors, frames } = startSession({ model: 'gpt-realtime' })
		await vi.waitFor(() => expect(session.ended).toBe(true))
		expect(errors[0]?.message).toBe('gpt-realtime is not a GPT-Live model.')
		expect(frames('error')).toEqual([
			{ type: 'error', message: 'gpt-realtime is not a GPT-Live model.', retryable: false },
		])
	})

	it('carries on after an error that ends no session, and ends when the server says so', async () => {
		const logs = captureLogs()
		const { server, session, errors, socket, ready } = startSession()
		await ready()
		server.fails(PRIVATE)
		expect(session.ended).toBe(false)
		logs.restore()
		expect(logs.line('GPT-Live refused a command')[1]).toEqual({ messageLength: PRIVATE.length })

		server.reportsUsage(40)
		server.ends('expired')
		expect(session.ended).toBe(true)
		expect(session.usageSeconds).toBe(40)
		expect(errors[0]?.message).toBe('The live voice session reached its time limit')
		expect(socket.closed).toBe(true)
	})

	it('ends the call when the connection drops', async () => {
		const { drop, session, errors, ready } = startSession()
		await ready()
		drop(1006)
		expect(session.ended).toBe(true)
		expect(errors[0]?.message).toBe('Live voice connection closed (code 1006)')
	})

	it('passes model audio through byte for byte', async () => {
		const { server, binary, ready } = startSession()
		await ready()
		const tone = Buffer.from(new Int16Array([100, -100, 200]).buffer)
		server.speaks(new Uint8Array(tone))
		expect(Buffer.from(binary[0]!).equals(tone)).toBe(true)
	})
})
