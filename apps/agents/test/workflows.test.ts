import { introspectWorkflow, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { type WorkflowRpcResponse, WorkflowRunSummary, WorkflowRunView } from '@hare/definition'
import {
	base64UrlDecode,
	decryptPushPayload,
	generatePushSubscriptionKeys,
	generateVapidKeys,
} from '@hare/kit'
import { describe, expect, it, vi } from 'vitest'
import { agentRunInstanceName } from '../src/runs'
import { definition, ledgerOf, publish, seedAgent, seedBillingOrg } from './helpers'
import {
	BIG_JSON_WORD,
	ECHO_PREFIX,
	FAIL_AFTER_TOOL_PREFIX,
	FAIL_ONCE_PREFIX,
	FAIL_WORD,
	SLOW_WORD,
} from './stub'

const USER = 'user-1'
const rpc = exports.default

const agentStep = (id: string, prompt: string, rest: Record<string, unknown> = {}) => ({
	id,
	type: 'agent',
	prompt,
	...rest,
})
const approval = (id: string, rest: Record<string, unknown> = {}) => ({
	id,
	type: 'approval',
	message: `Allow ${id}?`,
	...rest,
})

const CITY_SCHEMA = {
	type: 'object',
	properties: { city: { type: 'string' } },
	required: ['city'],
	additionalProperties: false,
}

const withFlow = (steps: unknown[], rest: Record<string, unknown> = {}) =>
	definition({ workflows: [{ name: 'flow', steps }], ...rest })

async function addMember(orgId: string, userId = USER) {
	await env.DB.batch([
		env.DB.prepare('insert or ignore into user (id, name, email) values (?, ?, ?)').bind(
			userId,
			userId,
			`${userId}@hare.test`,
		),
		env.DB.prepare(
			'insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)',
		).bind(crypto.randomUUID(), orgId, userId, 'member', Date.now()),
	])
}

/** An org with one member and an agent whose workflow `flow` has these steps. */
async function seedFlow(
	steps: unknown[],
	options: { balance?: number; def?: Record<string, unknown> } = {},
) {
	const orgId = await seedBillingOrg({ balance: options.balance ?? 1_000_000 })
	await addMember(orgId)
	const agentId = await seedAgent(withFlow(steps, options.def), 'active', orgId)
	return { orgId, agentId, userId: USER }
}
type Owner = Awaited<ReturnType<typeof seedFlow>>

function unwrap<T = WorkflowRunView>(res: WorkflowRpcResponse<T>): T {
	if (!res.ok) throw new Error(`${res.status}: ${res.message}`)
	return JSON.parse(res.resultJson) as T
}
const statusOf = (res: { ok: true } | { ok: false; status: string }) => (res.ok ? 'OK' : res.status)

/** A run view, checked against the schema hare-web parses it with; `strict` also catches a field it would drop. */
function viewOf(res: WorkflowRpcResponse<WorkflowRunView>) {
	const raw = unwrap(res)
	expect(WorkflowRunView.strict().parse(raw)).toEqual(raw)
	return raw
}

const start = async (owner: Owner, input = 'hello') =>
	viewOf(await rpc.startWorkflowRun({ ...owner, workflow: 'flow', input }))
const read = async (owner: Owner, runId: string) =>
	viewOf(await rpc.getWorkflowRun({ ...owner, runId }))

async function until(
	options: { owner: Owner; runId: string },
	ready: (run: WorkflowRunView) => boolean,
) {
	return vi.waitFor(
		async () => {
			const run = await read(options.owner, options.runId)
			if (!ready(run)) throw new Error(`Not there yet: ${JSON.stringify(run)}`)
			return run
		},
		{ timeout: 20_000, interval: 50 },
	)
}
const ended = (run: WorkflowRunView) => run.endedAt !== null
const finish = async (owner: Owner, input?: string) => {
	const { runId } = await start(owner, input)
	return until({ owner, runId }, ended)
}
const step = (run: WorkflowRunView, id: string) => run.steps.find((s) => s.id === id)!
const statuses = (run: WorkflowRunView) =>
	Object.fromEntries(run.steps.map((s) => [s.id, s.status]))

const memberStub = (owner: Owner) =>
	env.HareChat.get(env.HareChat.idFromName(connectInstanceName(owner.agentId, owner.userId)))
const prompts = (owner: Owner) =>
	(
		memberStub(owner) as unknown as { streamPromptsForTest(): Promise<string[]> }
	).streamPromptsForTest()

/**
 * Wraps a method of every instance in this isolate and returns the undo. RPC finds methods on the prototype,
 * so that is where the wrapper goes.
 */
function patchMethod(
	stub: ReturnType<typeof memberStub>,
	name: string,
	wrapper: (original: () => unknown) => unknown,
) {
	return runInDurableObject(stub, (agent) => {
		let proto = Object.getPrototypeOf(agent) as Record<string, unknown>
		while (!Object.hasOwn(proto, name))
			proto = Object.getPrototypeOf(proto) as Record<string, unknown>
		const original = Object.getOwnPropertyDescriptor(proto, name)!
		const method = original.value as (...args: unknown[]) => unknown
		proto[name] = async function (this: unknown, ...args: unknown[]) {
			return wrapper(() => method.apply(this, args))
		}
		return () => {
			Object.defineProperty(proto, name, original)
		}
	})
}

/** Retries and sleeps take no time in runs created while this is held. */
async function fast() {
	const introspector = await introspectWorkflow(env.HARE_WORKFLOW)
	await introspector.modifyAll(async (m) => {
		await m.disableRetryDelays()
		await m.disableSleeps()
	})
	return introspector
}

describe('workflow runs', () => {
	it('should run steps in order and pass each output to the next', async () => {
		const owner = await seedFlow([
			agentStep('draft', `${ECHO_PREFIX}draft of {{input}}`),
			agentStep('edit', `${ECHO_PREFIX}edited {{steps.draft.text}}`, { needs: ['draft'] }),
		])
		const started = await start(owner, 'the memo')
		expect(started).toMatchObject({ workflow: 'flow', input: 'the memo', endedAt: null })
		const run = await until({ owner, runId: started.runId }, ended)

		expect(run).toMatchObject({ status: 'completed', error: null })
		expect(step(run, 'edit').text).toBe('edited draft of the memo')
		const { charges } = await ledgerOf(owner.orgId)
		expect(charges).toHaveLength(2)
		expect(run.costMicroUsd).toBe(-charges.reduce((sum, c) => sum + c.microUsd, 0))
		const { input: _input, steps: _steps, ...summary } = run
		const listed = unwrap<WorkflowRunSummary[]>(await rpc.listWorkflowRuns(owner))
		expect(listed).toEqual([summary])
		expect(WorkflowRunSummary.strict().parse(listed[0])).toEqual(summary)
	})

	it('should fan out, join, and skip a step whose condition does not hold', async () => {
		const owner = await seedFlow([
			agentStep('a', `${ECHO_PREFIX}yes`),
			agentStep('b', `${ECHO_PREFIX}b`, { needs: ['a'] }),
			agentStep('c', `${ECHO_PREFIX}c`, {
				needs: ['a'],
				when: { step: 'a', op: 'equals', value: 'no' },
			}),
			agentStep('d', `${ECHO_PREFIX}d`, { needs: ['a'] }),
			agentStep('any', `${ECHO_PREFIX}{{steps.b.text}}`, { needs: ['b', 'c'], join: 'any' }),
			agentStep('all', `${ECHO_PREFIX}{{steps.b.text}}{{steps.d.text}}`, { needs: ['b', 'd'] }),
		])
		const run = await finish(owner)
		expect(run.status).toBe('completed')
		expect(statuses(run)).toMatchObject({ c: 'skipped', any: 'completed', all: 'completed' })
		expect(step(run, 'all').text).toBe('bd')
	})

	it('should pass structured output between steps', async () => {
		const owner = await seedFlow(
			[
				agentStep('pick', `${ECHO_PREFIX}{"city":"Oslo"}`),
				approval('check', { needs: ['pick'], message: 'Go to {{steps.pick.output.city}}?' }),
			],
			{
				def: {
					responseSchema: CITY_SCHEMA,
				},
			},
		)
		const { runId } = await start(owner)
		const run = await until({ owner, runId }, (r) => step(r, 'check').status === 'waiting')
		expect(step(run, 'pick').output).toEqual({ city: 'Oslo' })
		expect(step(run, 'check').text).toBe('Go to Oslo?')
		await rpc.cancelWorkflowRun({ ...owner, runId })
	})

	it('should keep parallel approvals apart and accept one decision each', async () => {
		const owner = await seedFlow([
			approval('left'),
			approval('right'),
			agentStep('after', `${ECHO_PREFIX}{{steps.left.text}}/{{steps.right.text}}`, {
				needs: ['left', 'right'],
			}),
		])
		const { runId } = await start(owner)
		const waiting = await until(
			{ owner, runId },
			(r) => step(r, 'left').status === 'waiting' && step(r, 'right').status === 'waiting',
		)
		expect(waiting.status).toBe('waiting')

		const right = { ...owner, runId, stepId: 'right', approved: true, reason: 'fine' }
		// Decided as soon as the step reads as waiting, which may be before the Workflow listens for it.
		const decided = unwrap(await rpc.decideWorkflowApproval(right))
		expect(statuses(decided)).toMatchObject({ left: 'waiting', right: 'completed' })
		expect(statusOf(await rpc.decideWorkflowApproval({ ...right, approved: false }))).toBe(
			'CONFLICT',
		)
		expect(statusOf(await rpc.decideWorkflowApproval({ ...right, stepId: 'after' }))).toBe(
			'NOT_FOUND',
		)
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'left', approved: true })
		const run = await until({ owner, runId }, ended)
		expect(run.status).toBe('completed')
		expect(step(run, 'after').text).toBe('Approved/fine')
	})

	it('should fail the run on a rejection and end the approval beside it', async () => {
		const owner = await seedFlow([
			approval('gate'),
			approval('other'),
			agentStep('after', 'never', { needs: ['gate'] }),
		])
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => r.steps.filter((s) => s.status === 'waiting').length === 2)
		await rpc.decideWorkflowApproval({
			...owner,
			runId,
			stepId: 'gate',
			approved: false,
			reason: 'too risky',
		})
		const run = await until({ owner, runId }, ended)
		expect(run).toMatchObject({ status: 'failed', error: 'Step "gate": Rejected: too risky' })
		expect(statuses(run)).toEqual({ gate: 'failed', other: 'cancelled', after: 'cancelled' })
		expect(
			statusOf(
				await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'other', approved: true }),
			),
		).toBe('CONFLICT')
		// Returning from run() with a wait still open ends the instance.
		await vi.waitFor(
			async () =>
				expect((await (await env.HARE_WORKFLOW.get(runId)).status()).status).toBe('complete'),
			{ timeout: 5000 },
		)
	})

	it('should fail an approval nobody answers in time', async () => {
		await using introspector = await introspectWorkflow(env.HARE_WORKFLOW)
		await introspector.modifyAll((m) => m.forceEventTimeout({ name: 'gate:answer' }))
		const run = await finish(await seedFlow([approval('gate', { timeoutHours: 2 })]))
		expect(run).toMatchObject({
			status: 'failed',
			error: 'Step "gate": Not answered within 2 hours.',
		})
	})

	it('should sleep and go on', async () => {
		await using _ = await fast()
		const owner = await seedFlow([
			{ id: 'nap', type: 'sleep', minutes: 60 },
			agentStep('after', `${ECHO_PREFIX}up`, { needs: ['nap'] }),
		])
		const run = await finish(owner)
		expect(statuses(run)).toEqual({ nap: 'completed', after: 'completed' })
	})
})

