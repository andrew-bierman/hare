// A stand-in for OpenAI's GPT-Live primary WebSocket, for tests. It enforces the rules the public docs
// state (https://developers.openai.com/api/reference/resources/live/primary-websocket) and refuses the
// Realtime events GPT-Live does not have, so an adapter that only works against Realtime fails here.
// It has never been compared with the real service: the error codes in particular are its own.
import { Buffer } from 'node:buffer'

const AUDIO_FORMATS = new Set([
	'audio/pcm:24000',
	'audio/pcm:16000',
	'audio/pcmu:8000',
	'audio/pcma:8000',
])
const APPENDS = new Set([
	'session.commentary.append',
	'session.thinking.append',
	'session.instructions.append',
])

type Frame = Record<string, unknown>

export class FakeGptLiveServer {
	/** Every client event, parsed, in the order it came. */
	readonly received: Frame[] = []
	/** Every command the server refused, as `<type>: <reason>`. A correct client leaves it empty. */
	readonly refused: string[] = []
	/** Bytes of caller audio taken, after base64 decoding. */
	audioBytes = 0
	started = false
	closed = false
	#delegations = new Set<string>()
	#clockMs = 0
	#seq = 0
	readonly #send: (frame: string) => void

	constructor(send: (frame: string) => void) {
		this.#send = send
	}

