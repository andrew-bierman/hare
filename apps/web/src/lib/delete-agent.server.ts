// Destroys every member's Durable Object instance for an agent, via HARE_AGENTS Workers RPC.
import { env } from 'cloudflare:workers'
import { OperationError } from '@hare/core'

export async function destroyAgentInstancesViaBinding(input: {
	orgId: string
	agentId: string
}): Promise<{ destroyed: number }> {
	const response = await env.HARE_AGENTS.destroyAgentInstances(input)
	if (!response.ok) {
		throw new OperationError(response.status, response.message)
	}
	return response.result
}
