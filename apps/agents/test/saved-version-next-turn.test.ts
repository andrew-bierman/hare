import { evictDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import {
	ask,
	call,
	connect,
	definition,
	done,
	type Frame,
	publish,
	seedAgent,
	sendChat,
	streamedText,
	taskResult,
} from './helpers'
import { STUB_REPLY, TOOL_CALL_PREFIX, TOOL_LOOP_WORD } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const factBlock = (initial: string) => ({
	label: 'product',
	description: 'Product facts',
	initial,
	writable: false,
})

function toolCallIdIn(frames: Frame[]): string {
	for (const { type, body } of frames) {
		if (type !== 'cf_agent_use_chat_response' || typeof body !== 'string' || !body) continue
		const chunk = JSON.parse(body) as { type: string; toolCallId?: string }
		if (chunk.type === 'tool-input-available' && chunk.toolCallId) return chunk.toolCallId
	}
	throw new Error('No tool call was streamed')
}

describe('a version saved while the agent is awake', () => {
	it('gives the next turn its new, changed and removed context blocks', async () => {
		const agentId = await seedAgent(
			definition({ memory: { enabled: false }, blocks: [factBlock('FACT-ONE')] }),
		)
		const stub = await agent(agentId)
		const { ws } = await connect(agentId)
		await ask(agentId, 'hello')
		const first = await stub.lastTurnToolsForTest()
		expect(first.system).toContain('FACT-ONE')
		expect(first.tools).not.toContain('set_context')

		await publish(
			agentId,
			definition({ memory: { enabled: true }, blocks: [factBlock('FACT-TWO')] }),
		)
		expect(await call(ws, 'setMemory', ['Likes tea'])).toBe('Likes tea')
		await ask(agentId, 'hello again')
		const second = await stub.lastTurnToolsForTest()
		expect(second.system).toContain('FACT-TWO')
		expect(second.system).not.toContain('FACT-ONE')
		expect(second.system).toContain('Likes tea')
		expect(second.tools).toContain('set_context')

		await publish(agentId, definition({ memory: { enabled: false } }))
		await ask(agentId, 'and again')
		const third = await stub.lastTurnToolsForTest()
		expect(third.system).not.toContain('FACT-TWO')
		expect(third.system).not.toContain('Likes tea')
		expect(third.tools).not.toContain('set_context')
		expect(await call(ws, 'getMemory')).toBe('')
		ws.close()
	})

	it('gives a thread its new context blocks after the agent was evicted', async () => {
		const agentId = await seedAgent(definition({ blocks: [factBlock('FACT-ONE')] }))
		const stub = await agent(agentId)
		await ask(agentId, 'hello')
		await publish(agentId, definition({ blocks: [factBlock('FACT-TWO')] }))
		await evictDurableObject(stub)
		await ask(agentId, 'hello again')
		const { system } = await stub.lastTurnToolsForTest()
		expect(system).toContain('FACT-TWO')
		expect(system).not.toContain('FACT-ONE')
	})

	it('leaves the running turn its own step limit, so it still ends with an answer', async () => {
		const agentId = await seedAgent(definition({ loop: { maxSteps: 8 } }))
		const stub = await agent(agentId)
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, TOOL_LOOP_WORD)
		await vi.waitFor(
			async () => expect((await stub.streamRequestsForTest()).length).toBeGreaterThan(1),
			{ interval: 5, timeout: 5000 },
		)
		await publish(agentId, definition({ loop: { maxSteps: 60 } }))
		// Reading the settings loads the new version while the turn runs.
		await call(ws, 'getSettings')
		expect((await stub.loopSettingsForTest()).maxSteps).toBe(60)
		await vi.waitFor(
			() => expect(frames.some((frame) => frame.id === request && frame.done)).toBe(true),
			{ timeout: 20_000 },
		)
		expect(await streamedText(frames, request)).toBe(STUB_REPLY.join(''))
		expect(await stub.streamRequestsForTest()).toHaveLength(8)
		ws.close()
	}, 30_000)
})

it('gives a sub-agent its own context blocks and memory setting', async () => {
	const helper = await seedAgent(
		definition({ memory: { enabled: false }, blocks: [factBlock('HELPER-FACT')] }),
	)
	await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
	const parent = await seedAgent(
		definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
	)
	const { ws, frames } = await connect(parent)
	const { request } = sendChat(
		ws,
		`${TOOL_CALL_PREFIX}delegate:{"worker":"helper","tasks":["hello"]}`,
	)
	await done(frames, request)
	await taskResult(ws, `agent-tool:${toolCallIdIn(frames)}`)
	const turn = await (
		await agent(parent)
	).lastTurnToolsOfForTest(`agent-tool:${toolCallIdIn(frames)}`)
	expect(turn?.system).toContain('HELPER-FACT')
	expect(turn?.tools).not.toContain('set_context')
	ws.close()
})