	/** Takes one client frame, as the real server would. */
	handle(text: string): void {
		let frame: Frame
		try {
			frame = JSON.parse(text) as Frame
		} catch {
			this.#refuse({}, 'invalid_json', 'Messages must be JSON text.')
			return
		}
		this.received.push(frame)
		const type = typeof frame.type === 'string' ? frame.type : ''
		if (this.closed) {
			this.#refuse(frame, 'session_closed', 'The session is closing and takes no more commands.')
			return
		}
		if (!this.started) {
			if (type !== 'session.start') {
				this.#refuse(frame, 'session_not_started', 'session.start must be the first message.')
				return
			}
			this.#start(frame)
			return
		}
		if (type === 'session.start') {
			this.#refuse(frame, 'session_already_started', 'session.start can be sent only once.')
		} else if (type === 'session.input_audio.append') {
			this.#audio(frame)
		} else if (APPENDS.has(type)) {
			this.#append(frame, type)
		} else if (type === 'session.close') {
			this.closed = true
			this.#emit({ type: 'session.closed', reason: 'close_requested', usage: this.#usage() })
		} else {
			// `response.cancel`, `input_audio_buffer.append`, `conversation.item.create` and the rest of
			// Realtime land here.
			this.#refuse(
				frame,
				'unknown_event',
				`${type || 'This event'} is not a GPT-Live client event.`,
			)
		}
	}

	/** The caller's speech, transcribed. Fragments are sent as given: no turn ids, no end of turn. */
	userSays(...fragments: string[]): void {
		for (const delta of fragments) this.#transcript('session.input_transcript.delta', delta)
	}

	assistantSays(...fragments: string[]): void {
		for (const delta of fragments) this.#transcript('session.output_transcript.delta', delta)
	}

	/** Model speech: raw PCM16 at the session's rate, with no timing and no end marker. */
	speaks(pcm: Uint8Array): void {
		this.#emit({ type: 'session.output_audio.delta', delta: Buffer.from(pcm).toString('base64') })
	}

	/** Asks the client to do some work. As in the real API, the request itself is not in the event. */
	delegates(id: string): void {
		this.#delegations.add(id)
		this.#emit({
			type: 'session.delegation.created',
			offset_ms: this.#clockMs,
			delegation: { id, type: 'delegation', target: 'client' },
		})
	}

	reportsUsage(seconds: number): void {
		this.#clockMs = seconds * 1_000
		this.#emit({
			type: 'session.usage.updated',
			usage: this.#usage(),
			context_window: { usage_ratio: 0.1 },
		})
	}

	/** Ends the session from the server's side: a time limit, a safety filter, a lost connection. */
	ends(reason: 'expired' | 'content' | 'remote_hangup' | 'connection_lost'): void {
		this.closed = true
		this.#emit({ type: 'session.closed', reason, usage: this.#usage() })
	}

	/** An error tied to no command, as moderation sends when it cuts one reply short. */
	fails(message: string): void {
		this.#emit({ type: 'error', error: { type: 'server_error', code: null, message } })
	}

	/** The client events of one type. */
	sent(type: string): Frame[] {
		return this.received.filter((f) => f.type === type)
	}

	#start(frame: Frame): void {
		const session = record(frame.session)
		if (typeof session.model !== 'string' || !session.model) {
			this.#refuse(frame, 'invalid_model', 'session.model is required.', 'session.model')
			return
		}
		if (!/^gpt-live(-|$)/.test(session.model)) {
			this.#refuse(
				frame,
				'invalid_model',
				`${session.model} is not a GPT-Live model.`,
				'session.model',
			)
			return
		}
		const audio = record(session.audio)
		const format =
			audio.format === undefined ? { type: 'audio/pcm', rate: 24_000 } : record(audio.format)
		if (!AUDIO_FORMATS.has(`${String(format.type)}:${String(format.rate)}`)) {
			this.#refuse(frame, 'invalid_value', 'Unsupported audio format.', 'session.audio.format')
			return
		}
		const delegation =
			session.delegation === undefined || session.delegation === null
				? { type: 'client' }
				: record(session.delegation)
		if (delegation.type !== 'client' && delegation.type !== 'responses') {
			this.#refuse(frame, 'invalid_value', 'Unknown delegation type.', 'session.delegation.type')
			return
		}
		this.started = true
		this.#emit({
			type: 'session.started',
			...clientEventId(frame),
			session: {
				id: 'live_fake_1',
				status: 'active',
				model: session.model,
				instructions: session.instructions ?? '',
				audio: { format, output: { voice: record(audio.output).voice ?? 'marin' } },
				speech_eagerness: session.speech_eagerness ?? 'medium',
				delegation,
			},
		})
	}

	#audio(frame: Frame): void {
		if (typeof frame.audio !== 'string') {
			this.#refuse(frame, 'invalid_value', 'audio must be a base64 string.', 'audio')
			return
		}
		const bytes = Buffer.from(frame.audio, 'base64').byteLength
		if (bytes % 2 !== 0) {
			this.#refuse(frame, 'invalid_value', 'PCM chunks must hold whole 16-bit samples.', 'audio')
			return
		}
		// Audio appends have no acknowledgment.
		this.audioBytes += bytes
	}

	#append(frame: Frame, type: string): void {
		if (typeof frame.content !== 'string') {
			this.#refuse(frame, 'invalid_value', 'content must be a string.', 'content')
			return
		}
		if (!('delegation_id' in frame)) {
			this.#refuse(
				frame,
				'missing_required_parameter',
				'delegation_id is required.',
				'delegation_id',
			)
			return
		}
		const id = frame.delegation_id
		if (id !== null && (typeof id !== 'string' || !this.#delegations.has(id))) {
			this.#refuse(frame, 'invalid_value', 'Unknown client delegation.', 'delegation_id')
			return
		}
		// 500 tokens is the limit; four characters a token is the usual estimate.
		if (frame.content.length > 2_000) {
			this.#refuse(frame, 'invalid_value', 'content is limited to 500 tokens.', 'content')
			return
		}
		this.#emit({
			type: `${type}ed`,
			...clientEventId(frame),
			start_ms: this.#clockMs,
			end_ms: this.#clockMs,
		})
	}

	#transcript(type: string, delta: string): void {
		const start = this.#clockMs
		this.#clockMs += 200
		this.#emit({ type, delta, start_ms: start, end_ms: this.#clockMs })
	}

	#usage() {
		return { seconds: Math.round(this.#clockMs / 1_000) }
	}

	#refuse(frame: Frame, code: string, message: string, param?: string): void {
		this.refused.push(`${typeof frame.type === 'string' ? frame.type : '?'}: ${message}`)
		this.#emit({
			type: 'error',
			error: {
				type: 'invalid_request_error',
				code,
				message,
				...(param ? { param } : {}),
				...clientEventId(frame),
			},
		})
	}

	#emit(event: Frame): void {
		this.#seq += 1
		this.#send(JSON.stringify({ event_id: `event_fake_${this.#seq}`, ...event }))
	}
}

/** An in-memory socket wired to a fake server, for a session's `connect` option. */
export function fakeGptLiveSocket() {
	const listeners = new Map<string, Array<(event: unknown) => void>>()
	const emit = (type: string, event: unknown) => {
		for (const listener of listeners.get(type) ?? []) listener(event)
	}
	const server = new FakeGptLiveServer((frame) => emit('message', { data: frame }))
	const socket = {
		binaryType: 'blob',
		closed: false,
		addEventListener(type: string, listener: (event: unknown) => void) {
			listeners.set(type, [...(listeners.get(type) ?? []), listener])
		},
		send(data: string) {
			if (socket.closed) throw new Error('socket is closed')
			server.handle(data)
		},
		close() {
			socket.closed = true
		},
	}
	return {
		socket,
		server,
		/** The connection dropping without a `session.closed`. */
		drop: (code = 1006) => emit('close', { code }),
	}
}

function record(value: unknown): Frame {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Frame)
		: {}
}

function clientEventId(frame: Frame) {
	return typeof frame.event_id === 'string' ? { client_event_id: frame.event_id } : {}
}
