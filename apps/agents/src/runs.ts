// Internal Workers RPC handler for `HareAgents.runAgent` (unreachable over HTTP).
import { claimAgentInstance, createDb, loadAgentAccess, type RefusalCode } from '@hare/data'
import { MAX_ATTACHMENTS_PER_MESSAGE } from '@hare/kit'
import { z } from 'zod'

const InternalRunFile = z.object({
	url: z.string().url().max(2_048),
	mediaType: z.string().min(1).max(128),
	filename: z.string().min(1).max(255).optional(),
})

const InternalRunBody = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
	prompt: z.string().max(32_000).optional().default(''),
	files: z.array(InternalRunFile).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
	thread: z.enum(['isolated', 'main']).optional().default('isolated'),
	idempotencyKey: z.string().min(1).max(128).optional(),
})

export type RunAgentRpcInput = z.input<typeof InternalRunBody>

type RunAgentRpcErrorStatus =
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
	agent_archived: 'FORBIDDEN',
	account_closing: 'FORBIDDEN',
}

const textEncoder = new TextEncoder()
const HEX_BYTES = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

async function isolatedRunKey(idempotencyKey: string | undefined): Promise<string> {
	if (!idempotencyKey) return crypto.randomUUID()
	const digest = new Uint8Array(
		await crypto.subtle.digest('SHA-256', textEncoder.encode(idempotencyKey)),
	)
	let hex = ''
	for (let i = 0; i < 16; i++) hex += HEX_BYTES[digest[i]!]!
	return hex
}

/** The isolated `HareChat` instance a keyed run lives in. */
export async function agentRunInstanceName(options: {
	agentId: string
	userId: string
	idempotencyKey?: string
}) {
	const { agentId, userId, idempotencyKey } = options
	return `${agentId}.api:${await isolatedRunKey(idempotencyKey)}.${userId}`
}

/** Executes one non-chat agent turn via `HareChat.runAgentTurn`, mapping expected refusals to 4xx statuses. */
export async function executeAgentRun(
	raw: RunAgentRpcInput,
	env: Env,
	/** Set by the Worker itself, never read from the RPC input. */
	internal: { origin?: 'api' | 'event' } = {},
): Promise<RunAgentRpcResponse> {
	const parsed = InternalRunBody.safeParse(raw)
	if (!parsed.success) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid run request.',
		}
	}
	const { orgId, agentId, userId, prompt, files, thread, idempotencyKey } = parsed.data
	if (!prompt.trim() && (!files || files.length === 0)) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: 'Provide a prompt or at least one file attachment.',
		}
	}

	const db = createDb(env.DB)
	const [agent, doName] = await Promise.all([
		loadAgentAccess(db, { agentId, organizationId: orgId, checkBlocked: true }),
		thread === 'main'
			? Promise.resolve(`${agentId}.${userId}`)
			: agentRunInstanceName({ agentId, userId, idempotencyKey }),
	])
	if (!agent) {
		return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	}
	if (agent.blocked) {
		return { ok: false, status: 'FORBIDDEN', message: agent.blocked.message }
	}
	if (!agent.activeVersionId) {
		return { ok: false, status: 'BAD_REQUEST', message: 'This agent has no saved version.' }
	}

	// Listed before it holds anything, so deleting the agent or the account can find it.
	if (thread === 'isolated' && !(await claimAgentInstance(db, { name: doName, agentId, userId }))) {
		return { ok: false, status: 'FORBIDDEN', message: 'Not a member of this organization.' }
	}

	const stub = env.HareChat.get(env.HareChat.idFromName(doName))
	const turn = await stub.runAgentTurn({
		prompt,
		...(files && files.length > 0 ? { files } : {}),
		...(idempotencyKey ? { idempotencyKey } : {}),
		...(internal.origin ? { origin: internal.origin } : {}),
	})
	if (turn.ok) {
		return { ok: true, result: turn.result }
	}
	if (turn.kind === 'refused') {
		return { ok: false, status: REFUSAL_STATUS[turn.code], message: turn.message }
	}
	return { ok: false, status: turn.status, message: turn.message }
}
