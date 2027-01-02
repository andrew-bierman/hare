import { inspect } from 'node:util'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { BROWSER_ENGINES, type HareSettingsResponse, type McpServerStatus } from '@hare/definition'
import {
	base64UrlDecode,
	decryptPushPayload,
	generatePushSubscriptionKeys,
	generateVapidKeys,
} from '@hare/kit'
import { getAgentByName } from 'agents'
import { listDeclaredSchedules } from 'agents/internal'
import { describe, expect, it, vi } from 'vitest'
import {
	LockedOverrideError,
	mcpConnectorTemplate,
	notesTemplate,
	plannerTemplate,
	resolve,
	supportTemplate,
	voiceAssistantTemplate,
	webResearcherTemplate,
} from '../../../packages/templates/src'
import { quietCodemodeLog } from '../src/codemode-log'
import { formatModelChatError, turnOriginFor, withReasoningFallback } from '../src/hare-chat'
import {
	ask,
	CATALOG,
	call,
	chargesOf,
	connect,
	connectToken,
	definition,
	done,
	type Frame,
	fixtureReplies,
	frameShapes,
	type LoggedFrame,
	ORIGIN,
	type ProtocolFixture,
	protocolFixture,
	ledgerOf,
	publish,
	seedAgent,
	seedBillingOrg,
	seedMember,
	seedOrg,
	runIdIn,
	sendChat,
	serveFakes,
	streamedText,
	taskResult,
} from './helpers'
import { fakeMcpServer } from './mcp-server'
import {
	BIG_INPUT_WORD,
	FAIL_WORD,
	HUNG_MODEL,
	PRIMARY_DOWN,
	REASONING_WORD,
	SLOW_WORD,
	STUB_REPLY,
	TOOL_CALL_PREFIX,
	TOOL_CALLS_PREFIX,
	TOOL_LOOP_WORD,
	WHICH_MODEL,
} from './stub'
import type { HareChat as TestHareChat } from './worker'

// Type-only: importing the agent's module graph into a test file overflows the vitest pool's socket.
const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

// The Worker's smoke tests live here too: a third test file that applies the D1 migrations crashes the
// vitest pool ("Message is too large", 1009) on this plugin version, so the suite keeps to two files.
describe('hare-agents', () => {
	it('answers unknown paths with 404', async () => {
		const res = await exports.default.fetch('https://hare-agents.test/nope')
		expect(res.status).toBe(404)
	})

	it('opens a HareChat socket and sends the agent identity', async () => {
		const agentId = await seedAgent()
		const { ws, frames, name } = await connect(agentId)
		await vi.waitFor(() =>
			expect(frames).toContainEqual(
				expect.objectContaining({ type: 'cf_agent_identity', name, agent: 'hare-chat' }),
			),
		)
		ws.close()
	})
})

