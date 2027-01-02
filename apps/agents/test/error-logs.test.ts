// A caught error can repeat what a person typed or fetched: each line says what failed without quoting it.
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeError } from '../src/describe-error'
import { ElicitationBroker } from '../src/elicitation'
import { customProviderFetch } from '../src/gateway'
import { AgentUnavailableError } from '../src/hare-chat-errors'
import { HarePendingEventStore } from '../src/hare-chat-pending-events'
import { HarePostTurnErrorStore } from '../src/hare-chat-post-turn'
import { revokeMcpGrants } from '../src/mcp-revoke'
import { callOnOwner } from '../src/subagent-mcp'
import { ToolCallLedger } from '../src/tool-call-ledger'
import { WORKFLOW_BINDING } from '../src/workflows/member-runs'
import { definition, seedAgent, serveFakes } from './helpers'
import { fakeMcpServer } from './mcp-server'
import { captureLogs, OUTSIDE_DESCRIBED, outsideError, PRIVATE } from './outside-error'
import { HareChat as TestHareChat } from './worker'

const open = fakeMcpServer({ origin: 'https://error-logs-open.test', toolName: 'ping' })
const secured = fakeMcpServer({
	origin: 'https://error-logs-secure.test',
	toolName: 'ping',
	oauth: true,
})
serveFakes([open, secured])

const throws = () => {
	throw outsideError()
}

let logs: ReturnType<typeof captureLogs>
// Only these: restoring every mock would take the fake MCP servers' away too.
const spies: Array<{ mockRestore: () => void }> = []
beforeEach(() => {
	logs = captureLogs()
})
afterEach(() => {
	logs.restore()
	for (const spy of spies.splice(0)) spy.mockRestore()
})

describe('describeError', () => {
	it('gives the known name, number and length of an error, and nothing it says', () => {
		const error = Object.assign(new TypeError(PRIVATE), { statusCode: 503 })
		expect(describeError(error)).toEqual({
			error: 'TypeError',
			code: 503,
			messageLength: PRIVATE.length,
		})
		expect(describeError(outsideError())).toEqual(OUTSIDE_DESCRIBED)
		expect(describeError(PRIVATE)).toEqual({ messageLength: PRIVATE.length })
		expect(describeError(undefined)).toEqual({ messageLength: 0 })
	})

	it('quotes what Hare wrote', () => {
		expect(describeError(new AgentUnavailableError('This agent is paused.'))).toMatchObject({
			error: 'AgentUnavailableError',
			message: 'This agent is paused.',
		})
	})
})

