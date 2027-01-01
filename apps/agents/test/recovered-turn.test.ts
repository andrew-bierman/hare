import { abortAllDurableObjects, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import type { SqlExec } from '../src/hare-chat-turns'
import { ToolCallLedger } from '../src/tool-call-ledger'
import { ask, call, connect, definition, seedAgent, seedMember, sendChat } from './helpers'
import { SCRIPT_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const seed = ({ tools, ...rest }: { tools?: object; [key: string]: unknown } = {}) =>
	seedAgent(definition({ tools: { toolSearch: false, ...tools }, ...rest }), 'active')

const effect = (
	tool: 'side_effect' | 'ask_effect',
	id: string,
	options: { hang?: boolean; hold?: boolean } = {},
) => `${tool}:${JSON.stringify({ id, ...options })}`

/** A message that has the stub model make these calls, one per step. */
const script = (...calls: string[]) => `${SCRIPT_PREFIX}${JSON.stringify(calls)}`

type Connection = Awaited<ReturnType<typeof connect>>
type Part = {
	type: string
	state?: string
	output?: unknown
	toolCallId: string
	approval?: { id: string }
}

const slow = { timeout: 20_000, interval: 100 }

const count = async (agentId: string, id: string) =>
	await (await agent(agentId)).sideEffectsForTest(id)

const thread = async (agentId: string) => await (await agent(agentId)).threadForTest()

/** What the thread's finished calls of one tool answered. */
async function outputs(agentId: string, type: string) {
	const messages = JSON.parse(await thread(agentId)) as { parts: Part[] }[]
	return messages
		.flatMap((m) => m.parts)
		.filter((p) => p.type === type && p.state === 'output-available')
		.map((p) => p.output)
}

const waitingApproval = (agentId: string) =>
	vi.waitFor(async () => {
		const messages = JSON.parse(await thread(agentId)) as { parts: Part[] }[]
		const part = messages.flatMap((m) => m.parts).find((p) => p.state === 'approval-requested')
		expect(part).toBeDefined()
		return part as Part
	}, slow)

function answer({ ws }: Connection, part: Part) {
	ws.send(
		JSON.stringify({
			type: 'cf_agent_tool_approval',
			toolCallId: part.toolCallId,
			approvalId: part.approval?.id,
			approved: true,
			autoContinue: true,
		}),
	)
}

/** Approves the next call the thread waits on. */
const approve = async (agentId: string, connection: Connection) =>
	answer(connection, await waitingApproval(agentId))

/** Cuts the agent off once the effect has happened and its call has not returned, and connects again. */
async function interrupt(agentId: string, id: string) {
	await vi.waitFor(async () => expect(await count(agentId, id)).toBe(1), slow)
	await abortAllDurableObjects()
	return connect(agentId)
}

/** Waits until the repeat was either refused or, were it not, run. */
const settled = (agentId: string, id: string) =>
	vi.waitFor(async () => {
		const ran = (await count(agentId, id)) > 1
		expect(ran || (await thread(agentId)).includes('may have run')).toBe(true)
	}, slow)

const codeAgent = (async_?: object) =>
	seed({
		tools: {
			codeExecution: true,
			approval: { codeExecution: 'always' },
			...(async_ && { async: async_ }),
		},
	})
const code = (id: string) =>
	`execute:${JSON.stringify({ code: `async () => await tools.side_effect({ id: "${id}", hang: true })` })}`

describe('a turn interrupted while a tool with a side effect runs', () => {
	it('does not run the call again when the model repeats it, until the person regenerates', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('side_effect', id, { hang: true })
		const text = script(call, call)
		const { message } = sendChat((await connect(agentId)).ws, text)
		const after = await interrupt(agentId, id)
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)

		after.ws.send(
			JSON.stringify({
				type: 'cf_agent_use_chat_request',
				id: crypto.randomUUID(),
				init: {
					method: 'POST',
					body: JSON.stringify({
						trigger: 'regenerate-message',
						messages: [{ id: message, role: 'user', parts: [{ type: 'text', text }] }],
					}),
				},
			}),
		)
		await vi.waitFor(async () => expect(await count(agentId, id)).toBeGreaterThan(1), slow)
		after.ws.close()
	}, 40_000)

	it('does not run an approved call again when the repeat is approved', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('ask_effect', id, { hang: true })
		const before = await connect(agentId)
		sendChat(before.ws, script(call, call))
		await approve(agentId, before)
		const after = await interrupt(agentId, id)
		await approve(agentId, after)
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('still refuses the repeat after the recovered turn stops for an approval', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('side_effect', id, { hang: true })
		sendChat((await connect(agentId)).ws, script(call, effect('ask_effect', `${id}-other`), call))
		const after = await interrupt(agentId, id)
		await approve(agentId, after)
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)
		expect(await count(agentId, `${id}-other`)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('still refuses the repeat when a message was added to the thread mid-turn', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const first = effect('side_effect', `${id}-first`, { hold: true })
		const call = effect('side_effect', id, { hang: true })
		sendChat((await connect(agentId)).ws, script(first, call, call))
		await vi.waitFor(async () => expect(await count(agentId, `${id}-first`)).toBe(1), slow)
		await (await agent(agentId)).sayAndReleaseForTest(`${id}-first`, 'and also')
		const after = await interrupt(agentId, id)
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it.each([
		{
			path: 'a spoken turn',
			start: async (agentId: string, text: string) =>
				void (await agent(agentId)).voiceTurnForTest(text).catch(() => {}),
		},
		{
			path: 'a scheduled run',
			start: async (agentId: string, text: string) => {
				await seedMember({ orgId: 'org-1', userId: 'user-1', role: 'owner' })
				const { ws } = await connect(agentId)
				const { id } = await call<{ id: string }>(ws, 'createScheduledTask', [
					{ name: 'Daily', prompt: text, schedule: 'every day at 09:00' },
				])
				void (await agent(agentId)).runScheduledTaskForTest(id).catch(() => {})
			},
		},
		{
			// An API, CLI, MCP or workflow run.
			path: 'a run started through the API',
			start: async (agentId: string, text: string) =>
				void (await agent(agentId))
					.runAgentTurn({ prompt: text, idempotencyKey: agentId })
					.catch(() => {}),
		},
	])(
		'does not run the call again in $path',
		async ({ start }) => {
			const agentId = await seed()
			const id = crypto.randomUUID()
			const repeated = effect('side_effect', id, { hang: true })
			const first = await connect(agentId)
			await start(agentId, script(repeated, repeated))
			const after = await interrupt(agentId, id)
			await settled(agentId, id)
			expect(await count(agentId, id)).toBe(1)
			first.ws.close()
			after.ws.close()
		},
		40_000,
	)

	it("does not run a sub-agent's call again", async () => {
		const helper = await seed()
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
		const agentId = await seed({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } })
		const id = crypto.randomUUID()
		const repeated = effect('side_effect', id, { hang: true })
		const delegate = { worker: 'helper', tasks: [script(repeated, repeated)] }
		sendChat((await connect(agentId)).ws, script(`delegate:${JSON.stringify(delegate)}`))
		const after = await interrupt(agentId, id)
		// The helper's answer, that its call was refused, comes back to this thread.
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('does not run the same code again', async () => {
		const agentId = await codeAgent()
		const id = crypto.randomUUID()
		sendChat((await connect(agentId)).ws, script(code(id), code(id)))
		const after = await interrupt(agentId, id)
		await settled(agentId, id)
		expect(await count(agentId, id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('does not start a background run again', async () => {
		const agentId = await codeAgent({ enabled: true, tools: ['execute'] })
		const id = crypto.randomUUID()
		const next = `${id}-next`
		sendChat(
			(await connect(agentId)).ws,
			script(code(id), effect('side_effect', next, { hang: true }), code(id)),
		)
		await vi.waitFor(async () => expect(await count(agentId, id)).toBe(1), slow)
		const after = await interrupt(agentId, next)
		await vi.waitFor(async () => {
			const ran = (await count(agentId, id)) > 1
			expect(ran || (await outputs(agentId, 'tool-execute')).length === 2).toBe(true)
		}, slow)
		expect(await count(agentId, id)).toBe(1)
		const [started, repeat] = await outputs(agentId, 'tool-execute')
		expect(repeat).toEqual(started)
		after.ws.close()
	}, 40_000)

	it('answers a finished call, found by search, with its result', async () => {
		const agentId = await seed({ tools: { toolSearch: true } })
		const id = crypto.randomUUID()
		const reminder = (extra: object) =>
			`call_tool:${JSON.stringify({
				name: 'schedule_reminder',
				input: { description: 'Check', when: { type: 'delayed', delayInSeconds: 3600 }, ...extra },
			})}`
		sendChat(
			(await connect(agentId)).ws,
			// `_async` only says how to run it, so the repeat without it is the same call.
			script(reminder({ _async: false }), effect('side_effect', id, { hang: true }), reminder({})),
		)
		const after = await interrupt(agentId, id)
		await vi.waitFor(
			async () => expect(await outputs(agentId, 'tool-call_tool')).toHaveLength(2),
			slow,
		)
		const [made, repeat] = await outputs(agentId, 'tool-call_tool')
		expect(repeat).toEqual(made)
		after.ws.close()
	}, 40_000)

	// An approval card does not outlive a newer turn, so nothing of its reply needs keeping. A paused code
	// run does: see the cases below.
	it('leaves an approval that a newer turn moved past dead', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const repeated = effect('side_effect', id, { hang: true })
		const other = effect('ask_effect', `${id}-other`)
		sendChat((await connect(agentId)).ws, script(repeated, other, repeated))
		const after = await interrupt(agentId, id)
		const waiting = await waitingApproval(agentId)
		await (await agent(agentId)).runAgentTurn({ prompt: 'hello' })
		answer(after, waiting)
		await vi.waitFor(async () => expect(await thread(agentId)).toContain('moved on'), slow)
		expect(await count(agentId, id)).toBe(1)
		expect(await count(agentId, `${id}-other`)).toBe(0)
		after.ws.close()
	}, 40_000)

	it.each([
		{ newer: 'nothing in between', run: async () => {} },
		{
			newer: 'an API run',
			run: async (agentId: string) =>
				void (await (await agent(agentId)).runAgentTurn({ prompt: 'hello' })),
		},
		{
			newer: 'a scheduled run',
			run: async (agentId: string, { ws }: Connection) => {
				await seedMember({ orgId: 'org-1', userId: 'user-1', role: 'owner' })
				const { id } = await call<{ id: string }>(ws, 'createScheduledTask', [
					{ name: 'Daily', prompt: 'hello', schedule: 'every day at 09:00' },
				])
				await (await agent(agentId)).runScheduledTaskForTest(id)
				await vi.waitFor(async () => expect(await thread(agentId)).toContain('Hello '), slow)
			},
		},
	])(
		'still refuses the repeat when a paused code run is approved, with $newer',
		async ({ run }) => {
			const agentId = await codeAgent()
			const id = crypto.randomUUID()
			const repeated = effect('side_effect', id, { hang: true })
			// The code calls a tool that asks, so the run pauses.
			const paused = `execute:${JSON.stringify({ code: `async () => await tools.ask_effect({ id: "${id}-other" })` })}`
			sendChat((await connect(agentId)).ws, script(repeated, paused, repeated))
			const after = await interrupt(agentId, id)
			const waiting = await vi.waitFor(async () => {
				const [pending] = await call<{ executionId: string; seq: number }[]>(
					after.ws,
					'pendingExecutions',
				)
				expect(pending).toBeDefined()
				return pending!
			}, slow)
			await run(agentId, after)
			// The turn that continues the run makes the first call again.
			await (await agent(agentId)).forceCallForTest(repeated)
			await call(after.ws, 'approveExecution', [waiting.executionId, waiting.seq])
			await vi.waitFor(async () => {
				const ran = (await count(agentId, id)) > 1
				expect(ran || (await outputs(agentId, 'tool-side_effect')).length === 2).toBe(true)
			}, slow)
			expect(await count(agentId, id)).toBe(1)
			expect(await count(agentId, `${id}-other`)).toBe(1)
			after.ws.close()
		},
		60_000,
	)

	it('runs the same call twice in one turn and again in the next when nothing interrupts', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('side_effect', id)
		await ask(agentId, script(call, call))
		expect(await count(agentId, id)).toBe(2)
		await ask(agentId, script(call))
		expect(await count(agentId, id)).toBe(3)
	})
})

/** Runs against a ledger over a real agent's SQLite. */
async function withLedger(use: (ledger: ToolCallLedger) => void) {
	const stub = await agent(await seed())
	await runInDurableObject(stub, (_instance, state) => {
		const sql: SqlExec = <T>(strings: TemplateStringsArray, ...values: unknown[]) =>
			state.storage.sql.exec(strings.join('?'), ...values).toArray() as T[]
		use(new ToolCallLedger(sql))
	})
}

describe('the record of tool calls', () => {
	it('keeps the reply of a paused run until the run has continued it', async () => {
		await withLedger((ledger) => {
			const start = (toolCallId: string, tool: string) =>
				ledger.start({ toolCallId, tool, input: {} })
			ledger.begin('t1', false)
			start('1', 'send')
			start('2', 'execute')
			ledger.finish('2', { status: 'paused', executionId: 'e1' })
			ledger.interrupted('t1')
			// Two newer replies do not drop it, and have their own record.
			ledger.begin('t2', false)
			expect(start('3', 'send')).toBeUndefined()
			ledger.begin('t3', false)
			ledger.begin('decision-continue:e1', false)
			expect(start('4', 'send')).toBeDefined()
			// Once it has continued, the next reply drops it.
			ledger.begin('t4', false)
			ledger.begin('decision-continue:e1', false)
			expect(start('5', 'send')).toBeUndefined()
		})
	})

	it('covers the reply, however it is run again, and nothing after it', async () => {
		await withLedger((ledger) => {
			const call = { tool: 'send', input: { to: 'a', body: 'b' } }
			const start = (toolCallId: string, input: unknown = call.input) =>
				ledger.start({ ...call, toolCallId, input })
			ledger.begin('t1', false)
			expect(start('1')).toBeUndefined()
			ledger.finish('1', { sent: 1 })
			// Not interrupted: the same call again is the model's to make.
			expect(start('2')).toBeUndefined()
			ledger.finish('2', { sent: 2 })
			ledger.interrupted('t1')
			expect(start('3', { body: 'b', to: 'a' })).toEqual({
				output: expect.objectContaining({ sent: expect.any(Number) }),
			})
			expect(start('4', { to: 'c' })).toBeUndefined()
			// The turn run again, then an approval continuing it: still the same reply.
			ledger.begin('t1', false)
			ledger.begin('t2', true)
			expect(start('5')).toBeDefined()
			ledger.begin('t3', false)
			expect(start('6')).toBeUndefined()
		})
	})
})

describe('a record that cannot be written', () => {
	/** Makes one kind of write to the record fail in this agent, after a first call has set it up. */
	async function failing(write: 'INSERT' | 'UPDATE') {
		const agentId = await seed()
		await ask(agentId, script(effect('side_effect', crypto.randomUUID())))
		await runInDurableObject(await agent(agentId), (_instance, state) => {
			state.storage.sql.exec(
				`CREATE TRIGGER fail_write BEFORE ${write} ON hare_tool_calls BEGIN SELECT RAISE(ABORT, 'full'); END`,
			)
		})
		return agentId
	}

	it('does not run a call it could not record first', async () => {
		const agentId = await failing('INSERT')
		const id = crypto.randomUUID()
		expect(await ask(agentId, script(effect('side_effect', id)))).toContain('could not be recorded')
		expect(await count(agentId, id)).toBe(0)
	})

	it('still answers with the result of a call it could not record as finished', async () => {
		const agentId = await failing('UPDATE')
		const id = crypto.randomUUID()
		expect(await ask(agentId, script(effect('side_effect', id)))).toContain('effect 1 done')
		expect(await count(agentId, id)).toBe(1)
	})
})

describe('a result the record cannot keep', () => {
	const cycle: Record<string, unknown> = {}
	cycle.self = cycle

	it.each([
		{ result: 'a 3 MB result', output: 'x'.repeat(3_000_000) },
		{ result: 'a 9 MB result, past a SQLite row', output: 'x'.repeat(9_000_000) },
		{ result: 'a BigInt', output: { n: 1n } },
		{ result: 'a cycle', output: cycle },
	])('does not fail the call that had $result, and says it finished', async ({ output }) => {
		await withLedger((ledger) => {
			ledger.begin('t1', false)
			expect(ledger.start({ toolCallId: '1', tool: 'send', input: {} })).toBeUndefined()
			expect(() => ledger.finish('1', output)).not.toThrow()
			ledger.interrupted('t1')
			expect(ledger.start({ toolCallId: '2', tool: 'send', input: {} })).toEqual({
				output: { note: expect.stringContaining('already finished') },
			})
		})
	})
})
