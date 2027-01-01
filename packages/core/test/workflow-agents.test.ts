// The agents workflow steps name, against real D1 (miniflare): the save check, and export and import.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, modelCatalog } from '@hare/data/schema'
import { parseDefinition } from '@hare/definition'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	exportAgentOp,
	importAgentOp,
	invoke,
	previewImportOp,
	type Principal,
	saveAgentVersionOp,
} from '../src'

const db = createDb(env.DB)
const deps = { db, hareHosts: ['hare.example.com'] }
const CHAT = '@cf/test/chat'

const base = {
	name: 'Runner',
	model: { id: CHAT, fallbackId: CHAT },
	instructions: 'Be helpful.',
	voice: { stt: { model: '@cf/test/stt' }, tts: { model: '@cf/test/tts', speaker: 'luna' } },
}

const step = (id: string, agentId?: string) => ({ id, type: 'agent', prompt: 'Go.', agentId })
const flow = (...steps: unknown[]) => ({ ...base, workflows: [{ name: 'flow', steps }] })

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const row = { source: 'workers-ai' as const, fetchedAt: new Date() }
	await db.insert(modelCatalog).values([
		{
			...row,
			id: CHAT,
			kind: 'chat',
			label: 'Chat',
			price: { input: 1, output: 1 },
			functionCalling: true,
		},
		{ ...row, id: '@cf/test/stt', kind: 'stt', label: 'STT', price: { 'per minute': 1 } },
		{
			...row,
			id: '@cf/test/tts',
			kind: 'tts',
			label: 'TTS',
			price: { 'per 1k characters': 1 },
			voices: ['luna'],
		},
	])
})

