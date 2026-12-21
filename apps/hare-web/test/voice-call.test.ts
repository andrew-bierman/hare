import { describe, expect, it } from 'vitest'
import {
	CALL_DROPPED_MESSAGE,
	callReducer,
	callStatusLabel,
	formatCallDuration,
	INITIAL_CALL_STATE,
	isCallLive,
	MIC_DENIED_MESSAGE,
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
