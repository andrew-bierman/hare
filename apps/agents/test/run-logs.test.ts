// What a turn writes to the Worker logs: every line names the run's requestId, so a search for it finds them.
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { call, connect, definition, seedAgent, sendChat } from './helpers'
import { TOOL_CALL_PREFIX, TOOL_LOOP_WORD, WEB_SEARCH_LOOP_WORD } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agentOf = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const lines: unknown[][] = []
beforeEach(() => {
	lines.length = 0
	for (const level of ['warn', 'error'] as const)
		vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args))
})
afterEach(() => vi.restoreAllMocks())

/** The details of each line with this message. */
const logged = (message: string) => lines.filter((l) => l[0] === message).map((l) => l[1])

async function run(agentId: string, prompt: string) {
	const res = await exports.default.runAgent({
		orgId: 'org-1',
		agentId,
		userId: 'user-1',
		prompt,
		thread: 'main',
	})
	if (!res.ok) throw new Error(JSON.stringify(res))
	return res.result.requestId
}

const toolCall = (name: string, input: unknown) =>
	`${TOOL_CALL_PREFIX}${name}:${JSON.stringify(input)}`

describe('the logs of a run', () => {
	it('name the tool and message of a failed call, but not its input', async () => {
		const agentId = await seedAgent()
		const requestId = await run(
			agentId,
			toolCall('call_tool', { name: 'no_such_tool', input: { note: 'private words' } }),
		)
		expect(logged('Tool call failed')).toEqual([
			{ requestId, tool: 'call_tool', message: expect.stringContaining('no_such_tool') },
		])
		expect(JSON.stringify(logged('Tool call failed'))).not.toContain('private words')
	})

	it.each([
		['a tool that is not there', 'no_tool', { note: 'private words' }],
		['input the tool refuses', 'call_tool', { name: { note: 'private words' } }],
	])('name a call of %s', async (_what, tool, input) => {
		const agentId = await seedAgent()
		const requestId = await run(agentId, toolCall(tool, input))
		expect(logged('Tool call failed')).toEqual([{ requestId, tool, message: expect.any(String) }])
		expect(JSON.stringify(logged('Tool call failed'))).not.toContain('private words')
	})

	it('name the calls that fail inside execute, and execute itself', async () => {
		const agentId = await seedAgent(
			definition({ tools: { codeExecution: true, approval: { codeExecution: 'always' } } }),
		)
		const requestId = await run(
			agentId,
			toolCall('execute', { code: "async () => await tools.ls({ path: '/private' })" }),
		)
		const message = expect.stringContaining('"ls" not found')
		expect(logged('Tool call failed')).toEqual([
			{ requestId, tool: 'ls', message },
			{ requestId, tool: 'execute', message },
		])
		expect(JSON.stringify(logged('Tool call failed'))).not.toContain('/private')
	})

	it('name a call that failed in the background under the turn that made it', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					codeExecution: true,
					approval: { codeExecution: 'always' },
					async: { enabled: true, tools: ['execute'] },
				},
			}),
		)
		const requestId = await run(
			agentId,
			toolCall('execute', { code: 'async () => { throw new Error("late") }' }),
		)
		await vi.waitFor(() =>
			expect(logged('Tool call failed')).toEqual([
				{ requestId, tool: 'execute', message: expect.stringContaining('late') },
			]),
		)
	})

	it('name a call that failed after its approval under the turn that carries on', async () => {
		const agentId = await seedAgent(
			definition({
				tools: { codeExecution: true, approval: { codeExecution: 'always', webSearch: 'ask' } },
			}),
		)
		const { ws, frames } = await connect(agentId)
		const code =
			"async () => { await tools.web_search({ query: 'hare' }); return await tools.ls({}) }"
		const { request } = sendChat(ws, toolCall('execute', { code }))
		// Loading the code's own Worker can take longer than `done` waits.
		await vi.waitFor(() => expect(frames.some((f) => f.id === request && f.done)).toBe(true), {
			timeout: 20_000,
		})
		const [action] = await call<Array<{ executionId: string; seq: number }>>(
			ws,
			'pendingExecutions',
		)
		await call(ws, 'approveExecution', [action!.executionId, action!.seq])
		const requestId = `decision-continue:${action!.executionId}`
		const message = expect.stringContaining('"ls" not found')
		expect(logged('Tool call failed')).toEqual([
			{ requestId, tool: 'ls', message },
			{ requestId, tool: 'execute', message },
		])
		await vi.waitFor(async () => {
			const turns = await call<Array<{ requestId: string }>>(ws, 'getTurns')
			expect(turns.map((turn) => turn.requestId)).toContain(requestId)
		})
		ws.close()
	})

	it('say when the step limit forced the final step, and only then', async () => {
		const agentId = await seedAgent(definition({ loop: { maxSteps: 3 } }))
		await run(agentId, 'hello')
		expect(logged('Turn forced to its final step')).toEqual([])
		const requestId = await run(agentId, TOOL_LOOP_WORD)
		expect(logged('Turn forced to its final step')).toEqual([
			{ requestId, reason: 'step limit', step: 3, maxSteps: 3 },
		])
	})

	it('say when the subrequest budget forced the final step', async () => {
		const agentId = await seedAgent(
			definition({
				loop: { maxSteps: 10 },
				tools: { toolSearch: false, webSearch: true, workspace: false },
			}),
		)
		await (await agentOf(agentId)).configureSubrequestBudgetForTest({ limit: 6, reserve: 2 })
		const requestId = await run(agentId, WEB_SEARCH_LOOP_WORD)
		expect(logged('Turn forced to its final step')).toEqual([
			expect.objectContaining({ requestId, reason: 'subrequest budget', maxSteps: 10 }),
		])
	})
})