describe('HareChat', () => {
	it("reads and replaces a member's memory through callables", async () => {
		const agentId = await seedAgent()
		const { ws } = await connect(agentId)
		expect(await call<string>(ws, 'getMemory')).toBe('')
		expect(await call<string>(ws, 'setMemory', ['Prefers short answers'])).toBe(
			'Prefers short answers',
		)
		expect(await call<string>(ws, 'getMemory')).toBe('Prefers short answers')
		ws.close()
	})

	it('answers a chat message through the stub model', async () => {
		const agentId = await seedAgent()
		expect(await ask(agentId, 'hello pelican')).toBe(STUB_REPLY.join(''))
		const { ws } = await connect(agentId)
		const page = await call<{ messages: Array<{ role: string }> }>(ws, 'getHistoryPage')
		expect(page.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
		const matches = await call<Array<{ snippet: string }>>(ws, 'searchHistory', ['pelican'])
		expect(matches[0]?.snippet).toContain('pelican')
		ws.close()
	})

	it('applies a newly saved version from the next turn', async () => {
		const agentId = await seedAgent(definition({ model: { id: '@cf/test/plain' } }))
		expect(await ask(agentId, WHICH_MODEL)).toBe('model:@cf/test/plain')
		await publish(agentId, definition({ model: { id: '@cf/test/thinker' } }))
		expect(await ask(agentId, WHICH_MODEL)).toBe('model:@cf/test/thinker')
	})

	it('routes model calls through the named gateway with org, agent, user, turn, env, credential metadata and eventId', async () => {
		const agentId = await seedAgent(definition({ model: { requestTimeoutMs: 20_000 } }))
		const { runs } = await (await agent(agentId)).productionTurnRequestForTest('turn-42')
		expect(runs[0].gateway).toEqual({
			id: 'hare-test',
			requestTimeoutMs: 20_000,
			metadata: {
				org: 'org-1',
				agent: agentId,
				user: 'user-1',
				turn: 'turn-42',
				env: 'test',
				credential: 'credits',
			},
			eventId: 'turn-42',
			retries: { maxAttempts: 1 },
		})
	})

	it('sends reasoning for every catalog model that lists efforts, the same effort Settings shows', async () => {
		for (const model of CATALOG.filter((m) => m.efforts.length > 0)) {
			for (const reasoningEffort of ['provider-default', 'high', 'max'] as const) {
				const agentId = await seedAgent(definition({ model: { id: model.id, reasoningEffort } }))
				const { runs } = await (await agent(agentId)).productionTurnRequestForTest()
				const { ws } = await connect(agentId)
				const settings = await call<HareSettingsResponse>(ws, 'getSettings')
				ws.close()
				const shown = settings.agent!.effort
				// A model with listed efforts always gets an explicit level: never the provider's hidden default (L1, L2).
				expect(shown).not.toBe('provider-default')
				expect(runs[0].reasoningEffort).toBe(shown === 'none' ? null : shown)
				expect(settings.models.find((m) => m.id === model.id)?.effort).toBe(shown)
			}
		}
		// A model with no listed efforts is sent none, and Settings says so.
		const agentId = await seedAgent(definition({ model: { id: '@cf/test/plain' } }))
		const { runs } = await (await agent(agentId)).productionTurnRequestForTest()
		expect(runs[0]).not.toHaveProperty('reasoningEffort')
	})

	it('a hung model times out at the gateway and the fallback answers', async () => {
		const agentId = await seedAgent(
			definition({
				model: { id: HUNG_MODEL, fallbackId: '@cf/test/fallback', requestTimeoutMs: 10_000 },
			}),
		)
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.runs.map((r) => r.model)).toEqual([HUNG_MODEL, '@cf/test/fallback'])
		for (const run of result.runs) expect(run.gateway?.requestTimeoutMs).toBe(10_000)
		expect(result).toMatchObject({
			text: 'model:@cf/test/fallback',
			answeredBy: '@cf/test/fallback',
		})
	})

	it('caps fallback leg reasoning effort at medium when primary fails at max effort', async () => {
		const agentId = await seedAgent(
			definition({
				model: {
					id: HUNG_MODEL,
					fallbackId: '@cf/test/deep',
					reasoningEffort: 'max',
					requestTimeoutMs: 10_000,
				},
			}),
		)
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.runs.map((r) => r.model)).toEqual([HUNG_MODEL, '@cf/test/deep'])
		expect(result.runs[1]?.reasoningEffort).toBe('medium')
		const { ws } = await connect(agentId)
		const settings = await call<HareSettingsResponse>(ws, 'getSettings')
		ws.close()
		expect(settings.agent?.fallbackEffort).toBe('medium')
	})

	it('withReasoningFallback falls back after reasoning-delta when primary errors before text-delta', async () => {
		const streamOf = (chunks: unknown[]) =>
			new ReadableStream({
				start(controller) {
					for (const chunk of chunks) controller.enqueue(chunk)
					controller.close()
				},
			})
		const primary = {
			specificationVersion: 'v3',
			provider: 'test',
			modelId: 'primary',
			supportedUrls: {},
			async doGenerate() {
				throw new Error('primary failed')
			},
			async doStream() {
				return {
					stream: streamOf([
						{ type: 'stream-start', warnings: [] },
						{ type: 'reasoning-start', id: 'r' },
						{ type: 'reasoning-delta', id: 'r', delta: 'thinking...' },
						{ type: 'error', error: new Error('cf-aig-request-timeout') },
					]),
				}
			},
		} as unknown as Parameters<typeof withReasoningFallback>[0]
		const fallback = {
			specificationVersion: 'v3',
			provider: 'test',
			modelId: 'fallback',
			supportedUrls: {},
			async doGenerate() {
				return { content: [{ type: 'text', text: 'fallback' }] }
			},
			async doStream() {
				return {
					stream: streamOf([
						{ type: 'stream-start', warnings: [] },
						{ type: 'text-start', id: 't' },
						{ type: 'text-delta', id: 't', delta: 'from fallback' },
						{ type: 'text-end', id: 't' },
					]),
				}
			},
		} as unknown as Parameters<typeof withReasoningFallback>[1]

		const wrapped = withReasoningFallback(primary, fallback)
		const { stream } = await wrapped.doStream({} as never)
		const reader = stream.getReader()
		const parts: Array<{ type: string; delta?: string }> = []
		for (;;) {
			const { done: isDone, value } = await reader.read()
			if (isDone) break
			parts.push(value)
		}
		expect(parts.some((p) => p.type === 'reasoning-delta')).toBe(true)
		expect(parts.some((p) => p.type === 'reasoning-end')).toBe(true)
		expect(parts.find((p) => p.type === 'text-delta')?.delta).toBe('from fallback')
	})

	it('formatModelChatError surfaces timeout, rate-limit, and gateway errors clearly', () => {
		const timeoutErr = formatModelChatError(new Error('cf-aig-request-timeout (408)')) as Error
		expect(timeoutErr.message).toContain('The model timed out before answering')
		expect(timeoutErr.message).toContain('cf-aig-request-timeout')

		const rateLimitErr = formatModelChatError(new Error('429 Too Many Requests')) as Error
		expect(rateLimitErr.message).toContain('rate-limited')

		const gatewayErr = formatModelChatError(new Error('502 Bad Gateway')) as Error
		expect(gatewayErr.message).toContain('model provider returned an error')

		const plainErr = new Error('stub model failure')
		expect(formatModelChatError(plainErr)).toBe(plainErr)
	})

	it('records the model that answered a chat turn when the fallback took over', async () => {
		const agentId = await seedAgent()
		const { ws, frames } = await connect(agentId)
		expect(await streamedText(frames, sendChat(ws, PRIMARY_DOWN).request)).toBe(
			'model:@cf/test/fallback',
		)
		const [turn] = await call<Array<{ model: string; answeredBy: string; fallback: boolean }>>(
			ws,
			'getTurns',
		)
		expect(turn).toMatchObject({
			model: '@cf/test/plain',
			answeredBy: '@cf/test/fallback',
			fallback: true,
		})
		ws.close()
	})

	it('queues a message sent while a reply runs, and a queued message can be withdrawn', async () => {
		const agentId = await seedAgent(definition({ loop: { messageConcurrency: 'queue' } }))
		const { ws, frames } = await connect(agentId)
		const first = sendChat(ws, `answer ${SLOW_WORD}`)
		await vi.waitFor(() =>
			expect(frames.some((f) => f.id === first.request && typeof f.body === 'string')).toBe(true),
		)
		const second = sendChat(ws, 'and then this')
		const third = sendChat(ws, 'never mind this one')
		const queued = (id: string) =>
			frames.some(
				(f) =>
					f.type === 'cf_agent_chat_messages' &&
					Array.isArray(f.queuedMessageIds) &&
					f.queuedMessageIds.includes(id),
			)
		await vi.waitFor(() => expect(queued(second.message) && queued(third.message)).toBe(true))
		expect(await call(ws, 'cancelQueued', [third.message])).toBe(true)
		const firstDone = await done(frames, first.request)
		expect(await streamedText(frames, second.request)).toBe(STUB_REPLY.join(''))
		const secondStart = frames.findIndex(
			(f) => f.id === second.request && typeof f.body === 'string' && f.body,
		)
		expect(secondStart).toBeGreaterThan(firstDone)
		// The withdrawn message is never answered.
		expect(frames.some((f) => f.id === third.request && typeof f.body === 'string' && f.body)).toBe(
			false,
		)
		ws.close()
	})

	it('omits tools and forces toolChoice none on the last allowed step so a tool-looping turn still replies', async () => {
		const agentId = await seedAgent(definition({ loop: { maxSteps: 3 } }))
		const stub = await agent(agentId)
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, TOOL_LOOP_WORD)
		const reply = await streamedText(frames, request)
		expect(reply.trim().length).toBeGreaterThan(0)
		expect(reply).toBe(STUB_REPLY.join(''))
		const calls = await stub.streamRequestsForTest()
		expect(calls).toHaveLength(3)
		expect(calls.at(-1)?.toolChoiceType).toBe('none')
		expect(calls.at(-1)?.tools).toEqual([])
		expect(calls.slice(0, -1).map((call) => call.toolChoiceType)).not.toContain('none')
		expect(calls.slice(0, -1).every((call) => call.tools.length > 0)).toBe(true)
		ws.close()
	})

	it('tells the model on the last allowed step that no tool can run, without storing it in the thread', async () => {
		// Without this DeepSeek writes its next tool call into the reply as raw `<｜DSML｜ calls>` text.
		const note = 'No more tools can run in this turn'
		const agentId = await seedAgent(definition({ loop: { maxSteps: 3 } }))
		const stub = await agent(agentId)
		const { ws, frames } = await connect(agentId)
		await streamedText(frames, sendChat(ws, TOOL_LOOP_WORD).request)
		const calls = await stub.streamRequestsForTest()
		expect(calls.map((call) => call.lastMessage.role)).toEqual(['user', 'tool', 'user'])
		expect(calls.map((call) => call.lastMessage.text.includes(note))).toEqual([false, false, true])

		// The next turn has its tools back, and the note is in neither its prompt nor the thread.
		expect(await streamedText(frames, sendChat(ws, 'hello').request)).toBe(STUB_REPLY.join(''))
		const next = (await stub.streamRequestsForTest())[calls.length]
		expect(next?.tools.length).toBeGreaterThan(0)
		expect(next?.lastMessage.text).toBe('hello')
		expect(JSON.stringify(frames)).not.toContain(note)
		ws.close()
	})

	it('registers Think native compaction with the configured threshold', async () => {
		const agentId = await seedAgent(definition({ session: { compactAfterTokens: 64_000 } }))
		const stub = await agent(agentId)
		// Opening the agent runs Think's startup, which configures the session.
		const { ws } = await connect(agentId)
		await vi.waitFor(async () =>
			expect(await stub.compactionForTest()).toEqual({ registered: true, threshold: 64_000 }),
		)
		ws.close()
	})

	it('compacts with Think own estimate once the thread passes the configured threshold', async () => {
		const agentId = await seedAgent(
			definition({ session: { compactAfterTokens: 4_000, keepRecentTokens: 1_000 } }),
		)
		const { ws, frames } = await connect(agentId)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).summaries
		// Every message reports 10 input tokens, so only Think's stamped estimate can cross the threshold.
		for (const n of [1, 2, 3])
			await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
		await vi.waitFor(async () =>
			expect((await stub.stubCallsForTest()).summaries).toBeGreaterThan(before),
		)
		// The summary is charged on its own meter at the summarizing (fallback) model's price.
		await vi.waitFor(async () =>
			expect((await chargesOf(agentId)).filter((c) => c.meter === 'compaction')).toEqual([
				expect.objectContaining({ model: '@cf/test/fallback', microUsd: -4 }),
			]),
		)
		ws.close()
	})

	it('writes a compaction summary with reasoning off or at its lowest level, whatever the agent runs at', async () => {
		// The fallback writes the summary, so its catalog efforts decide the summary effort, not the primary's:
		// a model that can turn reasoning off, one that always reasons, and one that lists no efforts.
		for (const [id, fallbackId, summaryEffort, turnEffort] of [
			['@cf/test/deep', '@cf/test/thinker', null, 'high'],
			['@cf/test/thinker', '@cf/test/deep', 'low', 'high'],
			['@cf/test/thinker', '@cf/test/fallback', undefined, 'high'],
		] as const) {
			const agentId = await seedAgent(
				definition({
					model: { id, fallbackId, reasoningEffort: 'high' },
					session: { compactAfterTokens: 140_000 },
				}),
			)
			const stub = await agent(agentId)
			const { ws } = await connect(agentId)
			await stub.seedThreadForTest(30)
			const [first] = await stub.compactTwiceAtOnceForTest()
			expect(first).toEqual(expect.any(String))
			// A summary's small output cap must not go to reasoning, so it never runs at the agent's own level.
			const efforts = await stub.summaryEffortsForTest()
			expect(efforts).toHaveLength(1)
			expect(efforts[0]).toBe(summaryEffort)
			// The agent's own turns still run at the effort it was given.
			const settings = await call<HareSettingsResponse>(ws, 'getSettings')
			expect(settings.agent?.effort).toBe(turnEffort)
			ws.close()
		}
	})

	it('does not block finalizing the reply on a slow post-turn compaction', async () => {
		const agentId = await seedAgent(
			definition({ session: { compactAfterTokens: 4_000, keepRecentTokens: 1_000 } }),
		)
		const stub = await agent(agentId)
		const { ws, frames } = await connect(agentId)
		try {
			await stub.configureCompactionStubForTest({ delayMs: 1_200 })
			// Cross the session's token threshold only on the third message, so its append triggers compaction.
			for (const n of [1, 2])
				await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
			const before = (await stub.stubCallsForTest()).summariesCompleted
			const { request } = sendChat(ws, `3 ${'filler '.repeat(800)}`)
			await vi.waitFor(
				() =>
					expect(
						frames.some(
							(f) => f.type === 'cf_agent_use_chat_response' && f.id === request && f.done === true,
						),
					).toBe(true),
				{ timeout: 750 },
			)
			expect(await streamedText(frames, request)).toBe(STUB_REPLY.join(''))
			// The reply finalized while the delayed summary was still in flight.
			expect((await stub.stubCallsForTest()).summariesCompleted).toBe(before)
			// The compaction still completes after the reply is finalized.
			await vi.waitFor(
				async () =>
					expect((await stub.stubCallsForTest()).summariesCompleted).toBeGreaterThan(before),
				{ timeout: 5_000 },
			)
		} finally {
			await stub.configureCompactionStubForTest(null)
			ws.close()
		}
	})

	it('reports a failed post-turn compaction without blocking or dropping the reply', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		const agentId = await seedAgent(
			definition({ session: { compactAfterTokens: 4_000, keepRecentTokens: 1_000 } }),
		)
		const stub = await agent(agentId)
		const { ws, frames } = await connect(agentId)
		try {
			await stub.configureCompactionStubForTest({ delayMs: 1_200, fail: true })
			for (const n of [1, 2])
				await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
			const beforeFailed = (await stub.stubCallsForTest()).summariesFailed
			const { request } = sendChat(ws, `3 ${'filler '.repeat(800)}`)
			await vi.waitFor(
				() =>
					expect(
						frames.some(
							(f) => f.type === 'cf_agent_use_chat_response' && f.id === request && f.done === true,
						),
					).toBe(true),
				{ timeout: 750 },
			)
			expect(await streamedText(frames, request)).toBe(STUB_REPLY.join(''))
			// The reply finalized before the delayed summary even failed.
			expect((await stub.stubCallsForTest()).summariesFailed).toBe(beforeFailed)
			// The failed compaction is reported with its cause, visibly and persistently, once it finishes.
			await vi.waitFor(
				() =>
					expect(
						errors.mock.calls.some((args) => args.some((arg) => /compaction/i.test(String(arg)))),
					).toBe(true),
				{ timeout: 5_000 },
			)
			expect(inspect(errors.mock.calls, { depth: 9 })).not.toContain('stub summary failure')
			expect(
				errors.mock.calls.some((args) =>
					args.some((arg) => /Session compaction failed/.test(String(arg))),
				),
			).toBe(true)
			// Both lines name the turn that set it off, though its reply had ended by then.
			const turns = await call<Array<{ requestId: string }>>(ws, 'getTurns')
			const requestId = turns[0]!.requestId
			const described = { error: 'Error', messageLength: 'stub summary failure'.length }
			const lineOf = (message: string) =>
				errors.mock.calls.find(([first]) => first === message)?.slice(1)
			expect(lineOf('Session compaction failed')).toEqual([{ requestId }, described])
			expect(lineOf('Session compaction summary failed')).toEqual([
				expect.objectContaining({ requestId, ...described }),
			])
			expect((await stub.stubCallsForTest()).summariesFailed).toBeGreaterThan(beforeFailed)
			await vi.waitFor(
				async () => {
					const postTurnErrors = await call<
						Array<{ kind: string; message: string; createdAt: number }>
					>(ws, 'getPostTurnErrors', [10])
					expect(postTurnErrors[0]).toMatchObject({ kind: 'compaction' })
					expect(postTurnErrors[0]?.message).toMatch(/stub summary failure/i)
					expect(
						frames.some(
							(f) =>
								f.type === 'hare_post_turn_error' &&
								f.kind === 'compaction' &&
								/stub summary failure/i.test(String(f.message)),
						),
					).toBe(true)
				},
				{ timeout: 5_000 },
			)
			await call(ws, 'dismissPostTurnErrors', [Date.now(), 'push'])
			expect(await call<unknown[]>(ws, 'getPostTurnErrors', [10])).not.toHaveLength(0)
			await call(ws, 'dismissPostTurnErrors', [Date.now()])
			expect(await call<unknown[]>(ws, 'getPostTurnErrors', [10])).toEqual([])
		} finally {
			await stub.configureCompactionStubForTest(null)
			ws.close()
			errors.mockRestore()
		}
	})

	it('compacts a long thread in rounds small enough for each summary to finish', async () => {
		const agentId = await seedAgent(definition({ session: { compactAfterTokens: 140_000 } }))
		const stub = await agent(agentId)
		const { ws } = await connect(agentId)
		try {
			// A model that writes 1,000 summary tokens a second.
			await stub.configureCompactionStubForTest({ msPerTargetToken: 1 })
			await stub.seedThreadForTest(200)
			await vi.waitFor(
				async () => {
					const targets = await stub.summaryTargetsForTest()
					expect(targets.length).toBeGreaterThan(1)
					expect(Math.max(...targets)).toBeLessThanOrEqual(8_000)
					expect(
						(await chargesOf(agentId)).filter((c) => c.meter === 'compaction').length,
					).toBeGreaterThan(1)
				},
				{ timeout: 60_000, interval: 500 },
			)
		} finally {
			await stub.configureCompactionStubForTest(null)
			ws.close()
		}
	}, 90_000)

	it('summarizes a thread once when two compactions are asked for at the same time', async () => {
		const agentId = await seedAgent(definition({ session: { compactAfterTokens: 140_000 } }))
		const stub = await agent(agentId)
		const { ws } = await connect(agentId)
		try {
			await stub.seedThreadForTest(30)
			await stub.configureCompactionStubForTest({ delayMs: 300 })
			const before = (await stub.stubCallsForTest()).summaries
			const [first, second] = await stub.compactTwiceAtOnceForTest()
			expect(first).toEqual(expect.any(String))
			expect(second).toBe(first)
			expect((await stub.stubCallsForTest()).summaries).toBe(before + 1)
		} finally {
			await stub.configureCompactionStubForTest(null)
			ws.close()
		}
	})

	it('never compacts when the kill switch is off, and Settings says so', async () => {
		const agentId = await seedAgent(
			definition({
				session: {
					compaction: { enabled: false },
					compactAfterTokens: 4_000,
					keepRecentTokens: 1_000,
					summaryRoundTokens: 32_000,
					summaryTimeoutMs: 120_000,
					overflowGuardTokens: 8_000,
				},
			}),
		)
		const { ws, frames } = await connect(agentId)
		const stub = await agent(agentId)
		// The hook stays registered but summarizes nothing, and the threshold is one no estimate reaches.
		await vi.waitFor(async () =>
			expect(await stub.compactionForTest()).toEqual({
				registered: true,
				threshold: Number.POSITIVE_INFINITY,
			}),
		)
		const before = (await stub.stubCallsForTest()).summaries
		for (const n of [1, 2, 3])
			await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
		// A step whose reported input passes the overflow guard would compact too, and does not.
		await done(frames, sendChat(ws, BIG_INPUT_WORD).request)
		expect((await stub.stubCallsForTest()).summaries).toBe(before)
		expect((await chargesOf(agentId)).filter((c) => c.meter === 'compaction')).toEqual([])
		expect(await stub.registeredCompactionForTest([])).toBeNull()
		expect((await stub.getSettings()).agent?.compaction).toEqual({
			enabled: false,
			compactAfterTokens: null,
			keepRecentTokens: null,
			summaryRoundTokens: null,
			summaryTimeoutMs: null,
			overflowGuardTokens: null,
		})
		ws.close()
	})

	it('reports the compaction the agent runs in Settings, and re-arms when the definition changes', async () => {
		const agentId = await seedAgent(
			definition({ session: { compactAfterTokens: 64_000, keepRecentTokens: 1_000 } }),
		)
		const stub = await agent(agentId)
		const { ws } = await connect(agentId)
		await vi.waitFor(async () =>
			expect((await stub.getSettings()).agent?.compaction).toEqual({
				enabled: true,
				compactAfterTokens: 64_000,
				keepRecentTokens: 1_000,
				summaryRoundTokens: 32_000,
				summaryTimeoutMs: 120_000,
				overflowGuardTokens: 100_000,
			}),
		)
		await publish(
			agentId,
			definition({ session: { compactAfterTokens: 12_000, keepRecentTokens: 1_000 } }),
		)
		// Reading settings reloads the active version, which re-arms the session.
		await vi.waitFor(async () => {
			expect((await stub.getSettings()).agent?.compaction?.compactAfterTokens).toBe(12_000)
			expect(await stub.compactionForTest()).toEqual({ registered: true, threshold: 12_000 })
		})
		ws.close()
	})

	it('refuses a turn when the agent is paused, without calling the model', async () => {
		const agentId = await seedAgent(definition(), 'suspended')
		const before = (await (await agent(agentId)).stubCallsForTest()).stream
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		const last = frames.filter((f) => f.id === request).at(-1)!
		expect(last.error).toBe(true)
		expect(String(last.body)).toMatch(/This agent is paused/)
		expect((await (await agent(agentId)).stubCallsForTest()).stream).toBe(before)
		ws.close()
	})

	it('refuses a turn when the org is suspended', async () => {
		const agentId = await seedAgent()
		await env.DB.prepare(
			"insert into organization (id, name, slug, created_at) values ('org-s', 'S', 's', 0)",
		).run()
		await env.DB.prepare(
			"insert into org_billing (organization_id, status) values ('org-s', 'suspended')",
		).run()
		await env.DB.prepare("update agents set organization_id = 'org-s' where id = ?")
			.bind(agentId)
			.run()
		await seedMember({ orgId: 'org-s', userId: 'user-1', role: 'owner' })
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		expect(String(frames.filter((f) => f.id === request).at(-1)!.body)).toMatch(
			/This organization is suspended/,
		)
		ws.close()
	})

	it('hides disabled tools from both the active list and tool search', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					toolSearch: true,
					webSearch: false,
					webFetch: false,
					reminders: true,
					historySearch: false,
					workspace: false,
				},
			}),
		)
		const foundWeb = JSON.parse(
			await ask(agentId, `${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query: 'web' })}`),
		) as { tools: Array<{ name: string }> }
		expect(foundWeb.tools).toEqual([])

		const calledDisabled = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name: 'web_search', input: { query: 'hare' } })}`,
		)
		expect(calledDisabled).toContain('no tool named web_search')

		const foundReminders = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query: 'reminder' })}`,
			),
		) as { tools: Array<{ name: string }> }
		expect(foundReminders.tools.map((t) => t.name)).toContain('schedule_reminder')

		const seen = await (await agent(agentId)).lastTurnToolsForTest()
		expect(seen.tools).toContain('search_tools')
		expect(seen.tools).toContain('call_tool')
		expect(seen.tools).not.toContain('web_search')
		expect(seen.tools).not.toContain('web_fetch')
		expect(seen.tools).not.toContain('search_history')
		expect(seen.system).not.toContain('available file tools')
	})

	it('offers the browser tool only when tools.browser is on', async () => {
		const search = `${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query: 'browser' })}`
		const names = async (agentId: string) =>
			(JSON.parse(await ask(agentId, search)) as { tools: Array<{ name: string }> }).tools.map(
				(t) => t.name,
			)
		expect(await names(await seedAgent(definition()))).not.toContain('browser')

		const on = await seedAgent(
			definition({ tools: { browser: true, approval: { browser: 'always' } } }),
		)
		expect(await names(on)).toContain('browser')
		const result = await ask(
			on,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name: 'browser', input: { code: 'go()' } })}`,
		)
		expect(result).toContain('ran go()')
	})

	it.each([
		{ tools: { browser: true }, engine: 'chromium', offered: true },
		{ tools: { browser: true, browserEngine: 'kitesurf' }, engine: 'kitesurf', offered: true },
		{ tools: { browser: false, browserEngine: 'kitesurf' }, engine: null, offered: false },
	])('asks for the $engine browser engine with $tools', async ({ tools, engine, offered }) => {
		const agentId = await seedAgent(definition({ tools: { toolSearch: false, ...tools } }))
		await ask(agentId, 'hello')
		const stub = await agent(agentId)
		expect(await stub.browserEngineForTest()).toBe(engine)
		expect((await stub.lastTurnToolsForTest()).tools.includes('browser')).toBe(offered)
	})

	it('builds the production tool of the engine asked for', async () => {
		const stub = await agent(await seedAgent())
		await stub.setFakeBrowserBindingForTest(true)
		try {
			// The binding is read at construction, so start the agent again.
			await evictDurableObject(stub)
			const kitesurf = await stub.productionBrowserToolForTest('kitesurf')
			expect(kitesurf).toContain('lightweight web browser (Kitesurf)')
			const chromium = await stub.productionBrowserToolForTest('chromium')
			expect(chromium).toContain('persistent Chrome browser')
			expect(chromium).not.toContain('Kitesurf')
		} finally {
			await stub.setFakeBrowserBindingForTest(false)
			await evictDurableObject(stub)
		}
	})

	it.each(BROWSER_ENGINES)(
		'leaves out the %s browser, and still replies, without the BROWSER and LOADER bindings',
		async (browserEngine) => {
			const agentId = await seedAgent(
				definition({
					tools: {
						toolSearch: false,
						browser: true,
						browserEngine,
						approval: { browser: 'always' },
					},
				}),
			)
			const stub = await agent(agentId)
			expect(await stub.productionBrowserToolForTest(browserEngine)).toBeNull()
			await stub.setBrowserBoundForTest(false)
			try {
				expect(await ask(agentId, 'hello')).toBe(STUB_REPLY.join(''))
				expect((await stub.lastTurnToolsForTest()).tools).not.toContain('browser')
			} finally {
				await stub.setBrowserBoundForTest(true)
			}
			await ask(agentId, 'hello again')
			expect((await stub.lastTurnToolsForTest()).tools).toContain('browser')
		},
	)

	it('caps tool results at tools.maxResultChars', async () => {
		const agentId = await seedAgent(definition({ tools: { maxResultChars: 500 } }))
		const result = await ask(agentId, `${TOOL_CALL_PREFIX}huge_tool:{}`)
		expect(result.length).toBeLessThanOrEqual(500)
		expect(result).toContain('[truncated 2000 chars]')
	})

	it.each([
		['re-arms a paused agent', "update agents set status = 'suspended' where id = ?", 1],
		['ends the series of a deleted agent', 'delete from agents where id = ?', 0],
	])('%s when a cron reminder comes due', async (_, sql, armed) => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		const stub = await agent(agentId)
		await env.DB.prepare(sql).bind(agentId).run()
		await stub.runReminder({ description: 'Check deploys', cron: '*/5 * * * *' }, {
			id: 'reminder-cron',
			callback: 'runReminder',
			payload: { description: 'Check deploys', cron: '*/5 * * * *' },
			type: 'delayed',
			time: Math.floor(Date.now() / 1000),
		} as never)
		const schedules = await runInDurableObject(stub, (instance) => instance.listSchedules())
		expect(schedules).toHaveLength(armed)
	})

	it('runs no reminder while reminders are turned off', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: false } }))
		await (
			await agent(agentId)
		).runReminder({ description: 'Check deploys' }, {
			id: 'reminder-off',
			callback: 'runReminder',
			payload: { description: 'Check deploys' },
			type: 'cron',
			cron: '*/5 * * * *',
			time: Math.floor(Date.now() / 1000),
		} as never)
		// Turns run in order, so by the time this one answers a submitted reminder would have run.
		await ask(agentId, 'hello')
		const { ws } = await connect(agentId)
		const page = await call<{ messages: unknown[] }>(ws, 'getHistoryPage')
		ws.close()
		expect(page.messages).toHaveLength(2)
		expect(JSON.stringify(page.messages)).not.toContain('Check deploys')
	})

	it('holds no events for a call hung up while it was being set up', async () => {
		const agentId = await seedAgent(definition({ voice: { enabled: true } }))
		await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
			.bind('org-1')
			.run()
		expect(await (await agent(agentId)).hangUpDuringCallStartForTest()).toEqual({
			status: 'queued',
		})
	})

	it('fires a reminder as a new turn', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		const scheduled = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
					name: 'schedule_reminder',
					input: { description: 'Check deploys', when: { type: 'delayed', delayInSeconds: 300 } },
				})}`,
			),
		) as { id: string; description: string }
		expect(scheduled.description).toBe('Check deploys')

		const stub = await agent(agentId)
		await stub.runReminder({ description: 'Check deploys' }, {
			id: scheduled.id,
			callback: 'runReminder',
			payload: { description: 'Check deploys' },
			type: 'delayed',
			time: Math.floor(Date.now() / 1000) + 300,
		} as never)

		const { ws } = await connect(agentId)
		await vi.waitFor(async () => {
			const page = await call<{
				messages: Array<{ role: string; parts: Array<{ text?: string }> }>
			}>(ws, 'getHistoryPage')
			const texts = page.messages.flatMap((m) => m.parts.map((p) => p.text ?? ''))
			expect(texts.some((t) => t.includes('Check deploys') && t.includes('due now'))).toBe(true)
			expect(texts.some((t) => t === STUB_REPLY.join(''))).toBe(true)
		})
		ws.close()
	})

	/** Makes every reminder row due, then lets the scheduler run as its alarm would. */
	const comeDue = async (agentId: string, secondsAgo: number) =>
		runInDurableObject(await agent(agentId), async (instance, state) => {
			state.storage.sql.exec(
				"UPDATE cf_agents_jobs SET time = ? WHERE fn = 'runReminder'",
				Date.now() - secondsAgo * 1000,
			)
			await instance.alarm()
		})

	/** Asks the model to use a reminder tool, and returns what the tool said. */
	const reminderTool = async <T>(agentId: string, name: string, input: unknown) =>
		JSON.parse(
			await ask(agentId, `${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name, input })}`),
		) as T

	const remindersOf = async (agentId: string) =>
		(await runInDurableObject(await agent(agentId), (instance) => instance.listSchedules())).filter(
			(s) => s.callback === 'runReminder',
		)

	/** The reminder turns in the thread that carry `description`. */
	const firedTurns = async (agentId: string, description: string) => {
		const { ws } = await connect(agentId)
		const page = await call<{
			messages: Array<{ role: string; parts: Array<{ text?: string }> }>
		}>(ws, 'getHistoryPage')
		ws.close()
		return page.messages.filter(
			(m) =>
				m.role === 'user' &&
				m.parts.some((p) => p.text?.includes(description) && p.text.includes('due now')),
		).length
	}

	const daily = (description: string) => ({
		description,
		when: { type: 'cron', cron: '0 9 * * *' },
	})

	it('keeps a recurring reminder firing', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		await reminderTool(agentId, 'schedule_reminder', daily('Check deploys'))

		for (const [index, secondsAgo] of [30, 20, 10].entries()) {
			await comeDue(agentId, secondsAgo)
			expect(
				await remindersOf(agentId),
				`armed again after firing ${index + 1} times`,
			).toHaveLength(1)
			await vi.waitFor(async () =>
				expect(await firedTurns(agentId, 'Check deploys')).toBe(index + 1),
			)
		}
	})

	it('stops a cancelled recurring reminder, and runs only what replaced an edited one', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		await reminderTool(agentId, 'schedule_reminder', daily('Check deploys'))
		await comeDue(agentId, 30)
		await vi.waitFor(async () => expect(await firedTurns(agentId, 'Check deploys')).toBe(1))

		// There is no edit tool: a reminder is changed by cancelling the row now armed and setting another.
		const [armed] = await remindersOf(agentId)
		expect(await reminderTool(agentId, 'cancel_reminder', { id: armed?.id })).toEqual({
			cancelled: true,
		})
		expect(await remindersOf(agentId)).toHaveLength(0)
		await reminderTool(agentId, 'schedule_reminder', daily('Check the backups'))
		await comeDue(agentId, 20)
		await comeDue(agentId, 10)

		await vi.waitFor(async () => expect(await firedTurns(agentId, 'Check the backups')).toBe(2))
		expect(await firedTurns(agentId, 'Check deploys')).toBe(1)
	})

	it('arms once and sends once when a reminder callback is retried', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		await reminderTool(agentId, 'schedule_reminder', daily('Check deploys'))
		const stub = await agent(agentId)
		const [due] = await remindersOf(agentId)
		if (!due) throw new Error('no reminder armed')

		// The row that fired is still there when a callback is retried.
		await stub.runReminder(due.payload as never, due as never)
		await stub.runReminder(due.payload as never, due as never)

		expect((await remindersOf(agentId)).filter((s) => s.id !== due.id)).toHaveLength(1)
		// Turns run in order, so by the time this one answers both submissions would have run.
		await ask(agentId, 'hello')
		expect(await firedTurns(agentId, 'Check deploys')).toBe(1)
	})

	it('enforces reminder interval and per-agent count limits', async () => {
		const agentId = await seedAgent(definition({ tools: { reminders: true } }))
		const tooSoon = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
				name: 'schedule_reminder',
				input: { description: 'Too soon', when: { type: 'delayed', delayInSeconds: 60 } },
			})}`,
		)
		expect(tooSoon).toContain('5 minutes')

		const badCron = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
				name: 'schedule_reminder',
				input: { description: 'Too frequent', when: { type: 'cron', cron: '*/2 * * * *' } },
			})}`,
		)
		expect(badCron).toContain('every 5 minutes')

		for (let i = 0; i < 10; i++) {
			const created = JSON.parse(
				await ask(
					agentId,
					`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
						name: 'schedule_reminder',
						input: {
							description: `Reminder ${i}`,
							when: { type: 'delayed', delayInSeconds: 300 + i },
						},
					})}`,
				),
			) as { id?: string }
			expect(created.id).toBeTruthy()
		}

		const overflow = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
				name: 'schedule_reminder',
				input: { description: 'Eleventh', when: { type: 'delayed', delayInSeconds: 600 } },
			})}`,
		)
		expect(overflow).toContain('at most 10')
	})

	it('runs a stub-model turn for each M1 batch 1 template with its expected tools', async () => {
		const stubModel = { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' } as const
		const cases = [
			{
				template: webResearcherTemplate,
				query: 'web',
				expectFound: ['web_search', 'web_fetch'],
				expectMissing: ['schedule_reminder'],
			},
			{
				template: notesTemplate,
				query: 'reminder',
				expectFound: [],
				expectMissing: ['web_search', 'schedule_reminder'],
			},
			{
				template: plannerTemplate,
				query: 'reminder',
				expectFound: ['schedule_reminder', 'list_reminders', 'cancel_reminder'],
				expectMissing: ['web_search', 'web_fetch'],
			},
			{
				template: supportTemplate,
				query: 'web',
				expectFound: ['web_fetch'],
				expectMissing: ['web_search', 'schedule_reminder'],
			},
		] as const

		for (const c of cases) {
			const def = resolve(c.template, { model: stubModel })
			const agentId = await seedAgent(def)
			expect(await ask(agentId, `hello ${c.template.id}`)).toBe(STUB_REPLY.join(''))
			const found = JSON.parse(
				await ask(agentId, `${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query: c.query })}`),
			) as { tools: Array<{ name: string }> }
			const names = found.tools.map((t) => t.name)
			for (const name of c.expectFound) expect(names).toContain(name)
			for (const name of c.expectMissing) expect(names).not.toContain(name)
		}
	})

	it('lets planner schedule a reminder that fires a turn, charged like any turn', async () => {
		const def = resolve(plannerTemplate, {
			model: { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' },
		})
		const agentId = await seedAgent(def)
		const scheduled = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
					name: 'schedule_reminder',
					input: { description: 'Review roadmap', when: { type: 'delayed', delayInSeconds: 300 } },
				})}`,
			),
		) as { id: string; description: string }
		expect(scheduled.description).toBe('Review roadmap')
		const chargedBefore = (await chargesOf(agentId)).length

		const stub = await agent(agentId)
		await stub.runReminder({ description: 'Review roadmap' }, {
			id: scheduled.id,
			callback: 'runReminder',
			payload: { description: 'Review roadmap' },
			type: 'delayed',
			time: Math.floor(Date.now() / 1000) + 300,
		} as never)

		const { ws } = await connect(agentId)
		await vi.waitFor(async () => {
			const page = await call<{
				messages: Array<{ role: string; parts: Array<{ text?: string }> }>
			}>(ws, 'getHistoryPage')
			const texts = page.messages.flatMap((m) => m.parts.map((p) => p.text ?? ''))
			expect(texts.some((t) => t.includes('Review roadmap') && t.includes('due now'))).toBe(true)
			expect(texts.some((t) => t === STUB_REPLY.join(''))).toBe(true)
		})
		await vi.waitFor(async () => expect((await chargesOf(agentId)).length).toBe(chargedBefore + 1))
		expect((await chargesOf(agentId)).at(-1)).toMatchObject({ meter: 'tokens', microUsd: -4 })
		ws.close()
	})

	it('keeps support product block read-only to the model', async () => {
		const def = resolve(supportTemplate, {
			model: { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' },
			blocks: [
				{
					label: 'product',
					description: 'Read-only product details, FAQs and policies filled in by an admin',
					maxTokens: 8_000,
					writable: false,
					initial: 'Refunds are honored within 30 days.',
				},
			],
		})
		const agentId = await seedAgent(def)
		await ask(agentId, 'What is our refund policy?')
		const seen = await (await agent(agentId)).lastTurnToolsForTest()
		expect(seen.system).toContain('product')
		expect(seen.system).toContain('[readonly]')
		expect(seen.system).toContain('Refunds are honored within 30 days.')
		expect(seen.tools).not.toContain('set_context')
	})

	it('refuses voice calls when voice is off on the definition, off on the org, or the agent is paused', async () => {
		await seedOrg()
		// Voice off on definition (default) even if org allows voice
		await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
			.bind('org-1')
			.run()
		const defOff = await seedAgent(definition({ voice: { enabled: false } }))
		const resDefOff = await (await agent(defOff)).voiceCheckForTest()
		expect(resDefOff.allowed).toBe(false)
		expect(resDefOff.onCallStartError).toMatch(/disabled for this agent/i)

		// A paused agent refuses even with voice enabled on both definition and org
		const suspended = await seedAgent(definition({ voice: { enabled: true } }), 'suspended')
		const resSuspended = await (await agent(suspended)).voiceCheckForTest()
		expect(resSuspended.allowed).toBe(false)
		expect(resSuspended.onCallStartError).toMatch(/paused/)

		// Org voice off refuses even when definition has voice enabled
		await env.DB.prepare('update org_billing set voice_enabled = 0 where organization_id = ?')
			.bind('org-1')
			.run()
		const orgOff = await seedAgent(definition({ voice: { enabled: true } }))
		const resOrgOff = await (await agent(orgOff)).voiceCheckForTest()
		expect(resOrgOff.allowed).toBe(false)
		expect(resOrgOff.onCallStartError).toMatch(/disabled for this organization/i)
	})

	it('chooses transcriber and TTS model/speaker from the definition and speaks through Think', async () => {
		await seedOrg()
		await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
			.bind('org-1')
			.run()
		try {
			const agentId = await seedAgent(
				definition({
					voice: {
						enabled: true,
						stt: { model: '@cf/deepgram/nova-3' },
						tts: { model: '@cf/deepgram/aura-2-es', speaker: 'aquila' },
						plainSpeech: true,
					},
				}),
			)
			const check = await (await agent(agentId)).voiceCheckForTest()
			expect(check.allowed).toBe(true)
			expect(check.onCallStartError).toBeNull()
			expect(check.transcriberKind).toBe('nova-3')
			expect(check.ttsModel).toBe('@cf/deepgram/aura-2-es')
			expect(check.ttsSpeaker).toBe('aquila')
			expect(check.audioBytes).toBe(3)
			expect(check.spoken).toBe('Hello world link')

			// Default STT (flux) and TTS (aura-1 / asteria)
			const fluxAgent = await seedAgent(
				definition({
					voice: { enabled: true },
				}),
			)
			const fluxCheck = await (await agent(fluxAgent)).voiceCheckForTest()
			expect(fluxCheck.transcriberKind).toBe('flux')
			expect(fluxCheck.ttsModel).toBe('@cf/deepgram/aura-1')
			expect(fluxCheck.ttsSpeaker).toBe('asteria')

			// Voice turn runs through Think's session with voice instructions
			const turn = await (await agent(agentId)).voiceTurnForTest('Hello voice')
			expect(turn.text).toBe(STUB_REPLY.join(''))
			expect(turn.system).toContain('This turn is a voice call')
		} finally {
			await env.DB.prepare('update org_billing set voice_enabled = 0 where organization_id = ?')
				.bind('org-1')
				.run()
		}
	})
})

