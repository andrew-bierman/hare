import type { VoiceTransport } from 'agents/voice/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	CALL_DROPPED_MESSAGE,
	type CallEvent,
	callReducer,
	callStatusLabel,
	computeAudioRms,
	createBrowserVoiceAudioInput,
	floatTo16BitPcm,
	ECHO_TAIL_MS,
	formatCallDuration,
	INITIAL_CALL_STATE,
	InterruptibleVoiceTransport,
	PlaybackTracker,
	isCallLive,
	MIC_DENIED_MESSAGE,
	MIC_UNAVAILABLE_MESSAGE,
	prepareCall,
	shouldGateVoiceMic,
	voiceInterruptThreshold,
} from '../src/lib/voice-call'

const LOOK = { shape: 'orb', color: 'teal', temperament: 'calm' } as const
const agentA = {
	agentId: 'agent-a',
	userId: 'user-1',
	agentName: 'Alpha',
	look: { shape: 'orb', color: 'teal', temperament: 'calm' } as const,
}
const agentB = { agentId: 'agent-b', userId: 'user-1', agentName: 'Beta', look: LOOK }

describe('voice call state machine', () => {
	it('moves idle -> requesting-mic -> connecting -> in-call -> idle', () => {
		const requesting = callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA })
		expect(requesting.phase).toBe('requesting-mic')
		expect(requesting.target).toEqual(agentA)
		expect(isCallLive(requesting.phase)).toBe(true)

		const connecting = callReducer(requesting, { type: 'token-issued', token: 'tok-1' })
		expect(connecting.phase).toBe('connecting')
		expect(connecting.token).toBe('tok-1')
		expect(connecting.startedAt).toBeNull()
		expect(isCallLive(connecting.phase)).toBe(true)

		const inCall = callReducer(connecting, {
			type: 'voice-state',
			status: 'listening',
			connected: true,
			error: null,
			now: 1_000,
		})
		expect(inCall.phase).toBe('in-call')
		expect(inCall.startedAt).toBe(1_000)
		expect(isCallLive(inCall.phase)).toBe(true)

		const ended = callReducer(inCall, { type: 'end' })
		expect(ended).toEqual(INITIAL_CALL_STATE)
		expect(isCallLive(ended.phase)).toBe(false)
	})

	it('enforces a single active call at a time', () => {
		const requesting = callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA })
		expect(callReducer(requesting, { type: 'request-mic', target: agentB })).toBe(requesting)

		const connecting = callReducer(requesting, { type: 'token-issued', token: 'tok-1' })
		expect(callReducer(connecting, { type: 'request-mic', target: agentB })).toBe(connecting)

		const inCall = callReducer(connecting, {
			type: 'voice-state',
			status: 'speaking',
			connected: true,
			error: null,
			now: 2_000,
		})
		expect(callReducer(inCall, { type: 'request-mic', target: agentB })).toBe(inCall)
	})

	it('records mic denial and allows calling again afterwards', () => {
		const requesting = callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA })
		const denied = callReducer(requesting, { type: 'mic-denied' })
		expect(denied.phase).toBe('mic-denied')
		expect(denied.error).toBe(MIC_DENIED_MESSAGE)
		expect(isCallLive(denied.phase)).toBe(false)

		const retry = callReducer(denied, { type: 'request-mic', target: agentA })
		expect(retry.phase).toBe('requesting-mic')
		expect(retry.error).toBeNull()
	})

	it('preserves startedAt across in-call status updates', () => {
		const connecting = callReducer(
			callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA }),
			{ type: 'token-issued', token: 'tok-1' },
		)
		const listening = callReducer(connecting, {
			type: 'voice-state',
			status: 'listening',
			connected: true,
			error: null,
			now: 5_000,
		})
		const speaking = callReducer(listening, {
			type: 'voice-state',
			status: 'speaking',
			connected: true,
			error: null,
			now: 9_000,
		})
		expect(speaking.phase).toBe('in-call')
		expect(speaking.startedAt).toBe(5_000)
	})

	it('transitions to dropped or error when the call disconnects or fails', () => {
		const connecting = callReducer(
			callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA }),
			{ type: 'token-issued', token: 'tok-1' },
		)
		const startErr = callReducer(connecting, { type: 'start-failed', message: 'boom' })
		expect(startErr.phase).toBe('error')
		expect(startErr.error).toBe('boom')
		expect(startErr.token).toBeNull()

		const inCall = callReducer(connecting, {
			type: 'voice-state',
			status: 'listening',
			connected: true,
			error: null,
			now: 1_000,
		})
		const dropped = callReducer(inCall, {
			type: 'voice-state',
			status: 'listening',
			connected: false,
			error: null,
			now: 2_000,
		})
		expect(dropped.phase).toBe('dropped')
		expect(dropped.error).toBe(CALL_DROPPED_MESSAGE)
		expect(dropped.token).toBeNull()
		expect(dropped.startedAt).toBeNull()

		const idleErr = callReducer(inCall, {
			type: 'voice-state',
			status: 'idle',
			connected: true,
			error: 'voice failed',
			now: 2_000,
		})
		expect(idleErr.phase).toBe('error')
		expect(idleErr.error).toBe('voice failed')
	})

	it('keeps connecting while the socket reconnects, and fails on an error from the server', () => {
		const connecting = callReducer(
			callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA }),
			{ type: 'token-issued', token: 'tok-1' },
		)
		const failed = { type: 'voice-state', status: 'idle', now: 1_000 } as const
		expect(
			callReducer(connecting, {
				...failed,
				connected: false,
				error: 'Connection lost. Reconnecting...',
			}),
		).toBe(connecting)

		const rejected = callReducer(connecting, {
			...failed,
			connected: true,
			error: 'Voice call was rejected',
		})
		expect(rejected.phase).toBe('error')
		expect(rejected.error).toBe('Voice call was rejected')
	})

	it('ignores events that arrive after the call is over', () => {
		const late: CallEvent[] = [
			{ type: 'mic-denied' },
			{ type: 'token-issued', token: 'late' },
			{ type: 'start-failed', message: 'late' },
			{ type: 'voice-state', status: 'speaking', connected: true, error: null, now: 1 },
			{ type: 'voice-state', status: 'idle', connected: false, error: 'late', now: 1 },
		]
		const requesting = callReducer(INITIAL_CALL_STATE, { type: 'request-mic', target: agentA })
		const failed = callReducer(requesting, { type: 'start-failed', message: 'boom' })
		for (const event of late) {
			expect(callReducer(INITIAL_CALL_STATE, event)).toBe(INITIAL_CALL_STATE)
			expect(callReducer(failed, event)).toBe(failed)
		}
	})

	it('formats call durations and status labels', () => {
		expect(formatCallDuration(-500)).toBe('0:00')
		expect(formatCallDuration(0)).toBe('0:00')
		expect(formatCallDuration(5_400)).toBe('0:05')
		expect(formatCallDuration(65_000)).toBe('1:05')
		expect(formatCallDuration(3_723_000)).toBe('1:02:03')

		expect(
			callStatusLabel({
				phase: 'requesting-mic',
				status: 'idle',
				muted: false,
				agentName: 'Alpha',
			}),
		).toBe('Allow microphone…')
		expect(
			callStatusLabel({ phase: 'connecting', status: 'idle', muted: false, agentName: 'Alpha' }),
		).toBe('Connecting…')
		expect(
			callStatusLabel({ phase: 'in-call', status: 'speaking', muted: true, agentName: 'Alpha' }),
		).toBe('Muted')
		expect(
			callStatusLabel({ phase: 'in-call', status: 'speaking', muted: false, agentName: 'Alpha' }),
		).toBe('Alpha is speaking')
		expect(
			callStatusLabel({ phase: 'in-call', status: 'thinking', muted: false, agentName: 'Alpha' }),
		).toBe('Thinking…')
		expect(
			callStatusLabel({ phase: 'in-call', status: 'listening', muted: false, agentName: 'Alpha' }),
		).toBe('Listening')
	})
})

