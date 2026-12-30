// Workflow run operations over the HTTP API, against real D1 (miniflare) and a stubbed runner.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import { parseDefinition, type WorkflowRunSummary, type WorkflowRunView } from '@hare/definition'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
	createApi,
	mcpAnnotationsForOperation,
	mcpScopeForOperation,
	operations,
	type Principal,
	type WorkflowRunner,
} from '../src'

const db = createDb(env.DB)
const MODEL = '@cf/test/chat'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seed(
	options: {
		balanceMicroUsd?: number
		dailyCapUsd?: number
		status?: 'active' | 'suspended'
		saved?: boolean
	} = {},
) {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user-${id}`, `org-${id}`, `agent-${id}`]
	const now = new Date()
	await db
		.insert(user)
		.values({ id: userId, name: 'Runner', email: `${id}@example.test`, emailVerified: true })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role: 'member', createdAt: now })
	await db.insert(orgBilling).values({
		organizationId: orgId,
		balanceMicroUsd: options.balanceMicroUsd ?? 1_000_000,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Runner',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: options.saved === false ? null : `v-${id}`,
		status: options.status ?? 'active',
		createdBy: userId,
	})
	await db.insert(agentVersions).values({
		id: `v-${id}`,
		agentId,
		number: 1,
		definition: parseDefinition({
			name: 'Runner',
			instructions: 'Run.',
			model: { id: MODEL, fallbackId: MODEL },
			workflows: [{ name: 'digest', steps: [{ id: 'draft', type: 'agent', prompt: 'Draft.' }] }],
			...(options.dailyCapUsd === undefined
				? {}
				: { limits: { dailyCapUsd: options.dailyCapUsd } }),
		}),
		createdBy: userId,
	})
	return { userId, orgId, agentId }
}
type Fixture = Awaited<ReturnType<typeof seed>>

const summary: WorkflowRunSummary = {
	runId: 'run-1',
	agentId: 'agent-1',
	workflow: 'digest',
	status: 'queued',
	trigger: 'schedule',
	error: null,
	costMicroUsd: 0,
	createdAt: 1,
	endedAt: null,
}
const view: WorkflowRunView = { ...summary, input: '', steps: [] }

function makeRunner() {
	return {
		start: vi.fn<WorkflowRunner['start']>(async () => view),
		list: vi.fn<WorkflowRunner['list']>(async () => [summary]),
		get: vi.fn<WorkflowRunner['get']>(async () => view),
		cancel: vi.fn<WorkflowRunner['cancel']>(async () => view),
		decideApproval: vi.fn<WorkflowRunner['decideApproval']>(async () => view),
	}
}

const principalOf = (userId: string, scopedOrganizationId?: string): Principal => ({
	user: { id: userId, name: 'Runner', email: `${userId}@example.test`, image: null },
	scopedOrganizationId,
	isPlatformAdmin: async () => false,
})

function client(options: { principal: Principal | null; workflows?: WorkflowRunner }) {
	const api = createApi({
		db,
		mode: 'hosted',
		principal: async () => options.principal,
		workflows: options.workflows,
	})
	return async (request: {
		fx: Pick<Fixture, 'orgId' | 'agentId'>
		path?: string
		body?: Record<string, unknown>
	}) => {
		const { orgId, agentId } = request.fx
		const url = `https://hare.test/api/v1/orgs/${orgId}/agents/${agentId}/workflow-runs${request.path ?? ''}`
		const res = await api.handle(
			new Request(
				url,
				request.body && {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(request.body),
				},
			),
		)
		return { status: res.status, body: (await res.json()) as Record<string, unknown> }
	}
}

/** One request per operation. */
const REQUESTS = [
	{ body: { workflow: 'digest' } },
	{},
	{ path: '/run-1' },
	{ path: '/run-1/cancel', body: {} },
	{ path: '/run-1/approvals/review', body: { approved: true } },
]

function expectNotCalled(runner: ReturnType<typeof makeRunner>) {
	for (const call of Object.values(runner)) expect(call).not.toHaveBeenCalled()
}

