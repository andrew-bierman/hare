// Archiving an agent over the HTTP API, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, evaluateSpendGate, loadAgentTurn } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seed(options: { role: 'owner' | 'admin' | 'member' }) {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user-${id}`, `org-${id}`, `agent-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'P', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role: options.role, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Scout',
		templateId: 'researcher',
		activeVersionId: `agv-${id}`,
		createdBy: userId,
	})
	await db
		.insert(agentVersions)
		.values({ id: `agv-${id}`, agentId, number: 1, definition: { name: 'Scout' } })
	return { userId, orgId, agentId }
}

function client(fx: { userId: string; orgId: string }) {
	const api = createApi({
		db,
		mode: 'hosted',
		principal: async () => ({
			user: { id: fx.userId, name: 'P', email: `${fx.userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
	})
	const call = async (path: string, body?: unknown) => {
		const res = await api.handle(
			new Request(`https://hare.test/api/v1/orgs/${fx.orgId}/agents${path}`, {
				...(body !== undefined && {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				}),
			}),
		)
		return { status: res.status, body: (await res.json()) as { agents: { id: string }[] } }
	}
	const ids = async (path: string) => (await call(path)).body.agents.map((agent) => agent.id)
	return { call, listed: () => ids(''), archived: () => ids('/archived') }
}

const blockedCode = async (agentId: string) =>
	(await loadAgentTurn(db, agentId))?.blocked?.code ?? null

describe('setAgentArchived', () => {
	it('moves the agent to the archived list and refuses its turns until restored', async () => {
		const fx = await seed({ role: 'owner' })
		const api = client(fx)
		expect((await api.call(`/${fx.agentId}/archived`, { archived: true })).status).toBe(200)
		expect(await api.listed()).toEqual([])
		expect(await api.archived()).toEqual([fx.agentId])
		expect(await blockedCode(fx.agentId)).toBe('agent_archived')
		const gate = await evaluateSpendGate(db, {
			orgId: fx.orgId,
			agentId: fx.agentId,
			agentCapMicroUsd: null,
			mode: 'self',
		})
		expect(gate).toMatchObject({ action: 'refuse', refusal: { code: 'agent_archived' } })

		expect((await api.call(`/${fx.agentId}/archived`, { archived: false })).status).toBe(200)
		expect(await api.listed()).toEqual([fx.agentId])
		expect(await api.archived()).toEqual([])
		expect(await blockedCode(fx.agentId)).toBeNull()
	})

	it('restores a paused agent as paused', async () => {
		const fx = await seed({ role: 'admin' })
		const api = client(fx)
		await api.call(`/${fx.agentId}/paused`, { paused: true })
		await api.call(`/${fx.agentId}/archived`, { archived: true })
		await api.call(`/${fx.agentId}/archived`, { archived: false })
		expect(await blockedCode(fx.agentId)).toBe('agent_suspended')
	})

	it('should refuse a plain member', async () => {
		const fx = await seed({ role: 'member' })
		expect((await client(fx).call(`/${fx.agentId}/archived`, { archived: true })).status).toBe(403)
		const [row] = await db.select().from(agents).where(eq(agents.id, fx.agentId))
		expect(row?.archivedAt).toBeNull()
	})

	it('should not find an agent in another organization', async () => {
		const fx = await seed({ role: 'owner' })
		const other = await seed({ role: 'owner' })
		const res = await client(fx).call(`/${other.agentId}/archived`, { archived: true })
		expect(res.status).toBe(404)
	})
})
