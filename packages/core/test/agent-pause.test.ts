// Pausing an agent over the HTTP API, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seed(role: 'owner' | 'admin' | 'member') {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user-${id}`, `org-${id}`, `agent-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'P', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Sleeper',
		templateId: 'assistant',
		templateVersion: 1,
		createdBy: userId,
	})
	return { userId, orgId, agentId }
}

async function setPaused(options: {
	userId: string
	orgId: string
	agentId: string
	paused: unknown
}) {
	const { userId, orgId, agentId, paused } = options
	const api = createApi({
		db,
		mode: 'hosted',
		principal: async () => ({
			user: { id: userId, name: 'P', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
	})
	const res = await api.handle(
		new Request(`https://hare.test/api/v1/orgs/${orgId}/agents/${agentId}/paused`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ paused }),
		}),
	)
	const [agent] = await db.select().from(agents).where(eq(agents.id, agentId))
	return { status: res.status, stored: agent?.status }
}

it.each(['owner', 'admin'] as const)('should let an %s pause and resume an agent', async (role) => {
	const fx = await seed(role)
	expect(await setPaused({ ...fx, paused: true })).toEqual({ status: 200, stored: 'suspended' })
	expect(await setPaused({ ...fx, paused: true })).toEqual({ status: 200, stored: 'suspended' })
	expect(await setPaused({ ...fx, paused: false })).toEqual({ status: 200, stored: 'active' })
})

it('should refuse a member, another organization and a body that says neither', async () => {
	const fx = await seed('member')
	const other = await seed('owner')
	expect(await setPaused({ ...fx, paused: true })).toEqual({ status: 403, stored: 'active' })
	expect(await setPaused({ ...other, agentId: fx.agentId, paused: true })).toEqual({
		status: 404,
		stored: 'active',
	})
	expect(await setPaused({ ...other, paused: 'yes' })).toEqual({ status: 400, stored: 'active' })
})
