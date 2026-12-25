import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { agentWebhookEndpoints } from '@hare/data/schema'
import { WORKFLOW_LIMITS, type WorkflowRunSummary } from '@hare/definition'
import {
	encryptWebhookSecret,
	generateWebhookSecret,
	signStandardWebhook,
	WEBHOOK_HEADERS,
	webhookSecretAad,
} from '@hare/kit'
import { describe, expect, it, vi } from 'vitest'
import { agentRunInstanceName } from '../src/runs'
import { handleWebhookRequest } from '../src/webhooks'
import { stepTurnKey } from '../src/workflows/step-turns'
import { definition, publish, seedAgent, seedBillingOrg } from './helpers'
import { ECHO_PREFIX } from './stub'
import type { HareChat } from './worker'

const KEK = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
const SECRET = generateWebhookSecret()
const rpc = exports.default

const echo = { id: 'echo', type: 'agent', prompt: `${ECHO_PREFIX}{{input}}` }
const gate = { id: 'gate', type: 'approval', message: 'Go on?' }
const withFlow = (steps: unknown[], webhook = false) =>
	definition({ workflows: [{ name: 'flow', triggers: { webhook }, steps }] })

async function seedOwner(def: unknown) {
	const orgId = await seedBillingOrg({ balance: 1_000_000 })
	const userId = `owner-${crypto.randomUUID()}`
	await env.DB.batch([
		env.DB.prepare('insert into user (id, name, email) values (?, ?, ?)').bind(
			userId,
			userId,
			`${userId}@hare.test`,
		),
		env.DB.prepare(
			'insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)',
		).bind(crypto.randomUUID(), orgId, userId, 'owner', Date.now()),
	])
	return { orgId, userId, agentId: await seedAgent(def, 'active', orgId) }
}
type Owner = Awaited<ReturnType<typeof seedOwner>>

const memberStub = ({ agentId, userId }: Owner) =>
	env.HareChat.get(
		env.HareChat.idFromName(connectInstanceName(agentId, userId)),
	) as unknown as DurableObjectStub<HareChat>

const turnsOf = (stub: DurableObjectStub<HareChat>) =>
	runInDurableObject(stub, (agent: HareChat) => agent.getTurns(5))

async function runsOf(owner: Owner) {
	const res = await rpc.listWorkflowRuns(owner)
	if (!res.ok) throw new Error(res.message)
	return JSON.parse(res.resultJson) as WorkflowRunSummary[]
}

const finished = (owner: Owner) =>
	vi.waitFor(
		async () => {
			const runs = await runsOf(owner)
			if (runs.length === 0 || runs.some((r) => r.endedAt === null))
				throw new Error('Not ended yet')
			return runs
		},
		{ timeout: 20_000, interval: 50 },
	)

async function viewOf(owner: Owner, runId: string) {
	const res = await rpc.getWorkflowRun({ ...owner, runId })
	if (!res.ok) throw new Error(res.message)
	return JSON.parse(res.resultJson) as { input: string; steps: { text: string | null }[] }
}

/** The origins recorded for the turns of one step, in the instance that ran it. */
async function stepOrigins(options: { owner: Owner; runId: string; stepId: string }) {
	const { owner, runId, stepId } = options
	const name = await agentRunInstanceName({ ...owner, idempotencyKey: stepTurnKey(runId, stepId) })
	const stub = env.HareChat.get(env.HareChat.idFromName(name))
	return runInDurableObject(stub, (_agent, state) =>
		state.storage.sql
			.exec('SELECT origin FROM hare_turns')
			.toArray()
			.map((r) => r.origin),
	)
}

async function addEndpoint({ orgId, agentId, userId }: Owner) {
	const endpointId = `ep-${crypto.randomUUID()}`
	const encrypted = await encryptWebhookSecret({
		kek: KEK,
		plaintext: SECRET,
		aad: webhookSecretAad({ organizationId: orgId, agentId, endpointId }),
	})
	await createDb(env.DB).insert(agentWebhookEndpoints).values({
		id: endpointId,
		agentId,
		organizationId: orgId,
		targetUserId: userId,
		secretCiphertext: encrypted.ciphertext,
		secretIv: encrypted.iv,
		enabled: true,
		createdBy: userId,
	})
	return endpointId
}

