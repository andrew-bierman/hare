// Internal Workers RPC handler for `HareAgents.runAgent` (unreachable over HTTP).
import { createDb, type Db, loadAgentTurn, type RefusalCode } from '@hare/data'
import { z } from 'zod'

const InternalRunBody = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
	prompt: z.string().min(1).max(32_000),
	thread: z.enum(['isolated', 'main']).optional().default('isolated'),
	idempotencyKey: z.string().min(1).max(128).optional(),
})

export type RunAgentRpcInput = z.input<typeof InternalRunBody>

export type RunAgentRpcErrorStatus =
	| 'BAD_REQUEST'
	| 'UNAUTHORIZED'
	| 'PAYMENT_REQUIRED'
	| 'FORBIDDEN'
	| 'NOT_FOUND'
	| 'CONFLICT'
	| 'TOO_MANY_REQUESTS'

type RunAgentRpcResult = {
	requestId: string
	status: string
	text: string
	outputJson: string | null
	model: string | null
	answeredBy: string | null
	fallback: boolean
	costMicroUsd: number
}

export type RunAgentRpcResponse =
	| { ok: true; result: RunAgentRpcResult }
	| { ok: false; status: RunAgentRpcErrorStatus; message: string }

const REFUSAL_STATUS: Record<RefusalCode, RunAgentRpcErrorStatus> = {
	no_balance: 'PAYMENT_REQUIRED',
	org_cap: 'TOO_MANY_REQUESTS',
	agent_cap: 'TOO_MANY_REQUESTS',
	org_suspended: 'FORBIDDEN',
	agent_suspended: 'FORBIDDEN',
}

/** The same id for the same key, or a random one without a key. */
export async function stableRunKey(idempotencyKey: string | undefined): Promise<string> {
	if (!idempotencyKey) return crypto.randomUUID()
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(idempotencyKey))
	return [...new Uint8Array(digest)]
		.slice(0, 16)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
}

/** Whether the agent is in the organization and able to run, or why not. */
export async function findRunnableAgent(
	db: Db,
	options: { orgId: string; agentId: string },
): Promise<{ ok: true } | { ok: false; status: RunAgentRpcErrorStatus; message: string }> {
	const agent = await loadAgentTurn(db, options.agentId)
	if (!agent || agent.organizationId !== options.orgId) {
		return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	}
	if (agent.status === 'suspended') {
		return { ok: false, status: 'FORBIDDEN', message: 'This agent is suspended.' }
	}
	if (!agent.versionId || agent.versionNumber === null) {
		return { ok: false, status: 'BAD_REQUEST', message: 'This agent has no saved version.' }
	}
	return { ok: true }
}

/** Executes one non-chat agent turn via `HareChat.runAgentTurn`, mapping expected refusals to 4xx statuses. */
export async function executeAgentRun(
	raw: RunAgentRpcInput,
	env: Env,
): Promise<RunAgentRpcResponse> {
	const parsed = InternalRunBody.safeParse(raw)
	if (!parsed.success) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid run request.',
		}
	}
	const { orgId, agentId, userId, prompt, thread, idempotencyKey } = parsed.data

	const agent = await findRunnableAgent(createDb(env.DB), { orgId, agentId })
	if (!agent.ok) return agent

	const doName =
		thread === 'main'
			? `${agentId}.${userId}`
			: `${agentId}.api:${await stableRunKey(idempotencyKey)}.${userId}`
	const stub = env.HareChat.get(env.HareChat.idFromName(doName))
	const turn = await stub.runAgentTurn({
		prompt,
		...(idempotencyKey ? { idempotencyKey } : {}),
	})
	if (turn.ok) {
		return { ok: true, result: turn.result }
	}
	if (turn.kind === 'refused') {
		return { ok: false, status: REFUSAL_STATUS[turn.code], message: turn.message }
	}
	return { ok: false, status: turn.status, message: turn.message }
}
