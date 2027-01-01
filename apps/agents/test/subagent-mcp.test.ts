// A sub-agent's MCP servers: the facet reaches them through the sub-agent's own member instance, which
// is where the member signs in (from the parent's thread or the sub-agent's own).
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { agentRunInstanceName } from '../src/runs'
import { proxiedMcpTools } from '../src/subagent-mcp'
import {
	call,
	connect,
	definition,
	done,
	type Frame,
	seedAgent,
	sendChat,
	serveFakes,
	taskResult,
} from './helpers'
import { fakeMcpServer } from './mcp-server'
import { TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const secured = fakeMcpServer({
	origin: 'https://sub-oauth-mcp.test',
	toolName: 'secure_ping',
	oauth: true,
})
serveFakes([secured])

const TOOL = 'tool_secure_secure_ping'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

async function seedPair(approval: 'auto' | 'always' | 'never' = 'always') {
	const helper = await seedAgent(
		definition({
			tools: { toolSearch: false },
			mcp: { servers: [{ name: 'secure', url: secured.url, approval }] },
		}),
	)
	await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
	const parent = await seedAgent(
		definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
	)
	return { helper, parent }
}

/** Completes the OAuth redirect the sign-in URL asks for, the way the provider would. */
async function signIn(authUrl: string | null | undefined) {
	const url = new URL(authUrl ?? '')
	const callback = new URL(url.searchParams.get('redirect_uri') ?? '')
	callback.searchParams.set('code', 'test-code')
	callback.searchParams.set('state', url.searchParams.get('state') ?? '')
	expect((await exports.default.fetch(callback)).status).toBe(200)
}

function toolCallIdIn(frames: Frame[], request: string): string {
	for (const { type, id, body } of frames) {
		if (type !== 'cf_agent_use_chat_response' || id !== request) continue
		if (typeof body !== 'string' || !body) continue
		const chunk = JSON.parse(body) as { type: string; toolCallId?: string }
		if (chunk.type === 'tool-input-available' && chunk.toolCallId) return chunk.toolCallId
	}
	throw new Error('No tool call was streamed')
}

/** Has the parent delegate `task` and returns what the sub-agent's model was offered. */
async function delegate(options: {
	parent: string
	socket: Awaited<ReturnType<typeof connect>>
	task: string
}) {
	const { parent, socket, task } = options
	const { request } = sendChat(
		socket.ws,
		`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'helper', tasks: [task] })}`,
	)
	await done(socket.frames, request)
	const runId = `agent-tool:${toolCallIdIn(socket.frames, request)}`
	await taskResult(socket.ws, runId)
	const turn = await (await agent(parent)).lastTurnToolsOfForTest(runId)
	return turn?.tools ?? []
}

describe('proxied MCP tools', () => {
	it('builds tools whose input schema matches the descriptor and execute delegates the call', async () => {
		const schema = { type: 'object', properties: { q: { type: 'string' } } }
		const call = vi.fn((input: { args: Record<string, unknown> }) =>
			Promise.resolve({ ok: true, args: input.args }),
		)
		const tools = proxiedMcpTools({
			descriptors: [{ serverId: 'gh-main', name: 'search', inputSchema: structuredClone(schema) }],
			call,
		})
		const tool = tools.tool_ghmain_search
		expect(tool?.inputSchema).toBeDefined()
		// The AI SDK schema wrapper exposes the raw JSON Schema it was built from.
		expect(
			(tool?.inputSchema as { jsonSchema?: unknown }).jsonSchema ?? tool?.inputSchema,
		).toMatchObject({
			type: 'object',
			properties: { q: { type: 'string' } },
		})
		await expect(tool?.execute?.({ q: 'hare' }, undefined as never)).resolves.toEqual({
			ok: true,
			args: { q: 'hare' },
		})
		expect(call).toHaveBeenCalledWith({ serverId: 'gh-main', name: 'search', args: { q: 'hare' } })

		// A descriptor without a schema falls back to an empty-object schema.
		const bare = proxiedMcpTools({ descriptors: [{ serverId: 'gh-main', name: 'ping' }], call })
		expect(bare.tool_ghmain_ping?.inputSchema).toBeDefined()
	})
})

describe('a sub-agent with an OAuth MCP server', () => {
	it('offers the sign-in in the parent thread, then calls the tool on its own instance', async () => {
		const { helper, parent } = await seedPair()
		const socket = await connect(parent)

		const [waiting] = await call<SubAgentMcpStatus[]>(socket.ws, 'getSubAgentMcpStatus')
		expect(waiting).toMatchObject({
			agentId: helper,
			agentName: 'Helper',
			servers: [{ name: 'secure', state: 'authenticating' }],
		})
		// The parent's own servers are unchanged: it has none.
		expect(await call(socket.ws, 'getMcpStatus')).toEqual([])

		// Before the sign-in the delegated task still runs, without the tool.
		expect(await delegate({ parent, socket, task: 'hello' })).not.toContain(TOOL)

		const started = await call<McpServerStatus>(socket.ws, 'connectSubAgentMcpServer', [
			helper,
			'secure',
		])
		await signIn(started.authUrl)
		await vi.waitFor(async () => {
			const [now] = await call<SubAgentMcpStatus[]>(socket.ws, 'getSubAgentMcpStatus')
			expect(now?.servers[0]?.state).toBe('ready')
		})

		const before = secured.toolCalls.length
		expect(await delegate({ parent, socket, task: `${TOOL_CALL_PREFIX}${TOOL}:{}` })).toContain(
			TOOL,
		)
		expect(secured.toolCalls.slice(before)).toEqual(['secure_ping'])
		// The token stays with the sub-agent's member instance; neither the parent nor the facet holds one.
		expect(await (await agent(helper)).mcpServerIdsForTest()).toEqual(['secure'])
		expect(await (await agent(parent)).mcpServerIdsForTest()).toEqual([])
		socket.ws.close()
	}, 30_000)

	it('keeps a server set to never from its facet, and refuses a direct call', async () => {
		const { helper, parent } = await seedPair('never')
		const owner = await agent(helper)
		await signIn((await owner.connectMcpServer('secure')).authUrl)
		await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))

		const socket = await connect(parent)
		expect(await delegate({ parent, socket, task: 'hello' })).not.toContain(TOOL)
		socket.ws.close()

		// Asserted inside the object: a rejected RPC is also reported as an unhandled rejection.
		await runInDurableObject(owner, async (instance) => {
			expect(await instance.listMcpToolDescriptors('org-1')).toEqual([])
			await expect(
				instance.callMcpTool('org-1', { serverId: 'secure', name: 'secure_ping', args: {} }),
			).rejects.toThrow('not available')
			await expect(instance.listMcpToolDescriptors('another-org')).rejects.toThrow(
				'Agent not found',
			)
		})
	}, 30_000)

	it('withholds a tool that would ask for approval, since a sub-agent has nobody to ask', async () => {
		// `auto` asks for a tool its server does not mark read-only.
		const { helper, parent } = await seedPair('auto')
		const owner = await agent(helper)
		await signIn((await owner.connectMcpServer('secure')).authUrl)
		await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))

		const socket = await connect(parent)
		expect(await delegate({ parent, socket, task: 'hello' })).not.toContain(TOOL)
		socket.ws.close()
	}, 30_000)

	it('gives a copy of the agent the signed-in server its parent has, and no more', async () => {
		const id = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval: 'always' }] },
			}),
		)
		const socket = await connect(id)
		const server = await call<McpServerStatus>(socket.ws, 'connectMcpServer', ['secure'])
		await signIn(server.authUrl)

		const { request } = sendChat(
			socket.ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ tasks: ['ping'] })}`,
		)
		await done(socket.frames, request)
		const runId = `agent-tool:${toolCallIdIn(socket.frames, request)}`
		await taskResult(socket.ws, runId)
		expect((await (await agent(id)).lastTurnToolsOfForTest(runId))?.tools).toContain(TOOL)
		socket.ws.close()

		// A copy told to call the server's tool, under a parent on each kind of thread.
		const ping = JSON.stringify({ tasks: [`${TOOL_CALL_PREFIX}${TOOL}:{}`] })
		/** The calls that reached the server while a run on such a thread delegated. */
		const callsFrom = async (thread: 'main' | 'isolated') => {
			const before = secured.toolCalls.length
			await exports.default.runAgent({
				orgId: 'org-1',
				agentId: id,
				userId: 'user-1',
				thread,
				prompt: `${TOOL_CALL_PREFIX}delegate:${ping}`,
			})
			return secured.toolCalls.slice(before)
		}
		// The isolated run proxies the member's main instance too, so it and its copy both reach the server.
		expect(await callsFrom('isolated')).toEqual(['secure_ping'])
		expect(await callsFrom('main')).toEqual(['secure_ping'])
	})

	it("lets an isolated run use the member's signed-in server without holding its own token", async () => {
		const id = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval: 'always' }] },
			}),
		)
		const owner = await agent(id)
		await signIn((await owner.connectMcpServer('secure')).authUrl)
		await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))

		const before = secured.toolCalls.length
		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			thread: 'isolated',
			idempotencyKey: 'isolated-mcp-run',
			prompt: `${TOOL_CALL_PREFIX}${TOOL}:{}`,
		})
		expect(res).toMatchObject({ ok: true, result: { status: 'completed' } })
		expect(secured.toolCalls.slice(before)).toEqual(['secure_ping'])

		const isolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				agentId: id,
				userId: 'user-1',
				idempotencyKey: 'isolated-mcp-run',
			}),
		)
		expect((await isolated.lastTurnToolsForTest()).tools).toContain(TOOL)
		// The token stays on the member's main instance.
		expect(await isolated.mcpServerIdsForTest()).toEqual([])
		expect(await owner.mcpServerIdsForTest()).toEqual(['secure'])
	}, 30_000)

	// The member instance can still run the code from before a deploy, which has no such method.
	it('keeps the tools when the member instance cannot say what state its servers are in', async () => {
		const id = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval: 'always' }] },
			}),
		)
		const owner = await agent(id)
		await signIn((await owner.connectMcpServer('secure')).authUrl)
		await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))
		// RPC serves methods of the class only, so a property of the object hides this one from callers.
		await runInDurableObject(owner, (instance) => {
			Object.defineProperty(instance, 'listMcpServerStatuses', { value: undefined })
		})
		const warn = vi.spyOn(console, 'warn')

		const before = secured.toolCalls.length
		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-mcp-no-states',
			prompt: `${TOOL_CALL_PREFIX}${TOOL}:{}`,
		})
		expect(res).toMatchObject({ ok: true, result: { status: 'completed' } })
		expect(secured.toolCalls.slice(before)).toEqual(['secure_ping'])
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('could not read its MCP server states'),
			expect.anything(),
		)
		warn.mockRestore()
		const isolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				agentId: id,
				userId: 'user-1',
				idempotencyKey: 'isolated-mcp-no-states',
			}),
		)
		expect((await isolated.lastTurnToolsForTest()).system).not.toContain('Connectors unavailable')
	}, 30_000)

	it('keeps off servers off and ask servers unexecuted in an isolated run', async () => {
		const askDef = (approval: 'never' | 'ask') =>
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval }] },
			})
		const signInOwner = async (approval: 'never' | 'ask') => {
			const id = await seedAgent(askDef(approval))
			await signIn((await (await agent(id)).connectMcpServer('secure')).authUrl)
			await vi.waitFor(async () =>
				expect((await (await agent(id)).getMcpStatus())[0]?.state).toBe('ready'),
			)
			return id
		}

		const off = await signInOwner('never')
		const offRun = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: off,
			userId: 'user-1',
			prompt: 'hello',
			idempotencyKey: 'isolated-mcp-off',
		})
		expect(offRun).toMatchObject({ ok: true, result: { status: 'completed' } })
		const offIsolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				agentId: off,
				userId: 'user-1',
				idempotencyKey: 'isolated-mcp-off',
			}),
		)
		expect((await offIsolated.lastTurnToolsForTest()).tools).not.toContain(TOOL)

		const ask = await signInOwner('ask')
		const before = secured.toolCalls.length
		const askRun = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: ask,
			userId: 'user-1',
			prompt: `${TOOL_CALL_PREFIX}${TOOL}:{}`,
			idempotencyKey: 'isolated-mcp-ask',
		})
		expect(askRun).toMatchObject({ ok: true, result: { status: 'completed', text: '' } })
		expect(secured.toolCalls.slice(before)).toEqual([])
	}, 30_000)

	it("lets an isolated run's sandboxed code call the member's signed-in server, under the tool policy", async () => {
		const seedCodeAgent = (approval: 'always' | 'ask' | 'never') =>
			seedAgent(
				definition({
					tools: { toolSearch: false, codeExecution: true, approval: { codeExecution: 'always' } },
					mcp: { servers: [{ name: 'secure', url: secured.url, approval }] },
				}),
			)
		const signInOwner = async (id: string) => {
			const owner = await agent(id)
			await signIn((await owner.connectMcpServer('secure')).authUrl)
			await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))
		}
		const code = `async () => (await tools.${TOOL}({})).content[0].text`
		const runCode = (id: string, idempotencyKey: string) =>
			exports.default.runAgent({
				orgId: 'org-1',
				agentId: id,
				userId: 'user-1',
				prompt: `${TOOL_CALL_PREFIX}execute:${JSON.stringify({ code })}`,
				idempotencyKey,
			})

		const always = await seedCodeAgent('always')
		await signInOwner(always)
		const before = secured.toolCalls.length
		expect(await runCode(always, 'isolated-code-always')).toMatchObject({
			ok: true,
			result: { status: 'completed', text: expect.stringContaining('secure_ping ok') },
		})
		expect(secured.toolCalls.slice(before)).toEqual(['secure_ping'])

		const off = await seedCodeAgent('never')
		await signInOwner(off)
		const offBefore = secured.toolCalls.length
		expect(await runCode(off, 'isolated-code-off')).toMatchObject({
			ok: true,
			result: { status: 'completed', text: expect.stringContaining('not found on tools') },
		})
		expect(secured.toolCalls.slice(offBefore)).toEqual([])

		const ask = await seedCodeAgent('ask')
		await signInOwner(ask)
		const askBefore = secured.toolCalls.length
		expect(await runCode(ask, 'isolated-code-ask')).toMatchObject({
			ok: true,
			result: { status: 'completed', text: expect.stringContaining('"status":"paused"') },
		})
		expect(secured.toolCalls.slice(askBefore)).toEqual([])
	}, 30_000)

	it('tells an isolated run about a server nobody has signed in to', async () => {
		const id = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval: 'always' }] },
			}),
		)
		const run = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			prompt: 'hello',
			idempotencyKey: 'isolated-mcp-unsigned',
		})
		expect(run).toMatchObject({ ok: true, result: { status: 'completed' } })
		const isolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				agentId: id,
				userId: 'user-1',
				idempotencyKey: 'isolated-mcp-unsigned',
			}),
		)
		const { system, tools } = await isolated.lastTurnToolsForTest()
		expect(tools).not.toContain(TOOL)
		expect(system).toContain('## Connectors unavailable this turn')
		expect(system).toContain('- secure: needs the user to sign in (Settings → Connectors)')
	}, 30_000)

	it('refuses a sign-in for an agent that is not one of the sub-agents', async () => {
		const { parent } = await seedPair()
		const stranger = await seedAgent(
			definition({ mcp: { servers: [{ name: 'secure', url: secured.url }] } }),
		)
		const socket = await connect(parent)
		await expect(call(socket.ws, 'connectSubAgentMcpServer', [stranger, 'secure'])).rejects.toThrow(
			'sub-agents',
		)
		socket.ws.close()
	})
})