describe('billing and retries', () => {
	it('should make no second model call or charge when a completed turn is retried', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const prompt = `${ECHO_PREFIX}keyed ${crypto.randomUUID()}`
		const input = { ...owner, prompt, idempotencyKey: crypto.randomUUID() }
		const first = await rpc.runAgent(input)
		const second = await rpc.runAgent(input)
		expect(first.ok && first.result.text).toBe(prompt.slice(ECHO_PREFIX.length))
		expect(second).toEqual(first)
		expect((await prompts(owner)).filter((p) => p === prompt)).toHaveLength(1)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should join a running turn instead of starting another', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const prompt = `${SLOW_WORD} ${crypto.randomUUID()}`
		const input = { ...owner, prompt, idempotencyKey: crypto.randomUUID() }
		const first = rpc.runAgent(input)
		await vi.waitFor(async () => expect(await prompts(owner)).toContain(prompt))
		const [a, b] = await Promise.all([first, rpc.runAgent(input)])
		expect(b).toEqual(a)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should not pay again when a step retries after its turn completed', async () => {
		await using _ = await fast()
		const prompt = `${ECHO_PREFIX}once ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('work', prompt, { retries: 1 })])
		// The turn finishes but its reply is lost, so the step retries with its turn already done.
		let replies = 0
		const restore = await patchMethod(memberStub(owner), 'runAgentTurn', async (original) => {
			const reply = await original()
			if (replies++ === 0) throw new Error('connection lost')
			return reply
		})
		const run = await finish(owner).finally(restore)
		expect(run.status).toBe('completed')
		expect(replies).toBe(2)
		expect((await prompts(owner)).filter((p) => p === prompt)).toHaveLength(1)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should keep a paid result whose report is lost, even with no retries', async () => {
		await using _ = await fast()
		const prompt = `${ECHO_PREFIX}paid ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('work', prompt, { retries: 0 })])
		let reports = 0
		const restore = await patchMethod(memberStub(owner), 'completeWorkflowStep', (original) => {
			if (reports++ === 0) throw new Error('connection lost')
			return original()
		})
		const run = await finish(owner).finally(restore)
		expect(run.status).toBe('completed')
		expect(reports).toBe(2)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should add what a failed attempt spent to the attempt that succeeded', async () => {
		await using _ = await fast()
		const prompt = `${FAIL_AFTER_TOOL_PREFIX} ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('flaky', prompt, { retries: 1 })])
		const run = await finish(owner)
		expect(run.status).toBe('completed')
		const { charges } = await ledgerOf(owner.orgId)
		expect(new Set(charges.map((c) => c.turnId)).size).toBe(2)
		expect(run.costMicroUsd).toBe(-charges.reduce((sum, c) => sum + c.microUsd, 0))
	})

	it('should fail on structured output too large to keep, and still show its cost', async () => {
		const owner = await seedFlow([agentStep('big', BIG_JSON_WORD, { retries: 3 })], {
			def: { responseSchema: CITY_SCHEMA },
		})
		const run = await finish(owner)
		expect(run.error).toBe('Step "big": The structured output is larger than 128 KiB.')
		const { charges } = await ledgerOf(owner.orgId)
		expect(charges).toHaveLength(1)
		expect(run.costMicroUsd).toBe(-charges[0]!.microUsd)
	})

	it('should not report a failed run as ended before its cost is recorded', async () => {
		const owner = await seedFlow([agentStep('big', BIG_JSON_WORD)], {
			def: { responseSchema: CITY_SCHEMA },
		})
		// A slow stop holds open the gap between the step failing and its cost arriving.
		const restore = await patchMethod(memberStub(owner), 'stopIsolatedRun', async (original) => {
			await new Promise((resolve) => setTimeout(resolve, 500))
			return original()
		})
		const run = await finish(owner).finally(restore)
		expect(run.status).toBe('failed')
		const { charges } = await ledgerOf(owner.orgId)
		expect(run.costMicroUsd).toBe(-charges[0]!.microUsd)
	})

	it('should fail a step that times out', async () => {
		await using introspector = await introspectWorkflow(env.HARE_WORKFLOW)
		await introspector.modifyAll(async (m) => {
			await m.disableRetryDelays()
			await m.forceStepTimeout({ name: 'slow' })
		})
		const owner = await seedFlow([agentStep('slow', 'x', { retries: 1, timeoutMinutes: 3 })])
		const run = await finish(owner)
		expect(run).toMatchObject({
			status: 'failed',
			error: 'Step "slow": Timed out after 3 minutes.',
		})
	})

	it('should report what a finished run spent when stopped and still answer its key for free', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const idempotencyKey = crypto.randomUUID()
		const input = { ...owner, prompt: 'hi', idempotencyKey }
		const run = await rpc.runAgent(input)
		const name = await agentRunInstanceName({ ...owner, idempotencyKey })
		const spent = await env.HareChat.get(env.HareChat.idFromName(name)).stopIsolatedRun()
		expect(spent).toBeGreaterThan(0)
		expect(spent).toBe(run.ok && run.result.costMicroUsd)
		expect(await rpc.runAgent(input)).toEqual(run)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should never run a key that was stopped before it finished', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const idempotencyKey = crypto.randomUUID()
		const name = await agentRunInstanceName({ ...owner, idempotencyKey })
		expect(await env.HareChat.get(env.HareChat.idFromName(name)).stopIsolatedRun()).toBe(0)
		const input = { ...owner, prompt: 'hi', idempotencyKey }
		for (const _ of [1, 2])
			expect(await rpc.runAgent(input)).toMatchObject({
				ok: false,
				message: 'This run was stopped.',
			})
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(0)
	})

	it('should retry a failed turn and charge only the one that answered', async () => {
		await using _ = await fast()
		const prompt = `${FAIL_ONCE_PREFIX} ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('flaky', prompt, { retries: 1 })])
		const run = await finish(owner)
		expect(run.status).toBe('completed')
		expect((await prompts(owner)).filter((p) => p === prompt).length).toBeGreaterThan(1)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should fail after its retries, or go on when the step says continue', async () => {
		await using _ = await fast()
		const failing = await finish(
			await seedFlow([
				agentStep('bad', FAIL_WORD, { retries: 0 }),
				agentStep('after', 'never', { needs: ['bad'] }),
			]),
		)
		expect(failing).toMatchObject({
			status: 'failed',
			error: 'Step "bad": Agent turn failed.',
		})
		expect(statuses(failing)).toEqual({ bad: 'failed', after: 'cancelled' })

		const going = await finish(
			await seedFlow([
				agentStep('bad', FAIL_WORD, { retries: 0, onError: 'continue' }),
				agentStep('ok', `${ECHO_PREFIX}ok`),
				agentStep('join', `${ECHO_PREFIX}{{steps.ok.text}}`, { needs: ['bad', 'ok'], join: 'any' }),
			]),
		)
		expect(going.status).toBe('completed')
		expect(statuses(going)).toEqual({ bad: 'failed', ok: 'completed', join: 'completed' })
	})

	it('should not retry a refused step', async () => {
		await using introspector = await fast()
		const prompt = `${ECHO_PREFIX}${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('broke', prompt, { retries: 5 })], { balance: 0 })
		const run = await finish(owner)
		expect(run).toMatchObject({ status: 'failed', costMicroUsd: 0 })
		expect(run.error).toMatch(/credit|balance/i)
		expect(await prompts(owner)).not.toContain(prompt)
		// The refusal is the step's first and only result, not an error it retried.
		const [instance] = await introspector.get()
		expect(await instance!.waitForStepResult({ name: 'broke' })).toMatchObject({ ok: false })
	})

	it('should stop at the next step once the member has left the organization', async () => {
		const owner = await seedFlow([approval('gate'), agentStep('after', 'x', { needs: ['gate'] })])
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => step(r, 'gate').status === 'waiting')
		await env.DB.prepare('delete from member where organization_id = ?').bind(owner.orgId).run()
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'gate', approved: true })
		const run = await until({ owner, runId }, ended)
		expect(run.error).toContain('left the organization')
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(0)
	})
})

describe('keyed agent runs', () => {
	const keyed = (owner: Owner, prompt: string, rest: { thread?: 'main' } = {}) => ({
		...owner,
		prompt,
		idempotencyKey: crypto.randomUUID(),
		...rest,
	})

	it.each(['isolated', 'main'] as const)(
		'should refuse a key reused with another prompt on the %s thread',
		async (thread) => {
			const owner = await seedFlow([agentStep('a', 'unused')])
			const input = { ...keyed(owner, `${ECHO_PREFIX}one`), thread }
			const other = { ...input, prompt: `${ECHO_PREFIX}two` }
			const both = await Promise.all([rpc.runAgent(input), rpc.runAgent(other)])
			expect(both.filter((r) => r.ok)).toHaveLength(1)
			const refused = both.findIndex((r) => !r.ok)
			expect(both[refused]).toMatchObject({ status: 'CONFLICT' })
			expect(await rpc.runAgent([input, other][refused]!)).toMatchObject({ status: 'CONFLICT' })
			expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
		},
	)

	it('should start one new turn when a failed key is retried twice at once', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const input = keyed(owner, `${FAIL_ONCE_PREFIX} ${crypto.randomUUID()}`)
		// A native promise: probing an RPC promise's properties makes more promises, which reject unhandled.
		await expect((async () => rpc.runAgent(input))()).rejects.toThrow('Agent turn failed.')
		const [a, b] = await Promise.all([rpc.runAgent(input), rpc.runAgent(input)])
		expect(a.ok).toBe(true)
		expect(b).toEqual(a)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should answer a repeated key on the main thread after the chat is cleared', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')], {
			def: { responseSchema: CITY_SCHEMA },
		})
		const input = keyed(owner, `${ECHO_PREFIX}{"city":"Oslo"}`, { thread: 'main' })
		const first = await rpc.runAgent(input)
		expect(first).toMatchObject({
			ok: true,
			result: { text: '{"city":"Oslo"}', outputJson: '{"city":"Oslo"}' },
		})
		const turns = await runInDurableObject(memberStub(owner), async (agent) => {
			await agent.clearMessages()
			return agent.getTurns()
		})
		expect(turns).toMatchObject([{ origin: 'api', status: 'completed' }])
		expect(await rpc.runAgent(input)).toEqual(first)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(1)
	})

	it('should fail a reply that does not match the response schema', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')], {
			def: { responseSchema: CITY_SCHEMA },
		})
		const input = keyed(owner, `${ECHO_PREFIX}not json`)
		// A native promise: probing an RPC promise's properties makes more promises, which reject unhandled.
		await expect((async () => rpc.runAgent(input))()).rejects.toThrow('Agent turn failed.')
	})

	it('should say why it refused while an unkeyed run waits on the same thread', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')], { balance: 0 })
		const { idempotencyKey: _, ...unkeyed } = keyed(owner, 'hi', { thread: 'main' })
		const both = await Promise.all([
			rpc.runAgent(unkeyed),
			rpc.runAgent(keyed(owner, 'hi', { thread: 'main' })),
		])
		expect(both.map(statusOf)).toEqual(['PAYMENT_REQUIRED', 'PAYMENT_REQUIRED'])
	})
})

describe('isolation', () => {
	it("should not run another organization's agent", async () => {
		const other = await seedFlow([agentStep('a', 'x')])
		const owner = await seedFlow([agentStep('steal', 'x', { agentId: other.agentId })])
		const run = await finish(owner)
		expect(run).toMatchObject({ status: 'failed', error: 'Step "steal": Agent not found.' })
		expect((await ledgerOf(other.orgId)).charges).toHaveLength(0)
	})

	it('should stop at the next step once the agent is paused', async () => {
		const owner = await seedFlow([approval('gate'), agentStep('after', 'x', { needs: ['gate'] })])
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => step(r, 'gate').status === 'waiting')
		await env.DB.prepare("update agents set status = 'suspended' where id = ?")
			.bind(owner.agentId)
			.run()
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'gate', approved: true })
		const run = await until({ owner, runId }, ended)
		expect(run.error).toBe('Step "after": This agent is paused.')
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(0)
	})

	it('should offer none of its methods to a client socket', async () => {
		const owner = await seedFlow([approval('gate')])
		const callable = await runInDurableObject(memberStub(owner), (agent) => [
			...agent.getCallableMethods().keys(),
		])
		expect(callable).toContain('getTurns')
		expect(callable.filter((name) => /workflow|isolated|runAgentTurn/i.test(name))).toEqual([])
	})

	it('should hide runs from other organizations and members, and from HTTP', async () => {
		const owner = await seedFlow([approval('gate')])
		const stranger = await seedFlow([approval('gate')])
		await addMember(owner.orgId, 'user-2')
		const { runId } = await start(owner)

		const wrongOrg = { ...owner, orgId: stranger.orgId, runId }
		const otherMember = { ...owner, userId: 'user-2', runId }
		for (const as of [wrongOrg, otherMember]) {
			expect(statusOf(await rpc.getWorkflowRun(as))).toBe('NOT_FOUND')
			expect(statusOf(await rpc.cancelWorkflowRun(as))).toBe('NOT_FOUND')
			expect(
				statusOf(await rpc.decideWorkflowApproval({ ...as, stepId: 'gate', approved: true })),
			).toBe('NOT_FOUND')
		}
		expect(statusOf(await rpc.startWorkflowRun({ ...wrongOrg, workflow: 'flow' }))).toBe(
			'NOT_FOUND',
		)
		expect(unwrap(await rpc.listWorkflowRuns({ ...owner, userId: 'user-2' }))).toEqual([])
		const name = connectInstanceName(owner.agentId, USER)
		const http = await rpc.fetch(
			`https://hare-agents.test/agents/hare-chat/${name}/workflow-runs/${runId}`,
		)
		expect(http.status).toBe(403)
		await rpc.cancelWorkflowRun({ ...owner, runId })
	})

	it('should refuse a bad request, an unknown workflow and a paused agent', async () => {
		const owner = await seedFlow([approval('gate')])
		const begin = (workflow: string) => rpc.startWorkflowRun({ ...owner, workflow })
		expect(statusOf(await begin('Not A Name'))).toBe('BAD_REQUEST')
		expect(statusOf(await begin('missing'))).toBe('NOT_FOUND')
		await env.DB.prepare("update agents set status = 'suspended' where id = ?")
			.bind(owner.agentId)
			.run()
		expect(statusOf(await begin('flow'))).toBe('FORBIDDEN')
	})
})

