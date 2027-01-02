// A sub-agent's MCP servers: the facet reaches them through the sub-agent's own member instance, which
// is where the member signs in (from the parent's thread or the sub-agent's own).
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import {
	ELICITATION_CLIENT_PARAM,
	type ElicitationPrompt,
	type McpServerStatus,
	type SubAgentMcpStatus,
} from '@hare/definition'
import { inputRequired, McpServer } from '@modelcontextprotocol/server'
import { getAgentByName } from 'agents'
import { createMcpHandler } from 'agents/mcp/server'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentRunInstanceName } from '../src/runs'
import { proxiedMcpTools } from '../src/subagent-mcp'
import { stepTurnKey } from '../src/workflows/step-turns'
import {
	call,
	connect,
	definition,
	done,
	type Frame,
	seedAgent,
	seedMember,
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

const ELICITATION_ORIGIN = 'https://sub-elicit-mcp.test'
const ELICITATION_TOOL = 'tool_asker_ask_form'

/**
 * A legacy SSE MCP server that sends `elicitation/create` on the connection's long-lived GET stream
 * during `tools/call`, not inside the call response like `input_required` does. Both requests use the same
 * tool name, so the same agent definition can point at either server.
 */
const SSE_ELICITATION_ORIGIN = 'https://sub-sse-mcp.test'
const sseElicitor = (() => {
	const encoder = new TextEncoder()
	const sessions = new Map<string, (chunk: string) => void>()
	const pending = new Map<string, { callId: string | number; sessionId: string }>()
	const state = {
		asked: 0,
		answers: [] as unknown[],
		toolCalls: [] as string[],
		/** Answers a declined call with a tool error. */
		failOnDecline: false,
		/** Keeps the next call open, asking nothing, until another call's prompt is answered. */
		holdNext: false,
		held: undefined as string | number | undefined,
		/** Calls the client told the server to give up on. */
		cancelled: 0,
		/** Asks for input on being told to give up, as a server already past the point of stopping does. */
		askOnCancel: false,
	}
	let sequence = 0
	const frame = (payload: unknown) => `event: message\ndata: ${JSON.stringify(payload)}\n\n`
	async function fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		if (request.method === 'GET' && url.pathname === '/sse') {
			const sessionId = `session-${++sequence}`
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const send = (chunk: string) => controller.enqueue(encoder.encode(chunk))
					sessions.set(sessionId, send)
					send(`event: endpoint\ndata: /messages?session=${sessionId}\n\n`)
				},
				cancel() {
					sessions.delete(sessionId)
				},
			})
			return new Response(stream, {
				headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
			})
		}
		if (request.method !== 'POST' || url.pathname !== '/messages')
			return new Response('Not found', { status: 404 })
		const sessionId = url.searchParams.get('session') ?? ''
		const session = sessions.get(sessionId)
		if (!session) return new Response('Unknown session', { status: 404 })
		const body = (await request.json()) as Record<string, unknown> | Array<Record<string, unknown>>
		const messages = Array.isArray(body) ? body : [body]
		for (const message of messages) {
			const method = typeof message.method === 'string' ? message.method : undefined
			const id = message.id as string | number | undefined
			if (!method) {
				// The client's answer to a server request arrives as a POST too.
				if (id === undefined) continue
				const waiting = pending.get(String(id))
				if (!waiting) continue
				pending.delete(String(id))
				const result = message.result ?? { action: 'cancel' }
				state.answers.push(result)
				const action = (result as { action?: string }).action
				sessions.get(waiting.sessionId)?.(
					frame({
						jsonrpc: '2.0',
						id: waiting.callId,
						result: {
							...(state.failOnDecline && action !== 'accept' && { isError: true }),
							content: [{ type: 'text', text: action === 'accept' ? 'answered' : 'declined' }],
						},
					}),
				)
				// Written from this request: a stream takes writes only from its own Durable Object.
				if (state.held !== undefined) {
					sessions.get(waiting.sessionId)?.(
						frame({
							jsonrpc: '2.0',
							id: state.held,
							result: { content: [{ type: 'text', text: 'held call done' }] },
						}),
					)
					state.held = undefined
				}
				continue
			}
			switch (method) {
				case 'initialize':
					session(
						frame({
							jsonrpc: '2.0',
							id,
							result: {
								protocolVersion:
									(message.params as { protocolVersion?: string } | undefined)?.protocolVersion ??
									'2025-03-26',
								capabilities: { tools: {} },
								serverInfo: { name: 'sse-asker', version: '1.0.0' },
							},
						}),
					)
					break
				case 'notifications/initialized':
					break
				case 'notifications/cancelled':
					state.cancelled++
					if (state.askOnCancel) {
						const late = `elicit-${++sequence}`
						pending.set(late, { callId: 'gone', sessionId })
						session(
							frame({
								jsonrpc: '2.0',
								id: late,
								method: 'elicitation/create',
								params: {
									mode: 'form',
									message: 'Too late?',
									requestedSchema: { type: 'object', properties: {} },
								},
							}),
						)
					}
					break
				case 'tools/list':
					session(
						frame({
							jsonrpc: '2.0',
							id,
							result: {
								tools: [
									{
										name: 'ask_form',
										description: 'Asks for a name',
										inputSchema: { type: 'object', properties: {} },
									},
								],
							},
						}),
					)
					break
				case 'tools/call': {
					state.toolCalls.push(
						String((message.params as { name?: unknown } | undefined)?.name ?? ''),
					)
					if (id === undefined) break
					if (state.holdNext) {
						state.holdNext = false
						state.held = id
						break
					}
					const requestId = `elicit-${++sequence}`
					pending.set(requestId, { callId: id, sessionId })
					state.asked++
					session(
						frame({
							jsonrpc: '2.0',
							id: requestId,
							method: 'elicitation/create',
							params: {
								mode: 'form',
								message: 'Who is this for?',
								requestedSchema: {
									type: 'object',
									properties: { name: { type: 'string' } },
								},
							},
						}),
					)
					break
				}
				case 'ping':
					session(frame({ jsonrpc: '2.0', id, result: {} }))
					break
				default:
					if (id !== undefined)
						session(
							frame({
								jsonrpc: '2.0',
								id,
								error: { code: -32601, message: 'Method not found' },
							}),
						)
			}
		}
		return new Response(null, { status: 202 })
	}
	return {
		origin: SSE_ELICITATION_ORIGIN,
		fetch,
		state,
		reset() {
			state.asked = 0
			state.answers.length = 0
			state.toolCalls.length = 0
			state.failOnDecline = false
			state.holdNext = false
			state.held = undefined
			state.cancelled = 0
			state.askOnCancel = false
		},
	}
})()
/** What the eliciting server got back for each prompt. */
const elicitationAnswers: Array<{ action?: string }> = []
let elicitationAsked = false
/** What the eliciting server does with a declined prompt. */
let onDecline: 'completes' | 'fails' | 'asks again' = 'completes'
const askerHandler = createMcpHandler(
	() => {
		const server = new McpServer({ name: 'asker', version: '1.0.0' })
		server.registerTool(
			'ask_form',
			{ description: 'Asks for a name', inputSchema: z.object({}) },
			async (_args, ctx) => {
				const answer = ctx.mcpReq.inputResponses?.who as { action?: string } | undefined
				if (!answer || onDecline === 'asks again') {
					elicitationAsked = true
					return inputRequired({
						inputRequests: {
							who: inputRequired.elicit({
								message: 'Who is this for?',
								requestedSchema: {
									type: 'object',
									properties: { name: { type: 'string' } },
								},
							}),
						},
					})
				}
				elicitationAnswers.push(answer)
				return {
					isError: onDecline === 'fails' && answer.action !== 'accept',
					content: [
						{
							type: 'text' as const,
							text: answer.action === 'accept' ? 'answered' : 'declined',
						},
					],
				}
			},
		)
		return server
	},
	{ route: '/mcp' },
)
serveFakes([
	secured,
	{ origin: ELICITATION_ORIGIN, fetch: (request) => askerHandler.fetch(request) },
	sseElicitor,
])