const open = fakeMcpServer({ origin: 'https://open-mcp.test', toolName: 'open_ping' })
const secured = fakeMcpServer({
	origin: 'https://oauth-mcp.test',
	toolName: 'secure_ping',
	oauth: true,
})
const annotated = fakeMcpServer({
	origin: 'https://annotated-mcp.test',
	toolName: 'read_item',
	annotations: { readOnlyHint: true },
	customTools: [{ name: 'delete_item', description: 'Deletes an item' }],
})
serveFakes([open, secured, annotated])

/** One callable on a fresh socket to the agent's instance for user-1. */
async function callOnce<T>(agentId: string, method: string, args: unknown[] = []) {
	const { ws } = await connect(agentId)
	try {
		return await call<T>(ws, method, args)
	} finally {
		ws.close()
	}
}

/** The tool names tool search finds for `query` on a fresh turn. */
async function found(agentId: string, query: string) {
	const reply = await ask(agentId, `${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query })}`)
	return (JSON.parse(reply) as { tools: Array<{ name: string }> }).tools.map((t) => t.name)
}

const mcp = (
	...servers: Array<{ name: string; url: string; approval?: 'auto' | 'always' | 'ask' | 'never' }>
) => definition({ mcp: { servers } })

describe('Ledger', () => {
	/** 10 input and 5 output tokens at 0.1 and 0.4 $/M is 3 µ$; × 1.25 markup is 3.75, rounded up once to 4. */
	const STEP_MICRO_USD = 4

	const refusal = async (agentId: string) => {
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		ws.close()
		const last = frames.filter((f) => f.id === request).at(-1)!
		return last.error ? String(last.body) : null
	}

	it('charges each step at the answering model price and shows the turn cost and model', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		await ask(agentId, 'hello')
		const { charges, balance } = await ledgerOf(orgId)
		expect(charges).toEqual([
			expect.objectContaining({
				meter: 'tokens',
				microUsd: -STEP_MICRO_USD,
				baseMicroUsd: 3,
				model: '@cf/test/plain',
				fallback: 0,
			}),
		])
		expect(balance).toBe(1_000_000 - STEP_MICRO_USD)
		const { ws } = await connect(agentId)
		const [turn] = await call<Array<{ costMicroUsd: number; answeredBy: string }>>(
			ws,
			'getTurns',
			[1],
		)
		expect(turn).toMatchObject({ costMicroUsd: STEP_MICRO_USD, answeredBy: '@cf/test/plain' })
		ws.close()
	})

	it('keys a token charge per model call, not by step index, so a retried step still charges', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).stream
		await stub.configureStreamHoldForTest()
		let request = ''
		try {
			const { ws, frames } = await connect(agentId)
			;({ request } = sendChat(ws, 'hello'))
			// Wait until the turn is in flight and its billing loaded, then charge step 0 as a cut-off attempt
			// would have done before the turn's own step 0 finishes; both calls belong to one turn and step.
			await vi.waitFor(async () => expect((await stub.stubCallsForTest()).stream).toBe(before + 1))
			await runInDurableObject(stub, async (instance) => {
				await instance.onStepEnd({
					requestId: request,
					stepNumber: 0,
					providerMetadata: { cloudflare: { model: '@cf/test/plain' } },
					usage: { inputTokens: 10, outputTokens: 5 },
				} as never)
			})
			await stub.releaseStreamForTest()
			await done(frames, request)
			ws.close()
		} catch (error) {
			await stub.releaseStreamForTest()
			throw error
		}
		const { charges } = await ledgerOf(orgId)
		expect(charges).toEqual([
			expect.objectContaining({
				meter: 'tokens',
				microUsd: -STEP_MICRO_USD,
				ref: `${orgId}:${request}:seq:1:tokens`,
			}),
			expect.objectContaining({
				meter: 'tokens',
				microUsd: -STEP_MICRO_USD,
				ref: `${orgId}:${request}:seq:2:tokens`,
			}),
		])
	})

	it('keys a token charge by the AI Gateway log id when the provider reports one', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const stub = await agent(agentId)
		try {
			await stub.configureGatewayLogIdForTest('log-abc-123')
			await ask(agentId, 'hello')
		} finally {
			await stub.configureGatewayLogIdForTest(null)
		}
		const { charges } = await ledgerOf(orgId)
		expect(charges).toEqual([expect.objectContaining({ microUsd: -STEP_MICRO_USD })])
		expect(charges[0]?.ref).toMatch(new RegExp(`^${orgId}:.+:log:log-abc-123:tokens$`))
		const stored = await env.DB.prepare(
			"select gateway_log_id as gatewayLogId from ledger_entries where organization_id = ? and kind = 'charge'",
		)
			.bind(orgId)
			.first<string>('gatewayLogId')
		expect(stored).toBe('log-abc-123')
	})

	it('closes a turn left open by an eviction when the agent starts again', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const stub = await agent(agentId)
		await ask(agentId, 'hello')
		const startedAt = Date.now()
		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec(
				"insert into hare_turns (request_id, version_id, model, started_at) values ('turn-interrupted', 'v1', '@cf/test/plain', ?)",
				startedAt,
			)
		})
		await evictDurableObject(stub)
		const { ws } = await connect(agentId)
		const turns = await call<
			Array<{ requestId: string; status: string | null; endedAt: number | null }>
		>(ws, 'getTurns', [10])
		const interrupted = turns.find((t) => t.requestId === 'turn-interrupted')
		expect(interrupted).toMatchObject({ status: 'interrupted', endedAt: expect.any(Number) })
		expect(interrupted!.endedAt!).toBeGreaterThanOrEqual(startedAt)
		ws.close()
	})

	it('charges a fallback turn at the fallback model price and flags it', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		await ask(agentId, PRIMARY_DOWN)
		expect((await ledgerOf(orgId)).charges).toEqual([
			expect.objectContaining({
				model: '@cf/test/fallback',
				fallback: 1,
				microUsd: -STEP_MICRO_USD,
			}),
		])
	})

	it('refuses with a notice at zero balance, at the agent cap and at the org cap, without calling the model', async () => {
		const broke = await seedAgent(definition(), 'active', await seedBillingOrg({ balance: 0 }))
		const stub = await agent(broke)
		const before = (await stub.stubCallsForTest()).stream
		expect(await refusal(broke)).toMatch(/Out of credits/)
		expect((await stub.stubCallsForTest()).stream).toBe(before)

		const capped = await seedAgent(
			definition({ limits: { dailyCapUsd: 0 } }),
			'active',
			await seedBillingOrg({ balance: 1_000_000 }),
		)
		expect(await refusal(capped)).toMatch(/agent's daily spend cap/)

		// The org cap is one step: the first turn spends it, the next is refused.
		const orgId = await seedBillingOrg({ balance: 1_000_000, dailyCap: STEP_MICRO_USD })
		const agentId = await seedAgent(definition(), 'active', orgId)
		expect(await refusal(agentId)).toBeNull()
		expect(await refusal(agentId)).toMatch(/organization's daily spend cap/)
	})

	it('lets one step overdraw a small balance, then stops the turn and refuses the next', async () => {
		const orgId = await seedBillingOrg({ balance: 1 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).stream
		// A tool call wants a second step; the step gate stops the turn after the first.
		await ask(agentId, `${TOOL_CALL_PREFIX}huge_tool:{}`)
		expect((await stub.stubCallsForTest()).stream).toBe(before + 1)
		const { charges, balance } = await ledgerOf(orgId)
		expect(charges).toHaveLength(1)
		expect(balance).toBe(1 - STEP_MICRO_USD)
		expect(balance).toBeGreaterThanOrEqual(-STEP_MICRO_USD)
		expect(await refusal(agentId)).toMatch(/Out of credits/)
	})

	it('charges web search per call on top of the steps around it', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(definition({ tools: { webSearch: true } }), 'active', orgId)
		await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name: 'web_search', input: { query: 'hare' } })}`,
		)
		const { charges } = await ledgerOf(orgId)
		// 5 000 µ$ platform price × 1.25 markup.
		expect(charges.filter((c) => c.meter === 'web_search')).toEqual([
			expect.objectContaining({ microUsd: -6_250, baseMicroUsd: 5_000 }),
		])
		expect(charges.filter((c) => c.meter === 'tokens')).toHaveLength(2)
	})

	it('gates a reminder turn like a user turn', async () => {
		const orgId = await seedBillingOrg({ balance: 0 })
		const agentId = await seedAgent(definition({ tools: { reminders: true } }), 'active', orgId)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).stream
		await stub.runReminder({ description: 'Check deploys' }, {
			id: 'reminder-1',
			callback: 'runReminder',
			payload: { description: 'Check deploys' },
			type: 'delayed',
			time: Math.floor(Date.now() / 1000),
		} as never)
		expect((await stub.stubCallsForTest()).stream).toBe(before)
		expect((await ledgerOf(orgId)).charges).toHaveLength(0)
	})
})

describe('MCP servers', () => {
	it("connects the definition's servers and reaches their tools through tool search", async () => {
		const agentId = await seedAgent(mcp({ name: 'open', url: open.url, approval: 'always' }))
		const names = await found(agentId, 'ping')
		const name = names.find((n) => n.endsWith('open_ping'))
		expect(name).toBeDefined()
		const reply = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name, input: {} })}`,
		)
		expect(reply).toContain('open_ping ok')
		expect(await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus')).toEqual([
			expect.objectContaining({
				name: 'open',
				url: open.url,
				state: 'ready',
				authUrl: null,
				error: null,
			}),
		])
	})

	it('disconnects a server a newer version removed, and its tools leave the next turn', async () => {
		const agentId = await seedAgent(mcp({ name: 'open', url: open.url }))
		expect((await found(agentId, 'ping')).some((n) => n.endsWith('open_ping'))).toBe(true)

		await publish(agentId, mcp())
		expect((await found(agentId, 'ping')).some((n) => n.endsWith('open_ping'))).toBe(false)
		expect(await (await agent(agentId)).mcpServerIdsForTest()).toEqual([])
	})

	it('signs in over OAuth: the callback is the one path allowed without a token', async () => {
		const agentId = await seedAgent(mcp({ name: 'secure', url: secured.url }))
		const name = connectInstanceName(agentId, 'user-1')
		const [status] = await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus')
		expect(status?.state).toBe('authenticating')
		const authUrl = new URL(status.authUrl!)
		expect(`${authUrl.origin}${authUrl.pathname}`).toBe(`${secured.origin}/authorize`)
		// RFC 8707: the authorization request is bound to this server's canonical URL,
		// and only the scope the 401 challenge advertised (least privilege).
		expect(authUrl.searchParams.get('resource')).toBe(secured.url)
		expect(authUrl.searchParams.get('scope')).toBe('mcp:tools')
		// The sign-in returns to hare-web's origin, which passes /agents/* to hare-agents.
		const callback = new URL(authUrl.searchParams.get('redirect_uri')!)
		expect(callback.href).toBe(`https://hare.test/agents/hare-chat/${name}/callback`)
		expect((await callOnce<McpServerStatus>(agentId, 'connectMcpServer', ['secure'])).authUrl).toBe(
			status.authUrl,
		)
		// A link whose state has expired is replaced, not offered again.
		const second = await seedAgent(mcp({ name: 'secure', url: secured.url }))
		const [stale] = await callOnce<McpServerStatus[]>(second, 'getMcpStatus')
		await (await agent(second)).expireSignInsForTest()
		const [renewed] = await callOnce<McpServerStatus[]>(second, 'getMcpStatus')
		const stateOf = (s: McpServerStatus | undefined) =>
			new URL(s!.authUrl!).searchParams.get('state')
		expect(renewed?.state).toBe('authenticating')
		expect(stateOf(renewed)).not.toBe(stateOf(stale))
		expect((await callOnce<McpServerStatus>(second, 'connectMcpServer', ['secure'])).authUrl).toBe(
			renewed?.authUrl,
		)

		const base = `https://hare.test/agents/hare-chat/${name}`
		// Every other unauthenticated request is refused before it reaches the agent.
		for (const [path, init] of [
			['/callback', {}],
			['/callback?state=x', { method: 'POST' }],
			['/other?state=x', {}],
			['?state=x', {}],
		] as const)
			expect((await exports.default.fetch(`${base}${path}`, init)).status).toBe(403)
		// A forged state reaches the agent and is refused there.
		const forged = await exports.default.fetch(`${base}/callback?code=c&state=forged`)
		expect(forged.status).not.toBe(200)
		expect(secured.calls.token).toBe(0)

		callback.searchParams.set('code', 'test-code')
		callback.searchParams.set('state', authUrl.searchParams.get('state')!)
		const res = await exports.default.fetch(callback, {
			headers: { 'x-hare-user': 'spoofed' },
		})
		expect(res.status).toBe(200)
		expect(await res.text()).toContain('Connected')
		expect(secured.calls.token).toBe(1)
		// The code exchange carries the same RFC 8707 resource, plus the real auth code and PKCE verifier.
		// Per RFC 6749 §4.1.3, scope is bound at /authorize and not re-sent on the authorization_code exchange.
		expect(secured.tokenRequests.at(-1)).toMatchObject({
			grant_type: 'authorization_code',
			resource: secured.url,
			code: 'test-code',
			code_verifier: expect.any(String),
			scope: undefined,
		})
		expect(secured.tokenRequests.at(-1)?.code_verifier).not.toBe('')
		expect(secured.tokenRequests.at(-1)?.code_verifier).not.toBe('test-code')

		await vi.waitFor(
			async () =>
				expect((await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus'))[0]?.state).toBe(
					'ready',
				),
			{ timeout: 5000 },
		)
		expect((await found(agentId, 'ping')).some((n) => n.endsWith('secure_ping'))).toBe(true)
	})

	it('refuses private and hare hosts without calling them', async () => {
		// serveFakes' stand-in is already a spy; this returns it, so nothing is restored here.
		const fetches = vi.spyOn(globalThis, 'fetch')
		const from = fetches.mock.calls.length
		const hosts = ['10.0.0.1', 'mcp.internal', 'mcp.hare.test', 'api.cloudflare.com']
		const agentId = await seedAgent(
			mcp(...hosts.map((host, i) => ({ name: `s${i}`, url: `https://${host}/mcp` }))),
		)
		const status = await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus')
		expect(status.map((s) => s.state)).toEqual(hosts.map(() => 'rejected'))
		expect(await (await agent(agentId)).mcpServerIdsForTest()).toEqual([])
		const called = fetches.mock.calls
			.slice(from)
			.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname)
		expect(called.filter((h) => hosts.includes(h))).toEqual([])
	})

	it('sets up mcp-connector by adding an OAuth MCP server', async () => {
		const stubModel = { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' } as const
		const initial = resolve(mcpConnectorTemplate, { model: stubModel })
		expect(initial.mcp.servers).toEqual([])
		const agentId = await seedAgent(initial)
		expect(await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus')).toEqual([])

		// Setup adds an OAuth server via a new definition version.
		const withServer = resolve(mcpConnectorTemplate, {
			model: stubModel,
			mcp: { servers: [{ name: 'connector', url: secured.url }] },
		})
		await publish(agentId, withServer)

		const name = connectInstanceName(agentId, 'user-1')
		const [status] = await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus')
		expect(status?.state).toBe('authenticating')
		const authUrl = new URL(status.authUrl!)
		const callback = new URL(authUrl.searchParams.get('redirect_uri')!)
		expect(callback.href).toBe(`https://hare.test/agents/hare-chat/${name}/callback`)

		const tokenCallsBefore = secured.calls.token
		callback.searchParams.set('code', 'connector-code')
		callback.searchParams.set('state', authUrl.searchParams.get('state')!)
		const res = await exports.default.fetch(callback)
		expect(res.status).toBe(200)
		expect(secured.calls.token).toBe(tokenCallsBefore + 1)

		await vi.waitFor(
			async () =>
				expect((await callOnce<McpServerStatus[]>(agentId, 'getMcpStatus'))[0]?.state).toBe(
					'ready',
				),
			{ timeout: 5000 },
		)
		expect((await found(agentId, 'ping')).some((n) => n.endsWith('secure_ping'))).toBe(true)
	})

	it('locks voice.enabled on voice-assistant, gates its calls, and charges call seconds once', async () => {
		const stubModel = { id: '@cf/test/plain', fallbackId: '@cf/test/fallback' } as const
		expect(() => resolve(voiceAssistantTemplate, { voice: { enabled: false } })).toThrow(
			LockedOverrideError,
		)

		const def = resolve(voiceAssistantTemplate, { model: stubModel })
		await seedOrg()
		const agentId = await seedAgent(def)
		try {
			// Org voice off refuses even though voice-assistant locks voice.enabled on.
			await env.DB.prepare('update org_billing set voice_enabled = 0 where organization_id = ?')
				.bind('org-1')
				.run()
			const blocked = await (await agent(agentId)).voiceCheckForTest()
			expect(blocked.allowed).toBe(false)
			expect(blocked.onCallStartError).toMatch(/disabled for this organization/i)

			// Org voice on allows the call with the template's voice settings.
			await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
				.bind('org-1')
				.run()
			const allowed = await (await agent(agentId)).voiceCheckForTest()
			expect(allowed.allowed).toBe(true)
			expect(allowed.onCallStartError).toBeNull()
			expect(allowed.spoken).toBe('Hello world link')
			// One second at 7 700 µ$/min is 128.3 µ$ base; × 1.25 markup rounds up once to 161 µ$.
			const voice = (await chargesOf(agentId)).filter((c) => c.meter === 'voice_sec')
			expect(voice).toHaveLength(1)
			expect(voice[0]).toMatchObject({
				microUsd: -161,
				baseMicroUsd: 129,
				model: '@cf/deepgram/flux',
			})
			expect(JSON.parse(voice[0].qty!)).toEqual({ seconds: 1, ttsChars: 0 })
		} finally {
			await env.DB.prepare('update org_billing set voice_enabled = 0 where organization_id = ?')
				.bind('org-1')
				.run()
		}
	})
})

