import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { agentVersions, modelCatalog } from '@hare/data/schema'
import { LIVE_CAPABILITIES, offeredTemplates } from '@hare/templates'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createOrgAgent, listOrgAgents, newAgentOptions } from '../src/lib/agents.server'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const MODEL = '@cf/test/priced-tools'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	const price = { input: 100_000, cachedInput: 10_000, output: 300_000 }
	await db.insert(modelCatalog).values([
		{
			id: MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Priced',
			price,
			functionCalling: true,
			fetchedAt,
		},
		// Not offered: unpriced, and priced without tool calling.
		{
			id: '@cf/test/unpriced',
			kind: 'chat',
			source: 'workers-ai',
			label: 'Unpriced',
			functionCalling: true,
			fetchedAt,
		},
		{
			id: '@cf/test/no-tools',
			kind: 'chat',
			source: 'workers-ai',
			label: 'No tools',
			price,
			fetchedAt,
		},
	])
})

async function owner(email: string) {
	const user = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: user.headers })
	return { ...user, organizationId }
}

const input = (modelId = MODEL) => ({ templateId: 'assistant', name: 'Helper', modelId })

describe('agents', () => {
	it('creates an agent with its first version from the template and lists it', async () => {
		const { headers, user } = await owner('create@example.com')
		const { id } = await createOrgAgent({ auth, headers, db, input: input() })
		const listed = await listOrgAgents({ auth, headers, db })
		expect(listed.role).toBe('owner')
		expect(listed.agents).toEqual([
			expect.objectContaining({
				id,
				name: 'Helper',
				templateId: 'assistant',
				status: 'active',
				modelId: MODEL,
			}),
		])
		const [version] = await db.select().from(agentVersions).where(eq(agentVersions.agentId, id))
		expect(version).toMatchObject({ number: 1, createdBy: user.id })
		expect(version?.definition).toMatchObject({ name: 'Helper', model: { id: MODEL } })
	})

	it('lets only owners and admins create', async () => {
		const { organizationId } = await owner('boss@example.com')
		const joiner = await signUp('joiner@example.com')
		await auth.api.addMember({ body: { organizationId, userId: joiner.user.id, role: 'member' } })
		await auth.api.setActiveOrganization({ headers: joiner.headers, body: { organizationId } })
		await expect(
			createOrgAgent({ auth, headers: joiner.headers, db, input: input() }),
		).rejects.toThrow('Your role cannot do this.')
		// Members still see the list.
		expect((await listOrgAgents({ auth, headers: joiner.headers, db })).role).toBe('member')
	})

	it('rejects a model that is not offered', async () => {
		const { headers } = await owner('model@example.com')
		for (const modelId of ['@cf/test/unpriced', '@cf/test/no-tools', '@cf/test/missing'])
			await expect(createOrgAgent({ auth, headers, db, input: input(modelId) })).rejects.toThrow(
				'That model is not offered.',
			)
	})

	it('scopes the list to the active org', async () => {
		const a = await owner('org-a@example.com')
		const b = await owner('org-b@example.com')
		await createOrgAgent({ auth, headers: a.headers, db, input: { ...input(), name: 'Only A' } })
		const names = (await listOrgAgents({ auth, headers: b.headers, db })).agents.map((x) => x.name)
		expect(names).not.toContain('Only A')
	})

	it('offers only templates whose capabilities are live, and refuses the rest', async () => {
		const { headers } = await owner('templates@example.com')
		const options = await newAgentOptions({ auth, headers, db })
		expect(options.templates.map((t) => t.id)).toEqual(
			offeredTemplates(LIVE_CAPABILITIES).map((t) => t.id),
		)
		expect(options.models.map((m) => m.id)).toEqual([MODEL])

		const live = new Set(['chat'] as const)
		expect((await newAgentOptions({ auth, headers, db, live })).templates).toEqual([])
		await expect(createOrgAgent({ auth, headers, db, input: input(), live })).rejects.toThrow(
			'That template is not offered.',
		)
	})
})