describe('a store or helper that fails', () => {
	it.each([
		['compaction', 'Session compaction failed'],
		['push', 'Push notification failed'],
		['hook', 'Post-turn hook failed'],
	] as const)('describes a %s failure and still tells the member its message', (kind, message) => {
		const broadcast = vi.fn()
		const saved: unknown[] = []
		const store = new HarePostTurnErrorStore({
			sql: (_strings, ...values) => {
				saved.push(...values)
				return []
			},
			broadcast,
		})
		store.report(kind, outsideError(), 'turn-1')
		expect(logs.line(message)).toEqual([message, { requestId: 'turn-1' }, OUTSIDE_DESCRIBED])
		expect(saved).toContain(outsideError().message)
		expect(JSON.parse(broadcast.mock.calls[0]![0] as string)).toMatchObject({
			message: outsideError().message,
		})
	})

	it('describes why a post-turn failure could not be kept, sent or cleared', () => {
		const store = new HarePostTurnErrorStore({ sql: throws, broadcast: throws })
		store.report('hook', outsideError())
		store.resolve('hook')
		for (const message of [
			'Post-turn failure could not be recorded',
			'Post-turn failure could not be broadcast',
			'Post-turn failures could not be cleared',
		])
			expect(logs.line(message)[1]).toEqual(OUTSIDE_DESCRIBED)
	})

	it('describes why a client was not told about its prompts', () => {
		const broker = new ElicitationBroker({ canPrompt: () => true, publish: throws })
		void broker.ask({
			server: 'asker',
			request: { mode: 'url', message: PRIVATE, url: 'https://asker.test' },
		})
		expect(logs.line('Telling the client about its prompts failed')[1]).toEqual(OUTSIDE_DESCRIBED)
		broker.answer(broker.list()[0]!.id, { action: 'decline' })
	})

	it.each([
		['could not reach custom-x', throws],
		[
			'refused custom-x (400)',
			() =>
				Response.json(
					{ success: false, errors: [{ code: 418, message: outsideError().message }] },
					{ status: 400 },
				),
		],
		[
			'refused custom-x (502)',
			() =>
				Response.json(
					{ name: 'AiGatewayError', code: 418, message: outsideError().message },
					{ status: 502 },
				),
		],
	])('describes a gateway that %s', async (what, answer) => {
		const send = customProviderFetch({
			binding: { fetch: async () => answer() } as unknown as Ai,
			gateway: { id: 'hare-test' } as Parameters<typeof customProviderFetch>[0]['gateway'],
			provider: 'custom-x',
			direct: (async () => new Response('direct')) as unknown as typeof fetch,
		})
		expect(await (await send('https://x.test/v1')).text()).toBe('direct')
		expect(logs.line(`AI Gateway ${what}; calling the provider directly`)[1]).toEqual(
			OUTSIDE_DESCRIBED,
		)
	})

	it('describes why a held webhook event was dropped', async () => {
		const store = new HarePendingEventStore(((strings: TemplateStringsArray) =>
			strings.join('').includes('SELECT')
				? [{ webhookId: 'wh-1', prompt: PRIVATE, metadata: '{}', receivedAt: 1 }]
				: []) as ConstructorParameters<typeof HarePendingEventStore>[0])
		await store.flush({
			hasActiveCall: () => false,
			submit: async () => throws(),
			isUnavailable: () => true,
		})
		expect(logs.line('Held webhook event wh-1 not run')[1]).toEqual(OUTSIDE_DESCRIBED)
	})

	it('describes why a proxied MCP call was not cancelled', async () => {
		const stop = new AbortController()
		let finish = (_: unknown) => {}
		const result = callOnOwner({
			owner: {
				callMcpTool: () => new Promise((resolve) => (finish = resolve)) as never,
				cancelMcpTool: async () => throws(),
			},
			orgId: 'org-1',
			input: { serverId: 's', name: 'ping', args: {} },
			signal: stop.signal,
		})
		stop.abort()
		await vi.waitFor(() =>
			expect(logs.line('Cancelling a proxied MCP call failed')[1]).toEqual(OUTSIDE_DESCRIBED),
		)
		finish('done')
		await result
	})

	it('describes why a finished tool call was not recorded', () => {
		new ToolCallLedger(throws).finish('call-1', PRIVATE)
		expect(logs.line('Recording a finished tool call failed')[1]).toEqual(OUTSIDE_DESCRIBED)
	})

	it('describes why a connected account was not revoked', async () => {
		await revokeMcpGrants({ list: throws } as unknown as DurableObjectStorage, 'name', [
			{ id: 'ext' },
		])
		expect(logs.line('Could not revoke a connected account')[1]).toEqual(OUTSIDE_DESCRIBED)
	})
})