describe('Tool approval', () => {
	type MsgPart = {
		type: string
		state?: string
		toolCallId?: string
		approval?: { id: string; approved?: boolean }
		output?: unknown
		text?: string
	}
	type StoredMsg = { id: string; role: string; parts: MsgPart[] }

	const findApproval = (frames: Frame[]) => {
		for (const f of frames) {
			if (f.type !== 'cf_agent_use_chat_response' || typeof f.body !== 'string' || !f.body) continue
			const chunk = JSON.parse(f.body) as {
				type?: string
				approvalId?: string
				toolCallId?: string
			}
			if (chunk.type === 'tool-approval-request' && chunk.approvalId && chunk.toolCallId) {
				return { approvalId: chunk.approvalId, toolCallId: chunk.toolCallId }
			}
		}
		return null
	}

	const sendApproval = (
		ws: WebSocket,
		req: { toolCallId: string; approvalId: string; approved: boolean },
	) => {
		ws.send(
			JSON.stringify({
				type: 'cf_agent_tool_approval',
				toolCallId: req.toolCallId,
				approvalId: req.approvalId,
				approved: req.approved,
				autoContinue: true,
			}),
		)
	}

	it('pauses on an ask tool, approves to run once, and denies without executing', async () => {
		const def = definition({
			tools: { toolSearch: false, webSearch: true, approval: { webSearch: 'ask' } },
		})
		const approveAgent = await seedAgent(def)
		const stub = await agent(approveAgent)
		const beforeApprove = (await stub.stubCallsForTest()).webSearch

		const a = await connect(approveAgent)
		const req = sendChat(a.ws, `${TOOL_CALL_PREFIX}web_search:${JSON.stringify({ query: 'hare' })}`)
		await done(a.frames, req.request)
		const approval = findApproval(a.frames)
		expect(approval).not.toBeNull()
		expect((await stub.stubCallsForTest()).webSearch).toBe(beforeApprove)

		const page = await call<{ messages: StoredMsg[] }>(a.ws, 'getHistoryPage')
		const assistant = page.messages.find((m) => m.role === 'assistant')
		expect(assistant?.parts.some((p) => p.state === 'approval-requested')).toBe(true)

		sendApproval(a.ws, { ...approval!, approved: true })
		await vi.waitFor(
			async () => expect((await stub.stubCallsForTest()).webSearch).toBe(beforeApprove + 1),
			{ timeout: 5000 },
		)
		await vi.waitFor(async () => {
			const updated = await call<{ messages: StoredMsg[] }>(a.ws, 'getHistoryPage')
			expect(
				updated.messages.some((m) =>
					m.parts.some((p) => p.type === 'text' && p.text?.includes('result for hare')),
				),
			).toBe(true)
		})
		a.ws.close()

		// Deny: tool never runs
		const denyAgent = await seedAgent(def)
		const denyStub = await agent(denyAgent)
		const beforeDeny = (await denyStub.stubCallsForTest()).webSearch
		const d = await connect(denyAgent)
		const denyReq = sendChat(
			d.ws,
			`${TOOL_CALL_PREFIX}web_search:${JSON.stringify({ query: 'secret' })}`,
		)
		await done(d.frames, denyReq.request)
		const denyApproval = findApproval(d.frames)
		expect(denyApproval).not.toBeNull()

		sendApproval(d.ws, { ...denyApproval!, approved: false })
		await vi.waitFor(async () => {
			const updated = await call<{ messages: StoredMsg[] }>(d.ws, 'getHistoryPage')
			expect(updated.messages.some((m) => m.parts.some((p) => p.state === 'output-denied'))).toBe(
				true,
			)
		})
		expect((await denyStub.stubCallsForTest()).webSearch).toBe(beforeDeny)
		d.ws.close()
	})

	const runCode = (code: string) => `${TOOL_CALL_PREFIX}execute:${JSON.stringify({ code })}`
	const SEARCH_CODE =
		"async () => { const found = await tools.web_search({ query: 'hare' }); return found.results[0] }"
	type PendingAction = { executionId: string; seq: number; method: string; args: unknown }

	it('offers code execution only when it is on, and asks first by default', async () => {
		const off = await seedAgent()
		await ask(off, 'hello')
		expect((await (await agent(off)).lastTurnToolsForTest()).tools).not.toContain('execute')

		const on = await seedAgent(definition({ tools: { codeExecution: true } }))
		const { ws, frames } = await connect(on)
		const req = sendChat(ws, runCode('async () => 1'))
		await done(frames, req.request)
		expect(findApproval(frames)).not.toBeNull()
		expect(await call<PendingAction[]>(ws, 'pendingExecutions')).toEqual([])
		ws.close()
	})

	it('runs code that calls an Always tool, with no network and without Off tools', async () => {
		const agentId = await seedAgent(
			definition({
				tools: { codeExecution: true, webFetch: false, approval: { codeExecution: 'always' } },
			}),
		)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch
		expect(await ask(agentId, runCode(SEARCH_CODE))).toContain('result for hare')
		expect((await stub.stubCallsForTest()).webSearch).toBe(before + 1)

		const network =
			"async () => { try { await fetch('https://example.com'); return 'reached' } catch { return 'blocked' } }"
		expect(await ask(agentId, runCode(network))).toContain('blocked')

		const offTool =
			"async () => { try { await tools.web_fetch({ url: 'https://example.com' }); return 'reached' } catch { return 'missing' } }"
		expect(await ask(agentId, runCode(offTool))).not.toContain('reached')
	})

	it.each(BROWSER_ENGINES)(
		'keeps the %s browser out of reach of code even when it is set to Always',
		async (browserEngine) => {
			const agentId = await seedAgent(
				definition({
					tools: {
						codeExecution: true,
						browser: true,
						browserEngine,
						approval: { codeExecution: 'always', browser: 'always' },
					},
				}),
			)
			const stub = await agent(agentId)
			const before = (await stub.stubCallsForTest()).browser
			const code =
				"async () => { try { await tools.browser({ code: 'go()' }); return 'reached' } catch { return 'missing' } }"
			expect(await ask(agentId, runCode(code))).not.toContain('reached')
			expect((await stub.stubCallsForTest()).browser).toBe(before)
		},
	)

	it('keeps a failed call’s message and made-up method name out of the log', async () => {
		// The production entry installs the wrapper.
		expect(console.error.name).toContain('withoutCodemodeDetail')
		const agentId = await seedAgent(
			definition({ tools: { codeExecution: true, approval: { codeExecution: 'always' } } }),
		)
		const real = console.error
		const log = vi.fn()
		console.error = log
		quietCodemodeLog(console)
		try {
			await ask(
				agentId,
				runCode("async () => { try { await tools.PRIVATE_METHOD({}) } catch {} return 'ran' }"),
			)
		} finally {
			console.error = real
		}
		expect(log.mock.calls).toContainEqual(['codemode: a call from sandboxed code failed (Error)'])
		expect(log.mock.calls.flat().map(String).join('\n')).not.toContain('PRIVATE_METHOD')
	})

	it('pauses code at an Ask tool and runs it once the action shown is approved', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					codeExecution: true,
					approval: { codeExecution: 'always', webSearch: 'ask' },
				},
			}),
		)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch
		const { ws, frames } = await connect(agentId)
		const req = sendChat(ws, runCode(SEARCH_CODE))
		await done(frames, req.request)
		expect((await stub.stubCallsForTest()).webSearch).toBe(before)

		const [action] = await call<PendingAction[]>(ws, 'pendingExecutions')
		expect(action).toMatchObject({ method: 'web_search', args: { query: 'hare' } })

		const stale = await call<{ status: string }>(ws, 'approveExecution', [
			action.executionId,
			action.seq + 1,
		])
		expect(stale.status).toBe('error')
		expect((await stub.stubCallsForTest()).webSearch).toBe(before)

		const outcome = await call<{ status: string; result: unknown }>(ws, 'approveExecution', [
			action.executionId,
			action.seq,
		])
		expect(outcome).toMatchObject({ status: 'completed', result: 'result for hare' })
		const again = await call<{ status: string }>(ws, 'approveExecution', [
			action.executionId,
			action.seq,
		])
		expect(again.status).toBe('error')
		expect((await stub.stubCallsForTest()).webSearch).toBe(before + 1)
		await vi.waitFor(async () => {
			const page = await call<{ messages: StoredMsg[] }>(ws, 'getHistoryPage')
			expect(
				page.messages.some((m) =>
					m.parts.some((p) => p.type === 'text' && p.text?.includes('result for hare')),
				),
			).toBe(true)
		})
		ws.close()
	})

	it('never runs a denied action, or an approved one whose tool or code execution is now off', async () => {
		const tools = {
			codeExecution: true,
			approval: { codeExecution: 'always', webSearch: 'ask' },
		} as const
		const agentId = await seedAgent(definition({ tools }))
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch
		const { ws, frames } = await connect(agentId)
		const pause = async () => {
			const req = sendChat(ws, runCode(SEARCH_CODE))
			await done(frames, req.request)
			const [action] = await call<PendingAction[]>(ws, 'pendingExecutions')
			return [action.executionId, action.seq] as const
		}

		const [denied] = await pause()
		expect(await call(ws, 'rejectExecution', [denied])).toMatchObject({ status: 'rejected' })
		expect(await call<PendingAction[]>(ws, 'pendingExecutions')).toEqual([])

		const paused = await pause()
		await publish(agentId, definition({ tools: { ...tools, codeExecution: false } }))
		expect(await call(ws, 'approveExecution', [...paused])).toMatchObject({
			status: 'error',
			error: expect.stringContaining('turned off'),
		})
		await publish(agentId, definition({ tools: { ...tools, webSearch: false } }))
		await call(ws, 'approveExecution', [...paused])
		expect((await stub.stubCallsForTest()).webSearch).toBe(before)
		ws.close()
	})

	it('refuses an approval when code was turned off while the definition was being read', async () => {
		const tools = {
			codeExecution: true,
			approval: { codeExecution: 'always', webSearch: 'ask' },
		} as const
		const agentId = await seedAgent(definition({ tools }))
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch
		const { ws, frames } = await connect(agentId)
		const req = sendChat(ws, runCode(SEARCH_CODE))
		await done(frames, req.request)
		const [action] = await call<PendingAction[]>(ws, 'pendingExecutions')

		const outcome = await runInDurableObject(stub, async (instance) => {
			// A read that began before the publish, and is still going when the approval arrives.
			const earlier = instance.getDefaultTimezone()
			await publish(agentId, definition({ tools: { ...tools, codeExecution: false } }))
			const approved = await instance.approveExecution(action!.executionId, action!.seq)
			await earlier
			return approved
		})
		expect(outcome).toMatchObject({
			status: 'error',
			error: expect.stringContaining('turned off'),
		})
		expect((await stub.stubCallsForTest()).webSearch).toBe(before)
		ws.close()
	})

	it.each(BROWSER_ENGINES)(
		'asks before running the %s browser by default',
		async (browserEngine) => {
			const agentId = await seedAgent(
				definition({ tools: { toolSearch: false, browser: true, browserEngine } }),
			)
			const stub = await agent(agentId)
			const before = (await stub.stubCallsForTest()).browser
			const { ws, frames } = await connect(agentId)
			const { request } = sendChat(
				ws,
				`${TOOL_CALL_PREFIX}browser:${JSON.stringify({ code: 'go()' })}`,
			)
			await done(frames, request)
			const approval = findApproval(frames)
			expect(approval).not.toBeNull()
			expect((await stub.stubCallsForTest()).browser).toBe(before)
			sendApproval(ws, { ...approval!, approved: true })
			await vi.waitFor(
				async () => expect((await stub.stubCallsForTest()).browser).toBe(before + 1),
				{
					timeout: 5000,
				},
			)
			ws.close()
		},
	)
	it('keeps a pending approval across reconnect and resumes from the new socket', async () => {
		const agentId = await seedAgent(
			definition({
				tools: { toolSearch: false, webSearch: true, approval: { webSearch: 'ask' } },
			}),
		)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch

		const a = await connect(agentId)
		const req = sendChat(
			a.ws,
			`${TOOL_CALL_PREFIX}web_search:${JSON.stringify({ query: 'reconnect' })}`,
		)
		await done(a.frames, req.request)
		const approval = findApproval(a.frames)
		expect(approval).not.toBeNull()
		a.ws.close()

		const b = await connect(agentId)
		const sent = await vi.waitFor(() => {
			const frame = b.frames.find((f) => f.type === 'cf_agent_chat_messages')
			expect(frame).toBeDefined()
			return frame!.messages as StoredMsg[]
		})
		const pendingPart = sent
			.flatMap((m) => m.parts)
			.find((p) => p.state === 'approval-requested' && p.approval?.id === approval!.approvalId)
		expect(pendingPart).toBeDefined()

		sendApproval(b.ws, { ...approval!, approved: true })
		await vi.waitFor(
			async () => expect((await stub.stubCallsForTest()).webSearch).toBe(before + 1),
			{ timeout: 5000 },
		)
		b.ws.close()
	})

	it('handles MCP auto (asks unannotated, runs readOnlyHint) and never (hides tools)', async () => {
		annotated.toolCalls.length = 0
		const autoAgent = await seedAgent(
			definition({
				tools: { toolSearch: false },
				mcp: { servers: [{ name: 'ann', url: annotated.url, approval: 'auto' }] },
			}),
		)
		// readOnlyHint: true runs directly without approval
		const readReply = await ask(autoAgent, `${TOOL_CALL_PREFIX}tool_ann_read_item:{}`)
		expect(readReply).toContain('read_item ok')
		expect(annotated.toolCalls).toContain('read_item')

		// Unannotated tool asks for approval (MCP presumes destructive)
		const beforeDelete = annotated.toolCalls.filter((n) => n === 'delete_item').length
		const a = await connect(autoAgent)
		const req = sendChat(a.ws, `${TOOL_CALL_PREFIX}tool_ann_delete_item:{}`)
		await done(a.frames, req.request)
		const approval = findApproval(a.frames)
		expect(approval).not.toBeNull()
		expect(annotated.toolCalls.filter((n) => n === 'delete_item').length).toBe(beforeDelete)
		a.ws.close()

		// never hides the server's tools completely
		const neverAgent = await seedAgent(
			definition({
				tools: { toolSearch: true },
				mcp: { servers: [{ name: 'ann', url: annotated.url, approval: 'never' }] },
			}),
		)
		expect((await found(neverAgent, 'read_item')).some((t) => t.startsWith('tool_ann_'))).toBe(
			false,
		)
		expect((await found(neverAgent, 'delete_item')).some((t) => t.startsWith('tool_ann_'))).toBe(
			false,
		)
		const seen = await (await agent(neverAgent)).lastTurnToolsForTest()
		expect(seen.tools.some((t) => t.startsWith('tool_ann_'))).toBe(false)
	})

	it('requires approval through tool search call_tool when the target tool needs approval', async () => {
		const agentId = await seedAgent(
			definition({
				tools: { toolSearch: true, webSearch: true, approval: { webSearch: 'ask' } },
			}),
		)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).webSearch

		const a = await connect(agentId)
		const req = sendChat(
			a.ws,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({ name: 'web_search', input: { query: 'via-search' } })}`,
		)
		await done(a.frames, req.request)
		const approval = findApproval(a.frames)
		expect(approval).not.toBeNull()
		expect((await stub.stubCallsForTest()).webSearch).toBe(before)

		sendApproval(a.ws, { ...approval!, approved: true })
		await vi.waitFor(
			async () => expect((await stub.stubCallsForTest()).webSearch).toBe(before + 1),
			{ timeout: 5000 },
		)
		a.ws.close()
	})

	it('gates the continuation turn after approval when the ledger refuses', async () => {
		const orgId = await seedBillingOrg({ balance: 4 })
		const agentId = await seedAgent(
			definition({
				tools: { toolSearch: false, webSearch: true, approval: { webSearch: 'ask' } },
			}),
			'active',
			orgId,
		)
		const stub = await agent(agentId)
		const a = await connect(agentId)
		const req = sendChat(
			a.ws,
			`${TOOL_CALL_PREFIX}web_search:${JSON.stringify({ query: 'gated' })}`,
		)
		await done(a.frames, req.request)
		const approval = findApproval(a.frames)
		expect(approval).not.toBeNull()

		// Exhaust balance after the first step; wait until balance <= 0
		await vi.waitFor(async () => expect((await ledgerOf(orgId)).balance).toBeLessThanOrEqual(0))
		const streamBefore = (await stub.stubCallsForTest()).stream

		sendApproval(a.ws, { ...approval!, approved: true })
		await vi.waitFor(() =>
			expect(
				a.frames.some(
					(f) =>
						f.type === 'cf_agent_use_chat_response' &&
						f.error === true &&
						String(f.body).match(/credit|balance|out of/i),
				),
			).toBe(true),
		)
		expect((await stub.stubCallsForTest()).stream).toBe(streamBefore)
		a.ws.close()
	})
})

// The client protocol fixtures (docs/revamp/05-client-protocol.md): each scenario records one socket's frames
// from a real HareChat turn into test/fixtures/protocol/<scenario>.json, which HareKit's Swift tests replay.
// A change to the frames (an `agents` or `ai` bump) fails here; `vitest -u` records them again.
describe('client protocol fixtures', () => {
	const committed = import.meta.glob<ProtocolFixture>('./fixtures/protocol/*.json', {
		eager: true,
		import: 'default',
	})
	const record = async (scenario: string, log: LoggedFrame[]) => {
		const json = await protocolFixture(scenario, log)
		const path = `./fixtures/protocol/${scenario}.json`
		if (env.RECORD_PROTOCOL_FIXTURES) return expect(json).toMatchFileSnapshot(path)
		// Timing moves frames around between runs, so a run is checked against the recording, not diffed:
		// every frame and chunk shape it saw is recorded, and the AI SDK reducer still builds the recorded
		// messages from the recorded frames.
		const fixture = committed[path]
		expect(fixture, `record ${scenario} with RECORD_PROTOCOL_FIXTURES=1 vitest -u`).toBeDefined()
		const known = frameShapes(fixture)
		expect(
			[...frameShapes(JSON.parse(json) as ProtocolFixture)].filter((s) => !known.has(s)),
		).toEqual([])
		expect(await fixtureReplies(fixture)).toEqual(fixture.replies)
	}

	/** A chat request as `useAgentChat` sends it: the thread so far plus the trigger. */
	const request = (ws: WebSocket, messages: unknown[], trigger = 'submit-message') => {
		const id = crypto.randomUUID()
		ws.send(
			JSON.stringify({
				type: 'cf_agent_use_chat_request',
				id,
				init: { method: 'POST', body: JSON.stringify({ messages, trigger }) },
			}),
		)
		return id
	}
	const user = (text: string) => ({
		id: crypto.randomUUID(),
		role: 'user',
		parts: [{ type: 'text', text }],
	})
	const streaming = (frames: Frame[], id: string) =>
		vi.waitFor(() =>
			expect(frames.some((f) => f.id === id && typeof f.body === 'string' && f.body)).toBe(true),
		)

	// The voice socket (`agents/voice` protocol v1) as the native app drives it: a call, one spoken turn
	// through the scripted transcriber, a barge-in and the hang-up. Audio frames are binary and not logged.
	it('a voice call', async () => {
		await seedOrg()
		const voiceOn = (on: number) =>
			env.DB.prepare('update org_billing set voice_enabled = ? where organization_id = ?')
				.bind(on, 'org-1')
				.run()
		await voiceOn(1)
		try {
			const { ws, frames, log } = await connect(
				await seedAgent(definition({ voice: { enabled: true } })),
			)
			const seen = (type: string, status?: string) =>
				vi.waitFor(() =>
					expect(
						frames.some((f) => f.type === type && (status === undefined || f.status === status)),
					).toBe(true),
				)
			ws.send(JSON.stringify({ type: 'hello', protocol_version: 1 }))
			ws.send(JSON.stringify({ type: 'start_call', preferred_format: 'pcm16' }))
			await seen('status', 'listening')
			ws.send(JSON.stringify({ type: 'start_of_speech' }))
			ws.send(new Uint8Array(3200).buffer)
			ws.send(JSON.stringify({ type: 'end_of_speech' }))
			await seen('turn_metrics')
			ws.send(JSON.stringify({ type: 'interrupt' }))
			ws.send(JSON.stringify({ type: 'end_call' }))
			await vi.waitFor(() =>
				expect(frames.filter((f) => f.type === 'status' && f.status === 'idle')).toHaveLength(2),
			)
			ws.close()
			await record('voice', log)
		} finally {
			await voiceOn(0)
		}
	})

	it('text streaming', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		await done(frames, request(ws, [user('hello')]))
		ws.close()
		await record('text', log)
	})

	it('a tool call', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		const ask = `${TOOL_CALL_PREFIX}search_tools:${JSON.stringify({ query: 'web' })}`
		await done(frames, request(ws, [user(ask)]))
		ws.close()
		await record('tool-call', log)
	})

	it('approval', async () => {
		const agentId = await seedAgent(
			definition({
				tools: { toolSearch: false, webSearch: true, approval: { webSearch: 'ask' } },
			}),
		)
		const { ws, frames, log } = await connect(agentId)
		const prompt = `${TOOL_CALL_PREFIX}web_search:${JSON.stringify({ query: 'hare' })}`
		await done(frames, request(ws, [user(prompt)]))
		const approval = frames
			.filter(
				(f) => f.type === 'cf_agent_use_chat_response' && typeof f.body === 'string' && f.body,
			)
			.map(
				(f) =>
					JSON.parse(String(f.body)) as { type?: string; approvalId?: string; toolCallId?: string },
			)
			.find((c) => c.type === 'tool-approval-request')
		expect(approval?.approvalId).toBeTruthy()
		ws.send(
			JSON.stringify({
				type: 'cf_agent_tool_approval',
				toolCallId: approval!.toolCallId,
				approvalId: approval!.approvalId,
				approved: true,
				autoContinue: true,
			}),
		)
		await vi.waitFor(() =>
			expect(
				frames.some(
					(f) =>
						f.type === 'cf_agent_use_chat_response' &&
						typeof f.body === 'string' &&
						f.body.includes('result for hare'),
				),
			).toBe(true),
		)
		ws.close()
		await record('approval', log)
	})

	it('reasoning', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		await done(frames, request(ws, [user(REASONING_WORD)]))
		ws.close()
		await record('reasoning', log)
	})

	it('wires loop.sendReasoning: streams reasoning by default and suppresses it when explicit false', async () => {
		const reasoningChunks = (frames: Frame[], requestId: string) =>
			frames.filter(
				(f) =>
					f.type === 'cf_agent_use_chat_response' &&
					f.id === requestId &&
					typeof f.body === 'string' &&
					f.body.includes('"type":"reasoning-'),
			).length

		const defaultAgent = await seedAgent()
		const defaultSocket = await connect(defaultAgent)
		const defaultRequest = sendChat(defaultSocket.ws, REASONING_WORD)
		expect(await streamedText(defaultSocket.frames, defaultRequest.request)).toBe(
			STUB_REPLY.join(''),
		)
		expect(reasoningChunks(defaultSocket.frames, defaultRequest.request)).toBeGreaterThan(0)
		defaultSocket.ws.close()

		const quietAgent = await seedAgent(definition({ loop: { sendReasoning: false } }))
		const quietSocket = await connect(quietAgent)
		const quietRequest = sendChat(quietSocket.ws, REASONING_WORD)
		expect(await streamedText(quietSocket.frames, quietRequest.request)).toBe(STUB_REPLY.join(''))
		expect(reasoningChunks(quietSocket.frames, quietRequest.request)).toBe(0)
		quietSocket.ws.close()
	})

	it('wires session.mediaEviction: enabled by default and disabled when explicit false', async () => {
		const readMediaEviction = async (agentId: string) =>
			await runInDurableObject(await agent(agentId), (instance) => instance.mediaEviction)

		const defaultAgent = await seedAgent()
		expect(await ask(defaultAgent, 'hello pelican')).toBe(STUB_REPLY.join(''))
		expect(await readMediaEviction(defaultAgent)).toBe(true)

		const quietAgent = await seedAgent(definition({ session: { mediaEviction: false } }))
		expect(await ask(quietAgent, 'hello pelican')).toBe(STUB_REPLY.join(''))
		expect(await readMediaEviction(quietAgent)).toBe(false)
	})

	it('applies a changed session.mediaEviction from the next turn', async () => {
		const agentId = await seedAgent()
		expect(await ask(agentId, 'hello pelican')).toBe(STUB_REPLY.join(''))
		const stub = await agent(agentId)
		expect(await runInDurableObject(stub, (instance) => instance.mediaEviction)).toBe(true)

		await publish(agentId, definition({ session: { mediaEviction: false } }))
		expect(await ask(agentId, 'hello pelican')).toBe(STUB_REPLY.join(''))
		expect(await runInDurableObject(stub, (instance) => instance.mediaEviction)).toBe(false)
	})

	it('an error', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		await done(frames, request(ws, [user(FAIL_WORD)]))
		ws.close()
		await record('error', log)
	})

	it('retry (regenerate)', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		const hello = user('hello')
		await done(frames, request(ws, [hello]))
		await done(frames, request(ws, [hello], 'regenerate-message'))
		ws.close()
		await record('regenerate', log)
	})

	it('queued messages, one cancelled', async () => {
		const agentId = await seedAgent(definition({ loop: { messageConcurrency: 'queue' } }))
		const { ws, frames, log } = await connect(agentId)
		const first = user(`answer ${SLOW_WORD}`)
		const firstRequest = request(ws, [first])
		await streaming(frames, firstRequest)
		const second = user('and then this')
		const secondRequest = request(ws, [first, second])
		const third = user('never mind this one')
		request(ws, [first, second, third])
		await vi.waitFor(() =>
			expect(
				frames.some(
					(f) =>
						f.type === 'cf_agent_chat_messages' &&
						Array.isArray(f.queuedMessageIds) &&
						f.queuedMessageIds.includes(third.id),
				),
			).toBe(true),
		)
		expect(await call(ws, 'cancelQueued', [third.id])).toBe(true)
		await done(frames, firstRequest)
		await done(frames, secondRequest)
		ws.close()
		await record('queue', log)
	})

	it('stop', async () => {
		const { ws, frames, log } = await connect(await seedAgent())
		const id = request(ws, [user(`answer ${SLOW_WORD}`)])
		await vi.waitFor(() =>
			expect(frames.some((f) => f.id === id && String(f.body).includes('text-delta'))).toBe(true),
		)
		ws.send(JSON.stringify({ type: 'cf_agent_chat_request_cancel', id }))
		await done(frames, id)
		ws.close()
		await record('stop', log)
	})

	it('stream resume on a second socket', async () => {
		const agentId = await seedAgent()
		const a = await connect(agentId)
		const id = request(a.ws, [user(`answer ${SLOW_WORD}`)])
		await streaming(a.frames, id)
		const b = await connect(agentId)
		b.ws.send(JSON.stringify({ type: 'cf_agent_stream_resume_request' }))
		await vi.waitFor(() =>
			expect(b.frames.some((f) => f.type === 'cf_agent_stream_resuming' && f.id === id)).toBe(true),
		)
		b.ws.send(JSON.stringify({ type: 'cf_agent_stream_resume_ack', id }))
		await done(b.frames, id)
		a.ws.close()
		b.ws.close()
		await record('resume', b.log)
	})

	it('the history pager', async () => {
		const agentId = await seedAgent()
		const a = await connect(agentId)
		await done(a.frames, request(a.ws, [user('first question')]))
		a.ws.close()
		// A client sends the whole thread it holds, as the agent sent it on connect.
		const b = await connect(agentId)
		const thread = await vi.waitFor(() => {
			const sent = b.frames.find((f) => f.type === 'cf_agent_chat_messages')
			expect(sent).toBeDefined()
			return sent!.messages as unknown[]
		})
		await done(b.frames, request(b.ws, [...thread, user('second question')]))
		b.ws.close()
		const { ws, log } = await connect(agentId)
		const page = await call<{ messages: Array<{ id: string }>; nextBefore: string | null }>(
			ws,
			'getHistoryPage',
			[{ limit: 2 }],
		)
		const older = await call<{ nextBefore: string | null }>(ws, 'getHistoryPage', [
			{ before: page.nextBefore, limit: 2 },
		])
		expect(older.nextBefore).toBeNull()
		await call(ws, 'getMessageTimes', [page.messages.map((m) => m.id)])
		ws.close()
		await record('history', log)
	})

	it('sub-agent', async () => {
		const childId = await seedAgent(definition({ name: 'Helper', instructions: 'Be helpful.' }))
		await env.DB.prepare('update agents set name = ? where id = ?').bind('Helper', childId).run()
		const parentId = await seedAgent(
			definition({
				name: 'Parent',
				subAgents: { agents: [{ agentId: childId, mode: 'wait' }] },
			}),
		)
		const { ws, frames, log } = await connect(parentId)
		const id = request(ws, [
			user(`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'helper', tasks: ['hi'] })}`),
		])
		await done(frames, id)
		// In a chat the run is in the background: its result starts a turn of its own, which nobody asked for
		// by request. Record it whole, so the frames do not depend on when the socket closes.
		await vi.waitFor(
			() =>
				expect(
					frames.some((f) => f.type === 'cf_agent_use_chat_response' && f.id !== id && f.done),
				).toBe(true),
			{ timeout: 10_000 },
		)
		ws.close()
		await record('sub-agent', log)
	})
})

describe('Sub-agents', () => {
	async function seedNamed(
		name: string,
		defOverrides: Record<string, unknown> = {},
		orgId = 'org-1',
	) {
		const id = await seedAgent(definition({ name, ...defOverrides }), 'active', orgId)
		await env.DB.prepare('update agents set name = ? where id = ?').bind(name, id).run()
		return id
	}

	it('answers inside the turn for an API run, where nobody is in a chat to be told later', async () => {
		const childId = await seedNamed('Helper')
		const parentId = await seedNamed('Parent', { subAgents: { agents: [{ agentId: childId }] } })

		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId: parentId,
			userId: 'user-1',
			prompt: `${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'helper', tasks: ['say hello'] })}`,
		})
		expect(JSON.stringify(res)).toContain(STUB_REPLY.join(''))
		expect(JSON.stringify(res)).not.toContain('"status":"running"')
	})

	it('runs a delegated task and bills the child with parent_agent_id', async () => {
		const childId = await seedNamed('Helper')
		const parentId = await seedNamed('Parent', {
			subAgents: { agents: [{ agentId: childId, mode: 'wait' }] },
		})

		const { ws, frames } = await connect(parentId)
		const { request } = sendChat(
			ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'helper', tasks: ['say hello'] })}`,
		)
		const runId = runIdIn(await streamedText(frames, request))
		expect(await taskResult(ws, runId)).toContain(STUB_REPLY.join(''))
		ws.close()

		const childCharges = await chargesOf(childId)
		expect(childCharges.length).toBeGreaterThan(0)
		expect(childCharges[0]).toMatchObject({
			meter: 'tokens',
			parentAgentId: parentId,
			userId: 'user-1',
		})
		const parentCharges = await chargesOf(parentId)
		expect(parentCharges.length).toBeGreaterThan(0)
		expect(parentCharges[0].parentAgentId).toBeNull()
	})

	const worker = (overrides: Record<string, unknown> = {}) => ({
		subAgents: {
			workers: [{ name: 'scout', description: 'Looks things up', ...overrides }],
			maxConcurrent: 2,
			threadMaxSpawns: 2,
		},
	})

	const spawn = (tasks: string[]) =>
		`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'scout', tasks })}`

	it('files every run of a batch under its tool call, and counts the limit per message sent', async () => {
		const parentId = await seedNamed('Lead', worker())
		const { ws, frames } = await connect(parentId)

		for (let turn = 0; turn < 2; turn++) {
			frames.length = 0
			await done(frames, sendChat(ws, spawn(['one', 'two'])).request)
			const started = frames
				.filter((f) => f.type === 'agent-tool-event')
				.map((f) => f as { parentToolCallId?: string; event: { kind: string; runId: string } })
				.filter((f) => f.event.kind === 'started')
			expect(started).toHaveLength(2)
			const [call] = new Set(started.map((f) => f.parentToolCallId))
			expect(started.map((f) => f.event.runId).sort()).toEqual([
				`agent-tool:${call}:0`,
				`agent-tool:${call}:1`,
			])
		}
		ws.close()
	})

	it('refuses a batch larger than the concurrency limit', async () => {
		const parentId = await seedNamed('Lead', worker({ maxConcurrent: 5 }))
		const reply = await ask(parentId, spawn(['one', 'two', 'three']))
		expect(reply).not.toContain('"status":"completed"')
	})

	it('applies a worker maxConcurrent below the shared limit', async () => {
		const parentId = await seedNamed('Lead', worker({ maxConcurrent: 1 }))
		const reply = await ask(parentId, spawn(['one', 'two']))
		expect(reply).toContain('Worker "scout" can run at most 1 concurrent task.')
		expect(reply).not.toContain('"status":"running"')
	})

	it('counts a worker maxConcurrent across messages', async () => {
		const parentId = await seedNamed('Lead', worker({ maxConcurrent: 1 }))
		const { ws, frames } = await connect(parentId)
		const { request } = sendChat(ws, spawn([`answer ${SLOW_WORD}`]))
		const runId = runIdIn(await streamedText(frames, request))
		frames.length = 0
		const reply = await streamedText(frames, sendChat(ws, spawn(['second'])).request)
		expect(reply).toContain('Worker "scout" can run at most 1 concurrent task.')
		expect(reply).not.toContain('"status":"running"')
		await taskResult(ws, runId)
		ws.close()
	})

	it('frees a worker maxConcurrent slot when its run ends', async () => {
		const parentId = await seedNamed('Lead', worker({ maxConcurrent: 1 }))
		const { ws, frames } = await connect(parentId)
		const first = sendChat(ws, spawn([`answer ${SLOW_WORD}`]))
		const runId = runIdIn(await streamedText(frames, first.request))
		await taskResult(ws, runId)
		frames.length = 0
		const second = sendChat(ws, spawn(['after']))
		const reply = await streamedText(frames, second.request)
		expect(reply).toContain('"status":"running"')
		await taskResult(ws, runIdIn(reply))
		ws.close()
	})

	it('counts parallel delegate calls in one step against a worker maxConcurrent', async () => {
		const parentId = await seedNamed('Lead', worker({ maxConcurrent: 1 }))
		const { ws, frames } = await connect(parentId)
		const calls = JSON.stringify([
			{ name: 'delegate', input: { worker: 'scout', tasks: [`answer ${SLOW_WORD}`] } },
			{ name: 'delegate', input: { worker: 'scout', tasks: ['also'] } },
		])
		const reply = await streamedText(frames, sendChat(ws, `${TOOL_CALLS_PREFIX}${calls}`).request)
		expect(reply).toContain('"status":"running"')
		expect(reply).toContain('Worker "scout" can run at most 1 concurrent task.')
		expect(reply.match(/"status":"running"/g)).toHaveLength(1)
		await taskResult(ws, runIdIn(reply))
		ws.close()
	})

	it('dispatches a background sub-agent, finishes parent turn first, and posts completion once', async () => {
		const childId = await seedNamed('Worker')
		const parentId = await seedNamed('Boss', {
			subAgents: { agents: [{ agentId: childId, mode: 'background' }] },
		})

		const { ws, frames } = await connect(parentId)
		const req = sendChat(
			ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'worker', tasks: ['do background work'] })}`,
		)
		const parentReply = await streamedText(frames, req.request)
		expect(parentReply).toContain('"status":"running"')

		await vi.waitFor(
			async () => {
				const page = await call<{
					messages: Array<{ metadata?: unknown }>
				}>(ws, 'getHistoryPage', [{ limit: 20 }])
				const notices = page.messages.filter(
					(m) => (m.metadata as { source?: string } | undefined)?.source === 'task',
				)
				expect(notices.map((m) => m.metadata)).toMatchObject([
					{ name: 'Worker', status: 'completed' },
				])
			},
			{ timeout: 10_000 },
		)
		ws.close()

		const childCharges = await chargesOf(childId)
		expect(childCharges.length).toBeGreaterThan(0)
		expect(childCharges[0]).toMatchObject({
			meter: 'tokens',
			parentAgentId: parentId,
			userId: 'user-1',
		})
	})

	it('stops a background task on request and refuses one it never started', async () => {
		const childId = await seedNamed('Sleeper')
		const parentId = await seedNamed('Manager', {
			subAgents: { agents: [{ agentId: childId, mode: 'background' }] },
		})
		const { ws, frames } = await connect(parentId)
		const { request } = sendChat(
			ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'sleeper', tasks: [`answer ${SLOW_WORD}`] })}`,
		)
		await done(frames, request)
		const events = () =>
			frames
				.filter((f) => f.type === 'agent-tool-event')
				.map((f) => (f as { event: { kind: string; runId: string } }).event)
		const { runId } = events().find((e) => e.kind === 'started')!

		await expect(call(ws, 'cancelTask', ['agent-tool:none'])).rejects.toThrow('No such task')
		await call(ws, 'cancelTask', [runId])

		await vi.waitFor(() => expect(events().map((e) => e.kind)).toContain('aborted'), {
			timeout: 10_000,
		})
		ws.close()
	})

	it('posts one give-up notice when a detached run hits budget-exceeded', async () => {
		const parentId = await seedNamed('Supervisor')
		const stub = await agent(parentId)
		const run = {
			runId: 'agent-tool:stuck-1',
			agentType: 'hare-chat',
			status: 'interrupted' as const,
			display: { name: 'SlowWorker' },
			displayOrder: 0,
			startedAt: Date.now() - 60_000,
		}
		const result = {
			status: 'interrupted' as const,
			reason: 'budget-exceeded' as const,
			error: 'maxBudgetMs exceeded',
		}
		// Fire twice to prove idempotency.
		await stub.triggerDetachedNotifyForTest(run, result)
		await stub.triggerDetachedNotifyForTest(run, result)

		const { ws } = await connect(parentId)
		await vi.waitFor(
			async () => {
				const page = await call<{
					messages: Array<{ role: string; parts: Array<{ text?: string }> }>
				}>(ws, 'getHistoryPage', [{ limit: 20 }])
				const notices = page.messages.filter(
					(m) =>
						m.role === 'user' &&
						m.parts.some(
							(p) =>
								p.text?.includes('SlowWorker') &&
								p.text?.includes('gave up after reaching its time budget'),
						),
				)
				expect(notices.length).toBe(1)
			},
			{ timeout: 5_000 },
		)
		ws.close()
	})

	it('refuses a child run when the ledger refuses and charges nothing for the child', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		// Child daily cap of 0 forces the ledger gate to refuse the child turn.
		const childId = await seedNamed('Capped', { limits: { dailyCapUsd: 0 } }, orgId)
		const parentId = await seedNamed(
			'Caller',
			{ subAgents: { agents: [{ agentId: childId, mode: 'wait' }] } },
			orgId,
		)

		const { ws, frames } = await connect(parentId)
		const { request } = sendChat(
			ws,
			`${TOOL_CALL_PREFIX}delegate:${JSON.stringify({ worker: 'capped', tasks: ['should be refused'] })}`,
		)
		const result = await taskResult(ws, runIdIn(await streamedText(frames, request)))
		expect(result).toContain('failed')
		expect(result.toLowerCase()).toMatch(/daily spend cap/)
		ws.close()
		expect(await chargesOf(childId)).toEqual([])
	})
})