async function deliver(options: {
	owner: Owner
	endpointId: string
	webhookId: string
	body?: string
	/** Later attempts are signed with a new timestamp. */
	attempt?: number
}) {
	const { owner, endpointId, webhookId, body = '{"order":42}', attempt = 0 } = options
	const timestamp = Math.floor(Date.now() / 1000) + attempt
	const signature = await signStandardWebhook({ secret: SECRET, id: webhookId, timestamp, body })
	const res = await handleWebhookRequest(
		new Request(`https://hare.test/hooks/agents/${owner.agentId}/${endpointId}`, {
			method: 'POST',
			headers: {
				[WEBHOOK_HEADERS.id]: webhookId,
				[WEBHOOK_HEADERS.timestamp]: String(timestamp),
				[WEBHOOK_HEADERS.signature]: signature,
			},
			body,
		}),
		{ ...env, WEBHOOK_KEK: KEK },
	)
	return res!
}

const deliveries = async (endpointId: string) =>
	(
		await env.DB.prepare('select * from webhook_deliveries where endpoint_id = ?')
			.bind(endpointId)
			.all()
	).results.length

describe('webhook workflows', () => {
	it('should run the workflow with the event as input, gated as an event', async () => {
		const owner = await seedOwner(withFlow([echo], true))
		const endpointId = await addEndpoint(owner)
		const res = await deliver({ owner, endpointId, webhookId: 'evt-1' })
		expect(res.status).toBe(202)
		expect(await res.json()).toEqual({ ok: true, status: 'started' })

		const [run] = await finished(owner)
		expect(run).toMatchObject({ workflow: 'flow', trigger: 'webhook', status: 'completed' })
		const view = await viewOf(owner, run.runId)
		expect(view.input).toContain('untrusted external data')
		expect(view.input).toContain('<webhook_event>\n{"order":42}\n</webhook_event>')
		expect(view.steps[0]?.text).toContain('{"order":42}')
		expect(await stepOrigins({ owner, runId: run.runId, stepId: 'echo' })).toEqual(['event'])
		expect(await turnsOf(memberStub(owner))).toHaveLength(0)
	})

	it('should make one run of a redelivered event, even when the first was not recorded', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		const first = { owner, endpointId, webhookId: 'evt-1' }
		expect((await deliver(first)).status).toBe(202)
		expect((await deliver({ ...first, attempt: 1 })).status).toBe(200)

		// As after a crash between starting the run and recording the delivery.
		await env.DB.prepare('delete from webhook_deliveries where endpoint_id = ?')
			.bind(endpointId)
			.run()
		const again = await deliver({ ...first, attempt: 2 })
		expect(await again.json()).toEqual({ ok: true, status: 'started' })
		expect(await runsOf(owner)).toHaveLength(1)
	})

	it('should make one run of two deliveries that arrive together', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		const both = await Promise.all(
			[0, 1].map((attempt) => deliver({ owner, endpointId, webhookId: 'evt-1', attempt })),
		)
		expect(both.every((r) => r.ok)).toBe(true)
		expect(await runsOf(owner)).toHaveLength(1)
	})

	it('should start afresh when the first attempt died before creating its instance', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		await runsOf(owner)
		await runInDurableObject(memberStub(owner), (_agent, state) => {
			state.storage.sql.exec(
				`INSERT INTO hare_workflow_runs (run_id, org_id, agent_id, user_id, workflow, trigger_kind, input,
				idempotency_key, status, created_at, checked_at)
				VALUES ('lost', ?, ?, ?, 'flow', 'webhook', '', 'webhook:evt-1', 'queued', ?, ?)`,
				owner.orgId,
				owner.agentId,
				owner.userId,
				Date.now(),
				Date.now(),
			)
		})
		expect((await deliver({ owner, endpointId, webhookId: 'evt-1' })).status).toBe(202)
		const runs = await runsOf(owner)
		expect(runs).toHaveLength(2)
		expect(runs.find((r) => r.runId === 'lost')?.status).toBe('failed')
		expect(runs.find((r) => r.runId !== 'lost')?.endedAt).toBeNull()
	})

	it('should ask the sender to retry at the run limit, then start on the retry', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		for (let i = 0; i < 5; i++)
			expect((await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input: '' })).ok).toBe(true)

		const refused = await deliver({ owner, endpointId, webhookId: 'evt-1' })
		expect(refused.status).toBe(503)
		expect(refused.headers.get('retry-after')).toBe('5')
		expect(await deliveries(endpointId)).toBe(0)

		const [busy] = await runsOf(owner)
		await rpc.cancelWorkflowRun({ ...owner, runId: busy.runId })
		expect((await deliver({ owner, endpointId, webhookId: 'evt-1', attempt: 1 })).status).toBe(202)
		expect(await deliveries(endpointId)).toBe(1)
		expect((await runsOf(owner)).filter((r) => r.trigger === 'webhook')).toHaveLength(1)
	})

	it('should ask the sender to retry when the instance cannot be created', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		const restore = await runInDurableObject(memberStub(owner), (agent: HareChat) => {
			const spy = vi.spyOn(agent, 'runWorkflow').mockRejectedValue(new Error('no capacity'))
			return () => spy.mockRestore()
		})
		expect((await deliver({ owner, endpointId, webhookId: 'evt-1' })).status).toBe(503)
		expect(await deliveries(endpointId)).toBe(0)
		await runInDurableObject(memberStub(owner), restore)

		expect((await deliver({ owner, endpointId, webhookId: 'evt-1', attempt: 1 })).status).toBe(202)
		expect((await runsOf(owner)).filter((r) => r.endedAt === null)).toHaveLength(1)
	})

	it('should send the event to the chat when no workflow takes webhooks', async () => {
		const owner = await seedOwner(withFlow([echo]))
		const endpointId = await addEndpoint(owner)
		const res = await deliver({ owner, endpointId, webhookId: 'evt-1' })
		expect(await res.json()).toEqual({ ok: true, status: 'queued' })
		await vi.waitFor(async () => {
			expect(await turnsOf(memberStub(owner))).toEqual([
				expect.objectContaining({ origin: 'event' }),
			])
		})
		expect(await runsOf(owner)).toEqual([])
	})

	it('should cut an oversized event inside its envelope', async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		const body = `{"text":"${'🐇'.repeat(WORKFLOW_LIMITS.inputChars)}"}`
		expect((await deliver({ owner, endpointId, webhookId: 'evt-1', body })).status).toBe(202)
		const [run] = await runsOf(owner)
		const { input } = await viewOf(owner, run.runId)
		expect(input.length).toBeLessThanOrEqual(WORKFLOW_LIMITS.inputChars)
		expect(input.length).toBeGreaterThan(WORKFLOW_LIMITS.inputChars - 3)
		expect(input).toMatch(/🐇\n<\/webhook_event>\nThe payload above was cut/)
		expect(new TextDecoder().decode(new TextEncoder().encode(input))).toBe(input)
	})

	it("should keep a member's own idempotency key apart from the event's", async () => {
		const owner = await seedOwner(withFlow([gate], true))
		const endpointId = await addEndpoint(owner)
		for (const idempotencyKey of ['evt-1', 'webhook:evt-1'])
			await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input: 'mine', idempotencyKey })
		expect((await deliver({ owner, endpointId, webhookId: 'evt-1' })).status).toBe(202)
		expect((await runsOf(owner)).map((r) => r.trigger).sort()).toEqual(['api', 'api', 'webhook'])
	})
})

