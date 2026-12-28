import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type GeminiLiveConnect, GeminiLiveSTT } from '../src/google-live'

const API_KEY = 'secret-key-123'
/** 100 ms of audio. */
const CHUNK_BYTES = 3_200
const MAX_CHUNKS = 100

/** A chunk recognizable by its number in what the socket was sent. */
function chunk(id: number): ArrayBuffer {
	return new Uint8Array(CHUNK_BYTES).fill(id).buffer
}

class FakeSocket extends EventTarget {
	binaryType = 'blob'
	readonly frames: string[] = []
	readonly closeCodes: (number | undefined)[] = []
	throws = false

	send(frame: string) {
		if (this.throws) throw new Error(`send failed for key=${API_KEY}`)
		this.frames.push(frame)
	}

	close(code?: number) {
		this.closeCodes.push(code)
		if (this.throws) throw new Error('close failed')
	}

	/** The numbers of the audio chunks sent, with `end` for an audioStreamEnd. */
	get audio(): (number | 'end')[] {
		return this.frames.flatMap((frame): (number | 'end')[] => {
			const { realtimeInput } = JSON.parse(frame)
			if (!realtimeInput) return []
			return realtimeInput.audioStreamEnd ? ['end'] : [atob(realtimeInput.audio.data).charCodeAt(0)]
		})
	}

	receive(frame: object) {
		this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
	}

	ready() {
		this.receive({ setupComplete: {} })
	}

	interim(text: string) {
		this.receive({ serverContent: { interimInputTranscription: { text } } })
	}

	final(text: string) {
		this.receive({ serverContent: { inputTranscription: { text } } })
	}

	turnEnd() {
		this.receive({ serverContent: { turnComplete: true } })
	}

	goAway() {
		this.receive({ goAway: { timeLeft: '10s' } })
	}

	drop(code = 1006) {
		this.dispatchEvent(new CloseEvent('close', { code, reason: `bad key ${API_KEY}` }))
	}
}