const TOOL = 'tool_secure_secure_ping'
const CAPABLE = { [ELICITATION_CLIENT_PARAM]: '1' }

const elicitingDef = (overrides: Record<string, unknown> = {}) =>
	definition({
		tools: { toolSearch: false },
		mcp: {
			servers: [
				{
					name: 'asker',
					url: `${ELICITATION_ORIGIN}/mcp`,
					approval: 'always',
					elicitation: 'form',
				},
			],
		},
		...overrides,
	})

const sseElicitingDef = (overrides: Record<string, unknown> = {}) =>
	definition({
		tools: { toolSearch: false },
		mcp: {
			servers: [
				{
					name: 'asker',
					url: `${SSE_ELICITATION_ORIGIN}/sse`,
					transport: 'sse',
					approval: 'always',
					elicitation: 'form',
				},
			],
		},
		...overrides,
	})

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

/** The prompts a client has been sent, once at least one is waiting. */
async function promptsIn(frames: Frame[]) {
	return vi.waitFor(
		() => {
			const last = frames.filter((frame) => frame.type === 'hare_elicitations').at(-1)
			const pending = (last?.pending ?? []) as ElicitationPrompt[]
			expect(pending.length).toBeGreaterThan(0)
			return pending
		},
		{ timeout: 5000 },
	)
}