describe('workflow run access', () => {
	it('should refuse every operation without a session, membership or an agent in the org', async () => {
		const [mine, theirs] = [await seed(), await seed()]
		const runner = makeRunner()
		const signedOut = client({ principal: null, workflows: runner })
		const signedIn = client({ principal: principalOf(mine.userId), workflows: runner })
		for (const request of REQUESTS) {
			expect((await signedOut({ ...request, fx: mine })).status).toBe(401)
			expect((await signedIn({ ...request, fx: theirs })).status).toBe(403)
			const crossOrg = { orgId: mine.orgId, agentId: theirs.agentId }
			expect((await signedIn({ ...request, fx: crossOrg })).status).toBe(404)
		}
		expectNotCalled(runner)
	})

	it('should refuse a token scoped to another org the member belongs to', async () => {
		const [scoped, other] = [await seed(), await seed()]
		await db.insert(member).values({
			id: crypto.randomUUID(),
			organizationId: other.orgId,
			userId: scoped.userId,
			role: 'owner',
			createdAt: new Date(),
		})
		const runner = makeRunner()
		const send = client({ principal: principalOf(scoped.userId, scoped.orgId), workflows: runner })
		for (const request of REQUESTS) {
			expect((await send({ ...request, fx: other })).status).toBe(403)
		}
		expectNotCalled(runner)
		expect((await send({ fx: scoped })).status).toBe(200)
	})

	it('should report a missing runner as a bad request', async () => {
		const fx = await seed()
		const send = client({ principal: principalOf(fx.userId) })
		for (const request of REQUESTS) {
			expect(await send({ ...request, fx })).toMatchObject({
				status: 400,
				body: { message: 'Workflow runner is not configured.' },
			})
		}
	})

	it('should report spend refusals before a missing runner', async () => {
		const noBalance = await seed({ balanceMicroUsd: 0 })
		const noBalanceSend = client({ principal: principalOf(noBalance.userId) })
		expect(await noBalanceSend({ fx: noBalance, body: { workflow: 'digest' } })).toMatchObject({
			status: 402,
		})

		const capped = await seed({ balanceMicroUsd: 1_000_000, dailyCapUsd: 0 })
		const cappedSend = client({ principal: principalOf(capped.userId) })
		expect(await cappedSend({ fx: capped, body: { workflow: 'digest' } })).toMatchObject({
			status: 429,
		})
	})

	it('should take the member and ids from the session and path, never from the body', async () => {
		const fx = await seed()
		const runner = makeRunner()
		const send = client({ principal: principalOf(fx.userId), workflows: runner })
		const spoof = { userId: 'victim', orgId: 'org-x', agentId: 'agent-x', runId: 'x', stepId: 'x' }
		const owner = { orgId: fx.orgId, agentId: fx.agentId, userId: fx.userId }
		const run = { ...owner, runId: 'run-1' }

		for (const request of REQUESTS) {
			const body = request.body && { ...request.body, ...spoof }
			expect((await send({ ...request, body, fx })).status).toBe(200)
		}
		await send({ fx, path: '?limit=5&userId=victim' })

		expect(runner.start.mock.calls).toEqual([[{ ...owner, workflow: 'digest', input: '' }]])
		expect(runner.list.mock.calls).toEqual([[{ ...owner, limit: 20 }], [{ ...owner, limit: 5 }]])
		expect(runner.get.mock.calls).toEqual([[run]])
		expect(runner.cancel.mock.calls).toEqual([[run]])
		expect(runner.decideApproval.mock.calls).toEqual([
			[{ ...run, stepId: 'review', approved: true }],
		])
	})
})

