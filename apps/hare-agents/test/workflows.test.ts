// Durable agent workflows end to end: RPC in, the Workflows engine, HareChat turns, and the D1 run row.
import {
	createExecutionContext,
	createScheduledController,
	introspectWorkflow,
	introspectWorkflowInstance,
} from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HareAgents } from '../src/server'
import type { StartWorkflowRpcInput, WorkflowRpcResponse, WorkflowRunView } from '../src/workflows'
import { chargesOf, definition, seedAgent, seedBillingOrg, seedMember } from './helpers'
import { ECHO_WORD, FAIL_ONCE_WORD, FAIL_WORD } from './stub'

// Each test chains several agent turns, which take many seconds on a busy machine.
vi.setConfig({ testTimeout: 90_000 })

const workflow = env.AGENT_WORKFLOW!
type Steps = StartWorkflowRpcInput['steps']
type Owner = { orgId: string; agentId: string; userId: string }

const say = (id: string, prompt = 'hi') => ({ type: 'agent' as const, id, prompt })
const approval = (id: string) => ({ type: 'approval' as const, id, message: 'Go on?' })

async function seedOwner(balance = 1_000_000): Promise<Owner> {
	const orgId = await seedBillingOrg({ balance })
	const [agentId, userId] = await Promise.all([
		seedAgent(definition(), 'active', orgId),
		seedMember(orgId),
	])
	return { orgId, agentId, userId }
}

/** Skips sleeps and retry delays in every run started while it is open. */
async function fastEngine() {
	const engine = await introspectWorkflow(workflow)
	await engine.modifyAll(async (m) => {
		await m.disableSleeps()
		await m.disableRetryDelays()
	})
	return engine
}

function unwrap(res: WorkflowRpcResponse): WorkflowRunView {
	if (!res.ok) throw new Error(`${res.status}: ${res.message}`)
	return res.result
}

const start = async (owner: Owner, steps: Steps) =>
	unwrap(await exports.default.startWorkflow({ ...owner, steps }))

async function until(owner: Owner, runId: string, status: WorkflowRunView['status']) {
	return vi.waitFor(
		async () => {
			const run = unwrap(await exports.default.getWorkflow({ ...owner, runId }))
			expect(run.status).toBe(status)
			return run
		},
		{ timeout: 60_000, interval: 50 },
	)
}

afterEach(() => vi.restoreAllMocks())

describe('running steps', () => {
	it('runs steps in order, passes outputs on, and charges each turn once', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const started = await start(owner, [
			say('draft'),
			{ type: 'sleep', id: 'pause', seconds: 3_600 },
			say('review', `${ECHO_WORD} {{steps.draft.output}}`),
		])
		expect(started).toMatchObject({ status: 'queued', currentStepId: null, results: [] })

		const run = await until(owner, started.runId, 'completed')
		expect(run).toMatchObject({ currentStepId: null, error: null })
		expect(run.results).toEqual([
			{
				id: 'draft',
				type: 'agent',
				output: 'Hello from Hare.',
				truncated: false,
				model: '@cf/test/plain',
				costMicroUsd: expect.any(Number),
			},
			{ id: 'pause', type: 'sleep' },
			expect.objectContaining({ id: 'review', output: `${ECHO_WORD} Hello from Hare.` }),
		])
		expect(await chargesOf(owner.agentId)).toHaveLength(2)
	})

	it('reports a sleeping run as sleeping', async () => {
		await using _ = await introspectWorkflow(workflow)
		const owner = await seedOwner()
		const { runId } = await start(owner, [{ type: 'sleep', id: 'pause', seconds: 3_600 }])
		expect(await until(owner, runId, 'sleeping')).toMatchObject({ currentStepId: 'pause' })
	})

	it('cuts a reply longer than a run stores, and says so', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [
			say('a', `${ECHO_WORD}${'x'.repeat(7_000)}`),
			say('b', `${ECHO_WORD}${'{{steps.a.output}}'.repeat(3)}`),
		])
		const run = await until(owner, runId, 'completed')
		expect(run.results).toMatchObject([{ truncated: false }, { truncated: true }])
		expect((run.results[1] as { output: string }).output).toHaveLength(20_000)
	})
})