interface Attempt {
	url: string
	signal: AbortSignal
	socket: FakeSocket
	open: () => Promise<void>
	fail: (error: Error) => Promise<void>
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

function startSession() {
	const attempts: Attempt[] = []
	const events: string[] = []
	const errors: Error[] = []
	const connect: GeminiLiveConnect = (url, signal) =>
		new Promise((resolve, reject) => {
			const socket = new FakeSocket()
			attempts.push({
				url,
				signal,
				socket,
				open: async () => {
					resolve(socket as unknown as WebSocket)
					await tick()
				},
				fail: async (error) => {
					reject(error)
					await tick()
				},
			})
		})
	const session = new GeminiLiveSTT({
		apiKey: API_KEY,
		model: 'google-live',
		connect,
	}).createSession({
		onSpeechStart: () => events.push('start'),
		onInterim: (text) => events.push(`interim:${text}`),
		onUtterance: (text) => events.push(`utterance:${text}`),
		onFatalError: (error) => errors.push(error),
	})
	const attempt = (index: number): Attempt => {
		const found = attempts[index]
		if (!found) throw new Error(`Connection ${index} was not attempted.`)
		return found
	}
	return {
		session,
		attempts,
		attempt,
		events,
		errors,
		utterances: () => events.filter((event) => event.startsWith('utterance:')),
		/** Opens connection `index` and completes its setup. */
		connected: async (index = 0) => {
			await tick()
			await attempt(index).open()
			attempt(index).socket.ready()
			return attempt(index).socket
		},
	}
}

beforeEach(() => {
	vi.useFakeTimers()
})

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe('setup', () => {
	it('should resolve readiness on ready and hold audio back until then', async () => {
		const { session, attempt } = startSession()
		let isReady = false
		void session.waitUntilReady?.().then(() => {
			isReady = true
		})
		session.feed(chunk(1))
		await tick()
		await attempt(0).open()
		const { socket } = attempt(0)
		session.feed(chunk(2))
		expect(socket.binaryType).toBe('arraybuffer')
		expect(socket.frames.map((frame) => Object.keys(JSON.parse(frame)))).toEqual([['setup']])
		expect(isReady).toBe(false)

		socket.ready()
		session.feed(chunk(3))
		await tick()
		expect(isReady).toBe(true)
		expect(socket.audio).toEqual([1, 2, 3])
	})

	it('should keep only the newest 10 s of audio before ready', async () => {
		const { session, connected } = startSession()
		for (let id = 1; id <= MAX_CHUNKS + 5; id++) session.feed(chunk(id))
		const { audio } = await connected()
		expect(audio).toHaveLength(MAX_CHUNKS)
		expect(audio[0]).toBe(6)
		expect(audio.at(-1)).toBe(MAX_CHUNKS + 5)
	})

	it('should abort a connect that outlasts the setup timeout and close a socket that opens later', async () => {
		const { session, attempt, attempts, errors } = startSession()
		const ready = expect(session.waitUntilReady?.()).rejects.toThrow('timed out')
		await tick(9_999)
		expect(errors).toEqual([])
		await tick(1)
		await ready
		expect(attempt(0).signal.aborted).toBe(true)
		await attempt(0).open()
		expect(attempt(0).socket.closeCodes).toEqual([1000])
		expect(attempt(0).socket.frames).toEqual([])
		expect(errors).toHaveLength(1)
		expect(attempts).toHaveLength(1)
	})

	it('should count the wait for ready against the same setup timeout', async () => {
		const { attempt, errors } = startSession()
		await tick(6_000)
		await attempt(0).open()
		await tick(4_000)
		expect(errors).toHaveLength(1)
		expect(attempt(0).socket.closeCodes).toEqual([1000])
	})

	it.each(['connect', 'close', 'base URL'])(
		'should fail once, without a retry, when the first %s fails',
		async (cause) => {
			if (cause === 'base URL') {
				const onFatalError = vi.fn()
				const connect = vi.fn()
				const session = new GeminiLiveSTT({
					apiKey: API_KEY,
					model: 'google-live',
					baseUrl: 'http://insecure.test',
					connect,
				}).createSession({ onFatalError })
				expect(onFatalError).not.toHaveBeenCalled()
				await expect(session.waitUntilReady?.()).rejects.toThrow('must be a valid https')
				expect(onFatalError).toHaveBeenCalledOnce()
				expect(connect).not.toHaveBeenCalled()
			} else {
				// Nobody awaits readiness here: an unhandled rejection would fail the run.
				const { attempt, attempts, errors } = startSession()
				await tick()
				if (cause === 'connect') await attempt(0).fail(new Error('network'))
				else {
					await attempt(0).open()
					attempt(0).socket.drop()
					attempt(0).socket.dispatchEvent(new Event('error'))
				}
				await tick(60_000)
				expect(errors).toHaveLength(1)
				expect(attempts).toHaveLength(1)
			}
			expect(vi.getTimerCount()).toBe(0)
		},
	)
})

describe('utterances', () => {
	it('should announce speech once and emit accumulated segments once at the turn end', async () => {
		const { connected, events } = startSession()
		const socket = await connected()
		socket.interim('hel')
		socket.final(' hello ')
		socket.interim('wor')
		socket.final('world')
		socket.turnEnd()
		socket.turnEnd()
		await tick(10_000)
		expect(events).toEqual([
			'start',
			'interim:hel',
			'interim:hello',
			'interim:hello wor',
			'interim:hello world',
			'utterance:hello world',
		])
	})

	it('should emit after a settle delay without a turn end, unless speech goes on', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.final('one')
		await tick(500)
		socket.interim('tw')
		await tick(5_000)
		expect(utterances()).toEqual([])
		socket.final('two')
		await tick(599)
		expect(utterances()).toEqual([])
		await tick(1)
		expect(utterances()).toEqual(['utterance:one two'])
	})

	it('should flush the next final at once after an early turn end, and leave the next utterance alone', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.interim('hel')
		socket.turnEnd()
		expect(utterances()).toEqual([])
		socket.final('hello')
		expect(utterances()).toEqual(['utterance:hello'])
		// The second of generationComplete and turnComplete.
		socket.turnEnd()

		socket.interim('how')
		socket.final('how are')
		expect(utterances()).toHaveLength(1)
		socket.interim('you')
		socket.final('you')
		await tick(600)
		expect(utterances()).toEqual(['utterance:hello', 'utterance:how are you'])
	})

