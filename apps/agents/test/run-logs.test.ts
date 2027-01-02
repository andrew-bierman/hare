// What a turn writes to the Worker logs: every line names the run's requestId, so a search for it finds them.
import { inspect } from 'node:util'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quietCodemodeLog } from '../src/codemode-log'
import { call, connect, definition, seedAgent, sendChat, serveFakes } from './helpers'
import { fakeMcpServer } from './mcp-server'
import { TOOL_CALL_PREFIX, TOOL_LOOP_WORD, WEB_SEARCH_LOOP_WORD } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agentOf = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

/** Stands for what a person typed or fetched, which no line may repeat. */
const SECRET = 'private words'
const LENGTH = expect.any(Number)
const THROWS = `async () => { throw new Error('${SECRET}') }`
const MCP_TOOL = 'tool_logs_ping'
const failing = fakeMcpServer({
	origin: 'https://logs-mcp.test',
	toolName: 'ping',
	errorText: SECRET,
})
serveFakes([failing])

const codeDefinition = (tools: object = {}) =>
	definition({ tools: { codeExecution: true, approval: { codeExecution: 'always' }, ...tools } })

const lines: unknown[][] = []
// Only these: restoring every mock would take the fake MCP server's away too.
const spies: Array<{ mockRestore: () => void }> = []
beforeEach(() => {
	lines.length = 0
	for (const level of ['warn', 'error'] as const)
		spies.push(vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args)))
	// As the production entry does, before anything logs.
	quietCodemodeLog(console)
})
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore()
})

/** The failed calls logged, after checking that no line repeats the private text. */
function failedCalls() {
	expect(inspect(lines, { depth: 9 })).not.toContain(SECRET)
	return logged('Tool call failed')
}

/** The details of each line with this message. */
const logged = (message: string) => lines.filter((l) => l[0] === message).map((l) => l[1])

async function run(agentId: string, prompt: string, thread: 'main' | 'isolated' = 'main') {
	const res = await exports.default.runAgent({
		orgId: 'org-1',
		agentId,
		userId: 'user-1',
		prompt,
		thread,
	})
	if (!res.ok) throw new Error(JSON.stringify(res))
	return res.result.requestId
}

const toolCall = (name: string, input: unknown) =>
	`${TOOL_CALL_PREFIX}${name}:${JSON.stringify(input)}`

describe('the logs of a run', () => {
	it('describe a tool that threw without quoting it', async () => {
		const agentId = await seedAgent()
		const requestId = await run(
			agentId,
			toolCall('call_tool', { name: SECRET, input: { note: SECRET } }),
		)
		expect(failedCalls()).toEqual([
			{ requestId, tool: 'call_tool', kind: 'threw', error: 'Error', messageLength: LENGTH },
		])
	})

	it('give no name to a call of a tool that is not there', async () => {
		const agentId = await seedAgent()
		const requestId = await run(agentId, toolCall('private_words', { note: SECRET }))
		expect(failedCalls()).toEqual([{ requestId, kind: 'unknown tool', message: 'No such tool' }])
		expect(JSON.stringify(lines)).not.toContain('private_words')
	})

	it('say why input was refused', async () => {
		const agentId = await seedAgent()
		const requestId = await run(agentId, toolCall('call_tool', { name: { note: SECRET } }))
		expect(failedCalls()).toEqual([
			{
				requestId,
				tool: 'call_tool',
				kind: 'refused input',
				message: expect.stringContaining('expected string, received object'),
			},
		])
	})

	it('describe an MCP error, called by the model or by code', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					toolSearch: false,
					codeExecution: true,
					approval: { codeExecution: 'always' },
				},
				mcp: { servers: [{ name: 'logs', url: failing.url, approval: 'always' }] },
			}),
		)
		const direct = await run(agentId, toolCall(MCP_TOOL, {}))
		expect(failedCalls()).toEqual([
			{ requestId: direct, tool: MCP_TOOL, kind: 'threw', error: 'Error', messageLength: LENGTH },
		])
		lines.length = 0
		const byCode = await run(
			agentId,
			toolCall('execute', { code: `async () => await tools.${MCP_TOOL}({})` }),
		)
		expect(failedCalls()).toEqual([
			{ requestId: byCode, tool: MCP_TOOL, kind: 'threw', error: 'Error', messageLength: LENGTH },
			{ requestId: byCode, tool: 'execute', kind: 'code failed', messageLength: LENGTH },
		])
	})

	it('give no name to a tool that code made up', async () => {
		const agentId = await seedAgent(codeDefinition())
		const requestId = await run(
			agentId,
			toolCall('execute', { code: `async () => await tools['${SECRET}']({})` }),
		)
		expect(failedCalls()).toEqual([
			{ requestId, kind: 'unknown tool', message: 'No such tool' },
			{ requestId, tool: 'execute', kind: 'code failed', messageLength: LENGTH },
		])
	})

	it('describe an error thrown by code', async () => {
		const agentId = await seedAgent(codeDefinition())
		const requestId = await run(agentId, toolCall('execute', { code: THROWS }))
		expect(failedCalls()).toEqual([
			{ requestId, tool: 'execute', kind: 'code failed', messageLength: LENGTH },
		])
	})

	it('describe a call that failed in the background under the turn that made it', async () => {
		const agentId = await seedAgent(
			codeDefinition({ async: { enabled: true, tools: ['execute'] } }),
		)
		const requestId = await run(agentId, toolCall('execute', { code: THROWS }))
		await vi.waitFor(
			() =>
				expect(failedCalls()).toEqual([
					{ requestId, tool: 'execute', kind: 'code failed', messageLength: LENGTH },
				]),
			{ timeout: 10_000 },
		)
	})

	it('give no name to a made-up tool that call_tool ran in the background', async () => {
		const agentId = await seedAgent(definition({ tools: { async: { enabled: true } } }))
		const requestId = await run(
			agentId,
			toolCall('call_tool', { name: `tool_${SECRET}`, input: { _async: true } }),
		)
		await vi.waitFor(() =>
			expect(failedCalls()).toEqual([{ requestId, kind: 'unknown tool', message: 'No such tool' }]),
		)
	})

	it('describe a call that failed after its approval under the turn that carries on', async () => {
		const agentId = await seedAgent(
			codeDefinition({ approval: { codeExecution: 'always', webSearch: 'ask' } }),
		)
		const { ws, frames } = await connect(agentId)
		const code = `async () => {
			await tools.web_search({ query: 'hare' })
			await tools['${SECRET}']({}).catch(() => null)
			throw new Error('${SECRET}')
		}`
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
		expect(failedCalls()).toEqual([
			{ requestId, kind: 'unknown tool', message: 'No such tool' },
			{ requestId, tool: 'execute', kind: 'code failed', messageLength: LENGTH },
		])
		await vi.waitFor(async () => {
			const turns = await call<Array<{ requestId: string }>>(ws, 'getTurns')
			expect(turns.map((turn) => turn.requestId)).toContain(requestId)
		})
		ws.close()
	})

	it('name the run when a block of the main thread could not be read', async () => {
		const agentId = await seedAgent()
		// RPC serves methods of the class only, so a property of the object hides this one from callers.
		await runInDurableObject(await agentOf(agentId), (instance) => {
			Object.defineProperty(instance, 'readContextBlock', { value: undefined })
		})
		const requestId = await run(agentId, 'hello', 'isolated')
		const found = lines.filter((l) =>
			/^Main thread block \w+ could not be read$/.test(String(l[0])),
		)
		expect(found.length).toBeGreaterThan(0)
		for (const line of found) expect(line[1]).toEqual({ requestId })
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
