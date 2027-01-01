// Deleting an agent over the HTTP API, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import {
	agentMcpServerSecrets,
	agentRuns,
	agentSkills,
	agentVersions,
	agentWebhookEndpoints,
	agents,
	ledgerEntries,
} from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

type Role = 'owner' | 'admin' | 'member'

async function seed(options: { role: Role }) {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId, versionId] = [
		`user-${id}`,
		`org-${id}`,
		`agent-${id}`,
		`agv-${id}`,
	]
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
		templateVersion: 1,
		activeVersionId: versionId,
		createdBy: userId,
	})
	await db.insert(agentVersions).values({
		id: versionId,
		agentId,
		number: 1,
		definition: { name: 'Scout' },
		createdBy: userId,
	})
	await db.insert(ledgerEntries).values({
		id: `le-${id}`,
		organizationId: orgId,
		kind: 'charge',
		microUsd: -100,
		ref: `ref-${id}`,
		agentId,
		at: now,
	})
	await db.insert(agentWebhookEndpoints).values({
		id: `wh-${id}`,
		agentId,
		organizationId: orgId,
		targetUserId: userId,
		secretCiphertext: 'ciphertext',
		secretIv: 'iv',
	})
	await db.insert(agentMcpServerSecrets).values({
		agentId,
		serverName: 'docs',
		organizationId: orgId,
		headerName: 'X-Key',
		ciphertext: 'ciphertext',
		iv: 'iv',
	})
	await db.insert(agentSkills).values({
		id: `skill-${id}`,
		organizationId: orgId,
		agentId,
		slug: 'brief',
		title: 'Brief',
		description: 'A skill',
		body: 'Do it.',
	})
	await db.insert(agentRuns).values({
		id: `run-${id}`,
		organizationId: orgId,
		agentId,
		trigger: 'chat',
		status: 'completed',
		model: '@cf/test/chat',
		startedAt: now,
		updatedAt: now,
	})
	return { userId, orgId, agentId }
}