describe('startWorkflowRun', () => {
	it('should pass the input and idempotency key on and return the run', async () => {
		const fx = await seed()
		const runner = makeRunner()
		const send = client({ principal: principalOf(fx.userId), workflows: runner })
		const body = { workflow: 'digest', input: 'today', idempotencyKey: 'key-1' }
		expect(await send({ fx, body })).toEqual({ status: 200, body: view })
		expect(runner.start).toHaveBeenCalledWith({ ...fx, ...body })
	})

	it('should name a workflow the active version does not have', async () => {
		const fx = await seed()
		const runner = makeRunner()
		const send = client({ principal: principalOf(fx.userId), workflows: runner })
		const res = await send({ fx, body: { workflow: 'missing' } })
		expect(res.status).toBe(404)
		expect(res.body.message).toContain('"missing"')
		expectNotCalled(runner)
	})

	it('should refuse without credits, when suspended, or without a saved version', async () => {
		const runner = makeRunner()
		const cases = [
			[{ balanceMicroUsd: 0 }, 402],
			[{ status: 'suspended' }, 403],
			[{ saved: false }, 400],
		] as const
		for (const [options, status] of cases) {
			const fx = await seed(options)
			const send = client({ principal: principalOf(fx.userId), workflows: runner })
			expect((await send({ fx, body: { workflow: 'digest' } })).status).toBe(status)
		}
		expectNotCalled(runner)
	})

	it('should still let a member follow and cancel runs of a suspended agent', async () => {
		const fx = await seed({ status: 'suspended', balanceMicroUsd: 0 })
		const send = client({ principal: principalOf(fx.userId), workflows: makeRunner() })
		expect((await send({ fx, path: '/run-1' })).status).toBe(200)
		expect((await send({ fx, path: '/run-1/cancel', body: {} })).status).toBe(200)
	})

	it('avoids agent_versions/org_billing joins for read/control ops and skips spend-gate queries for keyed starts', async () => {
		const fx = await seed({ balanceMicroUsd: 0 })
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
		const runner = makeRunner()
		const api = createApi({
			db: createDb(wrappedD1),
			mode: 'hosted',
			principal: async () => principalOf(fx.userId),
			workflows: runner,
		})
		const base = `https://hare.test/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/workflow-runs`

		for (const req of [
			new Request(base),
			new Request(`${base}/run-1`),
			new Request(`${base}/run-1/cancel`, { method: 'POST', body: '{}' }),
			new Request(`${base}/run-1/approvals/review`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ approved: true }),
			}),
		]) {
			queries.length = 0
			const res = await api.handle(req)
			expect(res.status).toBe(200)
			expect(queries.some((sql) => sql.includes('agent_versions'))).toBe(false)
			expect(queries.some((sql) => sql.includes('org_billing'))).toBe(false)
		}

		queries.length = 0
		const startRes = await api.handle(
			new Request(base, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ workflow: 'digest', idempotencyKey: 'idem-wf-1' }),
			}),
		)
		expect(startRes.status).toBe(200)
		expect(queries.some((sql) => sql.includes('ledger_entries'))).toBe(false)
		expect(queries.some((sql) => sql.includes('org_provider_keys'))).toBe(false)
	})
})

describe('workflow run inputs and hints', () => {
	it('should reject malformed input before calling the runner', async () => {
		const fx = await seed()
		const runner = makeRunner()
		const send = client({ principal: principalOf(fx.userId), workflows: runner })
		const bad = [
			{ body: { workflow: 'digest', input: 'x'.repeat(16_001) } },
			{ path: '?limit=0' },
			{ path: '?limit=101' },
			{ path: '/run.1' },
			{ path: '/run-1/approvals/review', body: {} },
			{ path: '/run-1/approvals/Not-A-Step', body: { approved: true } },
		]
		for (const request of bad) expect((await send({ ...request, fx })).status).toBe(400)
		expectNotCalled(runner)
	})

	it('should expose reads as read-only and the rest as writes', () => {
		const hints = operations
			.filter((op) => op.http.path.includes('/workflow-runs'))
			.map((op) => {
				const { readOnlyHint, destructiveHint } = mcpAnnotationsForOperation(op)
				return [op.name, mcpScopeForOperation(op), readOnlyHint, destructiveHint]
			})
		expect(hints).toEqual([
			['startWorkflowRun', 'hare:write', false, false],
			['listWorkflowRuns', 'hare:read', true, false],
			['getWorkflowRun', 'hare:read', true, false],
			['cancelWorkflowRun', 'hare:write', false, true],
			['decideWorkflowApproval', 'hare:write', false, false],
		])
	})
})
