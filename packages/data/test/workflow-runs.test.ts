import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	claimWorkflowApproval,
	createDb,
	getWorkflowRun,
	insertWorkflowRun,
	pruneWorkflowRuns,
	updateActiveWorkflowRun,
} from '../src'
import { organization, user } from '../src/auth-schema'
import { agents, workflowRunStatuses, workflowRuns } from '../src/schema'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

async function newRun() {
	const id = crypto.randomUUID()
	const now = new Date()
	const organizationId = `org-${id}`
	const agentId = `agent-${id}`
	const userId = `user-${id}`
	await db
		.insert(organization)
		.values({ id: organizationId, name: 'Org', slug: organizationId, createdAt: now })
	await db.insert(user).values({ id: userId, name: 'User', email: `${id}@hare.test` })
	await db
		.insert(agents)
		.values({ id: agentId, organizationId, name: 'Agent', templateId: 'assistant' })
	const run = { id, organizationId, agentId, userId, steps: [{ id: 'a' }] }
	expect(await insertWorkflowRun(db, run)).toBe(true)
	return run
}

const statusOf = async (id: string) => (await getWorkflowRun(db, id))?.status

describe('workflow_runs data helpers', () => {
	it('records a run once and keeps the first one', async () => {
		const run = await newRun()
		expect(await insertWorkflowRun(db, { ...run, steps: [] })).toBe(false)
		expect(await getWorkflowRun(db, run.id)).toMatchObject({
			status: 'queued',
			steps: [{ id: 'a' }],
			results: [],
			currentStepId: null,
			error: null,
		})
		expect(await getWorkflowRun(db, 'missing')).toBeNull()
	})

	it.each(['completed', 'rejected', 'failed', 'terminated'] as const)(
		'never changes a %s run again',
		async (status) => {
			const { id } = await newRun()
			expect(await updateActiveWorkflowRun(db, { id, set: { status } })).toBe(true)
			expect(await updateActiveWorkflowRun(db, { id, set: { status: 'running' } })).toBe(false)
			expect(await statusOf(id)).toBe(status)
		},
	)

	it('takes one answer to a pending approval, which can be repeated but not reversed', async () => {
		const { id } = await newRun()
		const claim = (stepId: string, approved: boolean) =>
			claimWorkflowApproval(db, { id, stepId, approved })
		expect(await claim('a', true)).toBe(false)
		await updateActiveWorkflowRun(db, { id, set: { status: 'waiting', currentStepId: 'a' } })
		expect(await claim('b', true)).toBe(false)
		expect(await claim('a', false)).toBe(true)
		expect(await claim('a', true)).toBe(false)
		expect(await claim('a', false)).toBe(true)
		expect((await getWorkflowRun(db, id))?.approvalAnswer).toBe(false)
	})

	it('prunes old runs that finished or never started, never ones under way', async () => {
		const cutoff = new Date('2020-01-01T00:00:00Z')
		const old = new Date(cutoff.getTime() - 1)
		const kept: string[] = []
		for (const status of workflowRunStatuses) {
			const { id } = await newRun()
			await db.update(workflowRuns).set({ status, updatedAt: old }).where(eq(workflowRuns.id, id))
			kept.push(id)
		}
		await pruneWorkflowRuns(db, cutoff)
		const left = await Promise.all(kept.map(statusOf))
		expect(left.filter(Boolean)).toEqual(['running', 'sleeping', 'waiting'])
	})

	it('goes with its organization', async () => {
		const run = await newRun()
		await db.delete(organization).where(eq(organization.id, run.organizationId))
		expect(await getWorkflowRun(db, run.id)).toBeNull()
	})
})