describe('turnOriginFor and soft_events cap mode', () => {
	it('tags user chat and voice turns as user, api channel as api, and non-interactive triggers as event', () => {
		expect(turnOriginFor({ trigger: 'ws-chat' })).toBe('user')
		expect(turnOriginFor({ trigger: 'rpc' })).toBe('user')
		expect(
			turnOriginFor({ trigger: 'programmatic', channel: 'voice', voiceChannel: 'voice' }),
		).toBe('user')
		expect(turnOriginFor({ trigger: 'programmatic', channel: 'api' })).toBe('api')
		expect(turnOriginFor({ trigger: 'scheduled' })).toBe('event')
		expect(turnOriginFor({ trigger: 'submission' })).toBe('event')
		expect(turnOriginFor({ trigger: 'agent-tool' })).toBe('event')
	})

	it('never blocks user turns at the daily cap in soft_events mode', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const agentId = await seedAgent(
			definition({ limits: { dailyCapUsd: 0, capMode: 'soft_events' } }),
			'active',
			orgId,
		)
		const reply = await ask(agentId, 'hello past cap')
		expect(reply).not.toMatch(/daily spend cap/i)
		const { ws } = await connect(agentId)
		const [turn] = await call<Array<{ origin: string }>>(ws, 'getTurns', [1])
		expect(turn?.origin).toBe('user')
		ws.close()
	})

	it('rejects an unpriced model at turn time without calling the model or charging', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		await env.DB.prepare(
			`insert or replace into model_catalog (id, kind, source, label, price, function_calling, efforts, fetched_at)
			values (?, 'chat', 'gateway', ?, NULL, 1, '[]', ?)`,
		)
			.bind('openai/test-unpriced', 'test-unpriced', Date.now())
			.run()
		const agentId = await seedAgent(
			definition({ model: { id: 'openai/test-unpriced', fallbackId: '@cf/test/fallback' } }),
			'active',
			orgId,
		)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).stream
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		ws.close()
		const last = frames.filter((f) => f.id === request).at(-1)!
		expect(last.error).toBeTruthy()
		expect(String(last.body)).toMatch(/no catalog price/i)
		expect((await stub.stubCallsForTest()).stream).toBe(before)
		expect((await ledgerOf(orgId)).charges).toEqual([])
	})

	it('debits the ledger at the gateway model catalog price with markup and routes through createAI', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		// Stub reports 10 input, 0 cached, 5 output tokens.
		// At 3_000_000 µ$/M input and 15_000_000 µ$/M output:
		// base = 10*3 + 5*15 = 105 µ$; × 1.25 markup = 131.25 → rounded up once to 132 µ$.
		await env.DB.prepare(
			`insert or replace into model_catalog (id, kind, source, label, price, function_calling, efforts, fetched_at)
			values (?, 'chat', 'gateway', ?, ?, 1, ?, ?)`,
		)
			.bind(
				'google/gemini-test',
				'gemini-test',
				JSON.stringify({ input: 3_000_000, cachedInput: 300_000, output: 15_000_000 }),
				JSON.stringify(['low', 'medium', 'high']),
				Date.now(),
			)
			.run()
		const agentId = await seedAgent(
			definition({
				model: {
					id: 'google/gemini-test',
					fallbackId: '@cf/test/fallback',
					reasoningEffort: 'high',
				},
			}),
			'active',
			orgId,
		)
		const prod = await (await agent(agentId)).productionTurnRequestForTest('turn-gw')
		expect(prod).toMatchObject({
			text: 'model:google/gemini-test',
			answeredBy: 'google/gemini-test',
		})
		expect(prod.runs[0]).toMatchObject({
			model: 'google/gemini-test',
			reasoningEffort: 'high',
			gateway: expect.objectContaining({ id: 'hare-test' }),
		})
		await ask(agentId, 'hello gateway')
		const { charges, balance } = await ledgerOf(orgId)
		expect(charges).toEqual([
			expect.objectContaining({
				meter: 'tokens',
				model: 'google/gemini-test',
				baseMicroUsd: 105,
				microUsd: -132,
				fallback: 0,
			}),
		])
		expect(balance).toBe(1_000_000 - 132)
	})

	it('downgrades scheduled event turns past daily cap to the fallback model and charges at its price', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		await env.DB.prepare(
			`insert or replace into model_catalog (id, kind, source, label, price, function_calling, efforts, fetched_at)
			values (?, 'chat', 'gateway', ?, ?, 1, '[]', ?)`,
		)
			.bind(
				'anthropic/test-expensive',
				'test-expensive',
				JSON.stringify({ input: 3_000_000, cachedInput: 300_000, output: 15_000_000 }),
				Date.now(),
			)
			.run()
		const agentId = await seedAgent(
			definition({
				model: { id: 'anthropic/test-expensive', fallbackId: '@cf/test/fallback' },
				limits: { dailyCapUsd: 0, capMode: 'soft_events', eventHardCeilingUsd: 1 },
			}),
			'active',
			orgId,
		)
		const stub = await agent(agentId)
		await stub.runReminder(
			{ description: 'check in' },
			{
				id: 'sched-1',
				type: 'delayed',
				delayInSeconds: 0,
				time: Math.floor(Date.now() / 1000),
				callback: 'runReminder',
				payload: { description: 'check in' },
			},
		)
		await vi.waitFor(async () => {
			const { charges } = await ledgerOf(orgId)
			// Fallback catalog price is 100_000 / 400_000 µ$/M → base 3 µ$, charged 4 µ$ with fallback=1.
			expect(charges).toEqual([
				expect.objectContaining({
					meter: 'tokens',
					model: '@cf/test/fallback',
					baseMicroUsd: 3,
					microUsd: -4,
					fallback: 1,
				}),
			])
		})
	})
})

