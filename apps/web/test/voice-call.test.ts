import { describe, expect, it } from 'vitest'
import {
	CALL_DROPPED_MESSAGE,
	type CallEvent,
	callReducer,
	callStatusLabel,
	formatCallDuration,
	INITIAL_CALL_STATE,
	isCallLive,
	MIC_DENIED_MESSAGE,
	MIC_UNAVAILABLE_MESSAGE,
	prepareCall,
} from '../src/lib/voice-call'

const agentA = { agentId: 'agent-a', userId: 'user-1', agentName: 'Alpha' }
const agentB = { agentId: 'agent-b', userId: 'user-1', agentName: 'Beta' }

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