async function seedOrg() {
	const id = crypto.randomUUID()
	const now = new Date()
	const owner = { id: `user-${id}`, name: 'Owner', email: `${id}@example.com` }
	const orgId = `org-${id}`
	await db.insert(user).values({ ...owner, emailVerified: true })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db.insert(member).values({
		id: `member-${id}`,
		organizationId: orgId,
		userId: owner.id,
		role: 'owner',
		createdAt: now,
	})
	const principal: Principal = {
		user: { ...owner, image: null },
		isPlatformAdmin: async () => false,
	}
	const addAgent = async (name: string, status: 'active' | 'suspended' = 'active') => {
		const agentId = `agent_${crypto.randomUUID()}`
		const versionId = `agv_${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name,
			templateId: 'assistant',
			templateVersion: 1,
			activeVersionId: versionId,
			createdBy: owner.id,
			status,
		})
		await db.insert(agentVersions).values({
			id: versionId,
			agentId,
			number: 1,
			definition: parseDefinition(base),
			createdBy: owner.id,
		})
		return agentId
	}
	const save = (agentId: string, definition: unknown, expectedVersion?: number) =>
		invoke(saveAgentVersionOp, deps, principal, { agentId, definition, expectedVersion }, orgId)
	return { orgId, principal, addAgent, save }
}

async function activeDefinition(agentId: string) {
	const [row] = await db
		.select({ definition: agentVersions.definition })
		.from(agents)
		.innerJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(eq(agents.id, agentId))
	return parseDefinition(row?.definition)
}

describe('workflow step agents on save', () => {
	it('stores steps that run the owning agent or another agent in the organization', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const buddy = await org.addAgent('Buddy')
		const definition = flow(step('a'), step('b', id), step('c', buddy), step('d', buddy))
		expect((await org.save(id, definition)).versionNumber).toBe(2)
		expect((await activeDefinition(id)).workflows).toEqual(parseDefinition(definition).workflows)
	})

	it('rejects missing, other-org and paused agents, naming the workflow and step', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const foreign = await (await seedOrg()).addAgent('Foreign')
		const paused = await org.addAgent('Paused', 'suspended')
		await expect(org.save(id, flow(step('a'), step('b', 'missing')))).rejects.toThrow(
			'Workflow flow, step b: "missing" is not an agent in this organization.',
		)
		await expect(org.save(id, flow(step('a', foreign)))).rejects.toThrow(
			`"${foreign}" is not an agent in this organization.`,
		)
		await expect(org.save(id, flow(step('a', paused)))).rejects.toThrow('"Paused" is paused.')
		expect((await activeDefinition(id)).workflows).toEqual([])
	})

	it('still saves an agent whose sub-agent or step agent was paused later', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const [helper, buddy] = [await org.addAgent('Helper'), await org.addAgent('Buddy')]
		const definition = { ...flow(step('a', buddy)), subAgents: { agents: [{ agentId: helper }] } }
		await org.save(id, definition)
		await db.update(agents).set({ status: 'suspended' }).where(eq(agents.organizationId, org.orgId))
		expect((await org.save(id, { ...definition, name: 'Renamed' })).versionNumber).toBe(3)
		expect((await activeDefinition(id)).name).toBe('Renamed')
	})

	it('checks more agents than one D1 query can bind', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const buddy = await org.addAgent('Buddy')
		const workflows = Array.from({ length: 10 }, (_, w) => ({
			name: `flow-${w}`,
			steps: Array.from({ length: 20 }, (_, s) =>
				step(`s${s}`, w === 0 && s === 0 ? buddy : `missing-${w}-${s}`),
			),
		}))
		await expect(org.save(id, { ...base, workflows })).rejects.toThrow(
			'Workflow flow-0, step s1: "missing-0-1" is not an agent in this organization.',
		)
	})

	it('reports a broken graph with the path of the field', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		await expect(org.save(id, flow({ ...step('a'), needs: ['gone'] }))).rejects.toThrow(
			'workflows.0.steps.0.needs.0: No step has the id "gone"',
		)
	})
})

describe('saving against an expected version', () => {
	it('refuses an edit that started from an older version, and keeps the newer one', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const edit = (instructions: string) => ({ ...base, instructions })
		expect((await org.save(id, edit('First.'), 1)).versionNumber).toBe(2)
		await expect(org.save(id, edit('Stale.'), 1)).rejects.toMatchObject({
			status: 'CONFLICT',
			message: 'This agent is at version 2, not 1. Reload and try again.',
		})
		expect((await activeDefinition(id)).instructions).toBe('First.')
		expect((await org.save(id, edit('No expectation.'))).versionNumber).toBe(3)
	})

	it('lets only one of two saves from the same version through', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const saves = await Promise.allSettled([org.save(id, base, 1), org.save(id, base, 1)])
		expect(saves.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
		expect(saves.find(({ status }) => status === 'rejected')).toMatchObject({
			reason: { status: 'CONFLICT' },
		})
	})
})

describe('workflow step agents on export and import', () => {
	it('clears them and says how many steps changed', async () => {
		const org = await seedOrg()
		const id = await org.addAgent('Runner')
		const buddy = await org.addAgent('Buddy')
		const definition = flow(step('a', buddy), step('b'))
		await org.save(id, definition)

		const exported = await invoke(exportAgentOp, deps, org.principal, { agentId: id }, org.orgId)
		expect(exported.droppedWorkflowAgents).toBe(1)
		expect(exported.capabilities).toContain('workflows')
		expect(JSON.stringify(exported)).not.toContain(buddy)

		const target = await seedOrg()
		const preview = await invoke(
			previewImportOp,
			deps,
			target.principal,
			{ definition },
			target.orgId,
		)
		expect(preview.notices).toEqual([{ kind: 'workflow-agents-dropped', count: 1 }])
		const imported = await invoke(
			importAgentOp,
			deps,
			target.principal,
			{ definition: exported },
			target.orgId,
		)
		expect(imported.notices).toEqual([])
		expect((await activeDefinition(imported.id)).workflows).toEqual(
			parseDefinition(flow(step('a'), step('b'))).workflows,
		)
	})
})