describe('prepareCall', () => {
	const ok = {
		checkMicrophone: async () => {},
		issueToken: async () => 'tok',
		isCurrent: () => true,
	}

	it('issues a token once the microphone is allowed', async () => {
		expect(await prepareCall(ok)).toEqual({ type: 'token-issued', token: 'tok' })
	})

	it('tells a blocked microphone from a missing or busy one', async () => {
		const failing = (name: string) =>
			prepareCall({
				...ok,
				checkMicrophone: async () => {
					throw new DOMException('no', name)
				},
			})
		expect(await failing('NotAllowedError')).toEqual({ type: 'mic-denied' })
		expect(await failing('NotFoundError')).toEqual({
			type: 'start-failed',
			message: MIC_UNAVAILABLE_MESSAGE,
		})
	})

	it('reports why a token was refused', async () => {
		const issueToken = async () => {
			throw new Error('Agent is paused')
		}
		expect(await prepareCall({ ...ok, issueToken })).toEqual({
			type: 'start-failed',
			message: 'Agent is paused',
		})
	})

	it('asks for no token when the call ended at the microphone prompt', async () => {
		let issued = 0
		const event = await prepareCall({
			...ok,
			issueToken: async () => `tok-${++issued}`,
			isCurrent: () => false,
		})
		expect(event).toBeNull()
		expect(issued).toBe(0)
	})

	it('discards a token or a failure that lands after the call ended', async () => {
		for (const outcome of ['token', 'failure']) {
			let current = true
			const event = await prepareCall({
				...ok,
				issueToken: async () => {
					current = false
					if (outcome === 'failure') throw new Error('late')
					return 'late'
				},
				isCurrent: () => current,
			})
			expect(event).toBeNull()
		}
	})
})

