// What a failed connect-token fetch means, as the chat page shows it. The token is fetched
// before the socket opens, so a refusal here used to surface as one generic "Try again"
// that could never succeed (no credit, a paused agent, a reached cap).
import { REFUSALS, refusalFromMessage } from '@hare/data/refusals'
import { ApiError } from './api-client'

export type ConnectErrorAction = 'usage' | 'retry' | 'none'

export interface ConnectErrorView {
	title: string
	description: string
	/** `usage` links to Usage, `retry` re-runs the fetch, `none` offers neither. */
	action: ConnectErrorAction
	/** Raw server message, shown only in development. */
	detail?: string
}

function statusOf(error: unknown): number | undefined {
	if (error instanceof ApiError) return error.status
	if (typeof error === 'object' && error !== null && 'status' in error) {
		const status = (error as { status?: unknown }).status
		if (typeof status === 'number') return status
	}
	return undefined
}

function messageOf(error: unknown): string | undefined {
	if (error instanceof Error && error.message) return error.message
	if (typeof error === 'string' && error) return error
	return undefined
}

/**
 * Maps a connect-token failure to accurate, actionable copy. Refusals that retrying cannot
 * fix (no credit, paused/suspended, a reached cap) get no Retry; transient ones do.
 */
export function describeConnectError(
	error: unknown,
	options?: { dev?: boolean },
): ConnectErrorView {
	const message = messageOf(error)
	const status = statusOf(error)
	const refusal = refusalFromMessage(message)
	const detail = options?.dev && message ? message : undefined

	if (status === 402 || refusal === 'no_balance') {
		return {
			title: 'Out of credit',
			description:
				'This organization is out of credit, so new messages can’t be sent. Add credit to keep chatting.',
			action: 'usage',
			detail,
		}
	}
	if (refusal === 'org_cap' || refusal === 'agent_cap') {
		return {
			title: 'Daily spend cap reached',
			description: REFUSALS[refusal],
			action: 'usage',
			detail,
		}
	}
	if (refusal === 'agent_suspended') {
		return {
			title: 'This agent is paused',
			description: 'Resume the agent to carry on where the conversation stopped.',
			action: 'none',
			detail,
		}
	}
	if (refusal === 'agent_archived') {
		return {
			title: 'This agent is archived',
			description: 'Restore the agent to carry on where the conversation stopped.',
			action: 'none',
			detail,
		}
	}
	if (refusal === 'org_suspended') {
		return {
			title: 'This organization is suspended',
			description: 'An owner or manager of this organization can resume it.',
			action: 'none',
			detail,
		}
	}
	if (status === 403) {
		return {
			title: 'This agent is paused',
			description: 'Resume the agent to carry on where the conversation stopped.',
			action: 'none',
			detail,
		}
	}
	if (status === 404) {
		return {
			title: 'No such agent',
			description: 'This agent is not in this organization, or it was removed.',
			action: 'none',
			detail,
		}
	}
	if (status === 429) {
		return {
			title: 'Too many requests',
			description: 'Too many requests right now. Try again in a moment.',
			action: 'retry',
			detail,
		}
	}
	if (status !== undefined && status >= 500) {
		return {
			title: 'Could not open this chat',
			description: 'Hare is briefly unavailable. Try again in a moment.',
			action: 'retry',
			detail,
		}
	}
	return {
		title: 'Could not open this chat',
		description: 'Try again in a moment.',
		action: 'retry',
		detail,
	}
}
