// Workflow runs through hare-web's own deps: the HARE_AGENTS binding behind both `/api/v1` and `/mcp`.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createApi, type Principal } from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import { parseDefinition, type WorkflowRunSummary, type WorkflowRunView } from '@hare/definition'
import { createMcpHandler } from 'agents/mcp/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateAgentDefinition } from '../src/lib/agent-settings-validation'
import { createHareMcpServer } from '../src/lib/mcp.server'
import { buildOperationDeps } from '../src/lib/operation-deps.server'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const MODEL = '@cf/test/workflow-model'
const id = crypto.randomUUID().slice(0, 8)
const owner = { orgId: `org_${id}`, agentId: `agent_${id}`, userId: `u_${id}` }
const RUNS = `${BASE}/api/v1/orgs/${owner.orgId}/agents/${owner.agentId}/workflow-runs`

const definition = parseDefinition({
	name: 'Runner',
	instructions: 'Run.',
	model: { id: MODEL, fallbackId: MODEL },
	workflows: [{ name: 'digest', steps: [{ id: 'draft', type: 'agent', prompt: 'Draft.' }] }],
})

const summary: WorkflowRunSummary = {
	runId: 'run-1',
	agentId: owner.agentId,
	workflow: 'digest',
	status: 'running',
	trigger: 'webhook',
	error: null,
	costMicroUsd: 12,
	createdAt: 1,
	endedAt: null,
}
const view: WorkflowRunView = {
	...summary,
	input: 'today',
	steps: [
		{
			id: 'draft',
			type: 'agent',
			status: 'completed',
			text: '{"items":[1]}',
			output: { items: [1] },
			error: null,
			costMicroUsd: 12,
			startedAt: 1,
			endedAt: 2,
		},
	],
}

const METHODS = [
	'startWorkflowRun',
	'listWorkflowRuns',
	'getWorkflowRun',
	'cancelWorkflowRun',
	'decideWorkflowApproval',
] as const
const binding = env.HARE_AGENTS as unknown as Record<string, unknown>
const rpc = Object.fromEntries(METHODS.map((name) => [name, vi.fn()])) as Record<
	(typeof METHODS)[number],
	ReturnType<typeof vi.fn>
>

const principal: Principal = {
	user: { id: owner.userId, name: 'Runner', email: `${owner.userId}@example.test`, image: null },
	scopes: new Set(['hare:read', 'hare:write']),
	isPlatformAdmin: async () => false,
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const now = new Date()
	await db.insert(user).values({ ...principal.user, emailVerified: true })
	await db
		.insert(organization)
		.values({ id: owner.orgId, name: 'Org', slug: owner.orgId, createdAt: now })
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: owner.orgId,
		userId: owner.userId,
		role: 'member',
		createdAt: now,
	})
	await db.insert(orgBilling).values({ organizationId: owner.orgId, balanceMicroUsd: 1_000_000 })
	await db.insert(agents).values({
		id: owner.agentId,
		organizationId: owner.orgId,
		name: 'Runner',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: `agv_${id}`,
		createdBy: owner.userId,
	})
	await db.insert(agentVersions).values({
		id: `agv_${id}`,
		agentId: owner.agentId,
		number: 1,
		definition,
		createdBy: owner.userId,
	})
})

beforeEach(() => {
	for (const name of METHODS) {
		const result = name === 'listWorkflowRuns' ? [summary] : view
		rpc[name].mockReset().mockResolvedValue({ ok: true, resultJson: JSON.stringify(result) })
		binding[name] = rpc[name]
	}
})
afterEach(() => {
	for (const name of METHODS) delete binding[name]
})

const run = { ...owner, runId: 'run-1' }
/** Each operation over HTTP and MCP, with the RPC input both must produce. */
const CASES = [
	{
		name: 'startWorkflowRun',
		path: '',
		body: { workflow: 'digest', input: 'today', idempotencyKey: 'key-1' },
		args: { workflow: 'digest', input: 'today', idempotencyKey: 'key-1' },
		sent: { ...owner, workflow: 'digest', input: 'today', idempotencyKey: 'key-1' },
		result: view,
	},
	{
		name: 'listWorkflowRuns',
		path: '?limit=5',
		body: undefined,
		args: { limit: 5 },
		sent: { ...owner, limit: 5 },
		result: { runs: [summary] },
	},
	{
		name: 'getWorkflowRun',
		path: '/run-1',
		body: undefined,
		args: { runId: 'run-1' },
		sent: run,
		result: view,
	},
	{
		name: 'cancelWorkflowRun',
		path: '/run-1/cancel',
		body: {},
		args: { runId: 'run-1' },
		sent: run,
		result: view,
	},
	{
		name: 'decideWorkflowApproval',
		path: '/run-1/approvals/review',
		body: { approved: false, reason: 'Not yet' },
		args: { runId: 'run-1', stepId: 'review', approved: false, reason: 'Not yet' },
		sent: { ...run, stepId: 'review', approved: false, reason: 'Not yet' },
		result: view,
	},
] as const