describe('failures', () => {
	it('retries a turn that failed, and goes on when the retry succeeds', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [
			say('flaky', `${FAIL_ONCE_WORD} ${crypto.randomUUID()}`),
			say('next'),
		])
		const run = await until(owner, runId, 'completed')
		expect(run.results).toMatchObject([{ output: 'Hello from Hare.' }, { id: 'next' }])
		expect(await chargesOf(owner.agentId)).toHaveLength(2)
	})

	it('does not run or charge again for a turn that failed after a step', async () => {
		await using _ = await fastEngine()
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		// The stub's reply is not JSON, so the turn fails once its only step has been charged.
		const responseSchema = { type: 'object', properties: { ok: { type: 'boolean' } } }
		const owner = {
			orgId,
			agentId: await seedAgent(definition({ responseSchema }), 'active', orgId),
			userId: await seedMember(orgId),
		}
		const { runId } = await start(owner, [say('a')])
		expect((await until(owner, runId, 'failed')).error).toBe('Agent turn failed.')
		expect(await chargesOf(owner.agentId)).toHaveLength(1)
	})

	it('fails the run at the step that keeps failing, and runs nothing after it', async () => {
		await using engine = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [say('ok'), say('bad', FAIL_WORD), say('never')])
		const run = await until(owner, runId, 'failed')
		expect(run).toMatchObject({ currentStepId: 'bad', error: 'Agent turn failed.' })
		expect(run.results.map((r) => r.id)).toEqual(['ok'])
		const [instance] = await engine.get()
		await instance?.waitForStatus('errored')
	})

	it('stops on a refusal with its reason', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner(0)
		const { runId } = await start(owner, [say('a')])
		const run = await until(owner, runId, 'failed')
		expect(run.error).toMatch(/^Out of credits/)
		expect(await chargesOf(owner.agentId)).toHaveLength(0)
	})

	it('does not spend for a member who left while the run was waiting', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [approval('gate'), say('after')])
		await until(owner, runId, 'waiting')
		await env.DB.prepare('delete from member where user_id = ?').bind(owner.userId).run()
		// A former member cannot answer, so the event goes straight to the instance.
		const answer = { ...owner, runId, stepId: 'gate', approved: true }
		expect(await exports.default.answerWorkflowApproval(answer)).toMatchObject({
			status: 'NOT_FOUND',
		})
		await (
			await workflow.get(runId)
		).sendEvent({
			type: 'approval-gate',
			payload: { approved: true },
		})
		await vi.waitFor(
			async () => {
				const row = await env.DB.prepare('select status, error from workflow_runs where id = ?')
					.bind(runId)
					.first()
				expect(row).toMatchObject({
					status: 'failed',
					error: 'The run’s owner is no longer in this organization.',
				})
			},
			{ timeout: 60_000 },
		)
		expect(await chargesOf(owner.agentId)).toHaveLength(0)
	})

	it('records an instance that was terminated outside the app', async () => {
		await using _ = await introspectWorkflow(workflow)
		const owner = await seedOwner()
		const { runId } = await start(owner, [approval('gate')])
		await until(owner, runId, 'waiting')
		await (await workflow.get(runId)).terminate()
		expect(await until(owner, runId, 'terminated')).toMatchObject({ currentStepId: 'gate' })
	})
})

describe('approvals', () => {
	it('waits for an answer, and acts on the first of two that conflict', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [say('draft'), approval('gate'), say('send')])
		const waiting = await until(owner, runId, 'waiting')
		expect(waiting).toMatchObject({ currentStepId: 'gate', results: [{ id: 'draft' }] })

		const answer = (stepId: string, approved: boolean) =>
			exports.default.answerWorkflowApproval({ ...owner, runId, stepId, approved })
		expect(await answer('send', true)).toMatchObject({ ok: false, status: 'CONFLICT' })
		const both = await Promise.all([answer('gate', true), answer('gate', false)])
		expect(both.filter((r) => r.ok)).toHaveLength(1)
		expect(both.find((r) => !r.ok)).toMatchObject({ status: 'CONFLICT' })
		const approved = both[0].ok

		const run = await until(owner, runId, approved ? 'completed' : 'rejected')
		expect(run.results).toMatchObject([
			{ id: 'draft' },
			{ id: 'gate', approved },
			...(approved ? [{ id: 'send' }] : []),
		])
		expect(await answer('gate', approved)).toMatchObject({ ok: false, status: 'CONFLICT' })
	})

	it('ends as rejected, running nothing more, when refused', async () => {
		await using _ = await fastEngine()
		const owner = await seedOwner()
		const { runId } = await start(owner, [approval('gate'), say('send')])
		await until(owner, runId, 'waiting')
		await exports.default.answerWorkflowApproval({
			...owner,
			runId,
			stepId: 'gate',
			approved: false,
		})
		const run = await until(owner, runId, 'rejected')
		expect(run.results).toEqual([{ id: 'gate', type: 'approval', approved: false }])
		expect(await chargesOf(owner.agentId)).toHaveLength(0)
	})

	it('fails when nobody answers in time', async () => {
		const owner = await seedOwner()
		await using engine = await introspectWorkflow(workflow)
		await engine.modifyAll((m) => m.forceEventTimeout({ name: 'gate' }))
		const { runId } = await start(owner, [approval('gate')])
		expect((await until(owner, runId, 'failed')).error).toBe(
			'Approval "gate" was not answered in time.',
		)
	})

	it('lets an answer that could not be delivered be sent again, but not reversed', async () => {
		await using _ = await introspectWorkflow(workflow)
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const owner = await seedOwner()
		const { runId } = await start(owner, [approval('gate')])
		await until(owner, runId, 'waiting')
		const broken = new HareAgents(createExecutionContext(), {
			...env,
			AGENT_WORKFLOW: { get: () => Promise.reject(new Error('down')) },
		} as never)
		const answer = { ...owner, runId, stepId: 'gate', approved: true }
		expect(await broken.answerWorkflowApproval(answer)).toMatchObject({ status: 'UNAVAILABLE' })
		expect(
			await exports.default.answerWorkflowApproval({ ...answer, approved: false }),
		).toMatchObject({ status: 'CONFLICT' })
		expect(await exports.default.answerWorkflowApproval(answer)).toMatchObject({ ok: true })
		await until(owner, runId, 'completed')
	})
})

