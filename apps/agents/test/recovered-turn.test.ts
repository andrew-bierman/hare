import { abortAllDurableObjects, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import type { SqlExec } from '../src/hare-chat-turns'
import { ToolCallLedger } from '../src/tool-call-ledger'
import { ask, connect, definition, seedAgent, sendChat } from './helpers'
import { INSIST_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const seed = () => seedAgent(definition({ tools: { toolSearch: false } }), 'active')

const call = (id: string, hang = false) =>
	`${INSIST_PREFIX}side_effect:${JSON.stringify({ id, hang })}`

describe('a turn interrupted while a tool with a side effect runs', () => {
	it('does not run the call again when the model repeats it', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		const { ws } = await connect(agentId)
		sendChat(ws, call(id, true))
		await vi.waitFor(async () =>
			expect(await (await agent(agentId)).sideEffectsForTest(id)).toBe(1),
		)
		// The effect has happened and the call has not returned: cut the agent off here.
		await abortAllDurableObjects()
		const after = await connect(agentId)
		await vi.waitFor(
			async () => expect(await (await agent(agentId)).threadForTest()).toContain('may have run'),
			{ timeout: 20_000, interval: 250 },
		)
		expect(await (await agent(agentId)).sideEffectsForTest(id)).toBe(1)
		after.ws.close()
	}, 40_000)

	it('runs the same call twice in turns that were not interrupted', async () => {
		const agentId = await seed()
		const id = crypto.randomUUID()
		expect(await ask(agentId, call(id))).toContain('effect 1 done')
		expect(await ask(agentId, call(id))).toContain('effect 2 done')
	})
})

describe('the record of tool calls', () => {
	it('answers a finished call with its result, and only in the interrupted turn', async () => {
		const stub = await agent(await seed())
		await runInDurableObject(stub, (_instance, state) => {
			const sql: SqlExec = <T>(strings: TemplateStringsArray, ...values: unknown[]) =>
				state.storage.sql.exec(strings.join('?'), ...values).toArray() as T[]
			const ledger = new ToolCallLedger(sql)
			const call = { turn: 't1', tool: 'send', input: { to: 'a', body: 'b' } }
			expect(ledger.start({ ...call, toolCallId: '1' })).toBeUndefined()
			ledger.finish('t1', '1', { sent: 1 })
			// Not interrupted yet: the same call again is the model's to make.
			expect(ledger.start({ ...call, toolCallId: '2' })).toBeUndefined()
			ledger.finish('t1', '2', { sent: 2 })
			ledger.interrupted('t1')
			const reordered = { body: 'b', to: 'a' }
			expect(ledger.start({ ...call, input: reordered, toolCallId: '3' })).toEqual({
				output: expect.objectContaining({ sent: expect.any(Number) }),
			})
			expect(ledger.start({ ...call, input: { to: 'c' }, toolCallId: '4' })).toBeUndefined()
			expect(ledger.start({ ...call, turn: 't2', toolCallId: '5' })).toBeUndefined()
		})
	})
})