	it('should not cut an utterance short when the previous turn end arrives during it', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.final('one')
		await tick(600)
		socket.interim('tw')
		socket.turnEnd()
		await tick(1_000)
		socket.interim('two thr')
		await tick(1_000)
		socket.final('two three')
		expect(utterances()).toEqual(['utterance:one'])
		await tick(600)
		expect(utterances()).toEqual(['utterance:one', 'utterance:two three'])
	})

	it('should emit the interim when its final never comes, and ignore that final if it is late', async () => {
		const { connected, events, utterances } = startSession()
		const socket = await connected()
		socket.interim('hello')
		socket.turnEnd()
		await tick(1_500)
		expect(utterances()).toEqual(['utterance:hello'])
		socket.final('Hello.')
		await tick(5_000)
		expect(events).toEqual(['start', 'interim:hello', 'utterance:hello'])

		socket.final('yes')
		socket.turnEnd()
		expect(utterances()).toEqual(['utterance:hello', 'utterance:yes'])
	})

	it('should keep a different short answer that follows an utterance emitted from its interim', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.interim('book it')
		socket.turnEnd()
		await tick(1_500)
		socket.final('Yes.')
		socket.turnEnd()
		expect(utterances()).toEqual(['utterance:book it', 'utterance:Yes.'])
	})

	it('should not add a late final to the utterance that started meanwhile', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.interim('book it')
		socket.turnEnd()
		await tick(1_500)
		socket.interim('for two')
		socket.final('Book it.')
		socket.final('For two.')
		await tick(600)
		expect(utterances()).toEqual(['utterance:book it', 'utterance:For two.'])
	})

	it('should emit a pending interim before new speech replaces it, but let a revision replace it', async () => {
		const { connected, utterances } = startSession()
		const socket = await connected()
		socket.interim('book')
		socket.turnEnd()
		socket.interim('book it')
		expect(utterances()).toEqual([])
		socket.interim('for two')
		expect(utterances()).toEqual(['utterance:book it'])
		socket.final('For two.')
		await tick(600)
		expect(utterances()).toEqual(['utterance:book it', 'utterance:For two.'])
	})

	it('should ignore blank transcripts and turn ends without speech', async () => {
		const { connected, events } = startSession()
		const socket = await connected()
		socket.turnEnd()
		socket.interim('  ')
		socket.final(' \n')
		socket.turnEnd()
		await tick(10_000)
		expect(events).toEqual([])
		socket.final('one')
		socket.final('two')
		expect(events).toEqual(['start', 'interim:one', 'interim:one two'])
	})
})

describe('muted microphone', () => {
	it('should end the audio stream once per pause', async () => {
		const { session, connected } = startSession()
		const socket = await connected()
		await tick(3_000)
		expect(socket.audio).toEqual([])
		session.feed(chunk(1))
		await tick(900)
		session.feed(chunk(2))
		await tick(999)
		expect(socket.audio).toEqual([1, 2])
		await tick(5_000)
		expect(socket.audio).toEqual([1, 2, 'end'])
		session.feed(chunk(3))
		await tick(1_000)
		expect(socket.audio).toEqual([1, 2, 'end', 3, 'end'])
	})
})