describe('an agent', () => {
	/** Runs `use` inside the member's own object, whose methods it can make fail. */
	async function inAgent(agentId: string, use: (agent: TestHareChat) => unknown) {
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, 'user-1'),
		)
		await runInDurableObject(stub, async (instance) => void (await use(instance)))
	}
	/** Makes one of the SDK's methods fail on this object, until the returned function is called. */
	const fail = (agent: TestHareChat, method: string) => {
		const spy = vi
			.spyOn(agent as unknown as Record<string, () => Promise<unknown>>, method)
			.mockRejectedValue(outsideError())
		return () => spy.mockRestore()
	}
	const withServer = (url: string, rest: object = {}) =>
		seedAgent(definition({ mcp: { servers: [{ name: 'ext', url, approval: 'always', ...rest }] } }))

	it('describes an MCP server that did not connect, reconnect, disconnect or sign out', async () => {
		await inAgent(await withServer(open.url), async (agent) => {
			const connects = fail(agent, 'addMcpServer')
			await agent.getMcpStatus()
			connects()
			expect(logs.line('MCP server ext did not connect')).toEqual([
				'MCP server ext did not connect',
				{ requestId: undefined },
				OUTSIDE_DESCRIBED,
			])

			await agent.getMcpStatus()
			const reconnects = fail(agent, 'reconnectMcpServer')
			await agent.connectMcpServer('ext')
			reconnects()
			expect(logs.line('MCP server ext did not reconnect')[1]).toEqual(OUTSIDE_DESCRIBED)

			const removes = fail(agent, 'removeMcpServer')
			await agent.signOutMcpServer('ext')
			await agent.disconnectMcpServer('ext')
			removes()
			expect(logs.line('MCP server ext sign-out failed')[1]).toEqual(OUTSIDE_DESCRIBED)
			expect(logs.line('MCP server ext did not disconnect')[1]).toEqual(OUTSIDE_DESCRIBED)
		})
	})

	it('describes a sign-in link that could not be renewed', async () => {
		await inAgent(await withServer(secured.url), async (agent) => {
			await agent.getMcpStatus()
			await agent.expireSignInsForTest()
			const reconnects = fail(agent, 'reconnectMcpServer')
			await agent.getMcpStatus()
			reconnects()
			expect(logs.line('MCP server ext did not renew its sign-in link')[2]).toEqual(
				OUTSIDE_DESCRIBED,
			)
		})
	})

	it('describes an MCP prompt that could not be cancelled', async () => {
		spies.push(
			vi
				.spyOn(TestHareChat.prototype, 'cancelProxiedElicitation')
				.mockRejectedValue(outsideError()),
		)
		const agentId = await withServer(open.url, { elicitation: 'form' })
		await inAgent(agentId, async (agent) => {
			await agent.getMcpStatus()
			const calls = vi.spyOn(agent.mcp, 'callTool').mockImplementation(
				(_call, options) =>
					new Promise((_, reject) => {
						const { signal } = options as unknown as { signal: AbortSignal }
						signal.addEventListener('abort', () => reject(new Error('stopped')))
					}),
			)
			const result = agent.callMcpTool('org-1', {
				serverId: 'ext',
				name: 'ping',
				args: {},
				promptTo: connectInstanceName(agentId, 'user-2'),
				callId: 'call-1',
			})
			const stopped = expect(result).rejects.toThrow('stopped')
			await vi.waitFor(() => expect(calls).toHaveBeenCalled())
			await agent.cancelMcpTool('call-1')
			await stopped
			// The other member's object has to start first.
			await vi.waitFor(
				() =>
					expect(logs.line('Cancelling a proxied MCP prompt failed')[2]).toMatchObject({
						messageLength: expect.any(Number),
					}),
				{ timeout: 10_000 },
			)
		})
	})

	const runOnce = async (agentId: string, thread: 'main' | 'isolated') => {
		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			prompt: 'hello',
			thread,
		})
		if (!res.ok) throw new Error(JSON.stringify(res))
		return res.result.requestId
	}

	it('describes a main thread block that could not be read', async () => {
		spies.push(
			vi.spyOn(TestHareChat.prototype, 'readContextBlock').mockRejectedValue(outsideError()),
		)
		const requestId = await runOnce(await seedAgent(), 'isolated')
		expect(logs.line('Main thread block memory could not be read').slice(1)).toEqual([
			{ requestId },
			expect.objectContaining({ messageLength: expect.any(Number) }),
		])
	})

	it('describes why an agent run was not recorded', async () => {
		const agentId = await seedAgent()
		const DB = new Proxy(env.DB, {
			get(target, key) {
				if (key === 'prepare')
					return (sql: string) => (sql.includes('agent_runs') ? throws() : target.prepare(sql))
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		await inAgent(agentId, (agent) =>
			Object.defineProperty(agent, 'env', { value: { ...env, DB }, configurable: true }),
		)
		const requestId = await runOnce(agentId, 'main')
		await vi.waitFor(() =>
			expect(logs.line('Could not record agent run').slice(1)).toEqual([
				{ requestId },
				expect.objectContaining({ messageLength: expect.any(Number) }),
			]),
		)
	})

	it('describes a workflow that failed, and one that could not start', async () => {
		const agentId = await seedAgent(
			definition({
				workflows: [{ name: 'flow', steps: [{ id: 's', type: 'agent', prompt: 'hi' }] }],
			}),
		)
		await inAgent(agentId, async (agent) => {
			await agent.onWorkflowError(WORKFLOW_BINDING, 'run-1', PRIVATE)
			expect(logs.line('Workflow run run-1 failed')[1]).toEqual({ messageLength: PRIVATE.length })
			const starts = fail(agent, 'runWorkflow')
			await exports.default.startWorkflowRun({
				orgId: 'org-1',
				agentId,
				userId: 'user-1',
				workflow: 'flow',
			})
			starts()
			expect(logs.line('Starting a workflow run failed')[1]).toEqual(OUTSIDE_DESCRIBED)
		})
	})

	it('describes a reminder that could not be armed again', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: false } }))
		await inAgent(agentId, async (agent) => {
			const arms = fail(agent, 'schedule')
			const payload = { description: PRIVATE, cron: '*/5 * * * *' }
			await agent.runReminder(payload, {
				id: 'reminder-1',
				callback: 'runReminder',
				payload,
				type: 'delayed',
				time: Math.floor(Date.now() / 1000),
			} as never)
			arms()
			expect(logs.line('Reminder reminder-1 could not be armed again')[1]).toEqual(
				OUTSIDE_DESCRIBED,
			)
		})
	})
})
