import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import type { HareSettingsResponse } from '@hare/definition'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import {
	ask,
	CATALOG,
	call,
	connect,
	definition,
	done,
	publish,
	seedAgent,
	sendChat,
	streamedText,
} from './helpers'
import {
	BIG_INPUT_WORD,
	HUNG_MODEL,
	PRIMARY_DOWN,
	SLOW_WORD,
	STUB_REPLY,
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

	it('routes model calls through the named gateway with org, agent, user, turn and env metadata', async () => {
		const agentId = await seedAgent(definition({ model: { requestTimeoutMs: 20_000 } }))
		const { runs } = await (await agent(agentId)).productionTurnRequestForTest('turn-42')
		expect(runs[0]!.gateway).toEqual({
			id: 'hare-test',
			requestTimeoutMs: 20_000,
			metadata: { org: 'org-1', agent: agentId, user: 'user-1', turn: 'turn-42', env: 'test' },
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
				expect(runs[0]!.reasoningEffort).toBe(shown === 'none' ? null : shown)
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

	it('compacts after a turn whose reported input crossed the trigger', async () => {
		const agentId = await seedAgent(
			definition({ session: { compactAfterTokens: 100_000, keepRecentTokens: 1_000 } }),
		)
		const { ws, frames } = await connect(agentId)
		// Older messages past the keep-recent window, so there is something to summarize.
		for (const n of [1, 2, 3])
			await done(frames, sendChat(ws, `${n} ${'filler '.repeat(800)}`).request)
		const stub = await agent(agentId)
		const before = (await stub.stubCallsForTest()).summaries
		await done(frames, sendChat(ws, BIG_INPUT_WORD).request)
		await vi.waitFor(async () =>
			expect((await stub.stubCallsForTest()).summaries).toBeGreaterThan(before),
		)
		ws.close()
	})

	it('refuses a turn when the agent is suspended, without calling the model', async () => {
		const agentId = await seedAgent(definition(), 'suspended')
		const before = (await (await agent(agentId)).stubCallsForTest()).stream
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		const last = frames.filter((f) => f.id === request).at(-1)!
		expect(last.error).toBe(true)
		expect(String(last.body)).toMatch(/suspended/)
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
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		await done(frames, request)
		expect(String(frames.filter((f) => f.id === request).at(-1)!.body)).toMatch(/suspended/)
		ws.close()
	})
})
