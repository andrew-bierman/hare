// Duplicating an agent over the HTTP API, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions } from '@hare/data/schema'
import { parseDefinition } from '@hare/definition'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

type Role = 'owner' | 'admin' | 'member'

async function seed(options: { role: Role; name?: string; version?: boolean }) {
	const { role, name = 'Scout', version = true } = options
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
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })
	// The source is paused and past its first version, so a copy that carried either over would show.
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name,
		templateId: 'researcher',
		templateVersion: 3,
		activeVersionId: version ? versionId : null,
		status: 'suspended',
		createdBy: null,
	})
	const definition = parseDefinition({
		name,
		model: { id: '@cf/test/chat', fallbackId: '@cf/test/chat' },
		instructions: 'Find the source of every claim.',
		timezone: 'America/New_York',
		subAgents: { agents: [{ agentId: 'agent-helper', mode: 'background' }] },
		workflows: [
			{
				name: 'flow',
				steps: [
					{ id: 'unnamed', type: 'agent', prompt: 'Go.' },
					{ id: 'own', type: 'agent', prompt: 'Go.', agentId },
					{ id: 'other', type: 'agent', prompt: 'Go.', agentId: 'agent-helper' },
				],
			},
		],
	})
	if (version) {
		await db.insert(agentVersions).values({
			id: versionId,
			agentId,
			number: 4,
			definition,
			createdBy: userId,
		})
	}
	return { userId, orgId, agentId, definition }
}

async function duplicate(options: {
	userId: string
	orgId: string
	agentId: string
	body?: unknown
}) {
	const { userId, orgId, agentId, body = {} } = options
	const api = createApi({
		db,
		mode: 'hosted',
		principal: async () => ({
			user: { id: userId, name: 'P', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
	})
	const res = await api.handle(
		new Request(`https://hare.test/api/v1/orgs/${orgId}/agents/${agentId}/duplicate`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	)
	return { status: res.status, body: (await res.json()) as { id: string } }
}

async function stored(agentId: string) {
	const [agent] = await db.select().from(agents).where(eq(agents.id, agentId))
	const versions = await db.select().from(agentVersions).where(eq(agentVersions.agentId, agentId))
	return { agent, versions }
}

const agentsIn = (orgId: string) =>
	db.select({ id: agents.id }).from(agents).where(eq(agents.organizationId, orgId))

describe('duplicateAgent', () => {
	it.each(['owner', 'admin'] as const)('should let an %s copy an agent', async (role) => {
		const fx = await seed({ role })
		const before = await stored(fx.agentId)

		const res = await duplicate(fx)

		expect(res.status).toBe(200)
		expect(res.body.id).toMatch(/^agent_/)
		const { agent, versions } = await stored(res.body.id)
		expect(agent).toMatchObject({
			organizationId: fx.orgId,
			name: 'Scout copy',
			templateId: 'researcher',
			templateVersion: 3,
			status: 'active',
			createdBy: fx.userId,
			activeVersionId: versions[0]?.id,
		})
		expect(versions).toHaveLength(1)
		expect(versions[0]).toMatchObject({ number: 1, createdBy: fx.userId })
		expect(await stored(fx.agentId)).toEqual(before)
	})

	it('should keep the definition and its links to other agents', async () => {
		const fx = await seed({ role: 'owner' })
		const { body } = await duplicate(fx)
		const copy = parseDefinition((await stored(body.id)).versions[0]?.definition)

		expect({ ...copy, workflows: [] }).toEqual({
			...fx.definition,
			name: 'Scout copy',
			workflows: [],
		})
		expect(copy.subAgents.agents.map(({ agentId }) => agentId)).toEqual(['agent-helper'])
		const [steps, sourceSteps] = [copy, fx.definition].map((def) => def.workflows[0]?.steps)
		expect(steps?.[0]).toEqual(sourceSteps?.[0])
		expect(steps?.[2]).toEqual(sourceSteps?.[2])
	})

	it('should run a step that named the source on the copy instead', async () => {
		const fx = await seed({ role: 'owner' })
		const { body } = await duplicate(fx)
		const copy = parseDefinition((await stored(body.id)).versions[0]?.definition)
		expect(copy.workflows[0]?.steps[1]).toMatchObject({ id: 'own', type: 'agent', prompt: 'Go.' })
		expect(copy.workflows[0]?.steps[1]).not.toHaveProperty('agentId')
	})

	it('should take a trimmed custom name for the agent and its definition', async () => {
		const fx = await seed({ role: 'owner' })
		const { body } = await duplicate({ ...fx, body: { name: '  Scout on a new model  ' } })
		const { agent, versions } = await stored(body.id)
		expect(agent?.name).toBe('Scout on a new model')
		expect(parseDefinition(versions[0]?.definition).name).toBe('Scout on a new model')
	})

	it('should shorten a long source name to fit the suffix in 80 characters', async () => {
		const fx = await seed({ role: 'owner', name: 'x'.repeat(80) })
		const { body } = await duplicate(fx)
		expect((await stored(body.id)).agent?.name).toBe(`${'x'.repeat(75)} copy`)
	})

	it('should not cut a long source name in the middle of a character', async () => {
		// The emoji is two UTF-16 units, at 74 and 75; a cut at 75 would keep only the first.
		const fx = await seed({ role: 'owner', name: `${'x'.repeat(74)}😀yyyy` })
		const { body } = await duplicate(fx)
		const { agent, versions } = await stored(body.id)
		expect(agent?.name).toBe(`${'x'.repeat(74)} copy`)
		expect(parseDefinition(versions[0]?.definition).name).toBe(`${'x'.repeat(74)} copy`)
	})

	it.each([{ name: '   ' }, { name: 'x'.repeat(81) }])(
		'should refuse the name in %j',
		async (body) => {
			const fx = await seed({ role: 'owner' })
			expect((await duplicate({ ...fx, body })).status).toBe(400)
			expect(await agentsIn(fx.orgId)).toHaveLength(1)
		},
	)

	it('should refuse a plain member', async () => {
		const fx = await seed({ role: 'member' })
		expect((await duplicate(fx)).status).toBe(403)
		expect(await agentsIn(fx.orgId)).toHaveLength(1)
	})

	it('should not find an agent in another organization', async () => {
		const fx = await seed({ role: 'owner' })
		const other = await seed({ role: 'owner' })
		expect((await duplicate({ ...fx, agentId: other.agentId })).status).toBe(404)
		expect(await agentsIn(fx.orgId)).toHaveLength(1)
		expect(await agentsIn(other.orgId)).toHaveLength(1)
	})

	it('should not copy an agent with no active version', async () => {
		const fx = await seed({ role: 'owner', version: false })
		expect((await duplicate(fx)).status).toBe(404)
		expect(await agentsIn(fx.orgId)).toHaveLength(1)
	})
})
