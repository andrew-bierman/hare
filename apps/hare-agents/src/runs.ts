// Internal service-binding handler for `POST /internal/runs`.
// Not proxied by hare-web's public fetch handler (which forwards only `/agents/*` and `/hooks/*`).
import { createDb, loadAgentTurn } from '@hare/data'
import { z } from 'zod'

const INTERNAL_RUN_PATH = '/internal/runs'

const InternalRunBody = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
	prompt: z.string().min(1).max(32_000),
	thread: z.enum(['isolated', 'main']).optional().default('isolated'),
	idempotencyKey: z.string().min(1).max(128).optional(),
})

function json(status: number, body: unknown): Response {
	return Response.json(body, {
		status,
		headers: { 'cache-control': 'no-store' },
	})
}

async function isolatedRunKey(idempotencyKey: string | undefined): Promise<string> {
	if (!idempotencyKey) return crypto.randomUUID()
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(idempotencyKey))
	return [...new Uint8Array(digest)]
		.slice(0, 16)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
}

/** Handles `POST /internal/runs` from hare-web's `HARE_AGENTS` binding. Returns `null` otherwise. */
export async function handleRunRequest(request: Request, env: Env): Promise<Response | null> {
	if (new URL(request.url).pathname !== INTERNAL_RUN_PATH) return null
	if (request.method !== 'POST') {
		return json(405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' })
	}

	let raw: unknown
	try {
		raw = await request.json()
	} catch {
		return json(400, { error: 'BAD_REQUEST', message: 'Expected a JSON body.' })
	}
	const parsed = InternalRunBody.safeParse(raw)
	if (!parsed.success) {
		return json(400, {
			error: 'BAD_REQUEST',
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid run request.',
		})
	}
	const { orgId, agentId, userId, prompt, thread, idempotencyKey } = parsed.data

	const db = createDb(env.DB)
	const agent = await loadAgentTurn(db, agentId)
	if (!agent) return json(404, { error: 'NOT_FOUND', message: 'Agent not found.' })
	if (agent.organizationId !== orgId) {
		return json(404, { error: 'NOT_FOUND', message: 'Agent not found.' })
	}
	if (agent.status === 'suspended') {
		return json(403, { error: 'FORBIDDEN', message: 'This agent is suspended.' })
	}

	const doName =
		thread === 'main'
			? `${agentId}.${userId}`
			: `${agentId}.api:${await isolatedRunKey(idempotencyKey)}.${userId}`
	const stub = env.HareChat.get(env.HareChat.idFromName(doName))
	try {
		const result = await stub.runAgentTurn({
			prompt,
			...(idempotencyKey ? { idempotencyKey } : {}),
		})
		return json(200, result)
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Agent run failed.'
		return json(500, { error: 'INTERNAL_SERVER_ERROR', message })
	}
}
