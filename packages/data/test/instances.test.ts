// The list of agent instances that deletion has to destroy, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { claimAgentInstance, createDb, isAgentMember } from '../src'
import { member, organization, user } from '../src/auth-schema'
import { agentInstances, agents } from '../src/schema'

const db = createDb(env.DB)
const ids = { agentId: 'agent-i', userId: 'user-i' }

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const createdAt = new Date()
	await db.insert(user).values({ id: 'user-i', name: 'I', email: 'i@example.test' })
	await db.insert(organization).values({ id: 'org-i', name: 'I', slug: 'org-i', createdAt })
	await db
		.insert(member)
		.values({ id: 'm-i', organizationId: 'org-i', userId: 'user-i', role: 'owner', createdAt })
	await db
		.insert(agents)
		.values({ id: 'agent-i', organizationId: 'org-i', name: 'I', templateId: 'assistant' })
})

const listed = (name: string) =>
	db.select().from(agentInstances).where(eq(agentInstances.name, name))

describe('claimAgentInstance', () => {
	it('should list the instance once, and still allow a repeat of the same run', async () => {
		const claim = { ...ids, name: 'agent-i.api:k.user-i' }
		expect(await claimAgentInstance(db, claim)).toBe(true)
		expect(await claimAgentInstance(db, claim)).toBe(true)
		const rows = await listed(claim.name)
		expect(rows).toMatchObject([{ ...claim, organizationId: 'org-i' }])
		expect(Math.abs(rows[0]!.createdAt.getTime() - Date.now())).toBeLessThan(60_000)
	})

	it.each([
		['the agent is gone', { agentId: 'agent-gone', userId: 'user-i' }],
		['the user is not a member', { agentId: 'agent-i', userId: 'user-gone' }],
	])('should refuse when %s', async (_, who) => {
		expect(await claimAgentInstance(db, { ...who, name: 'refused' })).toBe(false)
		expect(await listed('refused')).toEqual([])
		expect(await isAgentMember(db, who)).toBe(false)
	})
})