function http(path: string, body?: Record<string, unknown>) {
	const api = createApi({
		...buildOperationDeps(),
		mode: 'hosted',
		principal: async () => principal,
	})
	return api.handle(
		new Request(
			`${RUNS}${path}`,
			body && {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			},
		),
	)
}

async function callTool(options: {
	name: string
	args: Record<string, unknown>
	principal?: Principal
}) {
	const handler = createMcpHandler(
		() =>
			createHareMcpServer({
				deps: { ...buildOperationDeps(), mode: 'hosted' },
				principal: options.principal ?? principal,
			}),
		{ route: '/mcp', corsOptions: false },
	)
	const res = await handler.fetch(
		new Request(`${BASE}/mcp`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					name: options.name,
					arguments: { orgId: owner.orgId, agentId: owner.agentId, ...options.args },
				},
			}),
		}),
	)
	const text = await res.text()
	const line = text.split('\n').find((l) => l.startsWith('data: '))
	const message = JSON.parse(line ? line.slice(6) : text) as {
		result?: {
			isError?: boolean
			structuredContent?: unknown
			content?: Array<{ text?: string }>
		}
	}
	return message.result
}

describe('workflow runs through HARE_AGENTS', () => {
	it.each(CASES)('should send $name the same way over HTTP and MCP', async (testCase) => {
		const { name, path, body, args, sent, result } = testCase
		const res = await http(path, body)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual(result)

		const called = await callTool({ name, args: { ...args, userId: 'victim' } })
		expect(called?.isError).toBeFalsy()
		expect(called?.structuredContent).toEqual(result)

		expect(rpc[name].mock.calls).toEqual([[sent], [sent]])
	})

	it('should map refusals to their HTTP status and an MCP error', async () => {
		const statuses = [
			['BAD_REQUEST', 400],
			['PAYMENT_REQUIRED', 402],
			['FORBIDDEN', 403],
			['NOT_FOUND', 404],
			['CONFLICT', 409],
			['TOO_MANY_REQUESTS', 429],
		] as const
		for (const [status, httpStatus] of statuses) {
			rpc.getWorkflowRun.mockResolvedValue({ ok: false, status, message: 'Refused.' })
			const res = await http('/run-1')
			expect(res.status).toBe(httpStatus)
			expect(await res.json()).toEqual({ error: status, message: 'Refused.' })
		}
		const called = await callTool({ name: 'getWorkflowRun', args: { runId: 'run-1' } })
		expect(called?.isError).toBe(true)
		expect(called?.content?.[0]?.text).toContain('TOO_MANY_REQUESTS')
	})

	it('should fail as a server error when the agent crashes or answers off contract', async () => {
		rpc.getWorkflowRun.mockRejectedValueOnce(new Error('DO crashed'))
		expect((await http('/run-1')).status).toBe(500)
		rpc.getWorkflowRun.mockRejectedValueOnce(new Error('DO crashed'))
		const called = await callTool({ name: 'getWorkflowRun', args: { runId: 'run-1' } })
		expect(called).toMatchObject({ isError: true })
		expect(JSON.stringify(called)).not.toContain('DO crashed')
		rpc.getWorkflowRun.mockResolvedValueOnce({ ok: true, resultJson: '{"runId":"run-1"}' })
		expect((await http('/run-1')).status).toBe(500)
	})

	it('should let a read-only token follow runs but not start one', async () => {
		const readOnly = { ...principal, scopes: new Set(['hare:read']) }
		const listed = await callTool({ name: 'listWorkflowRuns', args: {}, principal: readOnly })
		expect(listed?.isError).toBeFalsy()
		const started = await callTool({
			name: 'startWorkflowRun',
			args: { workflow: 'digest' },
			principal: readOnly,
		})
		expect(started?.content?.[0]?.text).toContain('INSUFFICIENT_SCOPE')
		expect(rpc.startWorkflowRun).not.toHaveBeenCalled()
	})
})

describe('agent settings form', () => {
	it('should accept a definition that carries workflows', () => {
		expect(validateAgentDefinition({ value: definition })).toBeUndefined()
	})
})