describe('run origin', () => {
	it('should gate a member-started run as api', async () => {
		const owner = await seedOwner(withFlow([echo]))
		await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input: 'hi' })
		const [run] = await finished(owner)
		expect(run?.trigger).toBe('api')
		expect(await stepOrigins({ owner, runId: run.runId, stepId: 'echo' })).toEqual(['api'])
	})

	it('should ignore an origin in the public runAgent body', async () => {
		const owner = await seedOwner(definition())
		const idempotencyKey = 'mine'
		const body = { ...owner, prompt: 'hello', idempotencyKey, origin: 'event' }
		expect(await rpc.runAgent(body)).toMatchObject({ ok: true })
		const name = await agentRunInstanceName({ ...owner, idempotencyKey })
		const stub = env.HareChat.get(
			env.HareChat.idFromName(name),
		) as unknown as DurableObjectStub<HareChat>
		expect(await turnsOf(stub)).toEqual([expect.objectContaining({ origin: 'api' })])
	})

	it('should keep structured output in an event-started step', async () => {
		const schema = {
			type: 'object',
			properties: { city: { type: 'string' } },
			required: ['city'],
			additionalProperties: false,
		}
		const run = async (webhook: boolean) => {
			const owner = await seedOwner(
				definition({
					responseSchema: schema,
					workflows: [
						{
							name: 'flow',
							triggers: { webhook },
							steps: [{ ...echo, prompt: `${ECHO_PREFIX}{"city":"Oslo"}` }],
						},
					],
				}),
			)
			if (webhook)
				await deliver({ owner, endpointId: await addEndpoint(owner), webhookId: 'evt-1' })
			else await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input: '' })
			const [ended] = await finished(owner)
			return (await viewOf(owner, ended.runId)).steps[0]
		}
		const byEvent = await run(true)
		expect(byEvent).toMatchObject({ status: 'completed', output: { city: 'Oslo' } })
		expect(byEvent).toMatchObject({ output: ((await run(false)) as { output?: unknown }).output })
	})
})

