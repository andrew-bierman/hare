import { API_CHANNEL } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import { ByokError } from '../src/byok'
import {
	API_EVENT_CHANNEL,
	AgentUnavailableError,
	RUN_STOPPED,
	SpendRefusedError,
	runRefusalOf,
	turnOriginFor,
} from '../src/hare-chat-errors'

describe('hare-chat-errors', () => {
	it('constructs AgentUnavailableError with default and explicit HTTP statuses', () => {
		const def = new AgentUnavailableError('No active version')
		expect(def.name).toBe('AgentUnavailableError')
		expect(def.status).toBe('BAD_REQUEST')
		expect(def.message).toBe('No active version')

		const notFound = new AgentUnavailableError('Unknown agent', 'NOT_FOUND')
		expect(notFound.status).toBe('NOT_FOUND')
	})

	it('maps SpendRefusedError suspension codes to FORBIDDEN and cap/balance codes to BAD_REQUEST', () => {
		const orgSuspended = new SpendRefusedError({
			code: 'org_suspended',
			message: 'This organization is suspended.',
		})
		expect(orgSuspended.name).toBe('SpendRefusedError')
		expect(orgSuspended.status).toBe('FORBIDDEN')
		expect(orgSuspended.code).toBe('org_suspended')

		const agentSuspended = new SpendRefusedError({
			code: 'agent_suspended',
			message: 'This agent is paused.',
		})
		expect(agentSuspended.status).toBe('FORBIDDEN')

		const noBalance = new SpendRefusedError({
			code: 'no_balance',
			message: 'Insufficient balance.',
		})
		expect(noBalance.status).toBe('BAD_REQUEST')
		expect(noBalance.code).toBe('no_balance')
	})

	it('classifies turn origins across API, event channels, non-interactive triggers, voice, and chat', () => {
		expect(turnOriginFor({ channel: API_CHANNEL })).toBe('api')
		expect(turnOriginFor({ channel: API_CHANNEL, trigger: 'scheduled' })).toBe('api')
		expect(turnOriginFor({ channel: API_EVENT_CHANNEL })).toBe('event')
		expect(turnOriginFor({ trigger: 'scheduled' })).toBe('event')
		expect(turnOriginFor({ trigger: 'submission' })).toBe('event')
		expect(turnOriginFor({ trigger: 'agent-tool' })).toBe('event')
		expect(turnOriginFor({ channel: 'voice:1', voiceChannel: 'voice:1' })).toBe('user')
		expect(turnOriginFor({ channel: 'main' })).toBe('user')
		expect(turnOriginFor({})).toBe('user')
	})

	it('extracts structured RunRefusal outcomes for known error types and undefined otherwise', () => {
		const spend = new SpendRefusedError({ code: 'org_cap', message: 'Daily org cap reached.' })
		expect(runRefusalOf(spend)).toEqual({
			kind: 'refused',
			code: 'org_cap',
			message: 'Daily org cap reached.',
		})

		const unavailable = new AgentUnavailableError('Agent busy', 'CONFLICT')
		expect(runRefusalOf(unavailable)).toEqual({
			kind: 'unavailable',
			status: 'CONFLICT',
			message: 'Agent busy',
		})

		const byok = new ByokError('openai', 'missing')
		expect(runRefusalOf(byok)).toEqual({
			kind: 'unavailable',
			status: 'BAD_REQUEST',
			message: byok.message,
		})

		expect(runRefusalOf(new Error('unexpected failure'))).toBeUndefined()
		expect(runRefusalOf('raw string')).toBeUndefined()
		expect(runRefusalOf(null)).toBeUndefined()
	})

	it('exposes the canonical RUN_STOPPED refusal payload', () => {
		expect(RUN_STOPPED).toEqual({
			ok: false,
			kind: 'unavailable',
			status: 'BAD_REQUEST',
			message: 'This run was stopped.',
		})
	})
})
