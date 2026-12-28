// Pure state machine and display helpers for the non-blocking voice call.

export type CallPhase =
	'idle' | 'requesting-mic' | 'mic-denied' | 'connecting' | 'in-call' | 'dropped' | 'error'

export type VoiceAgentStatus = 'idle' | 'listening' | 'thinking' | 'speaking'

export interface ActiveCallTarget {
	agentId: string
	userId: string
	agentName: string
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