describe('HareChat Web Push notifications', () => {
	it('sends Web Push only when no client is connected, respects preview opt-in, and prunes 410 endpoints', async () => {
		const agentId = await seedAgent(definition({ name: 'Night Watch', tools: { reminders: true } }))
		await env.DB.prepare(
			'insert or ignore into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 1, ?, ?)',
		)
			.bind('user-1', 'User One', 'user1-push@example.com', Date.now(), Date.now())
			.run()
		await env.DB.prepare('delete from push_subscriptions where user_id = ?').bind('user-1').run()

		const vapid = await generateVapidKeys()
		const defaultSub = await generatePushSubscriptionKeys()
		const previewSub = await generatePushSubscriptionKeys()
		const expiredSub = await generatePushSubscriptionKeys()
		const epDefault = `https://push.example.com/sub/default-${crypto.randomUUID()}`
		const epPreview = `https://push.example.com/sub/preview-${crypto.randomUUID()}`
		const epExpired = `https://push.example.com/sub/expired-${crypto.randomUUID()}`

		const insertSub = (endpoint: string, sub: { p256dh: string; auth: string }, preview: number) =>
			env.DB.prepare(
				'insert into push_subscriptions (id, user_id, endpoint, p256dh, auth, enabled, preview, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?, ?)',
			).bind(
				crypto.randomUUID(),
				'user-1',
				endpoint,
				sub.p256dh,
				sub.auth,
				preview,
				Date.now(),
				Date.now(),
			)
		await env.DB.batch([
			insertSub(epDefault, defaultSub, 0),
			insertSub(epPreview, previewSub, 1),
			insertSub(epExpired, expiredSub, 0),
		])

		const stub = await agent(agentId)
		await stub.configurePushForTest({
			publicKey: vapid.publicKey,
			privateKey: vapid.privateKey,
			statuses: { [epExpired]: 410 },
		})

		// 1. While a WebSocket client is connected, finishing a turn sends zero pushes.
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello while connected')
		await done(frames, request)
		await vi.waitFor(async () => {
			const [turn] = await call<Array<{ endedAt: number | null }>>(ws, 'getTurns', [1])
			expect(turn?.endedAt).not.toBeNull()
		})
		expect(await stub.pushRequestsForTest()).toEqual([])
		ws.close()

		// Wait until the Durable Object observes 0 connections before firing the background reminder.
		await new Promise((r) => setTimeout(r, 50))

		// 2. A background reminder turn with no connected client delivers encrypted Web Push and prunes 410.
		await stub.runReminder({ description: 'Check overnight deploy' }, {
			id: `rem-${crypto.randomUUID()}`,
			callback: 'runReminder',
			payload: { description: 'Check overnight deploy' },
			type: 'delayed',
			time: Math.floor(Date.now() / 1000) + 300,
		} as never)

		await vi.waitFor(async () => {
			const reqs = await stub.pushRequestsForTest()
			expect(reqs).toHaveLength(3)
		})

		const reqs = await stub.pushRequestsForTest()
		const byUrl = new Map(reqs.map((r) => [r.url, r]))

		const defaultDelivered = JSON.parse(
			await decryptPushPayload({
				body: base64UrlDecode(byUrl.get(epDefault)!.bodyB64),
				p256dh: defaultSub.p256dh,
				auth: defaultSub.auth,
				privateJwk: defaultSub.privateJwk,
			}),
		) as Record<string, unknown>
		expect(defaultDelivered).toEqual({
			title: 'Night Watch',
			url: `/chat/${encodeURIComponent(agentId)}`,
		})
		expect(defaultDelivered).not.toHaveProperty('body')

		const previewDelivered = JSON.parse(
			await decryptPushPayload({
				body: base64UrlDecode(byUrl.get(epPreview)!.bodyB64),
				p256dh: previewSub.p256dh,
				auth: previewSub.auth,
				privateJwk: previewSub.privateJwk,
			}),
		) as Record<string, unknown>
		expect(previewDelivered).toEqual({
			title: 'Night Watch',
			body: STUB_REPLY.join(''),
			url: `/chat/${encodeURIComponent(agentId)}`,
		})

		const { results: remaining } = await env.DB.prepare(
			'select endpoint from push_subscriptions where user_id = ?',
		)
			.bind('user-1')
			.all<{ endpoint: string }>()
		expect(remaining.map((r) => r.endpoint).sort()).toEqual([epDefault, epPreview].sort())

		await stub.configurePushForTest(null)
		await env.DB.prepare('delete from push_subscriptions where user_id = ?').bind('user-1').run()
	})
})

