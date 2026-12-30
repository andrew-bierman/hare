// Pure state machine, audio-gating helpers, and display helpers for the non-blocking voice call.
import type { VoiceAudioInput, VoiceTransport } from 'agents/voice/react'

export type CallPhase =
	'idle' | 'requesting-mic' | 'mic-denied' | 'connecting' | 'in-call' | 'dropped' | 'error'

export type VoiceAgentStatus = 'idle' | 'listening' | 'thinking' | 'speaking'

export interface ActiveCallTarget {
	agentId: string
	userId: string
	agentName: string
	/** Matches the agent's `voice.live.vad.interruptOnSpeech` setting; defaults to `false`. */
	allowBargeIn?: boolean
}

export interface CallState {
	phase: CallPhase
	target: ActiveCallTarget | null
	token: string | null
	/** Epoch ms when the call transitioned to `in-call`; null otherwise. */
	startedAt: number | null
	error: string | null
}

export type CallEvent =
	| { type: 'request-mic'; target: ActiveCallTarget }
	| { type: 'mic-denied' }
	| { type: 'token-issued'; token: string }
	| { type: 'start-failed'; message: string }
	| {
			type: 'voice-state'
			status: VoiceAgentStatus
			connected: boolean
			error: string | null
			now: number
	  }
	| { type: 'end' }

export const INITIAL_CALL_STATE: CallState = {
	phase: 'idle',
	target: null,
	token: null,
	startedAt: null,
	error: null,
}

export const MIC_DENIED_MESSAGE =
	'Microphone access is blocked. Allow the microphone for this site in your browser settings, then call again.'
export const MIC_UNAVAILABLE_MESSAGE =
	'No working microphone was found. Connect one, or close the app that is using it, then call again.'
export const CONNECT_TIMEOUT_MESSAGE =
	'The call could not connect. Check your connection and try again.'
export const CALL_DROPPED_MESSAGE = 'Call dropped. Everything said so far is in the thread.'

export function isCallLive(phase: CallPhase): boolean {
	return phase === 'requesting-mic' || phase === 'connecting' || phase === 'in-call'
}

export function callReducer(state: CallState, event: CallEvent): CallState {
	switch (event.type) {
		case 'request-mic':
			// Enforce single active call: ignore requests while a call is already live.
			if (isCallLive(state.phase)) return state
			return {
				phase: 'requesting-mic',
				target: event.target,
				token: null,
				startedAt: null,
				error: null,
			}
		case 'mic-denied':
			if (state.phase !== 'requesting-mic') return state
			return {
				...state,
				phase: 'mic-denied',
				token: null,
				startedAt: null,
				error: MIC_DENIED_MESSAGE,
			}
		case 'token-issued':
			if (state.phase !== 'requesting-mic') return state
			return {
				...state,
				phase: 'connecting',
				token: event.token,
				startedAt: null,
				error: null,
			}
		case 'start-failed':
			if (state.phase !== 'requesting-mic' && state.phase !== 'connecting') return state
			return {
				phase: 'error',
				target: state.target,
				token: null,
				startedAt: null,
				error: event.message,
			}
		case 'voice-state':
			if (state.phase === 'connecting') {
				if (event.status !== 'idle') {
					return {
						...state,
						phase: 'in-call',
						startedAt: state.startedAt ?? event.now,
						error: null,
					}
				}
				// While the socket is down the client is reconnecting and restarts the call itself.
				if (event.error && event.connected) {
					return {
						phase: 'error',
						target: state.target,
						token: null,
						startedAt: null,
						error: event.error,
					}
				}
				return state
			}
			if (state.phase !== 'in-call') return state
			if (!event.connected) {
				return {
					phase: 'dropped',
					target: state.target,
					token: null,
					startedAt: null,
					error: CALL_DROPPED_MESSAGE,
				}
			}
			if (event.status === 'idle') {
				return {
					phase: event.error ? 'error' : 'dropped',
					target: state.target,
					token: null,
					startedAt: null,
					error: event.error ?? CALL_DROPPED_MESSAGE,
				}
			}
			return state
		case 'end':
			return INITIAL_CALL_STATE
	}
}

/**
 * Checks the microphone, then gets a connect token, and returns the event that
 * moves the call on. Returns null once `isCurrent` is false: the user ended the
 * call while a step was pending, and may have started another that this result
 * must not reach.
 */
