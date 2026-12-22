// Shared service-binding runner used by both `/api/v1` and `/mcp`.
import { env } from 'cloudflare:workers'
import { OperationError, type OperationErrorStatus, type RunAgentResult } from '@hare/core'

const INTERNAL_RUN_URL = 'https://hare-agents.internal/internal/runs'

const ERROR_STATUS_MAP: Partial<Record<number, OperationErrorStatus>> = {
	400: 'BAD_REQUEST',
	401: 'UNAUTHORIZED',
	402: 'PAYMENT_REQUIRED',
	403: 'FORBIDDEN',
	404: 'NOT_FOUND',
	409: 'CONFLICT',
	429: 'TOO_MANY_REQUESTS',
}

export async function runAgentViaBinding(input: {
	orgId: string
	agentId: string
	userId: string
	prompt: string
	thread?: 'isolated' | 'main'
	idempotencyKey?: string
}): Promise<RunAgentResult> {
	const response = await env.HARE_AGENTS.fetch(
		new Request(INTERNAL_RUN_URL, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input),
		}),
	)
	if (!response.ok) {
		let message = 'Agent run failed.'
		try {
			const body = (await response.json()) as { message?: unknown }
			if (typeof body.message === 'string' && body.message) message = body.message
		} catch {
			// keep default message
		}
		throw new OperationError(ERROR_STATUS_MAP[response.status] ?? 'BAD_REQUEST', message)
	}
	return (await response.json()) as RunAgentResult
}
