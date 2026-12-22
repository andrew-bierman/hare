// Shared service-binding runner used by both `/api/v1` and `/mcp` via Workers RPC.
import { env } from 'cloudflare:workers'
import { OperationError, type RunAgentResult } from '@hare/core'

export async function runAgentViaBinding(input: {
	orgId: string
	agentId: string
	userId: string
	prompt: string
	thread?: 'isolated' | 'main'
	idempotencyKey?: string
}): Promise<RunAgentResult> {
	const response = await env.HARE_AGENTS.runAgent(input)
	if (!response.ok) {
		throw new OperationError(response.status, response.message)
	}
	const { outputJson, ...rest } = response.result
	return {
		...rest,
		output: outputJson !== null ? (JSON.parse(outputJson) as unknown) : null,
	}
}