describe('terminateWorkflow', () => {
	it('stops a waiting run for good, and is safe to repeat', async () => {
		await using _ = await introspectWorkflow(workflow)
		const owner = await seedOwner()
		const { runId } = await start(owner, [approval('gate'), say('send')])
		await until(owner, runId, 'waiting')
		const stop = () => exports.default.terminateWorkflow({ ...owner, runId })
		expect(unwrap(await stop())).toMatchObject({ status: 'terminated', currentStepId: 'gate' })
		expect(unwrap(await stop()).status).toBe('terminated')
		expect(
			await exports.default.answerWorkflowApproval({
				...owner,
				runId,
				stepId: 'gate',
				approved: true,
			}),
		).toMatchObject({ ok: false, status: 'CONFLICT' })
		expect((await (await workflow.get(runId)).status()).status).toBe('terminated')
	})

	it('stops before the next step even if the instance itself could not be stopped', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const owner = await seedOwner()
		await using engine = await introspectWorkflow(workflow)
		const { runId } = await start(owner, [approval('gate'), say('send')])
		await until(owner, runId, 'waiting')
		const broken = new HareAgents(createExecutionContext(), {
			...env,
			AGENT_WORKFLOW: { get: () => Promise.reject(new Error('down')) },
		} as never)
		await broken.terminateWorkflow({ ...owner, runId })
		await (
			await workflow.get(runId)
		).sendEvent({
			type: 'approval-gate',
			payload: { approved: true },
		})
		const [instance] = await engine.get()
		await instance?.waitForStatus('errored')
		expect(unwrap(await exports.default.getWorkflow({ ...owner, runId })).status).toBe('terminated')
		expect(await chargesOf(owner.agentId)).toHaveLength(0)
	})
})