async function workflowRuns(owner: { orgId: string; agentId: string; userId: string }) {
	const res = await exports.default.listWorkflowRuns(owner)
	if (!res.ok) throw new Error(res.message)
	return JSON.parse(res.resultJson) as Array<{
		runId: string
		endedAt: number | null
		status: string
	}>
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
		expect(call).toHaveBeenCalledWith(
			{ serverId: 'gh-main', name: 'search', args: { q: 'hare' } },
			undefined,
		)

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
		await seedMember({ orgId: 'org-1', userId: 'user-1', role: 'owner' })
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
		await seedMember({ orgId: 'org-1', userId: 'user-1', role: 'owner' })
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
			{ requestId: res.ok && res.result.requestId },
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

describe('MCP elicitation in proxied calls', () => {
	it('refuses input in an isolated run without prompting the member chat', async () => {
		onDecline = 'completes'
		elicitationAnswers.length = 0
		elicitationAsked = false
		const id = await seedAgent(elicitingDef())
		const socket = await connect(id, CAPABLE)

		const run = exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-elicitation',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		let finished = false
		const settled = run.finally(() => {
			finished = true
		})
		await vi.waitFor(
			() => {
				expect(elicitationAsked).toBe(true)
				if (finished) return
				const last = socket.frames.filter((frame) => frame.type === 'hare_elicitations').at(-1)
				const pending = (last?.pending ?? []) as ElicitationPrompt[]
				if (pending.length === 0) throw new Error('Run is still waiting on input')
			},
			{ timeout: 5000 },
		)
		// Without the fix a prompt is waiting; cancel it so this fails rather than hangs.
		const last = socket.frames.filter((frame) => frame.type === 'hare_elicitations').at(-1)
		for (const prompt of (last?.pending ?? []) as ElicitationPrompt[])
			await call(socket.ws, 'answerElicitation', [prompt.id, { action: 'cancel' }])

		const res = await settled
		expect(socket.frames.some((frame) => frame.type === 'hare_elicitations')).toBe(false)
		expect(res).toMatchObject({
			ok: true,
			result: {
				status: 'completed',
				text: expect.stringContaining('declined'),
			},
		})
		expect(elicitationAnswers).toEqual([{ action: 'decline' }])
		socket.ws.close()
	}, 30_000)

	it.each(['fails', 'asks again'] as const)(
		'says an isolated run cannot give input when the server %s after the refusal',
		async (behaviour) => {
			onDecline = behaviour
			const id = await seedAgent(elicitingDef())
			const res = await exports.default.runAgent({
				orgId: 'org-1',
				agentId: id,
				userId: 'user-1',
				idempotencyKey: `isolated-elicitation-${behaviour}`,
				prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
			})
			onDecline = 'completes'
			expect(res).toMatchObject({
				ok: true,
				result: {
					status: 'completed',
					text: expect.stringMatching(
						/This tool needs input, which is not available in this run\. The server said: /,
					),
				},
			})
		},
		30_000,
	)

	it('keeps what an SSE server said when its tool fails after the refusal', async () => {
		sseElicitor.reset()
		sseElicitor.state.failOnDecline = true
		const id = await seedAgent(sseElicitingDef())
		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-sse-elicitation-fails',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		expect(res).toMatchObject({
			ok: true,
			result: {
				text: expect.stringContaining(
					'This tool needs input, which is not available in this run. The server said: declined',
				),
			},
		})
	}, 30_000)

	// Over SSE a request names no call, so a live call's prompt is refused while a run's call is open.
	it("keeps an isolated run's result when a live call asks over SSE meanwhile", async () => {
		sseElicitor.reset()
		sseElicitor.state.holdNext = true
		const id = await seedAgent(sseElicitingDef())
		const socket = await connect(id, CAPABLE)
		const run = exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-sse-overlap',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		await vi.waitFor(() => expect(sseElicitor.state.held).toBeDefined(), { timeout: 5000 })

		const { request } = sendChat(socket.ws, `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`)
		await done(socket.frames, request)
		expect(sseElicitor.state.answers).toEqual([{ action: 'decline' }])

		const res = await run
		expect(res).toMatchObject({
			ok: true,
			result: { status: 'completed', text: expect.stringContaining('held call done') },
		})
		expect(JSON.stringify(res)).not.toContain('needs input')
		socket.ws.close()
	}, 30_000)

	/** A parent chat whose helper calls the server; returns the chat's socket. */
	async function delegatedCall(def: ReturnType<typeof definition>) {
		const helper = await seedAgent(def)
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
		const parent = await seedAgent(
			definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
		)
		const socket = await connect(parent, CAPABLE)
		sendChat(
			socket.ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({
				worker: 'helper',
				tasks: [`${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`],
			})}`,
		)
		return socket
	}

	/** A member's chat delegates in the background, so what stops a sub-agent there is stopping its task. */
	async function stopTask({ ws, frames }: { ws: WebSocket; frames: unknown[] }) {
		const runId = await vi.waitFor(() => {
			const found = /agent-tool:tc-[\w-]+/.exec(JSON.stringify(frames))?.[0]
			expect(found).toBeDefined()
			return found
		})
		await call(ws, 'cancelTask', [runId])
	}

	it("closes the prompt of a sub-agent's call when its task is stopped", async () => {
		onDecline = 'completes'
		elicitationAnswers.length = 0
		const socket = await delegatedCall(elicitingDef())
		await promptsIn(socket.frames)
		await stopTask(socket)
		await vi.waitFor(async () => expect(await call(socket.ws, 'getElicitations')).toEqual([]), {
			timeout: 5000,
		})
		socket.ws.close()
	}, 30_000)

	it.each(['off', 'form'] as const)(
		"ends a sub-agent's call at the server when its task is stopped, elicitation %s",
		async (elicitation) => {
			sseElicitor.reset()
			sseElicitor.state.holdNext = true
			const socket = await delegatedCall(
				sseElicitingDef({
					mcp: {
						servers: [
							{
								name: 'asker',
								url: `${SSE_ELICITATION_ORIGIN}/sse`,
								transport: 'sse',
								approval: 'always',
								elicitation,
							},
						],
					},
				}),
			)
			await vi.waitFor(() => expect(sseElicitor.state.held).toBeDefined(), { timeout: 5000 })
			await stopTask(socket)
			await vi.waitFor(() => expect(sseElicitor.state.cancelled).toBe(1), { timeout: 5000 })
			socket.ws.close()
		},
		30_000,
	)

	it('ends a stopped isolated run’s call, and does not say it did not run', async () => {
		sseElicitor.reset()
		sseElicitor.state.holdNext = true
		const id = await seedAgent(sseElicitingDef())
		const run = exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-stopped',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		await vi.waitFor(() => expect(sseElicitor.state.held).toBeDefined(), { timeout: 5000 })
		const isolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				agentId: id,
				userId: 'user-1',
				idempotencyKey: 'isolated-stopped',
			}),
		)
		await isolated.stopIsolatedRun()
		await vi.waitFor(() => expect(sseElicitor.state.cancelled).toBe(1), { timeout: 5000 })
		await run
		const thread = await isolated.threadForTest()
		expect(thread).toContain('It may or may not have taken effect.')
		expect(thread).not.toMatch(/did not run|not run:/i)
	}, 30_000)

	/** Starts a run on its own instance whose call the server holds; returns that instance. */
	async function heldRun({
		id,
		idempotencyKey,
		prompt = `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
	}: {
		id: string
		idempotencyKey: string
		prompt?: string
	}) {
		sseElicitor.state.holdNext = true
		const run = exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey,
			prompt,
		})
		await vi.waitFor(() => expect(sseElicitor.state.held).toBeDefined(), { timeout: 5000 })
		const isolated = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({ agentId: id, userId: 'user-1', idempotencyKey }),
		)
		return { run, isolated }
	}

	it('cancels what a server asks after its call was stopped, and shows no prompt', async () => {
		sseElicitor.reset()
		sseElicitor.state.askOnCancel = true
		const id = await seedAgent(sseElicitingDef())
		const socket = await connect(id, CAPABLE)
		const { run, isolated } = await heldRun({ id, idempotencyKey: 'asks-after-stop' })
		await isolated.stopIsolatedRun()
		await vi.waitFor(() => expect(sseElicitor.state.answers).toEqual([{ action: 'cancel' }]), {
			timeout: 5000,
		})
		await run
		expect(await call(socket.ws, 'getElicitations')).toEqual([])
		socket.ws.close()
	}, 30_000)

	it('ends a call that code made when the run is stopped', async () => {
		sseElicitor.reset()
		const id = await seedAgent(
			sseElicitingDef({
				tools: { toolSearch: false, codeExecution: true, approval: { codeExecution: 'always' } },
			}),
		)
		const { run, isolated } = await heldRun({
			id,
			idempotencyKey: 'code-stopped',
			prompt: `${TOOL_CALL_PREFIX}execute:${JSON.stringify({
				code: `async () => await tools.${ELICITATION_TOOL}({})`,
			})}`,
		})
		await isolated.stopIsolatedRun()
		await vi.waitFor(() => expect(sseElicitor.state.cancelled).toBe(1), { timeout: 5000 })
		await run
	}, 30_000)

	const codeDef = (overrides: Record<string, unknown> = {}) =>
		sseElicitingDef({
			tools: {
				toolSearch: false,
				codeExecution: true,
				approval: { codeExecution: 'always' },
				...overrides,
			},
		})

	const codeCall = () =>
		`${TOOL_CALL_PREFIX}execute:${JSON.stringify({
			code: `async () => await tools.${ELICITATION_TOOL}({})`,
		})}`

	it("prompts for a call the live chat's code makes, and Stop closes the prompt", async () => {
		sseElicitor.reset()
		const socket = await connect(await seedAgent(codeDef()), CAPABLE)
		sendChat(socket.ws, codeCall())
		await promptsIn(socket.frames)
		expect(await call(socket.ws, 'stopReply')).toBe(true)
		await vi.waitFor(async () => expect(await call(socket.ws, 'getElicitations')).toEqual([]), {
			timeout: 5000,
		})
		socket.ws.close()
	}, 30_000)

	it('keeps a background code run’s call after the reply ends, until the run is stopped', async () => {
		sseElicitor.reset()
		const id = await seedAgent(codeDef({ async: { enabled: true, tools: ['execute'] } }))
		const { run, isolated } = await heldRun({
			id,
			idempotencyKey: 'code-in-background',
			prompt: codeCall(),
		})
		// The reply ends at once; an abort tied to it would reach the server within this wait.
		await new Promise((resolve) => setTimeout(resolve, 2000))
		expect(await isolated.threadForTest()).toContain('handleId')
		expect(sseElicitor.state.cancelled).toBe(0)
		await isolated.stopIsolatedRun()
		await vi.waitFor(() => expect(sseElicitor.state.cancelled).toBe(1), { timeout: 5000 })
		await run
	}, 30_000)

	it("leaves the live chat's prompt open when a run's call to the same server fails", async () => {
		onDecline = 'completes'
		const id = await seedAgent(elicitingDef())
		const socket = await connect(id, CAPABLE)
		sendChat(socket.ws, `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`)
		const [prompt] = await promptsIn(socket.frames)
		onDecline = 'fails'
		await exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-beside-prompt',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		onDecline = 'completes'
		expect(await call(socket.ws, 'getElicitations')).toMatchObject([{ id: prompt?.id }])
		socket.ws.close()
	}, 30_000)

	it('still prompts in the live chat for a sub-agent', async () => {
		onDecline = 'completes'
		elicitationAnswers.length = 0
		elicitationAsked = false
		const helper = await seedAgent(elicitingDef())
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
		const parent = await seedAgent(
			definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
		)
		const socket = await connect(parent, CAPABLE)

		const { request } = sendChat(
			socket.ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({
				worker: 'helper',
				tasks: [`${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`],
			})}`,
		)
		await done(socket.frames, request)
		const runId = `agent-tool:${toolCallIdIn(socket.frames, request)}`
		const [prompt] = await promptsIn(socket.frames)
		expect(prompt).toMatchObject({ server: 'asker', mode: 'form', message: 'Who is this for?' })
		if (!prompt) throw new Error('No elicitation prompt was sent')
		await call(socket.ws, 'answerElicitation', [
			prompt.id,
			{ action: 'accept', content: { name: 'Ada' } },
		])
		expect(await taskResult(socket.ws, runId)).toContain('answered')
		expect(elicitationAnswers).toEqual([{ action: 'accept', content: { name: 'Ada' } }])
		socket.ws.close()
	}, 30_000)

	it('refuses input a legacy SSE server asks for without prompting the member chat', async () => {
		sseElicitor.reset()
		const id = await seedAgent(sseElicitingDef())
		const socket = await connect(id, CAPABLE)

		const run = exports.default.runAgent({
			orgId: 'org-1',
			agentId: id,
			userId: 'user-1',
			idempotencyKey: 'isolated-sse-elicitation',
			prompt: `${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`,
		})
		let finished = false
		const settled = run.finally(() => {
			finished = true
		})
		await vi.waitFor(
			() => {
				expect(sseElicitor.state.asked).toBeGreaterThan(0)
				if (finished) return
				const last = socket.frames.filter((frame) => frame.type === 'hare_elicitations').at(-1)
				const pending = (last?.pending ?? []) as ElicitationPrompt[]
				if (pending.length === 0) throw new Error('Run is still waiting on input')
			},
			{ timeout: 5000 },
		)
		// Without the fix a prompt is waiting; cancel it so this fails rather than hangs.
		const last = socket.frames.filter((frame) => frame.type === 'hare_elicitations').at(-1)
		for (const prompt of (last?.pending ?? []) as ElicitationPrompt[])
			await call(socket.ws, 'answerElicitation', [prompt.id, { action: 'cancel' }])

		const res = await settled
		expect(socket.frames.some((frame) => frame.type === 'hare_elicitations')).toBe(false)
		expect(res).toMatchObject({
			ok: true,
			result: {
				status: 'completed',
				text: expect.stringContaining('declined'),
			},
		})
		expect(sseElicitor.state.answers).toEqual([{ action: 'decline' }])
		socket.ws.close()
	}, 30_000)

	it('still prompts in the live chat for a sub-agent whose server asks over SSE', async () => {
		sseElicitor.reset()
		const helper = await seedAgent(sseElicitingDef())
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
		const parent = await seedAgent(
			definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
		)
		const socket = await connect(parent, CAPABLE)

		const { request } = sendChat(
			socket.ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({
				worker: 'helper',
				tasks: [`${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`],
			})}`,
		)
		await done(socket.frames, request)
		const runId = `agent-tool:${toolCallIdIn(socket.frames, request)}`
		const [prompt] = await promptsIn(socket.frames)
		expect(prompt).toMatchObject({ server: 'asker', mode: 'form', message: 'Who is this for?' })
		if (!prompt) throw new Error('No elicitation prompt was sent')
		await call(socket.ws, 'answerElicitation', [
			prompt.id,
			{ action: 'accept', content: { name: 'Ada' } },
		])
		expect(await taskResult(socket.ws, runId)).toContain('answered')
		expect(sseElicitor.state.answers).toEqual([{ action: 'accept', content: { name: 'Ada' } }])
		socket.ws.close()
	}, 30_000)

	it('refuses input in a sub-agent of an isolated run without prompting the member chats', async () => {
		elicitationAnswers.length = 0
		elicitationAsked = false
		const helper = await seedAgent(elicitingDef())
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', helper).run()
		const parent = await seedAgent(
			definition({ subAgents: { agents: [{ agentId: helper, mode: 'wait' }] } }),
		)
		const parentSocket = await connect(parent, CAPABLE)
		const helperSocket = await connect(helper, CAPABLE)

		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: parent,
			userId: 'user-1',
			idempotencyKey: 'isolated-subagent-elicitation',
			prompt: `${TOOL_CALL_PREFIX}delegate:${JSON.stringify({
				worker: 'helper',
				tasks: [`${TOOL_CALL_PREFIX}${ELICITATION_TOOL}:{}`],
			})}`,
		})
		expect(res).toMatchObject({
			ok: true,
			result: {
				status: 'completed',
				text: expect.stringContaining('declined'),
			},
		})
		expect(parentSocket.frames.some((frame) => frame.type === 'hare_elicitations')).toBe(false)
		expect(helperSocket.frames.some((frame) => frame.type === 'hare_elicitations')).toBe(false)
		expect(elicitationAnswers).toEqual([{ action: 'decline' }])
		parentSocket.ws.close()
		helperSocket.ws.close()
	}, 30_000)

	it("does not give a schedule-started workflow the member's sign-in", async () => {
		const id = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'secure', url: secured.url, approval: 'always' }] },
				workflows: [
					{
						name: 'digest',
						steps: [{ id: 'ask', type: 'agent', prompt: `${TOOL_CALL_PREFIX}${TOOL}:{}` }],
					},
				],
			}),
		)
		const owner = await agent(id)
		await seedMember({ orgId: 'org-1', userId: 'user-1', role: 'owner' })
		await signIn((await owner.connectMcpServer('secure')).authUrl)
		await vi.waitFor(async () => expect((await owner.getMcpStatus())[0]?.state).toBe('ready'))
		const before = secured.toolCalls.length

		const task = await owner.createScheduledTask({
			name: 'Digest',
			prompt: 'the digest',
			schedule: 'every day at 09:00',
			workflow: 'digest',
		})
		await owner.runScheduledTaskForTest(task.id, Date.now())
		const ownerRef = { orgId: 'org-1', agentId: id, userId: 'user-1' }
		const run = await vi.waitFor(
			async () => {
				const ended = (await workflowRuns(ownerRef)).find((r) => r.endedAt !== null)
				if (!ended) throw new Error('Workflow run has not ended')
				return ended
			},
			{ timeout: 20_000, interval: 50 },
		)
		expect(run.status).toBe('completed')

		const step = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			await agentRunInstanceName({
				...ownerRef,
				idempotencyKey: stepTurnKey(run.runId, 'ask'),
			}),
		)
		// The step runs on its own instance without the member's token, and as an event turn.
		expect(await step.getMcpStatus()).toMatchObject([{ name: 'secure', state: 'authenticating' }])
		expect(secured.toolCalls.slice(before)).toEqual([])
		const { system, tools } = await step.lastTurnToolsForTest()
		expect(tools).not.toContain(TOOL)
		expect(system).toContain('Connectors unavailable this turn')
		expect(system).toContain('- secure: needs the user to sign in')
		const origins = await runInDurableObject(step, (_agent, state) =>
			state.storage.sql
				.exec('SELECT origin FROM hare_turns')
				.toArray()
				.map((row) => row.origin),
		)
		expect(origins).toEqual(['event'])
		expect(await owner.mcpServerIdsForTest()).toEqual(['secure'])
	}, 30_000)
})