export async function prepareCall(options: {
	checkMicrophone: () => Promise<void>
	issueToken: () => Promise<string>
	isCurrent: () => boolean
}): Promise<Extract<CallEvent, { type: 'mic-denied' | 'token-issued' | 'start-failed' }> | null> {
	const { checkMicrophone, issueToken, isCurrent } = options
	try {
		await checkMicrophone()
	} catch (error) {
		if (!isCurrent()) return null
		const blocked =
			error instanceof DOMException &&
			(error.name === 'NotAllowedError' || error.name === 'SecurityError')
		return blocked
			? { type: 'mic-denied' }
			: { type: 'start-failed', message: MIC_UNAVAILABLE_MESSAGE }
	}
	if (!isCurrent()) return null
	try {
		const token = await issueToken()
		return isCurrent() ? { type: 'token-issued', token } : null
	} catch (error) {
		if (!isCurrent()) return null
		return {
			type: 'start-failed',
			message: error instanceof Error ? error.message : 'Could not start call',
		}
	}
}

export function formatCallDuration(elapsedMs: number): string {
	const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
	const hours = Math.floor(totalSeconds / 3600)
	const minutes = Math.floor((totalSeconds % 3600) / 60)
	const seconds = totalSeconds % 60
	const paddedSeconds = String(seconds).padStart(2, '0')
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`
	}
	return `${minutes}:${paddedSeconds}`
}

export function callStatusLabel(options: {
	phase: CallPhase
	status: VoiceAgentStatus
	muted: boolean
	agentName: string
}): string {
	const { phase, status, muted, agentName } = options
	if (phase === 'requesting-mic') return 'Allow microphone…'
	if (phase === 'connecting') return 'Connecting…'
	if (muted) return 'Muted'
	if (status === 'speaking') return `${agentName} is speaking`
	if (status === 'thinking') return 'Thinking…'
	return 'Listening'
}

/**
 * Returns the `VoiceClient` RMS interrupt threshold for the call's barge-in policy.
 * When automatic barge-in is disabled, `Infinity` prevents client-side RMS detection
 * from cutting off agent playback on speaker bleed or ambient noise.
 */
export function voiceInterruptThreshold(allowBargeIn: boolean): number | undefined {
	return allowBargeIn ? undefined : Number.POSITIVE_INFINITY
}

/**
 * Half-duplex microphone gating while the agent is speaking. Suppresses mic audio when
 * automatic barge-in is disabled unless the user has explicitly triggered manual interrupt.
 */
export function shouldGateVoiceMic(options: {
	allowBargeIn: boolean
	status: VoiceAgentStatus
	manuallyInterrupted: boolean
}): boolean {
	return !options.allowBargeIn && options.status === 'speaking' && !options.manuallyInterrupted
}

export function computeAudioRms(samples: Float32Array): number {
	if (samples.length === 0) return 0
	let sum = 0
	for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
	return Math.sqrt(sum / samples.length)
}

export function floatTo16BitPcm(samples: Float32Array): ArrayBuffer {
	const buffer = new ArrayBuffer(samples.length * 2)
	const view = new DataView(buffer)
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]))
		view.setInt16(i * 2, clamped < 0 ? clamped * 32_768 : clamped * 32_767, true)
	}
	return buffer
}

/**
 * Wraps a `VoiceTransport` so an explicit user-initiated `interrupt()` sends `{ type: 'interrupt' }`
 * to the server and immediately delivers a local `playback_interrupt` signal to stop buffered
 * WebAudio playback without waiting for a server echo (covering both live/dual and pipeline modes).
 */
export class InterruptibleVoiceTransport implements VoiceTransport {
	#inner: VoiceTransport

	constructor(inner: VoiceTransport) {
		this.#inner = inner
	}

	get connected(): boolean {
		return this.#inner.connected
	}

	get onopen() {
		return this.#inner.onopen
	}

	set onopen(handler: VoiceTransport['onopen']) {
		this.#inner.onopen = handler
	}

	get onclose() {
		return this.#inner.onclose
	}

	set onclose(handler: VoiceTransport['onclose']) {
		this.#inner.onclose = handler
	}

	get onerror() {
		return this.#inner.onerror
	}

	set onerror(handler: VoiceTransport['onerror']) {
		this.#inner.onerror = handler
	}

	get onmessage() {
		return this.#inner.onmessage
	}

	set onmessage(handler: VoiceTransport['onmessage']) {
		this.#inner.onmessage = handler
	}

	sendJSON(data: Record<string, unknown>): void {
		this.#inner.sendJSON(data)
	}

	sendBinary(data: ArrayBuffer): void {
		this.#inner.sendBinary(data)
	}

	connect(): void {
		this.#inner.connect()
	}

	disconnect(): void {
		this.#inner.disconnect()
	}

	interrupt(): boolean {
		if (!this.#inner.connected) return false
		this.#inner.sendJSON({ type: 'interrupt' })
		this.#inner.onmessage?.(JSON.stringify({ type: 'playback_interrupt' }))
		return true
	}
}

const CAPTURE_WORKLET_PROCESSOR = `
class HareVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.ratio = sampleRate / 16000;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channelData = input[0];
    for (let i = 0; i < channelData.length; i += this.ratio) {
      const idx = Math.floor(i);
      const frac = i - idx;
      if (idx + 1 < channelData.length) {
        this.buffer.push(channelData[idx] * (1 - frac) + channelData[idx + 1] * frac);
      } else if (idx < channelData.length) {
        this.buffer.push(channelData[idx]);
      }
    }
    if (this.buffer.length >= 1600) {
      const chunk = new Float32Array(this.buffer);
      this.port.postMessage({ type: 'audio', samples: chunk }, [chunk.buffer]);
      this.buffer = [];
    }
    return true;
  }
}
registerProcessor('hare-voice-capture-processor', HareVoiceCaptureProcessor);
`

export type CaptureDevice = { deviceId: string | undefined; label: string }

export interface BrowserVoiceAudioInputOptions {
	getDeviceId?: () => string | undefined
	/** Told which microphone the browser opened, which may not be the one asked for. */
	onDevice?: (device: CaptureDevice) => void
	shouldGate: () => boolean
}

/**
 * Browser microphone capture implementing `VoiceAudioInput` with selected `deviceId` support
 * and half-duplex gating while the agent is speaking (when automatic barge-in is disabled).
 */
export function createBrowserVoiceAudioInput(
	options: BrowserVoiceAudioInputOptions,
): VoiceAudioInput {
	let generation = 0
	let stream: MediaStream | null = null
	let audioContext: AudioContext | null = null
	let sourceNode: MediaStreamAudioSourceNode | null = null
	let workletNode: AudioWorkletNode | null = null
	let silenceGain: GainNode | null = null

	const cleanup = () => {
		if (workletNode) {
			workletNode.port.onmessage = null
			workletNode.disconnect()
			workletNode = null
		}
		if (sourceNode) {
			sourceNode.disconnect()
			sourceNode = null
		}
		if (silenceGain) {
			silenceGain.disconnect()
			silenceGain = null
		}
		if (stream) {
			for (const track of stream.getTracks()) track.stop()
			stream = null
		}
		if (audioContext) {
			void audioContext.close().catch(() => {})
			audioContext = null
		}
	}

	const input: VoiceAudioInput = {
		onAudioLevel: null,
		onAudioData: null,

		async start() {
			const myGen = ++generation
			const deviceId = options.getDeviceId?.()
			const constraints: MediaTrackConstraints = {
				...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
				sampleRate: { ideal: 48_000 },
				channelCount: 1,
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
			}
			const nextStream = await navigator.mediaDevices.getUserMedia({ audio: constraints })
			if (myGen !== generation) {
				for (const track of nextStream.getTracks()) track.stop()
				return
			}
			stream = nextStream
			const [track] = nextStream.getAudioTracks()
			if (track) options.onDevice?.({ deviceId: track.getSettings().deviceId, label: track.label })

			const ctx = new AudioContext({ sampleRate: 48_000 })
			audioContext = ctx
			try {
				if (ctx.state === 'suspended') await ctx.resume()
				if (myGen !== generation) {
					cleanup()
					return
				}
				const blob = new Blob([CAPTURE_WORKLET_PROCESSOR], { type: 'application/javascript' })
				const workletUrl = URL.createObjectURL(blob)
				try {
					await ctx.audioWorklet.addModule(workletUrl)
				} finally {
					URL.revokeObjectURL(workletUrl)
				}
				if (myGen !== generation) {
					cleanup()
					return
				}

				const source = ctx.createMediaStreamSource(nextStream)
				const worklet = new AudioWorkletNode(ctx, 'hare-voice-capture-processor')
				const gain = ctx.createGain()
				gain.gain.value = 0
				sourceNode = source
				workletNode = worklet
				silenceGain = gain

				worklet.port.onmessage = (
					event: MessageEvent<{ type?: string; samples?: Float32Array }>,
				) => {
					if (event.data?.type !== 'audio' || !(event.data.samples instanceof Float32Array)) return
					if (options.shouldGate()) {
						input.onAudioLevel?.(0)
						return
					}
					const samples = event.data.samples
					input.onAudioData?.(floatTo16BitPcm(samples))
					input.onAudioLevel?.(computeAudioRms(samples))
				}

				source.connect(worklet)
				worklet.connect(gain)
				gain.connect(ctx.destination)
			} catch (error) {
				cleanup()
				throw error
			}
		},

		stop() {
			generation++
			cleanup()
		},
	}

	return input
}

/** Maps a live voice call's phase and agent status to the corresponding Persona animation state. */
export function voiceStatusToPersonaState(options: {
	phase: CallState['phase']
	status: VoiceAgentStatus
	muted: boolean
}): 'idle' | 'listening' | 'thinking' | 'speaking' | 'asleep' {
	switch (options.phase) {
		case 'requesting-mic':
		case 'connecting':
			return 'thinking'
		case 'in-call':
			if (options.muted) return 'asleep'
			return options.status
		case 'idle':
		case 'mic-denied':
		case 'dropped':
		case 'error':
			return 'asleep'
	}
}