describe('recovery', () => {
	it.each([
		['a close', (socket: FakeSocket) => socket.drop(1008)],
		['an error', (socket: FakeSocket) => socket.dispatchEvent(new Event('error'))],
		['a go-away', (socket: FakeSocket) => socket.goAway()],
	])(
		'should replace the connection after %s and replay audio that gave no transcript',
		async (_, lose) => {
			const { session, connected, events, errors } = startSession()
			const first = await connected()
			session.feed(chunk(1))
			lose(first)
			session.feed(chunk(2))
			const second = await connected(1)
			session.feed(chunk(3))
			expect(first.closeCodes).toEqual([1000])
			expect(second.audio).toEqual([1, 2, 3])

			first.final('ghost')
			first.drop()
			first.goAway()
			await tick(1_000)
			expect(events).toEqual([])
			expect(errors).toEqual([])
			second.final('real')
			second.turnEnd()
			expect(events.at(-1)).toBe('utterance:real')
		},
	)

	it('should wait for the utterance to end before following a go-away', async () => {
		const { connected, attempts, utterances } = startSession()
		const socket = await connected()
		socket.interim('hel')
		socket.goAway()
		await tick(1_000)
		expect(attempts).toHaveLength(1)
		socket.final('hello')
		socket.turnEnd()
		expect(utterances()).toEqual(['utterance:hello'])
		await tick()
		expect(attempts).toHaveLength(2)
	})

	it('should replay a cut-off sentence without announcing it or its segments again', async () => {
		const { session, connected, events } = startSession()
		const first = await connected()
		session.feed(chunk(1))
		first.final('before')
		first.turnEnd()
		session.feed(chunk(2))
		first.final('hello')
		session.feed(chunk(3))
		first.interim('wor')
		events.length = 0
		first.drop()
		session.feed(chunk(4))
		const second = await connected(1)
		expect(second.audio).toEqual([2, 3, 4])
		second.interim('hello wor')
		second.final('hello world')
		second.turnEnd()
		expect(events).toEqual(['interim:hello wor', 'interim:hello world', 'utterance:hello world'])
	})

	it('should keep the finals and replay only later audio when the sentence outgrew the buffer', async () => {
		const { session, connected, utterances } = startSession()
		const first = await connected()
		for (let id = 1; id <= MAX_CHUNKS; id++) session.feed(chunk(id))
		first.final('long story')
		session.feed(chunk(201))
		session.feed(chunk(202))
		first.interim('sho')
		first.drop()
		const second = await connected(1)
		expect(second.audio).toEqual([201, 202])
		second.final('short')
		second.turnEnd()
		expect(utterances()).toEqual(['utterance:long story short'])
	})

	it('should emit what it had when the replay gives no transcript', async () => {
		const { session, connected, utterances } = startSession()
		const first = await connected()
		session.feed(chunk(1))
		first.interim('hello')
		first.drop()
		await connected(1)
		await tick(4_999)
		expect(utterances()).toEqual([])
		await tick(1)
		expect(utterances()).toEqual(['utterance:hello'])
	})

	it('should keep only the newest 10 s of audio while reconnecting', async () => {
		const { session, connected } = startSession()
		const first = await connected()
		first.drop()
		for (let id = 1; id <= MAX_CHUNKS + 5; id++) session.feed(chunk(id))
		const { audio } = await connected(1)
		expect(audio).toHaveLength(MAX_CHUNKS)
		expect(audio[0]).toBe(6)
	})

	it('should back off and give up after three failed reconnects', async () => {
		const { connected, attempt, attempts, errors } = startSession()
		const socket = await connected()
		socket.drop()
		await tick()
		await attempt(1).fail(new Error('network'))
		await tick(499)
		expect(attempts).toHaveLength(2)
		await tick(1)
		await attempt(2).fail(new Error('network'))
		await tick(1_499)
		expect(attempts).toHaveLength(3)
		await tick(1)
		expect(errors).toEqual([])
		await attempt(3).fail(new Error('network'))
		await tick(60_000)
		expect(errors).toHaveLength(1)
		expect(attempts).toHaveLength(4)
		expect(vi.getTimerCount()).toBe(0)
	})

	it.each([
		['closes', (socket: FakeSocket) => socket.drop()],
		['says go-away', (socket: FakeSocket) => socket.goAway()],
	])('should give up when every connection gets ready and then %s', async (_, lose) => {
		const { connected, attempts, errors } = startSession()
		for (let index = 0; index < 4; index++) {
			expect(errors).toEqual([])
			lose(await connected(index))
			await tick(1_500)
		}
		expect(errors).toHaveLength(1)
		expect(attempts).toHaveLength(4)
	})

	it.each([
		[
			'gave an utterance',
			async (socket: FakeSocket) => {
				socket.final('hi')
				socket.turnEnd()
			},
		],
		['stayed open for a while', async () => void (await tick(30_000))],
	])('should allow new reconnects once a connection %s', async (_, prove) => {
		const { connected, errors } = startSession()
		for (let index = 0; index < 6; index++) {
			const socket = await connected(index)
			await prove(socket)
			socket.drop()
			await tick()
		}
		expect(errors).toEqual([])
	})

	it('should give up on connections that each fail right after an interim', async () => {
		const { session, connected, attempts, errors } = startSession()
		session.feed(chunk(1))
		for (let index = 0; index < 4; index++) {
			const socket = await connected(index)
			socket.interim('hel')
			socket.drop(1011)
			await tick(1_500)
		}
		await tick(60_000)
		expect(attempts).toHaveLength(4)
		expect(errors).toHaveLength(1)
	})

	it.each([1007, 1008])(
		'should not retry when a reconnect is rejected with %i before ready',
		async (code) => {
			const { connected, attempt, attempts, errors } = startSession()
			const socket = await connected()
			socket.drop()
			await tick()
			await attempt(1).open()
			attempt(1).socket.drop(code)
			await tick(60_000)
			expect(errors).toHaveLength(1)
			expect(attempts).toHaveLength(2)
		},
	)

	it('should reconnect and resend the chunk when a send throws', async () => {
		const { session, connected, errors } = startSession()
		const first = await connected()
		first.throws = true
		expect(() => session.feed(chunk(1))).not.toThrow()
		const second = await connected(1)
		expect(second.audio).toEqual([1])
		expect(errors).toEqual([])
	})
})