async function deleteAgent(options: {
	userId: string
	orgId: string
	agentId: string
	destroy?: (input: { orgId: string; agentId: string }) => Promise<{ destroyed: number }>
}) {
	const { userId, orgId, agentId, destroy } = options
	const calls: { orgId: string; agentId: string }[] = []
	const api = createApi({
		db,
		mode: 'hosted',
		principal: async () => ({
			user: { id: userId, name: 'P', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
		destroyAgentInstances:
			destroy ??
			(async (input) => {
				calls.push(input)
				return { destroyed: 1 }
			}),
	})
	const res = await api.handle(
		new Request(`https://hare.test/api/v1/orgs/${orgId}/agents/${agentId}`, { method: 'DELETE' }),
	)
	return { status: res.status, body: (await res.json()) as { deleted: boolean; id: string }, calls }
}

describe('deleteAgent', () => {
	it('deletes the agent, cascades its child rows, and keeps ledger history', async () => {
		const fx = await seed({ role: 'owner' })
		const res = await deleteAgent(fx)
		expect(res.status).toBe(200)
		expect(res.body).toEqual({ deleted: true, id: fx.agentId })
		expect(res.calls).toEqual([{ orgId: fx.orgId, agentId: fx.agentId }])
		expect(await db.select().from(agents).where(eq(agents.id, fx.agentId))).toHaveLength(0)
		expect(
			await db.select().from(agentVersions).where(eq(agentVersions.agentId, fx.agentId)),
		).toHaveLength(0)
		expect(
			await db
				.select()
				.from(agentWebhookEndpoints)
				.where(eq(agentWebhookEndpoints.agentId, fx.agentId)),
		).toHaveLength(0)
		expect(
			await db
				.select()
				.from(agentMcpServerSecrets)
				.where(eq(agentMcpServerSecrets.agentId, fx.agentId)),
		).toHaveLength(0)
		expect(
			await db.select().from(agentSkills).where(eq(agentSkills.agentId, fx.agentId)),
		).toHaveLength(0)
		expect(await db.select().from(agentRuns).where(eq(agentRuns.agentId, fx.agentId))).toHaveLength(
			0,
		)
		const ledger = await db
			.select()
			.from(ledgerEntries)
			.where(eq(ledgerEntries.agentId, fx.agentId))
		expect(ledger).toHaveLength(1)
		expect(ledger[0]).toMatchObject({ agentId: fx.agentId, microUsd: -100 })
	})

	it.each(['owner', 'admin'] as const)('should let an %s delete an agent', async (role) => {
		const fx = await seed({ role })
		expect((await deleteAgent(fx)).status).toBe(200)
	})

	it('should refuse a plain member', async () => {
		const fx = await seed({ role: 'member' })
		expect((await deleteAgent(fx)).status).toBe(403)
		expect(await db.select().from(agents).where(eq(agents.id, fx.agentId))).toHaveLength(1)
	})

	it('should not find an agent in another organization', async () => {
		const fx = await seed({ role: 'owner' })
		const other = await seed({ role: 'owner' })
		expect((await deleteAgent({ ...fx, agentId: other.agentId })).status).toBe(404)
		expect(await db.select().from(agents).where(eq(agents.id, other.agentId))).toHaveLength(1)
	})

	it('should keep the row when destroying instances fails, so it can be retried', async () => {
		const fx = await seed({ role: 'owner' })
		const res = await deleteAgent({
			...fx,
			destroy: async () => {
				throw new Error('hare-agents unreachable')
			},
		})
		expect(res.status).toBe(500)
		expect(await db.select().from(agents).where(eq(agents.id, fx.agentId))).toHaveLength(1)
	})
})

describe('deleteAccount', () => {
	const remove = async (options: {
		userId: string
		destroy: () => Promise<{ destroyed: number }>
	}) => {
		const api = createApi({
			db,
			mode: 'hosted',
			principal: async () => ({
				user: { id: options.userId, name: 'P', email: 'p@example.test', image: null },
				isPlatformAdmin: async () => false,
			}),
			destroyAgentInstances: options.destroy,
		})
		return api.handle(new Request('https://hare.test/api/v1/me', { method: 'DELETE' }))
	}
	const agentRows = (agentId: string) => db.select().from(agents).where(eq(agents.id, agentId))

	it('should destroy the agents of an org kept for its billing history, and keep the ledger', async () => {
		const fx = await seed({ role: 'owner' })
		let destroyed = 0
		const res = await remove({
			userId: fx.userId,
			destroy: async () => ({ destroyed: ++destroyed }),
		})
		expect(res.status).toBe(200)
		expect(destroyed).toBe(1)
		expect(await agentRows(fx.agentId)).toHaveLength(0)
		expect(
			await db.select().from(ledgerEntries).where(eq(ledgerEntries.organizationId, fx.orgId)),
		).toHaveLength(1)
	})

	it('should keep the account when an agent cannot be destroyed', async () => {
		const fx = await seed({ role: 'owner' })
		const res = await remove({
			userId: fx.userId,
			destroy: async () => {
				throw new Error('unreachable')
			},
		})
		expect(res.status).toBe(500)
		expect(await db.select().from(user).where(eq(user.id, fx.userId))).toHaveLength(1)
		expect(await agentRows(fx.agentId)).toHaveLength(1)
	})

	it('should leave the agents of an org that has other members', async () => {
		const fx = await seed({ role: 'owner' })
		const otherId = `other-${fx.userId}`
		await db.insert(user).values({ id: otherId, name: 'Q', email: `${otherId}@example.test` })
		await db.insert(member).values({
			id: `m-${otherId}`,
			organizationId: fx.orgId,
			userId: otherId,
			role: 'member',
			createdAt: new Date(),
		})
		let destroyed = 0
		const res = await remove({
			userId: fx.userId,
			destroy: async () => ({ destroyed: ++destroyed }),
		})
		expect(res.status).toBe(200)
		expect(destroyed).toBe(0)
		expect(await agentRows(fx.agentId)).toHaveLength(1)
	})
})
