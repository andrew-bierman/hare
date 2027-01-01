import type { Refusal } from '@hare/data'
import { API_CHANNEL, type TurnOrigin } from '@hare/kit'
import { ByokError } from './byok'

export const API_EVENT_CHANNEL = 'api-event'

export type AgentUnavailableStatus = 'NOT_FOUND' | 'FORBIDDEN' | 'BAD_REQUEST' | 'CONFLICT'

/** A turn the agent may not run: unknown agent, no saved version, or the agent or its org suspended. */
export class AgentUnavailableError extends Error {
	override name = 'AgentUnavailableError'
	readonly status: AgentUnavailableStatus
	constructor(message: string, status: AgentUnavailableStatus = 'BAD_REQUEST') {
		super(message)
		this.status = status
	}
}

/** The ledger refused the turn: suspended, out of credits, or a daily cap reached. The message is the notice. */
export class SpendRefusedError extends AgentUnavailableError {
	override name = 'SpendRefusedError'
	readonly code: Refusal['code']
	constructor(refusal: Refusal) {
		super(
			refusal.message,
			refusal.code === 'org_suspended' ||
				refusal.code === 'agent_suspended' ||
				refusal.code === 'agent_archived'
				? 'FORBIDDEN'
				: 'BAD_REQUEST',
		)
		this.code = refusal.code
	}
}

/**
 * Classifies whether a turn was started directly by a user (typed or spoken), by an API/MCP run,
 * or by a non-interactive trigger (schedule, submission, sub-agent tool call).
 */
export function turnOriginFor(input: {
	trigger?: string
	channel?: string
	voiceChannel?: string
}): TurnOrigin {
	if (input.channel === API_CHANNEL) {
		return 'api'
	}
	if (input.channel === API_EVENT_CHANNEL) return 'event'
	if (
		input.trigger === 'scheduled' ||
		input.trigger === 'submission' ||
		input.trigger === 'agent-tool'
	) {
		return 'event'
	}
	if (input.channel && input.voiceChannel && input.channel === input.voiceChannel) {
		return 'user'
	}
	return 'user'
}

/** Why an API run was refused before any model call. */
export type RunRefusal =
	| { kind: 'refused'; code: Refusal['code']; message: string }
	| { kind: 'unavailable'; status: AgentUnavailableStatus; message: string }

/** What an API run returns over RPC. */
export type AgentRunOutcome =
	| {
			ok: true
			result: {
				requestId: string
				status: string
				text: string
				outputJson: string | null
				model: string | null
				answeredBy: string | null
				fallback: boolean
				costMicroUsd: number
			}
	  }
	| ({ ok: false } & RunRefusal)

/** The refusal an error stands for, or undefined for an unexpected failure. */
export function runRefusalOf(error: unknown): RunRefusal | undefined {
	if (error instanceof SpendRefusedError)
		return { kind: 'refused', code: error.code, message: error.message }
	if (error instanceof AgentUnavailableError)
		return { kind: 'unavailable', status: error.status, message: error.message }
	if (error instanceof ByokError)
		return { kind: 'unavailable', status: 'BAD_REQUEST', message: error.message }
	return undefined
}

/** Set in an isolated run's instance once the run is stopped. */
export const RUN_STOPPED_KEY = 'hare:run-stopped'
export const RUN_STOPPED: AgentRunOutcome = {
	ok: false,
	kind: 'unavailable',
	status: 'BAD_REQUEST',
	message: 'This run was stopped.',
}