describe('scheduled workflows', () => {
	const task = { name: 'Digest', prompt: 'the digest', schedule: 'every day at 09:00' }
	const at = Date.now()

	it('should run the workflow with the prompt as input, once per occurrence', async () => {
		const owner = await seedOwner(withFlow([echo]))
		const stub = memberStub(owner)
		const created = await stub.createScheduledTask({ ...task, workflow: 'flow' })
		expect(created.workflow).toBe('flow')
		await stub.runScheduledTaskForTest(created.id, at)
		await stub.runScheduledTaskForTest(created.id, at)

		const runs = await finished(owner)
		expect(runs).toHaveLength(1)
		expect(runs[0]).toMatchObject({ trigger: 'schedule', status: 'completed' })
		const { runId } = runs[0]!
		expect((await viewOf(owner, runId)).steps[0]?.text).toBe('the digest')
		expect(await stepOrigins({ owner, runId, stepId: 'echo' })).toEqual(['event'])
		expect(await turnsOf(stub)).toHaveLength(0)

		await stub.runScheduledTaskForTest(created.id, at + 1)
		await vi.waitFor(async () => expect(await runsOf(owner)).toHaveLength(2))
		const [listed] = await stub.listScheduledTasks()
		expect(listed).toMatchObject({ workflow: 'flow', lastError: null })
		await finished(owner)
	})

	it('should set, keep and clear the workflow of a task', async () => {
		const owner = await seedOwner(withFlow([echo]))
		const stub = memberStub(owner)
		const { id, workflow } = await stub.createScheduledTask(task)
		expect(workflow).toBeNull()
		expect((await stub.updateScheduledTask({ id, workflow: 'flow' })).workflow).toBe('flow')
		expect((await stub.updateScheduledTask({ id, name: 'Renamed' })).workflow).toBe('flow')
		expect((await stub.updateScheduledTask({ id, workflow: null })).workflow).toBeNull()
		await runInDurableObject(stub, async (agent: HareChat) => {
			await expect(
				agent.createScheduledTask({ ...task, prompt: ' ', workflow: 'flow' }),
			).rejects.toThrow(/prompt/i)
			await expect(agent.createScheduledTask({ ...task, workflow: 'nope' })).rejects.toThrow(
				/no workflow named "nope"/,
			)
			await expect(agent.updateScheduledTask({ id, workflow: 'nope' })).rejects.toThrow(
				/no workflow named "nope"/,
			)
		})

		await stub.runScheduledTaskForTest(id, at)
		await vi.waitFor(async () => expect(await turnsOf(stub)).toHaveLength(1))
		expect(await runsOf(owner)).toEqual([])
	})

	it('should record a removed workflow or a refused start as the last error', async () => {
		const owner = await seedOwner(withFlow([gate]))
		const stub = memberStub(owner)
		const { id } = await stub.createScheduledTask({ ...task, workflow: 'flow' })
		for (let i = 0; i < 5; i++)
			await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input: '' })
		await stub.runScheduledTaskForTest(id, at)
		expect((await stub.listScheduledTasks())[0]?.lastError).toMatch(/At most 5 workflow runs/)

		await publish(owner.agentId, definition())
		await stub.runScheduledTaskForTest(id, at + 1)
		expect((await stub.listScheduledTasks())[0]?.lastError).toMatch(/no workflow named "flow"/)
		expect((await runsOf(owner)).filter((r) => r.trigger === 'schedule')).toEqual([])
	})

	it('should pause and edit a task whose workflow is gone, and refuse to turn it on again', async () => {
		const owner = await seedOwner(withFlow([gate]))
		const stub = memberStub(owner)
		const { id } = await stub.createScheduledTask({ ...task, workflow: 'flow' })
		await publish(owner.agentId, definition())

		// The client may send the saved name back unchanged.
		const edited = await stub.updateScheduledTask({ id, name: 'Renamed', workflow: 'flow' })
		expect(edited).toMatchObject({ name: 'Renamed', enabled: true, workflow: 'flow' })
		const paused = await stub.updateScheduledTask({ id, enabled: false })
		expect(paused).toMatchObject({ enabled: false, workflow: 'flow' })
		expect((await stub.updateScheduledTask({ id, prompt: 'other' })).prompt).toBe('other')
		await runInDurableObject(stub, async (agent: HareChat) => {
			await expect(agent.updateScheduledTask({ id, enabled: true })).rejects.toThrow(
				/no workflow named "flow"/,
			)
			await expect(agent.updateScheduledTask({ id, prompt: ' ' })).rejects.toThrow()
		})
		expect((await stub.listScheduledTasks())[0]).toMatchObject({ enabled: false, prompt: 'other' })
		const cleared = await stub.updateScheduledTask({ id, enabled: true, workflow: null })
		expect(cleared).toMatchObject({ enabled: true, workflow: null })
	})

	it('should add the column to a table made before it', async () => {
		const owner = await seedOwner(withFlow([echo]))
		const stub = memberStub(owner)
		await runInDurableObject(stub, (_agent, state) => {
			state.storage.sql.exec('DROP TABLE IF EXISTS hare_schedules')
			state.storage.sql.exec(`CREATE TABLE hare_schedules (id TEXT PRIMARY KEY, name TEXT NOT NULL,
				prompt TEXT NOT NULL, schedule TEXT NOT NULL, timezone TEXT, enabled INTEGER NOT NULL DEFAULT 1,
				last_run_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
			state.storage.sql.exec(
				`INSERT INTO hare_schedules (id, name, prompt, schedule, enabled, created_at, updated_at)
				VALUES ('old', 'Old', 'hi', 'every day at 09:00', 1, 1, 1)`,
			)
		})
		await runInDurableObject(stub, (_agent, state) => state.abort('restart')).catch(() => {})
		const restarted = memberStub(owner)
		expect(await restarted.listScheduledTasks()).toEqual([
			expect.objectContaining({ id: 'old', workflow: null }),
		])
		expect((await restarted.updateScheduledTask({ id: 'old', workflow: 'flow' })).workflow).toBe(
			'flow',
		)
	})
})