describe('lifecycle', () => {
	it('should cancel a run, stop its turn and refuse a second cancel', async () => {
		const prompt = `${SLOW_WORD} ${crypto.randomUUID()}`
		const owner = await seedFlow([
			agentStep('long', prompt),
			agentStep('after', 'never', { needs: ['long'] }),
		])
		const { runId } = await start(owner)
		await vi.waitFor(async () => expect(await prompts(owner)).toContain(prompt), { timeout: 5000 })
		const cancelled = unwrap(await rpc.cancelWorkflowRun({ ...owner, runId }))
		expect(cancelled.status).toBe('cancelled')
		expect(statuses(cancelled)).toEqual({ long: 'cancelled', after: 'cancelled' })
		expect(statusOf(await rpc.cancelWorkflowRun({ ...owner, runId }))).toBe('CONFLICT')

		// A write that was already on its way changes nothing but the recorded spend.
		await memberStub(owner).completeWorkflowStep({
			runId,
			stepId: 'long',
			text: 'late',
			outputJson: null,
			costMicroUsd: 0,
		})
		expect(await read(owner, runId)).toEqual(cancelled)
		expect((await (await env.HARE_WORKFLOW.get(runId)).status()).status).toBe('terminated')
	})

	it('should not show a cancelled run before what its stopped turn spent', async () => {
		const prompt = `${SLOW_WORD} ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('long', prompt)])
		const { runId } = await start(owner)
		await vi.waitFor(async () => expect(await prompts(owner)).toContain(prompt), { timeout: 5000 })
		// A slow stop holds open the gap between the run ending and its turn's cost arriving.
		const restore = await patchMethod(memberStub(owner), 'stopIsolatedRun', async (original) => {
			await new Promise((resolve) => setTimeout(resolve, 500))
			return ((await original()) as number) + 7
		})
		const cancelling = rpc.cancelWorkflowRun({ ...owner, runId })
		const [first, listed] = await Promise.all([
			until({ owner, runId }, ended),
			vi.waitFor(
				async () => {
					const run = unwrap<WorkflowRunSummary[]>(await rpc.listWorkflowRuns(owner)).find(
						(r) => r.runId === runId,
					)
					if (run?.status !== 'cancelled') throw new Error('Not cancelled yet')
					return run
				},
				{ timeout: 20_000, interval: 50 },
			),
		]).finally(restore)
		expect(first.status).toBe('cancelled')
		expect(first.costMicroUsd).toBe(7)
		expect(listed.costMicroUsd).toBe(7)
		expect(unwrap(await cancelling).costMicroUsd).toBe(7)
	})

	it('should try again to stop a turn it could not reach', async () => {
		const prompt = `${SLOW_WORD} ${crypto.randomUUID()}`
		const owner = await seedFlow([agentStep('long', prompt)])
		const { runId } = await start(owner)
		await vi.waitFor(async () => expect(await prompts(owner)).toContain(prompt), { timeout: 5000 })
		let stops = 0
		const restore = await patchMethod(memberStub(owner), 'stopIsolatedRun', (original) => {
			if (stops++ === 0) throw new Error('connection lost')
			return original()
		})
		const cancelled = unwrap(await rpc.cancelWorkflowRun({ ...owner, runId }))
		expect(cancelled.status).toBe('cancelled')
		const scheduled = () =>
			runInDurableObject(memberStub(owner), (agent) =>
				agent.getSchedules().filter((s) => s.callback === ('checkWorkflowRun' as string)),
			)
		expect(await scheduled()).toHaveLength(1)
		await memberStub(owner).checkWorkflowRun(runId)
		restore()
		expect(stops).toBe(2)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(0)
	})

	it('should send an approval again when it did not reach the workflow', async () => {
		const owner = await seedFlow([approval('gate')])
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => step(r, 'gate').status === 'waiting')
		await runInDurableObject(memberStub(owner), async (agent) => {
			const spy = vi.spyOn(agent, 'sendWorkflowEvent').mockRejectedValue(new Error('unreachable'))
			await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'gate', approved: true })
			spy.mockRestore()
		})
		expect((await read(owner, runId)).endedAt).toBeNull()
		await memberStub(owner).checkWorkflowRun(runId)
		expect((await until({ owner, runId }, ended)).status).toBe('completed')
	})

	it('should not run a finished step again when the instance starts over', async () => {
		const prompt = `${ECHO_PREFIX}done ${crypto.randomUUID()}`
		const owner = await seedFlow([
			agentStep('work', prompt),
			approval('gate', { needs: ['work'] }),
			agentStep('after', `${ECHO_PREFIX}after {{steps.work.text}}`, { needs: ['gate'] }),
		])
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => step(r, 'gate').status === 'waiting')
		await (await env.HARE_WORKFLOW.get(runId)).restart()
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'gate', approved: true })
		const run = await until({ owner, runId }, ended)
		expect(run.status).toBe('completed')
		expect(step(run, 'after').text).toBe(`after ${prompt.slice(ECHO_PREFIX.length)}`)
		expect((await prompts(owner)).filter((p) => p === prompt)).toHaveLength(1)
		expect((await ledgerOf(owner.orgId)).charges).toHaveLength(2)
	})

	it('should return the first run for a repeated key and refuse a different one', async () => {
		const owner = await seedFlow([approval('gate')])
		const input = { ...owner, workflow: 'flow', input: 'x', idempotencyKey: 'key' }
		const [a, b] = await Promise.all([rpc.startWorkflowRun(input), rpc.startWorkflowRun(input)])
		expect(unwrap(b).runId).toBe(unwrap(a).runId)
		expect(statusOf(await rpc.startWorkflowRun({ ...input, input: 'y' }))).toBe('CONFLICT')
		await rpc.cancelWorkflowRun({ ...owner, runId: unwrap(a).runId })
	})

	it('should keep the definition a run started with', async () => {
		const after = (text: string) => [
			approval('gate'),
			agentStep('after', `${ECHO_PREFIX}${text}`, { needs: ['gate'] }),
		]
		const owner = await seedFlow(after('old'))
		const { runId } = await start(owner)
		await until({ owner, runId }, (r) => step(r, 'gate').status === 'waiting')
		await publish(owner.agentId, withFlow(after('new')))
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'gate', approved: true })
		expect(step(await until({ owner, runId }, ended), 'after').text).toBe('old')
	})

	it('should allow five active runs', async () => {
		const owner = await seedFlow([approval('gate')])
		const runs: string[] = []
		for (let i = 0; i < 5; i++) runs.push((await start(owner)).runId)
		const sixth = () => rpc.startWorkflowRun({ ...owner, workflow: 'flow' })
		expect(statusOf(await sixth())).toBe('TOO_MANY_REQUESTS')
		await rpc.cancelWorkflowRun({ ...owner, runId: runs.pop()! })
		runs.push(unwrap(await sixth()).runId)
		for (const runId of runs) await rpc.cancelWorkflowRun({ ...owner, runId })
	})

	it('should not leave a run active when its instance cannot be created', async () => {
		const owner = await seedFlow([approval('gate')])
		const input = { ...owner, workflow: 'flow', idempotencyKey: 'key' }
		const failed = await runInDurableObject(memberStub(owner), async (agent) => {
			const spy = vi.spyOn(agent, 'runWorkflow').mockRejectedValue(new Error('sk-secret'))
			const res = await rpc.startWorkflowRun(input)
			spy.mockRestore()
			return unwrap(res)
		})
		expect(failed).toMatchObject({
			status: 'failed',
			error: 'The workflow could not be started.',
		})
		// The key is free again, so the caller's retry starts a run.
		const retried = unwrap(await rpc.startWorkflowRun(input))
		expect(retried.runId).not.toBe(failed.runId)
		await rpc.cancelWorkflowRun({ ...owner, runId: retried.runId })
	})

	it('should end a run whose instance stopped without reporting', async () => {
		const owner = await seedFlow([approval('gate')])
		const terminated = await start(owner)
		await (await env.HARE_WORKFLOW.get(terminated.runId)).terminate()
		await memberStub(owner).checkWorkflowRun(terminated.runId)
		expect((await read(owner, terminated.runId)).status).toBe('cancelled')

		await using introspector = await introspectWorkflow(env.HARE_WORKFLOW)
		await introspector.modifyAll(async (m) => {
			await m.disableRetryDelays()
			await m.mockStepError({ name: 'gate:ask' }, new Error('boom'))
			await m.mockStepError({ name: 'gate:fail' }, new Error('Bearer abcdefghijklmnop'))
		})
		const errored = await start(owner)
		const run = await until({ owner, runId: errored.runId }, ended)
		expect(run.status).toBe('failed')
		expect(run.error).toContain('The workflow stopped')
		expect(run.error).not.toContain('abcdefghijklmnop')
	})

	it('should keep the newest 100 finished runs', async () => {
		const owner = await seedFlow([approval('gate')])
		const { runId } = await start(owner)
		await rpc.cancelWorkflowRun({ ...owner, runId })
		await runInDurableObject(memberStub(owner), (_agent, state) => {
			for (let i = 1; i <= 100; i++)
				state.storage.sql.exec(
					`INSERT INTO hare_workflow_runs SELECT ?, org_id, agent_id, user_id, workflow, trigger_kind, input, NULL,
					status, error, created_at + ?, ended_at, checked_at FROM hare_workflow_runs WHERE run_id = ?`,
					`copy-${i}`,
					i,
					runId,
				)
		})
		const next = await start(owner)
		expect(statusOf(await rpc.getWorkflowRun({ ...owner, runId }))).toBe('NOT_FOUND')
		await runInDurableObject(memberStub(owner), (agent, state) => {
			expect(agent.getWorkflow(runId)).toBeUndefined()
			const rows = state.storage.sql
				.exec('SELECT 1 FROM hare_workflow_steps WHERE run_id = ?', runId)
				.toArray()
			expect(rows).toEqual([])
		})
		await rpc.cancelWorkflowRun({ ...owner, runId: next.runId })
	})
})

describe('approval notifications', () => {
	/** A device of the member's, plus what each push that `instance` (their thread) sends it decrypts to. */
	async function withDevice(
		owner: Owner,
		options: { preview: boolean; status?: number; instance?: string },
	) {
		const vapid = await generateVapidKeys()
		const keys = await generatePushSubscriptionKeys()
		const endpoint = `https://push.example.com/sub/${crypto.randomUUID()}`
		await env.DB.prepare('delete from push_subscriptions where user_id = ?').bind(USER).run()
		await env.DB.prepare(
			'insert into push_subscriptions (id, user_id, endpoint, p256dh, auth, enabled, preview, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?, ?)',
		)
			.bind(
				crypto.randomUUID(),
				USER,
				endpoint,
				keys.p256dh,
				keys.auth,
				options.preview ? 1 : 0,
				Date.now(),
				Date.now(),
			)
			.run()
		const target = options.instance
			? env.HareChat.get(env.HareChat.idFromName(options.instance))
			: memberStub(owner)
		const stub = target as unknown as {
			configurePushForTest(options: unknown): Promise<void>
			pushRequestsForTest(): Promise<Array<{ url: string; bodyB64: string }>>
		}
		await stub.configurePushForTest({
			publicKey: vapid.publicKey,
			privateKey: vapid.privateKey,
			statuses: { [endpoint]: options.status ?? 201 },
		})
		return async () =>
			Promise.all(
				(await stub.pushRequestsForTest()).map(async ({ bodyB64 }) =>
					JSON.parse(await decryptPushPayload({ ...keys, body: base64UrlDecode(bodyB64) })),
				),
			)
	}
	const waiting = (id: string) => (run: WorkflowRunView) => step(run, id).status === 'waiting'

	it('sends one push when an approval begins to wait, and none when its begin is replayed', async () => {
		const owner = await seedFlow([approval('ok')])
		const pushes = await withDevice(owner, { preview: true })
		const { runId } = await start(owner)
		await until({ owner, runId }, waiting('ok'))
		const expected = [
			{
				title: 'Approval needed: flow',
				body: 'Allow ok?',
				url: `/workflows/${owner.agentId}?run=${runId}`,
			},
		]
		await vi.waitFor(async () => expect(await pushes()).toEqual(expected))

		const replayed = await memberStub(owner).beginWorkflowStep({
			runId,
			stepId: 'ok',
			status: 'waiting',
			text: 'Allow ok?',
		})
		expect(replayed).toEqual({ state: 'started' })
		// Pushes leave in the background, so give a second one time to show up.
		await new Promise((resolve) => setTimeout(resolve, 200))
		expect(await pushes()).toEqual(expected)
	})

	it('sends no message text when previews are off', async () => {
		const owner = await seedFlow([approval('ok')])
		const pushes = await withDevice(owner, { preview: false })
		const { runId } = await start(owner)
		await vi.waitFor(async () =>
			expect(await pushes()).toEqual([
				{ title: 'Approval needed: flow', url: `/workflows/${owner.agentId}?run=${runId}` },
			]),
		)
	})

	it('sends nothing for an isolated run, whose reply is not in the chat a push would open', async () => {
		const owner = await seedFlow([agentStep('a', 'unused')])
		const idempotencyKey = crypto.randomUUID()
		const instance = await agentRunInstanceName({ ...owner, idempotencyKey })
		const isolated = await withDevice(owner, { preview: true, instance })
		expect(await rpc.runAgent({ ...owner, prompt: 'hi', idempotencyKey })).toMatchObject({
			ok: true,
		})
		await new Promise((resolve) => setTimeout(resolve, 200))
		expect(await isolated()).toEqual([])

		// A run in the member's own thread still tells them: its reply is there to read.
		const main = await withDevice(owner, { preview: false })
		await rpc.runAgent({ ...owner, prompt: 'hi', thread: 'main' })
		await vi.waitFor(async () =>
			expect(await main()).toEqual([{ title: expect.any(String), url: `/chat/${owner.agentId}` }]),
		)
	})

	it('sends nothing for a sleep step', async () => {
		const owner = await seedFlow([{ id: 'nap', type: 'sleep', minutes: 60 }])
		const pushes = await withDevice(owner, { preview: true })
		const { runId } = await start(owner)
		await until({ owner, runId }, waiting('nap'))
		await new Promise((resolve) => setTimeout(resolve, 200))
		expect(await pushes()).toEqual([])
	})

	it('keeps the approval waiting when the push service fails', async () => {
		const owner = await seedFlow([approval('ok')])
		const pushes = await withDevice(owner, { preview: true, status: 500 })
		const { runId } = await start(owner)
		await vi.waitFor(async () => expect(await pushes()).toHaveLength(1))
		expect(step(await read(owner, runId), 'ok').status).toBe('waiting')
		await rpc.decideWorkflowApproval({ ...owner, runId, stepId: 'ok', approved: true })
		expect((await until({ owner, runId }, ended)).status).toBe('completed')
	})
})
