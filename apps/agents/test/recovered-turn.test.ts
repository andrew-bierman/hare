import { abortAllDurableObjects, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import type { SqlExec } from '../src/hare-chat-turns'
import { ToolCallLedger } from '../src/tool-call-ledger'
import { ask, connect, definition, seedAgent, sendChat } from './helpers'
import { SCRIPT_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const seed = () => seedAgent(definition({ tools: { toolSearch: false } }), 'active')

const effect = (tool: 'side_effect' | 'ask_effect', id: string, hang = false) =>
	`${tool}:${JSON.stringify({ id, hang })}`

/** A message that has the stub model make these calls, one per step. */
const script = (...calls: string[]) => `${SCRIPT_PREFIX}${JSON.stringify(calls)}`

type Connection = Awaited<ReturnType<typeof connect>>
type Part = { state?: string; toolCallId: string; approval?: { id: string } }

const slow = { timeout: 20_000, interval: 100 }

const count = async (agentId: string, id: string) =>
	await (await agent(agentId)).sideEffectsForTest(id)

const thread = async (agentId: string) => await (await agent(agentId)).threadForTest()

/** Answers the next approval the thread waits on. */
async function approve(agentId: string, { ws }: Connection) {
	const waiting = await vi.waitFor(async () => {
		const messages = JSON.parse(await thread(agentId)) as { parts: Part[] }[]
		const part = messages.flatMap((m) => m.parts).find((p) => p.state === 'approval-requested')
		expect(part).toBeDefined()
		return part as Part
	}, slow)
	ws.send(
		JSON.stringify({
			type: 'cf_agent_tool_approval',
			toolCallId: waiting.toolCallId,
			approvalId: waiting.approval?.id,
			approved: true,
			autoContinue: true,
		}),
	)
}

/** Cuts the agent off once the effect has happened and its call has not returned, and connects again. */
async function interrupt(agentId: string, id: string) {
	await vi.waitFor(async () => expect(await count(agentId, id)).toBe(1), slow)
	await abortAllDurableObjects()
	return connect(agentId)
}

const refused = (agentId: string) =>
	vi.waitFor(async () => expect(await thread(agentId)).toContain('may have run'), slow)

describe('a turn interrupted while a tool with a side effect runs', () => {
	it('does not run the call again when the model repeats it, until the person regenerates', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('side_effect', id, true)
		const text = script(call, call)
		const { message } = sendChat((await connect(agentId)).ws, text)
		const after = await interrupt(agentId, id)
		await refused(agentId)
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
		const call = effect('ask_effect', id, true)
		const before = await connect(agentId)
		sendChat(before.ws, script(call, call))
		await approve(agentId, before)
		const after = await interrupt(agentId, id)
		await approve(agentId, after)
		await refused(agentId)
		expect(await count(agentId, id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('still refuses the repeat after the recovered turn stops for an approval', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const call = effect('side_effect', id, true)
		sendChat((await connect(agentId)).ws, script(call, effect('ask_effect', `${id}-other`), call))
		const after = await interrupt(agentId, id)
		await approve(agentId, after)
		await refused(agentId)
		expect(await count(agentId, id)).toBe(1)
		expect(await count(agentId, `${id}-other`)).toBe(1)
		after.ws.close()
	}, 40_000)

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

describe('the record of tool calls', () => {
	it('answers a finished call with its result, and only for the interrupted message', async () => {
		const stub = await agent(await seed())
		await runInDurableObject(stub, (_instance, state) => {
			const sql: SqlExec = <T>(strings: TemplateStringsArray, ...values: unknown[]) =>
				state.storage.sql.exec(strings.join('?'), ...values).toArray() as T[]
			const ledger = new ToolCallLedger(sql)
			const call = { message: 'm1', turn: 't1', tool: 'send', input: { to: 'a', body: 'b' } }
			expect(ledger.start({ ...call, toolCallId: '1' })).toBeUndefined()
			ledger.finish('t1', '1', { sent: 1 })
			// Not interrupted yet: the same call again is the model's to make.
			expect(ledger.start({ ...call, toolCallId: '2' })).toBeUndefined()
			ledger.finish('t1', '2', { sent: 2 })
			ledger.interrupted('m1')
			const reordered = { body: 'b', to: 'a' }
			expect(ledger.start({ ...call, input: reordered, toolCallId: '3' })).toEqual({
				output: expect.objectContaining({ sent: expect.any(Number) }),
			})
			expect(ledger.start({ ...call, input: { to: 'c' }, toolCallId: '4' })).toBeUndefined()
			// An approval continues the reply in a new turn.
			expect(ledger.start({ ...call, turn: 't2', toolCallId: '5' })).toBeDefined()
			expect(ledger.start({ ...call, message: 'm2', turn: 't3', toolCallId: '6' })).toBeUndefined()
			ledger.startOver('m1', 't4')
			expect(ledger.start({ ...call, turn: 't4', toolCallId: '7' })).toBeUndefined()
		})
	})
})