describe('barge-in policy and audio helpers', () => {
	it('disables automatic RMS barge-in threshold unless allowBargeIn is enabled', () => {
		expect(voiceInterruptThreshold(false)).toBe(Number.POSITIVE_INFINITY)
		expect(voiceInterruptThreshold(true)).toBeUndefined()
	})

	it('gates the microphone only while speech is audible and barge-in is disabled', () => {
		expect(shouldGateVoiceMic({ allowBargeIn: false, playing: true })).toBe(true)
		expect(shouldGateVoiceMic({ allowBargeIn: true, playing: true })).toBe(false)
		expect(shouldGateVoiceMic({ allowBargeIn: false, playing: false })).toBe(false)
	})

	it('computes RMS and clamped 16-bit little-endian PCM', () => {
		expect(computeAudioRms(new Float32Array(0))).toBe(0)
		expect(computeAudioRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5)

		const pcm = floatTo16BitPcm(new Float32Array([-2, -1, 0, 1, 2]))
		const view = new DataView(pcm)
		expect(view.byteLength).toBe(10)
		expect(view.getInt16(0, true)).toBe(-32_768)
		expect(view.getInt16(2, true)).toBe(-32_768)
		expect(view.getInt16(4, true)).toBe(0)
		expect(view.getInt16(6, true)).toBe(32_767)
		expect(view.getInt16(8, true)).toBe(32_767)
	})
})

describe('InterruptibleVoiceTransport', () => {
	function makeFakeTransport(connected: boolean) {
		const sentJson: Record<string, unknown>[] = []
		const sentBinary: ArrayBuffer[] = []
		const inner: VoiceTransport = {
			get connected() {
				return connected
			},
			onopen: null,
			onclose: null,
			onerror: null,
			onmessage: null,
			sendJSON: (data) => sentJson.push(data),
			sendBinary: (data) => sentBinary.push(data),
			connect: vi.fn(),
			disconnect: vi.fn(),
		}
		return { inner, sentJson, sentBinary }
	}

	it('sends interrupt and dispatches local playback_interrupt when connected', () => {
		const { inner, sentJson } = makeFakeTransport(true)
		const transport = new InterruptibleVoiceTransport(
			inner,
			new PlaybackTracker({ onChange: () => {} }),
		)
		const received: unknown[] = []
		transport.onmessage = (data) => received.push(data)

		expect(transport.interrupt()).toBe(true)
		expect(sentJson).toEqual([{ type: 'interrupt' }])
		expect(received).toEqual([JSON.stringify({ type: 'playback_interrupt' })])
	})

	it('is a no-op when disconnected', () => {
		const { inner, sentJson } = makeFakeTransport(false)
		const transport = new InterruptibleVoiceTransport(
			inner,
			new PlaybackTracker({ onChange: () => {} }),
		)
		const received: unknown[] = []
		transport.onmessage = (data) => received.push(data)

		expect(transport.interrupt()).toBe(false)
		expect(sentJson).toEqual([])
		expect(received).toEqual([])
	})
})