describe('close', () => {
	it('should close the socket, clear every timer and silence later events', async () => {
		const { session, connected, events, errors, attempts } = startSession()
		const socket = await connected()
		session.feed(chunk(1))
		socket.final('hello')
		events.length = 0
		session.close()
		session.close()
		expect(vi.getTimerCount()).toBe(0)
		expect(socket.closeCodes).toEqual([1000])

		session.feed(chunk(2))
		socket.interim('more')
		socket.turnEnd()
		socket.drop()
		await tick(60_000)
		expect(socket.audio).toEqual([1])
		expect(events).toEqual([])
		expect(errors).toEqual([])
		expect(attempts).toHaveLength(1)
	})

	it('should abort a pending connect, settle readiness and close the late socket', async () => {
		const { session, attempt, errors } = startSession()
		await tick()
		session.close()
		await expect(session.waitUntilReady?.()).resolves.toBeUndefined()
		expect(attempt(0).signal.aborted).toBe(true)
		expect(vi.getTimerCount()).toBe(0)
		await attempt(0).open()
		expect(attempt(0).socket.closeCodes).toEqual([1000])
		expect(attempt(0).socket.frames).toEqual([])
		expect(errors).toEqual([])
	})

	it('should cancel a reconnect that is waiting to start', async () => {
		const { session, connected, attempt, attempts, errors } = startSession()
		const socket = await connected()
		socket.drop()
		await tick()
		await attempt(1).fail(new Error('network'))
		session.close()
		expect(vi.getTimerCount()).toBe(0)
		await tick(60_000)
		expect(attempts).toHaveLength(2)
		expect(errors).toEqual([])
	})

	it('should not let a throwing socket escape', async () => {
		const { session, connected, errors } = startSession()
		const socket = await connected()
		socket.throws = true
		expect(() => session.close()).not.toThrow()
		expect(errors).toEqual([])
	})

	it('should stop at once when a callback closes the session', async () => {
		const socket = new FakeSocket()
		const onInterim = vi.fn()
		const onUtterance = vi.fn()
		const session = new GeminiLiveSTT({
			apiKey: API_KEY,
			model: 'google-live',
			connect: () => Promise.resolve(socket as unknown as WebSocket),
		}).createSession({ onSpeechStart: () => session.close(), onInterim, onUtterance })
		await tick()
		socket.ready()
		socket.receive({ serverContent: { inputTranscription: { text: 'hi' }, turnComplete: true } })
		await tick(5_000)
		expect(onInterim).not.toHaveBeenCalled()
		expect(onUtterance).not.toHaveBeenCalled()
		expect(vi.getTimerCount()).toBe(0)
	})
})

describe('key secrecy', () => {
	it('should keep the key and URL out of errors and the console', async () => {
		const consoles = (['debug', 'log', 'info', 'warn', 'error'] as const).map((method) =>
			vi.spyOn(console, method).mockImplementation(() => {}),
		)
		const failures: ((attempt: Attempt) => Promise<void>)[] = [
			({ fail, url }) => fail(new Error(`fetch ${url}`, { cause: url })),
			async ({ open, socket }) => {
				await open()
				socket.drop(1008)
			},
			async ({ open, socket }) => {
				socket.throws = true
				await open()
			},
		]
		for (const failWith of failures) {
			const { attempt, errors } = startSession()
			await tick()
			expect(attempt(0).url).toContain(API_KEY)
			await failWith(attempt(0))
			expect(errors).toHaveLength(1)
			const [error] = errors
			const exposed = [
				error?.message,
				error?.stack,
				String(error?.cause),
				JSON.stringify(error),
			].join()
			expect(exposed).not.toContain(API_KEY)
			expect(exposed).not.toContain('googleapis.com')
		}
		for (const spy of consoles) expect(JSON.stringify(spy.mock.calls)).not.toContain(API_KEY)
	})
})

describe('default connect', () => {
	it('should upgrade a fetch and read binary frames', async () => {
		vi.useRealTimers()
		const { 0: client, 1: server } = new WebSocketPair()
		server.accept()
		server.addEventListener('message', () => {
			server.send(new TextEncoder().encode('{"setupComplete":{}}'))
		})
		const fetchMock = vi.fn(() =>
			Promise.resolve(new Response(null, { status: 101, webSocket: client })),
		)
		vi.stubGlobal('fetch', fetchMock)
		const session = new GeminiLiveSTT({ apiKey: API_KEY, model: 'google-live' }).createSession()
		await session.waitUntilReady?.()
		session.close()
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/^https:/),
			expect.objectContaining({
				headers: { Upgrade: 'websocket' },
				signal: expect.any(AbortSignal),
			}),
		)
	})

	it('should report the HTTP status of a refused upgrade', async () => {
		vi.stubGlobal('fetch', () =>
			Promise.resolve(new Response(`denied ${API_KEY}`, { status: 403 })),
		)
		const session = new GeminiLiveSTT({ apiKey: API_KEY, model: 'google-live' }).createSession()
		await expect(session.waitUntilReady?.()).rejects.toThrow(
			'Gemini Live connection failed (HTTP 403)',
		)
	})
})