describe('startWorkflow', () => {
	it('refuses invalid steps, non-members, other orgs’ agents and suspended agents', async () => {
		const [owner, other] = await Promise.all([seedOwner(), seedOwner()])
		const suspended = await seedAgent(definition(), 'suspended', owner.orgId)
		const attempt = (over: Partial<StartWorkflowRpcInput>) =>
			exports.default.startWorkflow({ ...owner, steps: [say('a')], ...over })
		expect(await attempt({ steps: [] })).toMatchObject({ status: 'BAD_REQUEST' })
		expect(await attempt({ userId: other.userId })).toMatchObject({ status: 'FORBIDDEN' })
		expect(await attempt({ agentId: other.agentId })).toMatchObject({ status: 'NOT_FOUND' })
		expect(await attempt({ agentId: suspended })).toMatchObject({ status: 'FORBIDDEN' })
		const { results } = await env.DB.prepare('select id from workflow_runs where user_id = ?')
			.bind(owner.userId)
			.all()
		expect(results).toEqual([])
	})

	it('runs a repeated key once, and refuses it with other steps', async () => {
		await using engine = await fastEngine()
		const owner = await seedOwner()
		const begin = (prompt: string) =>
			exports.default.startWorkflow({
				...owner,
				steps: [say('a', prompt)],
				idempotencyKey: 'once',
			})
		const [first, second] = (await Promise.all([begin('hi'), begin('hi')])).map(unwrap)
		expect(second?.runId).toBe(first?.runId)
		await until(owner, first!.runId, 'completed')
		expect(unwrap(await begin('hi'))).toMatchObject({ runId: first!.runId, status: 'completed' })
		expect(await begin('other')).toMatchObject({ ok: false, status: 'CONFLICT' })
		expect(await engine.get()).toHaveLength(1)
		expect(await chargesOf(owner.agentId)).toHaveLength(1)
	})

	it('starts on a retry of the key when the instance could not be created', async () => {
		await using _ = await fastEngine()
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const owner = await seedOwner()
		const down = () => Promise.reject(new Error('down'))
		const broken = new HareAgents(createExecutionContext(), {
			...env,
			AGENT_WORKFLOW: { create: down, get: down },
		} as never)
		const input = { ...owner, steps: [say('a')], idempotencyKey: 'retry' }
		expect(await broken.startWorkflow(input)).toMatchObject({ ok: false, status: 'UNAVAILABLE' })
		const { runId } = unwrap(await exports.default.startWorkflow(input))
		await until(owner, runId, 'completed')

		// Without a key nobody can retry it, so the run is recorded as failed.
		await broken.startWorkflow({ ...owner, steps: [say('a')] })
		const { results } = await env.DB.prepare(
			'select status from workflow_runs where user_id = ? and id <> ?',
		)
			.bind(owner.userId, runId)
			.all()
		expect(results).toEqual([{ status: 'failed' }])
	})

	it('says so when the deployment has no Workflows binding', async () => {
		const owner = await seedOwner()
		const unbound = new HareAgents(createExecutionContext(), {
			...env,
			AGENT_WORKFLOW: undefined,
		} as never)
		expect(await unbound.startWorkflow({ ...owner, steps: [say('a')] })).toEqual({
			ok: false,
			status: 'UNAVAILABLE',
			message: 'Workflows are not configured on this deployment.',
		})
	})
})

describe('run ownership', () => {
	it('hides a run from everyone but the member who started it', async () => {
		await using _ = await introspectWorkflow(workflow)
		const [owner, stranger] = await Promise.all([seedOwner(), seedOwner()])
		const colleague = await seedMember(owner.orgId)
		const { runId } = await start(owner, [approval('gate')])
		await until(owner, runId, 'waiting')
		for (const caller of [
			stranger,
			{ ...owner, userId: colleague },
			{ ...owner, orgId: stranger.orgId },
			{ ...owner, agentId: stranger.agentId },
		]) {
			const input = { ...caller, runId }
			const answer = { ...input, stepId: 'gate', approved: true }
			for (const res of [
				await exports.default.getWorkflow(input),
				await exports.default.terminateWorkflow(input),
				await exports.default.answerWorkflowApproval(answer),
			])
				expect(res).toMatchObject({ ok: false, status: 'NOT_FOUND' })
		}
		expect(unwrap(await exports.default.getWorkflow({ ...owner, runId })).status).toBe('waiting')
	})

	it('runs nothing for an instance created without a recorded run', async () => {
		const id = crypto.randomUUID()
		await using instance = await introspectWorkflowInstance(workflow, id)
		await workflow.create({ id })
		await instance.waitForStatus('errored')
		expect((await instance.getError()).message).toContain('NonRetryableError')
	})
})

describe('retention', () => {
	it('deletes only finished runs older than 30 days', async () => {
		const owner = await seedOwner()
		const now = Date.now()
		const day = 86_400_000
		const insert = (id: string, status: string, age: number) =>
			env.DB.prepare(
				`insert into workflow_runs (id, organization_id, agent_id, user_id, steps, results, status, updated_at)
				values (?, ?, ?, ?, '[]', '[]', ?, ?)`,
			).bind(`${owner.userId}-${id}`, owner.orgId, owner.agentId, owner.userId, status, now - age)
		await env.DB.batch([
			insert('old', 'completed', 31 * day),
			insert('old-active', 'sleeping', 31 * day),
			insert('recent', 'failed', 29 * day),
		])
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const worker = new HareAgents(createExecutionContext(), {
			...env,
			AI_GATEWAY_ID: undefined,
		} as never)
		await worker
			.scheduled(createScheduledController({ scheduledTime: new Date(now), cron: '5 * * * *' }))
			.catch(() => undefined)
		const { results } = await env.DB.prepare(
			'select id from workflow_runs where user_id = ? order by id',
		)
			.bind(owner.userId)
			.all<{ id: string }>()
		expect(results.map((r) => r.id.slice(owner.userId.length + 1))).toEqual([
			'old-active',
			'recent',
		])
	})
})