describe('PlaybackTracker', () => {
	const config = JSON.stringify({ type: 'audio_config', format: 'pcm16', sampleRate: 24_000 })
	const oneSecond = () => new ArrayBuffer(48_000)

	afterEach(() => {
		vi.useRealTimers()
	})

	it('stays playing until the audio it was sent has run out, plus the echo tail', async () => {
		vi.useFakeTimers()
		const changes: boolean[] = []
		const tracker = new PlaybackTracker({ onChange: (playing) => changes.push(playing) })
		tracker.receive(config)
		tracker.receive(oneSecond())
		tracker.receive(oneSecond())
		// The server says it is listening as soon as it has sent the audio; that changes nothing.
		tracker.receive(JSON.stringify({ type: 'status', status: 'listening' }))
		await vi.advanceTimersByTimeAsync(2_000)
		expect(tracker.playing).toBe(true)
		await vi.advanceTimersByTimeAsync(ECHO_TAIL_MS)
		expect(tracker.playing).toBe(false)
		expect(changes).toEqual([true, false])
	})

	it('measures compressed audio by decoding it', async () => {
		vi.useFakeTimers()
		const tracker = new PlaybackTracker({
			onChange: () => {},
			decodeSeconds: () => Promise.resolve(2),
		})
		tracker.receive(new ArrayBuffer(10))
		await vi.advanceTimersByTimeAsync(1_900)
		expect(tracker.playing).toBe(true)
		await vi.advanceTimersByTimeAsync(100 + ECHO_TAIL_MS)
		expect(tracker.playing).toBe(false)
	})

	it('stops when playback is cut off, but not for a late transcript', () => {
		const tracker = new PlaybackTracker({ onChange: () => {} })
		tracker.receive(config)
		tracker.receive(oneSecond())
		tracker.receive(JSON.stringify({ type: 'transcript', role: 'user', text: 'a', late: true }))
		expect(tracker.playing).toBe(true)
		tracker.receive(JSON.stringify({ type: 'playback_interrupt' }))
		expect(tracker.playing).toBe(false)
	})

	it('keeps a late transcript from the client, which would cut the reply off', () => {
		let fromServer: ((data: string) => void) | null = null
		const inner = {
			connected: true,
			set onmessage(handler: (data: string) => void) {
				fromServer = handler
			},
		} as unknown as VoiceTransport
		const transport = new InterruptibleVoiceTransport(
			inner,
			new PlaybackTracker({ onChange: () => {} }),
		)
		const received: unknown[] = []
		transport.onmessage = (data) => received.push(data)
		fromServer!(JSON.stringify({ type: 'transcript', role: 'user', text: 'a', late: true }))
		expect(received).toEqual([JSON.stringify({ type: 'transcript_interim', text: '' })])
	})
})

