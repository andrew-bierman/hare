// Non-chat agent run operation tests: validation, spend-gate refusals, idempotency retries, and runner delegation.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import { parseDefinition } from '@hare/definition'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seedAgent(options: {
	balanceMicroUsd?: number
	withVersion?: boolean
	agentStatus?: 'active' | 'suspended'
}) {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId, versionId] = [
		`user-${id}`,
		`org-${id}`,
		`agent-${id}`,
		`ver-${id}`,
	]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Runner', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role: 'owner', createdAt: now })
	await db.insert(orgBilling).values({
		organizationId: orgId,
		balanceMicroUsd: options.balanceMicroUsd ?? 1_000_000,
		dailyCapMicroUsd: 5_000_000,
		timezone: 'UTC',
		status: 'active',
	})

	const def = parseDefinition({
		name: 'Runner Bot',
		instructions: 'Run.',
		model: { id: 'anthropic/claude-sonnet-4-5', fallbackId: 'openai/gpt-4o-mini' },
	})

	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Runner Bot',
		templateId: 'assistant',
		templateVersion: 1,
		status: options.agentStatus ?? 'active',
		activeVersionId: options.withVersion === false ? null : versionId,
		createdBy: userId,
	})
	if (options.withVersion !== false) {
		await db.insert(agentVersions).values({
			id: versionId,
			agentId,
			number: 1,
			definition: def,
			createdBy: userId,
		})
	}
	return { userId, orgId, agentId }
}

describe('runAgentOp', () => {
	it('rejects empty prompt with no files, missing agent, suspended agent, and missing version', async () => {
		const fx = await seedAgent({})
		const noVer = await seedAgent({ withVersion: false })
		const paused = await seedAgent({ agentStatus: 'suspended' })
		const runAgent = vi.fn()
		const api = createApi({
			db,
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: { id: fx.userId, name: 'Runner', email: `${fx.userId}@example.test`, image: null },
				isPlatformAdmin: async () => false,
			}),
		})

		const emptyRes = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: '   ' }),
			}),
		)
		expect(emptyRes.status).toBe(400)

		const missingRes = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents/missing-id/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello' }),
			}),
		)
		expect(missingRes.status).toBe(404)

		const noVerApi = createApi({
			db,
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: {
					id: noVer.userId,
					name: 'Runner',
					email: `${noVer.userId}@example.test`,
					image: null,
				},
				isPlatformAdmin: async () => false,
			}),
		})
		const noVerRes = await noVerApi.handle(
			new Request(`https://hare.test/api/v1/orgs/${noVer.orgId}/agents/${noVer.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello' }),
			}),
		)
		expect(noVerRes.status).toBe(400)

		const pausedApi = createApi({
			db,
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: {
					id: paused.userId,
					name: 'Runner',
					email: `${paused.userId}@example.test`,
					image: null,
				},
				isPlatformAdmin: async () => false,
			}),
		})
		const pausedRes = await pausedApi.handle(
			new Request(`https://hare.test/api/v1/orgs/${paused.orgId}/agents/${paused.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello' }),
			}),
		)
		expect(pausedRes.status).toBe(403)
		expect(runAgent).not.toHaveBeenCalled()
	})

	it('refuses unkeyed runs when balance is empty, allows idempotent retries, and delegates valid runs', async () => {
		const emptyFx = await seedAgent({ balanceMicroUsd: 0 })
		const fundedFx = await seedAgent({ balanceMicroUsd: 1_000_000 })
		const runAgent = vi.fn(async () => ({
			requestId: 'req-1',
			status: 'completed',
			text: 'Done',
			output: null,
			model: 'anthropic/claude-sonnet-4-5',
			answeredBy: null,
			fallback: false,
			costMicroUsd: 100,
		}))

		const emptyApi = createApi({
			db,
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: {
					id: emptyFx.userId,
					name: 'Runner',
					email: `${emptyFx.userId}@example.test`,
					image: null,
				},
				isPlatformAdmin: async () => false,
			}),
		})

		const refusedRes = await emptyApi.handle(
			new Request(`https://hare.test/api/v1/orgs/${emptyFx.orgId}/agents/${emptyFx.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello' }),
			}),
		)
		expect(refusedRes.status).toBe(402)
		expect(runAgent).not.toHaveBeenCalled()

		const retryRes = await emptyApi.handle(
			new Request(`https://hare.test/api/v1/orgs/${emptyFx.orgId}/agents/${emptyFx.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello', idempotencyKey: 'idem-1' }),
			}),
		)
		expect(retryRes.status).toBe(200)
		expect(runAgent).toHaveBeenCalledTimes(1)

		const fundedApi = createApi({
			db,
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: {
					id: fundedFx.userId,
					name: 'Runner',
					email: `${fundedFx.userId}@example.test`,
					image: null,
				},
				isPlatformAdmin: async () => false,
			}),
		})

		const okRes = await fundedApi.handle(
			new Request(
				`https://hare.test/api/v1/orgs/${fundedFx.orgId}/agents/${fundedFx.agentId}/runs`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ prompt: 'Summarize', thread: 'main' }),
				},
			),
		)
		expect(okRes.status).toBe(200)
		expect(runAgent).toHaveBeenLastCalledWith({
			orgId: fundedFx.orgId,
			agentId: fundedFx.agentId,
			userId: fundedFx.userId,
			prompt: 'Summarize',
			thread: 'main',
		})
	})

	it('skips spend-gate and BYOK provider D1 queries when idempotencyKey is provided', async () => {
		const fx = await seedAgent({ balanceMicroUsd: 0 })
		const queries: string[] = []
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sql: string) => {
						queries.push(sql)
						return target.prepare(sql)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const runAgent = vi.fn(async () => ({
			requestId: 'req-idem',
			status: 'completed',
			text: 'Cached',
			output: null,
			model: 'anthropic/claude-sonnet-4-5',
			answeredBy: null,
			fallback: false,
			costMicroUsd: 0,
		}))
		const api = createApi({
			db: createDb(wrappedD1),
			mode: 'hosted',
			runAgent,
			principal: async () => ({
				user: { id: fx.userId, name: 'Runner', email: `${fx.userId}@example.test`, image: null },
				isPlatformAdmin: async () => false,
			}),
		})

		const res = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/runs`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'hello', idempotencyKey: 'idem-skip-gate' }),
			}),
		)
		expect(res.status).toBe(200)
		expect(runAgent).toHaveBeenCalledTimes(1)
		expect(queries.some((sql) => sql.includes('agent_versions'))).toBe(false)
		expect(queries.some((sql) => sql.includes('org_provider_keys'))).toBe(false)
		expect(queries.some((sql) => sql.includes('ledger_entries'))).toBe(false)
	})
})
