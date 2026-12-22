import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createApi,
	mcpScopeForOperation,
	type Principal,
	type RunAgentResult,
	runAgentOp,
} from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, ledgerEntries, orgBilling } from '@hare/data/schema'
import { parseDefinition } from '@hare/definition'
import { createMcpHandler } from 'agents/mcp/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createHareMcpServer } from '../src/lib/mcp.server'
import { runAgentViaBinding } from '../src/lib/run-agent.server'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const MODEL = '@cf/test/run-agent-model'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function makePrincipal(userId: string, scopes?: ReadonlySet<string>): Principal {
	return {
		user: { id: userId, name: 'Test User', email: `${userId}@example.test`, image: null },
		...(scopes ? { scopes } : {}),
		isPlatformAdmin: async () => false,
	}
}

async function seedFixture(options?: {
	balanceMicroUsd?: number
	dailyCapMicroUsd?: number | null
	agentDailyCapUsd?: number
	capMode?: 'hard' | 'soft_events'
	eventHardCeilingUsd?: number | null
	agentStatus?: 'active' | 'suspended'
	responseSchema?: Record<string, unknown> | null
	spentMicroUsd?: number
}) {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const orgId = `org_${id}`
	const agentId = `agent_${id}`
	const versionId = `agv_${id}`
	const now = new Date()

	await db.insert(user).values({
		id: userId,
		name: 'Runner',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `Org ${id}`,
		slug: `org-${id}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role: 'owner',
		createdAt: now,
	})
	await db.insert(orgBilling).values({
		organizationId: orgId,
		balanceMicroUsd: options?.balanceMicroUsd ?? 1_000_000,
		dailyCapMicroUsd: options?.dailyCapMicroUsd ?? null,
		timezone: 'UTC',
		status: 'active',
		createdAt: now,
		updatedAt: now,
	})
	const def = parseDefinition({
		name: 'Extractor',
		instructions: 'Extract JSON.',
		model: { id: MODEL, fallbackId: MODEL },
		responseSchema: options?.responseSchema ?? null,
		limits: {
			dailyCapUsd: options?.agentDailyCapUsd ?? 10,
			capMode: options?.capMode ?? 'hard',
			eventHardCeilingUsd: options?.eventHardCeilingUsd ?? null,
		},
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Extractor',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: versionId,
		status: options?.agentStatus ?? 'active',
		createdBy: userId,
		createdAt: now,
	})
	await db.insert(agentVersions).values({
		id: versionId,
		agentId,
		number: 1,
		definition: def,
		createdBy: userId,
		createdAt: now,
	})
	if (options?.spentMicroUsd && options.spentMicroUsd > 0) {
		await db.insert(ledgerEntries).values({
			id: `led_${id}`,
			ref: `ref_${id}`,
			organizationId: orgId,
			agentId,
			userId,
			kind: 'charge',
			meter: 'tokens',
			microUsd: -options.spentMicroUsd,
			baseMicroUsd: options.spentMicroUsd,
			at: now,
		})
	}
	return { userId, orgId, agentId }
}

function makeApi(options: { principal: Principal | null; runAgent?: ReturnType<typeof vi.fn> }) {
	return createApi({
		db,
		mode: 'hosted',
		principal: async () => options.principal,
		runAgent: options.runAgent as unknown as Parameters<typeof createApi>[0]['runAgent'],
	})
}

async function postRun(
	api: ReturnType<typeof createApi>,
	orgId: string,
	agentId: string,
	body: Record<string, unknown>,
) {
	return api.handle(
		new Request(`${BASE}/api/v1/orgs/${orgId}/agents/${agentId}/runs`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	)
}

describe('POST /api/v1/orgs/:orgId/agents/:agentId/runs', () => {
	it('requires authentication', async () => {
		const fx = await seedFixture()
		const runAgent = vi.fn()
		const api = makeApi({ principal: null, runAgent })

		const res = await postRun(api, fx.orgId, fx.agentId, { prompt: 'hi' })
		expect(res.status).toBe(401)
		expect(runAgent).not.toHaveBeenCalled()
	})

	it('enforces cross-org isolation', async () => {
		const orgA = await seedFixture()
		const orgB = await seedFixture()
		const runAgent = vi.fn()
		const api = makeApi({ principal: makePrincipal(orgA.userId), runAgent })

		// Member of org A trying to run org B's agent through org A's URL gets 404.
		const wrongOrg = await postRun(api, orgA.orgId, orgB.agentId, { prompt: 'hi' })
		expect(wrongOrg.status).toBe(404)

		// Member of org A trying to call org B's URL directly gets 403.
		const nonMember = await postRun(api, orgB.orgId, orgB.agentId, { prompt: 'hi' })
		expect(nonMember.status).toBe(403)
		expect(runAgent).not.toHaveBeenCalled()
	})

	it('refuses when balance is exhausted, org cap is hit, or agent cap is hit', async () => {
		const noBalance = await seedFixture({ balanceMicroUsd: 0 })
		const orgCap = await seedFixture({
			balanceMicroUsd: 1_000_000,
			dailyCapMicroUsd: 100,
			spentMicroUsd: 100,
		})
		const agentCap = await seedFixture({
			balanceMicroUsd: 1_000_000,
			agentDailyCapUsd: 0.0001,
			spentMicroUsd: 100,
		})
		const softEventsCeiling = await seedFixture({
			balanceMicroUsd: 1_000_000,
			agentDailyCapUsd: 0.0001,
			capMode: 'soft_events',
			eventHardCeilingUsd: 0.0002,
			spentMicroUsd: 200,
		})
		const suspended = await seedFixture({ agentStatus: 'suspended' })

		const runAgent = vi.fn()

		expect(
			(
				await postRun(
					makeApi({ principal: makePrincipal(noBalance.userId), runAgent }),
					noBalance.orgId,
					noBalance.agentId,
					{ prompt: 'hi' },
				)
			).status,
		).toBe(402)

		expect(
			(
				await postRun(
					makeApi({ principal: makePrincipal(orgCap.userId), runAgent }),
					orgCap.orgId,
					orgCap.agentId,
					{ prompt: 'hi' },
				)
			).status,
		).toBe(429)

		expect(
			(
				await postRun(
					makeApi({ principal: makePrincipal(agentCap.userId), runAgent }),
					agentCap.orgId,
					agentCap.agentId,
					{ prompt: 'hi' },
				)
			).status,
		).toBe(429)

		// origin='api' must still obey soft_events hard ceiling (only origin='user' is exempt).
		expect(
			(
				await postRun(
					makeApi({ principal: makePrincipal(softEventsCeiling.userId), runAgent }),
					softEventsCeiling.orgId,
					softEventsCeiling.agentId,
					{ prompt: 'hi' },
				)
			).status,
		).toBe(429)

		expect(
			(
				await postRun(
					makeApi({ principal: makePrincipal(suspended.userId), runAgent }),
					suspended.orgId,
					suspended.agentId,
					{ prompt: 'hi' },
				)
			).status,
		).toBe(403)

		expect(runAgent).not.toHaveBeenCalled()
	})

	it('returns structured output from the agent runner', async () => {
		const fx = await seedFixture({
			responseSchema: {
				type: 'object',
				properties: { summary: { type: 'string' }, score: { type: 'number' } },
				required: ['summary', 'score'],
				additionalProperties: false,
			},
		})
		const stubResult: RunAgentResult = {
			requestId: 'req_123',
			status: 'completed',
			text: '{"summary":"ok","score":9}',
			output: { summary: 'ok', score: 9 },
			model: MODEL,
			answeredBy: MODEL,
			fallback: false,
			costMicroUsd: 42,
		}
		const runAgent = vi.fn().mockResolvedValue(stubResult)
		const api = makeApi({ principal: makePrincipal(fx.userId), runAgent })

		const res = await postRun(api, fx.orgId, fx.agentId, {
			prompt: 'summarize',
			idempotencyKey: 'idem-1',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual(stubResult)
		expect(runAgent).toHaveBeenCalledWith({
			orgId: fx.orgId,
			agentId: fx.agentId,
			userId: fx.userId,
			prompt: 'summarize',
			thread: 'isolated',
			idempotencyKey: 'idem-1',
		})
	})
})

describe('runAgent MCP tool', () => {
	it('registers runAgent with write scope, outputSchema, and structuredContent', async () => {
		expect(mcpScopeForOperation(runAgentOp)).toBe('hare:write')

		const fx = await seedFixture()
		const stubResult: RunAgentResult = {
			requestId: 'req_mcp',
			status: 'completed',
			text: '{"ok":true}',
			output: { ok: true },
			model: MODEL,
			answeredBy: MODEL,
			fallback: false,
			costMicroUsd: 10,
		}
		const runAgent = vi.fn().mockResolvedValue(stubResult)

		const handler = createMcpHandler(
			() =>
				createHareMcpServer({
					deps: { db, mode: 'hosted', runAgent },
					principal: makePrincipal(fx.userId, new Set(['hare:read', 'hare:write'])),
				}),
			{ route: '/mcp', corsOptions: false },
		)
		const rpc = async (method: string, params?: Record<string, unknown>) => {
			const res = await handler.fetch(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream',
					},
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
				}),
			)
			const text = await res.text()
			const line = text.split('\n').find((l) => l.startsWith('data: '))
			return JSON.parse(line ? line.slice(6) : text) as {
				result?: {
					tools?: Array<{ name: string; outputSchema?: Record<string, unknown> }>
					isError?: boolean
					structuredContent?: unknown
				}
			}
		}

		const listed = await rpc('tools/list')
		const tool = listed.result?.tools?.find((t) => t.name === 'runAgent')
		expect(tool).toBeDefined()
		expect(tool?.outputSchema).toMatchObject({
			type: 'object',
			properties: {
				requestId: { type: 'string' },
				output: {},
				costMicroUsd: { type: 'integer' },
			},
		})

		const called = await rpc('tools/call', {
			name: 'runAgent',
			arguments: { orgId: fx.orgId, agentId: fx.agentId, prompt: 'hello' },
		})
		expect(called.result?.isError).toBeFalsy()
		expect(called.result?.structuredContent).toEqual(stubResult)
	})
})

describe('runAgentViaBinding RPC error mapping', () => {
	it('forwards RPC results and maps 4xx/402/429 errors without turning unexpected errors into 400', async () => {
		const fx = await seedFixture()
		const stubResult: RunAgentResult = {
			requestId: 'req_rpc',
			status: 'completed',
			text: '{"ok":true}',
			output: { ok: true },
			model: MODEL,
			answeredBy: MODEL,
			fallback: false,
			costMicroUsd: 12,
		}

		const runAgentRpc = vi.fn()
		const binding = env.HARE_AGENTS as unknown as { runAgent?: typeof runAgentRpc }
		const originalRunAgent = binding.runAgent
		binding.runAgent = runAgentRpc
		try {
			const api = createApi({
				db,
				mode: 'hosted',
				principal: async () => makePrincipal(fx.userId),
				runAgent: runAgentViaBinding,
			})

			runAgentRpc.mockResolvedValueOnce({
				ok: true,
				result: {
					requestId: stubResult.requestId,
					status: stubResult.status,
					text: stubResult.text,
					outputJson: JSON.stringify(stubResult.output),
					model: stubResult.model,
					answeredBy: stubResult.answeredBy,
					fallback: stubResult.fallback,
					costMicroUsd: stubResult.costMicroUsd,
				},
			})
			const okRes = await postRun(api, fx.orgId, fx.agentId, { prompt: 'hello' })
			expect(okRes.status).toBe(200)
			expect(await okRes.json()).toEqual(stubResult)

			const cases = [
				['PAYMENT_REQUIRED', 402],
				['TOO_MANY_REQUESTS', 429],
				['FORBIDDEN', 403],
				['NOT_FOUND', 404],
				['BAD_REQUEST', 400],
			] as const
			for (const [rpcStatus, httpStatus] of cases) {
				runAgentRpc.mockResolvedValueOnce({
					ok: false,
					status: rpcStatus,
					message: `refused:${rpcStatus}`,
				})
				const res = await postRun(api, fx.orgId, fx.agentId, { prompt: 'hello' })
				expect(res.status).toBe(httpStatus)
			}

			// Unexpected RPC failures must surface as 500, never coerced to 400 BAD_REQUEST.
			runAgentRpc.mockRejectedValueOnce(new Error('DO crashed'))
			const errRes = await postRun(api, fx.orgId, fx.agentId, { prompt: 'hello' })
			expect(errRes.status).toBe(500)
		} finally {
			if (originalRunAgent === undefined) {
				delete binding.runAgent
			} else {
				binding.runAgent = originalRunAgent
			}
		}
	})
})