describe('createBrowserVoiceAudioInput', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	function installMockAudioBrowser(options?: {
		holdGetUserMedia?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>
	}) {
		const trackStop = vi.fn()
		const track = {
			stop: trackStop,
			label: 'USB microphone',
			getSettings: () => ({ deviceId: 'usb-mic-1' }),
		}
		const fakeStream = {
			getTracks: () => [track],
			getAudioTracks: () => [track],
		} as unknown as MediaStream
		const getUserMedia = vi.fn(
			options?.holdGetUserMedia ??
				((_constraints?: MediaStreamConstraints) => Promise.resolve(fakeStream)),
		)
		const disconnect = vi.fn()
		const connect = vi.fn()
		const close = vi.fn(() => Promise.resolve())
		const addModule = vi.fn(() => Promise.resolve())
		let workletOnMessage: ((event: MessageEvent) => void) | null = null

		class MockAudioContext {
			state = 'running'
			destination = {}
			audioWorklet = { addModule }
			resume = vi.fn(() => Promise.resolve())
			createMediaStreamSource = vi.fn(() => ({ connect, disconnect }))
			createGain = vi.fn(() => ({ gain: { value: 1 }, connect, disconnect }))
			close = close
		}

		class MockAudioWorkletNode {
			port = {
				get onmessage() {
					return workletOnMessage
				},
				set onmessage(fn: ((event: MessageEvent) => void) | null) {
					workletOnMessage = fn
				},
			}
			connect = connect
			disconnect = disconnect
		}

		vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
		vi.stubGlobal('AudioContext', MockAudioContext)
		vi.stubGlobal('AudioWorkletNode', MockAudioWorkletNode)
		const createObjectURL = vi.fn(() => 'blob:mock-worklet')
		const revokeObjectURL = vi.fn()
		vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })

		return {
			fakeStream,
			getUserMedia,
			trackStop,
			close,
			addModule,
			revokeObjectURL,
			emitSamples(samples: Float32Array) {
				workletOnMessage?.({ data: { type: 'audio', samples } } as MessageEvent)
			},
		}
	}

	it('honors selected deviceId and gates mic PCM while shouldGate returns true', async () => {
		const mock = installMockAudioBrowser()
		let gated = true
		const audioData: ArrayBuffer[] = []
		const audioLevels: number[] = []
		const onDevice = vi.fn()
		const input = createBrowserVoiceAudioInput({
			getDeviceId: () => 'usb-mic-1',
			onDevice,
			shouldGate: () => gated,
		})
		input.onAudioData = (pcm) => audioData.push(pcm)
		input.onAudioLevel = (rms) => audioLevels.push(rms)

		await input.start()
		expect(mock.getUserMedia).toHaveBeenCalledTimes(1)
		const audioConstraints = mock.getUserMedia.mock.calls[0]?.[0]?.audio
		expect(audioConstraints).toMatchObject({ deviceId: { ideal: 'usb-mic-1' } })
		expect(onDevice).toHaveBeenCalledWith({ deviceId: 'usb-mic-1', label: 'USB microphone' })
		expect(mock.revokeObjectURL).toHaveBeenCalledWith('blob:mock-worklet')

		// While agent is speaking (gated), suppress PCM and emit 0 RMS.
		mock.emitSamples(new Float32Array([0.4, -0.4, 0.4, -0.4]))
		expect(audioData).toHaveLength(0)
		expect(audioLevels).toEqual([0])

		// Once agent stops speaking or user clicks Interrupt, audio resumes immediately.
		gated = false
		mock.emitSamples(new Float32Array([0.5, -0.5, 0.5, -0.5]))
		expect(audioData).toHaveLength(1)
		expect(audioData[0]?.byteLength).toBe(8)
		expect(audioLevels).toHaveLength(2)
		expect(audioLevels[1]).toBeCloseTo(0.5, 5)

		input.stop()
		expect(mock.trackStop).toHaveBeenCalledTimes(1)
		expect(mock.close).toHaveBeenCalledTimes(1)
	})

	it('stops newly acquired tracks if stop() is called while getUserMedia is pending', async () => {
		let resolveStream!: (stream: MediaStream) => void
		const pending = new Promise<MediaStream>((resolve) => {
			resolveStream = resolve
		})
		const mock = installMockAudioBrowser({ holdGetUserMedia: () => pending })
		const input = createBrowserVoiceAudioInput({ shouldGate: () => false })

		const starting = input.start()
		input.stop()
		resolveStream(mock.fakeStream)
		await starting

		expect(mock.trackStop).toHaveBeenCalledTimes(1)
		expect(mock.addModule).not.toHaveBeenCalled()
	})
})