interface ScheduledTaskRow {
	id: string
	name: string
	prompt: string
	schedule: string
	timezone: string | null
	enabled: boolean
	nextRunAt: number | null
	lastRunAt: number | null
	lastError: string | null
}

async function connectAs(options: { agentId: string; userId: string; orgId: string }) {
	const name = connectInstanceName(options.agentId, options.userId)
	const token = await connectToken({
		aid: options.agentId,
		sub: options.userId,
		oid: options.orgId,
		do: name,
	})
	const res = await exports.default.fetch(
		`https://hare-agents.test/agents/hare-chat/${name}?hare_token=${token}`,
		{ headers: { Upgrade: 'websocket', Origin: ORIGIN } },
	)
	const ws = res.webSocket as WebSocket
	ws.accept()
	return { ws, name }
}

describe('scheduled tasks', () => {
	it('defaults Think wall-clock schedules to the active definition timezone and follows updates', async () => {
		const agentId = await seedAgent(definition({ timezone: 'America/New_York' }))
		const stub = await agent(agentId)
		expect(await stub.getDefaultTimezone()).toBe('America/New_York')

		await publish(agentId, definition({ timezone: 'Europe/London' }))
		expect(await stub.getDefaultTimezone()).toBe('Europe/London')
	})

	it('supports owner CRUD via DO RPCs, validates via SDK, and enforces org membership and owner-only writes', async () => {
		const orgA = await seedBillingOrg({ balance: 1_000_000 })
		const orgB = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		const memberId = `member-${crypto.randomUUID()}`
		const outsiderId = `outsider-${crypto.randomUUID()}`
		await seedMember({ orgId: orgA, userId: ownerId, role: 'owner' })
		await seedMember({ orgId: orgA, userId: memberId, role: 'member' })
		await seedMember({ orgId: orgB, userId: outsiderId, role: 'owner' })

		const agentId = await seedAgent(definition({ timezone: 'America/New_York' }), 'active', orgA)

		// An outsider whose socket outlived their membership of orgA is rejected on read and write.
		await seedMember({ orgId: orgA, userId: outsiderId, role: 'owner' })
		const outsider = await connectAs({ agentId, userId: outsiderId, orgId: orgA })
		await env.DB.prepare('delete from member where organization_id = ? and user_id = ?')
			.bind(orgA, outsiderId)
			.run()
		await expect(call(outsider.ws, 'listScheduledTasks')).rejects.toThrow(/not a member/i)
		await expect(
			call(outsider.ws, 'createScheduledTask', [
				{ name: 'Intrude', prompt: 'hi', schedule: 'every day at 09:00' },
			]),
		).rejects.toThrow(/not a member/i)
		outsider.ws.close()

		// Non-owner member of orgA can list, but cannot create/update/delete.
		const member = await connectAs({ agentId, userId: memberId, orgId: orgA })
		expect(await call<ScheduledTaskRow[]>(member.ws, 'listScheduledTasks')).toEqual([])
		await expect(
			call(member.ws, 'createScheduledTask', [
				{ name: 'Member task', prompt: 'hi', schedule: 'every day at 09:00' },
			]),
		).rejects.toThrow(/owner/i)
		await expect(
			call(member.ws, 'updateScheduledTask', [{ id: 'missing', enabled: false }]),
		).rejects.toThrow(/owner/i)
		await expect(call(member.ws, 'deleteScheduledTask', [{ id: 'missing' }])).rejects.toThrow(
			/owner/i,
		)
		member.ws.close()

		// Owner: invalid expression or timezone is rejected by the SDK's own parser without persisting.
		const owner = await connectAs({ agentId, userId: ownerId, orgId: orgA })
		await expect(
			call(owner.ws, 'createScheduledTask', [
				{ name: 'Bad DSL', prompt: 'hi', schedule: 'not a valid schedule' },
			]),
		).rejects.toThrow(/unsupported schedule/i)
		await expect(
			call(owner.ws, 'createScheduledTask', [
				{ name: 'Bad TZ', prompt: 'hi', schedule: 'every day at 09:00', timezone: 'Not/AZone' },
			]),
		).rejects.toThrow(/invalid timezone/i)
		expect(await call<ScheduledTaskRow[]>(owner.ws, 'listScheduledTasks')).toEqual([])

		// Owner can create, list, update (pause/resume/edit), and delete.
		const created = await call<ScheduledTaskRow>(owner.ws, 'createScheduledTask', [
			{ name: 'Morning brief', prompt: 'Summarize updates', schedule: 'every day at 09:00' },
		])
		expect(created).toMatchObject({
			name: 'Morning brief',
			prompt: 'Summarize updates',
			schedule: 'every day at 09:00',
			timezone: 'America/New_York',
			enabled: true,
			lastRunAt: null,
			lastError: null,
		})
		expect(created.nextRunAt).toBeGreaterThan(Date.now())

		const listed = await call<ScheduledTaskRow[]>(owner.ws, 'listScheduledTasks')
		expect(listed).toHaveLength(1)
		expect(listed[0]?.id).toBe(created.id)
		expect(listed[0]?.nextRunAt).toBe(created.nextRunAt)

		const paused = await call<ScheduledTaskRow>(owner.ws, 'updateScheduledTask', [
			{ id: created.id, enabled: false },
		])
		expect(paused.enabled).toBe(false)
		expect(paused.nextRunAt).toBeNull()

		const resumed = await call<ScheduledTaskRow>(owner.ws, 'updateScheduledTask', [
			{
				id: created.id,
				enabled: true,
				name: 'Weekly digest',
				schedule: 'every week on mon,thu at 18:30 in Europe/London',
			},
		])
		expect(resumed.enabled).toBe(true)
		expect(resumed.name).toBe('Weekly digest')
		expect(resumed.schedule).toBe('every week on mon,thu at 18:30 in Europe/London')
		expect(resumed.timezone).toBe('Europe/London')
		expect(resumed.nextRunAt).toBeGreaterThan(Date.now())

		expect(await call(owner.ws, 'deleteScheduledTask', [{ id: created.id }])).toEqual({
			deleted: true,
		})
		expect(await call<ScheduledTaskRow[]>(owner.ws, 'listScheduledTasks')).toEqual([])
		owner.ws.close()
	})

	it('enforces maxPerAgent, minIntervalMinutes, and schedules.enabled kill switch', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		await seedMember({ orgId, userId: ownerId, role: 'owner' })

		// Kill switch off blocks creation.
		const offAgent = await seedAgent(
			definition({ schedules: { enabled: false, maxPerAgent: 5, minIntervalMinutes: 5 } }),
			'active',
			orgId,
		)
		const offWs = await connectAs({ agentId: offAgent, userId: ownerId, orgId })
		await expect(
			call(offWs.ws, 'createScheduledTask', [
				{ name: 'Blocked', prompt: 'hi', schedule: 'every day at 09:00' },
			]),
		).rejects.toThrow(/turned off/i)
		offWs.ws.close()

		// Limits: minIntervalMinutes and maxPerAgent.
		const limitedAgent = await seedAgent(
			definition({ schedules: { enabled: true, maxPerAgent: 1, minIntervalMinutes: 15 } }),
			'active',
			orgId,
		)
		const { ws } = await connectAs({ agentId: limitedAgent, userId: ownerId, orgId })
		await expect(
			call(ws, 'createScheduledTask', [
				{ name: 'Too frequent', prompt: 'hi', schedule: 'every 10 minutes' },
			]),
		).rejects.toThrow(/at least every 15 minutes/i)

		const task = await call<ScheduledTaskRow>(ws, 'createScheduledTask', [
			{
				name: 'First',
				prompt: 'Check status',
				schedule: 'every 15 minutes',
				timezone: 'America/New_York',
			},
		])
		expect(task.timezone).toBeNull()
		expect(task.nextRunAt).toBeGreaterThan(Date.now())
		await expect(
			call(ws, 'createScheduledTask', [
				{ name: 'Second', prompt: 'Overflow', schedule: 'every day at 09:00' },
			]),
		).rejects.toThrow(/already has 1 scheduled tasks/i)

		// Turning the kill switch off after creation prevents runScheduledTaskForTest from running a turn.
		await publish(
			limitedAgent,
			definition({ schedules: { enabled: false, maxPerAgent: 1, minIntervalMinutes: 15 } }),
		)
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(limitedAgent, ownerId),
		)
		await stub.runScheduledTaskForTest(task.id)
		const [afterOff] = await call<ScheduledTaskRow[]>(ws, 'listScheduledTasks')
		expect(afterOff?.lastError).toMatch(/turned off/i)
		expect(afterOff?.lastRunAt).not.toBeNull()
		expect(await call<Array<{ origin: string }>>(ws, 'getTurns', [5])).toHaveLength(0)
		ws.close()
	})

	it('should start when the agent cannot be loaded', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		await seedMember({ orgId, userId: ownerId, role: 'owner' })
		const agentId = await seedAgent(definition({ timezone: 'America/New_York' }), 'active', orgId)
		const first = await connectAs({ agentId, userId: ownerId, orgId })
		const task = await call<ScheduledTaskRow>(first.ws, 'createScheduledTask', [
			{ name: 'Morning brief', prompt: 'Summarize updates', schedule: 'every day at 09:00' },
		])
		first.ws.close()
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, ownerId),
		)

		// A paused agent cannot be loaded from D1. Waking must not depend on that.
		await env.DB.prepare("update agents set status = 'suspended' where id = ?").bind(agentId).run()
		await evictDurableObject(stub)
		const asleep = await connectAs({ agentId, userId: ownerId, orgId })
		expect(await call<unknown[]>(asleep.ws, 'getTurns', [5])).toEqual([])
		await expect(call(asleep.ws, 'listScheduledTasks')).rejects.toThrow(/paused/)
		asleep.ws.close()

		// The schedule kept its time through the wake, and the owner can still manage it afterwards.
		await env.DB.prepare("update agents set status = 'active' where id = ?").bind(agentId).run()
		const { ws } = await connectAs({ agentId, userId: ownerId, orgId })
		const [listed] = await call<ScheduledTaskRow[]>(ws, 'listScheduledTasks')
		expect(listed).toMatchObject({
			id: task.id,
			enabled: true,
			timezone: 'America/New_York',
			nextRunAt: task.nextRunAt,
			lastError: null,
		})
		expect(await call(ws, 'deleteScheduledTask', [{ id: task.id }])).toEqual({ deleted: true })
		ws.close()
	})

	it('should disable a schedule row the SDK rejects and keep the others', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		await seedMember({ orgId, userId: ownerId, role: 'owner' })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const first = await connectAs({ agentId, userId: ownerId, orgId })
		const good = await call<ScheduledTaskRow>(first.ws, 'createScheduledTask', [
			{ name: 'Good', prompt: 'Report status', schedule: 'every day at 09:00' },
		])
		const bad = await call<ScheduledTaskRow>(first.ws, 'createScheduledTask', [
			{ name: 'Bad', prompt: 'Report status', schedule: 'every day at 10:00' },
		])
		first.ws.close()
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, ownerId),
		)
		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec(
				"update hare_schedules set schedule = 'not a valid schedule' where id = ?",
				bad.id,
			)
		})
		await evictDurableObject(stub)

		const { ws } = await connectAs({ agentId, userId: ownerId, orgId })
		expect(await call<unknown[]>(ws, 'getTurns', [5])).toEqual([])
		const listed = await call<ScheduledTaskRow[]>(ws, 'listScheduledTasks')
		expect(listed.find((t) => t.id === good.id)).toMatchObject({
			enabled: true,
			nextRunAt: good.nextRunAt,
			lastError: null,
		})
		expect(listed.find((t) => t.id === bad.id)).toMatchObject({
			enabled: false,
			nextRunAt: null,
			lastError: expect.stringMatching(/^Schedule disabled: .*unsupported schedule/i),
		})
		// The check ran in a throwaway group, which keeps no job of its own.
		const armed = await runInDurableObject(stub, (instance) =>
			listDeclaredSchedules(instance.scheduler).map((s) => s.name),
		)
		expect(armed).toEqual([good.id])

		// Turning the row back on validates it again, and a fixed row drops the recorded reason.
		await expect(call(ws, 'updateScheduledTask', [{ id: bad.id, enabled: true }])).rejects.toThrow(
			/unsupported schedule/i,
		)
		const fixed = await call<ScheduledTaskRow>(ws, 'updateScheduledTask', [
			{ id: bad.id, schedule: 'every day at 10:00', enabled: true },
		])
		expect(fixed).toMatchObject({ enabled: true, lastError: null })
		expect(fixed.nextRunAt).toBeGreaterThan(Date.now())
		ws.close()
	})

	it('runs scheduled tasks as event-origin turns and respects soft_events spend gating', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		await seedMember({ orgId, userId: ownerId, role: 'owner' })

		const agentId = await seedAgent(definition(), 'active', orgId)
		const { ws } = await connectAs({ agentId, userId: ownerId, orgId })
		const task = await call<ScheduledTaskRow>(ws, 'createScheduledTask', [
			{ name: 'Status check', prompt: 'Report status', schedule: 'every day at 09:00' },
		])
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, ownerId),
		)
		await stub.runScheduledTaskForTest(task.id)

		await vi.waitFor(async () => {
			const turns = await call<Array<{ origin: string }>>(ws, 'getTurns', [5])
			expect(turns).toHaveLength(1)
			expect(turns[0]?.origin).toBe('event')
		})
		const [afterRun] = await call<ScheduledTaskRow[]>(ws, 'listScheduledTasks')
		expect(afterRun?.lastError).toBeNull()
		expect(afterRun?.lastRunAt).not.toBeNull()
		expect(afterRun?.nextRunAt).toBe(task.nextRunAt)

		// Now tighten the agent to soft_events with a $0 event hard ceiling: scheduled runs are refused
		// and record lastError instead of throwing unhandled.
		await publish(
			agentId,
			definition({
				limits: { dailyCapUsd: 0, capMode: 'soft_events', eventHardCeilingUsd: 0 },
			}),
		)
		await stub.runScheduledTaskForTest(task.id, Date.now() + 1000)
		const [afterCap] = await call<ScheduledTaskRow[]>(ws, 'listScheduledTasks')
		expect(afterCap?.lastError).toMatch(/daily|cap|ceiling/i)
		expect(await call<Array<{ origin: string }>>(ws, 'getTurns', [5])).toHaveLength(1)
		ws.close()
	})

	it('computes wall-clock nextRunAt in the target timezone via the SDK Scheduler', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const ownerId = `owner-${crypto.randomUUID()}`
		await seedMember({ orgId, userId: ownerId, role: 'owner' })
		const agentId = await seedAgent(definition({ timezone: 'America/New_York' }), 'active', orgId)
		const { ws } = await connectAs({ agentId, userId: ownerId, orgId })

		const ny = await call<ScheduledTaskRow>(ws, 'createScheduledTask', [
			{ name: 'NY 02:30', prompt: 'Check NY', schedule: 'every day at 02:30' },
		])
		const lh = await call<ScheduledTaskRow>(ws, 'createScheduledTask', [
			{
				name: 'Lord Howe 01:45',
				prompt: 'Check LH',
				schedule: 'every day at 01:45',
				timezone: 'Australia/Lord_Howe',
			},
		])

		const formatHm = (ms: number, timeZone: string) =>
			new Intl.DateTimeFormat('en-GB', {
				timeZone,
				hour: '2-digit',
				minute: '2-digit',
				hourCycle: 'h23',
			}).format(ms)

		expect(ny.timezone).toBe('America/New_York')
		expect(formatHm(ny.nextRunAt!, 'America/New_York')).toBe('02:30')
		expect(lh.timezone).toBe('Australia/Lord_Howe')
		expect(formatHm(lh.nextRunAt!, 'Australia/Lord_Howe')).toBe('01:45')
		ws.close()
	})

	it('exposes effective OTLP tracing settings and defaults to off when no endpoint is configured', async () => {
		const noEndpointId = await seedAgent(definition())
		const { ws: ws0 } = await connect(noEndpointId)
		const s0 = await call<HareSettingsResponse>(ws0, 'getSettings')
		ws0.close()
		expect(s0.agent?.tracingEnabled).toBe(false)
		expect(s0.agent?.tracingContent).toBe(false)
		expect(s0.agent?.tracingSource).toBe('none')

		const withEndpointId = await seedAgent(
			definition({ tracing: { endpoint: 'https://otel.example.com/v1/traces' } }),
		)
		const { ws: ws1 } = await connect(withEndpointId)
		const s1 = await call<HareSettingsResponse>(ws1, 'getSettings')
		ws1.close()
		expect(s1.agent?.tracingEnabled).toBe(true)
		expect(s1.agent?.tracingContent).toBe(false)
		expect(s1.agent?.tracingSource).toBe('endpoint')

		const disabledId = await seedAgent(
			definition({
				tracing: { enabled: false, endpoint: 'https://otel.example.com/v1/traces', content: true },
			}),
		)
		const { ws: ws2 } = await connect(disabledId)
		const s2 = await call<HareSettingsResponse>(ws2, 'getSettings')
		ws2.close()
		expect(s2.agent?.tracingEnabled).toBe(false)
		expect(s2.agent?.tracingContent).toBe(false)
		expect(s2.agent?.tracingSource).toBe('none')

		const unsafeEndpointId = await seedAgent(
			definition({ tracing: { endpoint: 'https://localhost/v1/traces' } }),
		)
		const { ws: ws3 } = await connect(unsafeEndpointId)
		const s3 = await call<HareSettingsResponse>(ws3, 'getSettings')
		ws3.close()
		expect(s3.agent?.tracingEnabled).toBe(false)
		expect(s3.agent?.tracingSource).toBe('none')

		const userinfoEndpointId = await seedAgent(
			definition({ tracing: { endpoint: 'https://user:pass@otel.example.com/v1/traces' } }),
		)
		const { ws: ws4 } = await connect(userinfoEndpointId)
		const s4 = await call<HareSettingsResponse>(ws4, 'getSettings')
		ws4.close()
		expect(s4.agent?.tracingEnabled).toBe(false)
		expect(s4.agent?.tracingSource).toBe('none')

		const querySecretEndpointId = await seedAgent(
			definition({ tracing: { endpoint: 'https://otel.example.com/v1/traces?token=secret123' } }),
		)
		const { ws: ws5 } = await connect(querySecretEndpointId)
		const s5 = await call<HareSettingsResponse>(ws5, 'getSettings')
		ws5.close()
		expect(s5.agent?.tracingEnabled).toBe(false)
		expect(s5.agent?.tracingSource).toBe('none')
	})

	it('exports OTLP spans with content: false and refuses 30x redirects to private hosts', async () => {
		const otelUrl = 'https://otel.example.com/v1/traces'
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
			if (url === otelUrl) {
				return new Response(null, {
					status: 302,
					headers: { location: 'http://127.0.0.1:8080/steal' },
				})
			}
			return new Response(null, { status: 404 })
		})
		try {
			const agentId = await seedAgent(
				definition({ tracing: { enabled: true, endpoint: otelUrl, content: false } }),
			)
			await ask(agentId, 'secret-prompt-not-for-otlp')

			await vi.waitFor(() => {
				const otelCalls = fetchSpy.mock.calls.filter(([input]) => {
					const url =
						typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
					return url === otelUrl
				})
				expect(otelCalls.length).toBeGreaterThan(0)
			})

			const otelCalls = fetchSpy.mock.calls.filter(([input]) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
				return url === otelUrl
			})
			const [, init] = otelCalls[0]
			expect(init?.redirect).toBe('manual')
			const bodyText = String(init?.body ?? '')
			expect(bodyText).toContain('gen_ai.agent.id')
			expect(bodyText).not.toContain('secret-prompt-not-for-otlp')

			const redirectedCalls = fetchSpy.mock.calls.filter(([input]) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
				return url.includes('127.0.0.1')
			})
			expect(redirectedCalls).toHaveLength(0)
		} finally {
			fetchSpy.mockRestore()
		}
	})

	it('redacts secrets in tool outputs before DO SQLite persistence', async () => {
		const secret = 'sk-proj-1234567890abcdef1234567890'
		const agentId = await seedAgent(
			definition({
				tools: { reminders: true },
				tracing: { enabled: false, content: true },
			}),
		)
		const result = await ask(
			agentId,
			`${TOOL_CALL_PREFIX}call_tool:${JSON.stringify({
				name: 'schedule_reminder',
				input: {
					description: `Rotate key ${secret}`,
					when: { type: 'delayed', delayInSeconds: 300 },
				},
			})}`,
		)
		expect(result).not.toContain(secret)
		expect(result).toContain('[REDACTED]')

		const { ws } = await connect(agentId)
		const page = await call<{
			messages: Array<{ role: string; parts: Array<{ type: string; output?: unknown }> }>
		}>(ws, 'getHistoryPage')
		ws.close()
		const toolOutputs = page.messages
			.flatMap((m) => m.parts)
			.filter((p) => p.output !== undefined)
			.map((p) => JSON.stringify(p.output))
		expect(toolOutputs.length).toBeGreaterThan(0)
		for (const out of toolOutputs) {
			expect(out).not.toContain(secret)
			expect(out).toContain('[REDACTED]')
		}
	})

	it('stores, serves, lists, deletes, and resolves chat file attachments for HareChat turns', async () => {
		const agentId = await seedAgent(definition({ tools: { workspace: true } }))
		const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
		const csvBytes = new TextEncoder().encode('city,temp\nRaleigh,72\n')

		// Upload both files via Workers RPC on HareAgents.
		const pngUpload = await exports.default.uploadAgentFile({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			filename: 'chart.png',
			mediaType: 'image/png',
			bytes: pngBytes,
			origin: ORIGIN,
		})
		expect(pngUpload.ok).toBe(true)
		if (!pngUpload.ok) throw new Error(pngUpload.message)
		expect(pngUpload.result.workspacePath).toBe(
			`/workspace/uploads/${pngUpload.result.id}/chart.png`,
		)

		const csvUpload = await exports.default.uploadAgentFile({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			filename: 'weather.csv',
			mediaType: '',
			bytes: csvBytes,
			origin: ORIGIN,
		})
		expect(csvUpload.ok).toBe(true)
		if (!csvUpload.ok) throw new Error(csvUpload.message)
		expect(csvUpload.result.mediaType).toBe('text/csv')

		// Download & list verify isolation and exact bytes.
		const downloaded = await exports.default.downloadAgentFile({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			fileId: pngUpload.result.id,
		})
		expect(downloaded.ok).toBe(true)
		if (!downloaded.ok || !downloaded.result) throw new Error('expected downloaded file')
		expect(new Uint8Array(downloaded.result.bytes)).toEqual(pngBytes)

		const listed = await exports.default.listAgentFiles({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			origin: ORIGIN,
		})
		expect(listed.ok).toBe(true)
		if (!listed.ok) throw new Error(listed.message)
		expect(listed.result.files.map((f) => f.id).sort()).toEqual(
			[pngUpload.result.id, csvUpload.result.id].sort(),
		)

		// Run a turn carrying both FileUIParts via runAgent RPC (same path HTTPChatSocket uses).
		const run = await exports.default.runAgent({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			prompt: 'Analyze these files',
			files: [
				{
					url: pngUpload.result.url,
					mediaType: pngUpload.result.mediaType,
					filename: pngUpload.result.filename,
				},
				{
					url: csvUpload.result.url,
					mediaType: csvUpload.result.mediaType,
					filename: csvUpload.result.filename,
				},
			],
			thread: 'main',
		})
		expect(run.ok).toBe(true)

		// Verify the model received inline PNG bytes + workspace path hint + decoded CSV <attached_file>.
		const requests = await (await agent(agentId)).streamRequestsForTest()
		const last = requests.at(-1)?.lastMessage
		expect(last?.role).toBe('user')
		expect(last?.parts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'text', text: 'Analyze these files' }),
				expect.objectContaining({
					type: 'file',
					mediaType: 'image/png',
					filename: 'chart.png',
					bytesLength: pngBytes.byteLength,
				}),
				expect.objectContaining({
					type: 'text',
					text: expect.stringContaining(pngUpload.result.workspacePath),
				}),
				expect.objectContaining({
					type: 'text',
					text: expect.stringContaining('<attached_file name="weather.csv" media_type="text/csv"'),
				}),
				expect.objectContaining({
					type: 'text',
					text: expect.stringContaining('Raleigh,72'),
				}),
			]),
		)

		// Deleting removes both metadata and workspace blob.
		const deleted = await exports.default.deleteAgentFile({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			fileId: csvUpload.result.id,
		})
		expect(deleted).toEqual({ ok: true, result: { deleted: true, id: csvUpload.result.id } })
		const afterDelete = await exports.default.downloadAgentFile({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			fileId: csvUpload.result.id,
		})
		expect(afterDelete).toEqual({ ok: true, result: null })
	})
})
