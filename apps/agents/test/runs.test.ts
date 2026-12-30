import { env, exports } from 'cloudflare:workers'
import { addOrgProviderKey, createDb, revokeOrgProviderKey } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it } from 'vitest'
import { agentRunInstanceName } from '../src/runs'
import {
	ask,
	call,
	connect,
	chargesOf,
	connectToken,
	definition,
	seedAgent,
	seedBillingOrg,
	seedOrg,
} from './helpers'

describe('hare-agents HTTP surface', () => {
	it('cannot run an agent via direct HTTP request to hare-agents', async () => {
		const agentId = await seedAgent()
		const body = JSON.stringify({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			prompt: 'hello',
		})

		const internalPost = await exports.default.fetch('https://hare-agents.test/internal/runs', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
		})
		expect(internalPost.status).toBe(404)

		const internalGet = await exports.default.fetch('https://hare-agents.test/internal/runs')
		expect(internalGet.status).toBe(404)

		const directAgent = await exports.default.fetch(
			`https://hare-agents.test/agents/hare-chat/${agentId}.user-1`,
			{ method: 'POST', headers: { 'content-type': 'application/json' }, body },
		)
		expect(directAgent.status).toBe(403)
	})
})

// The Apple Watch app has no WebSocket (watchOS refuses them), so it lives on these two over HTTP.
describe('a member thread over HTTP', () => {
	it('reads the chat thread with a connect token, including runs on the main thread', async () => {
		const agentId = await seedAgent()
		const name = connectInstanceName(agentId, 'user-1')
		const token = await connectToken({ aid: agentId, do: name })
		const url = `https://hare-agents.test/agents/hare-chat/${name}/get-messages`
		const texts = async () => {
			const res = await exports.default.fetch(`${url}?hare_token=${token}`)
			expect(res.status).toBe(200)
			const messages = (await res.json()) as Array<{
				role: string
				parts: Array<{ type: string; text?: string }>
			}>
			return messages.map((m) => [m.role, m.parts.find((p) => p.type === 'text')?.text])
		}

		await ask(agentId, 'typed in the chat')
		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			prompt: 'sent from the watch',
			thread: 'main',
			idempotencyKey: 'watch-1',
		})
		expect(res.ok && res.result.status).toBe('completed')
		expect(await texts()).toEqual([
			['user', 'typed in the chat'],
			['assistant', 'Hello from Hare.'],
			['user', 'sent from the watch'],
			['assistant', 'Hello from Hare.'],
		])

		expect((await exports.default.fetch(url)).status).toBe(403)
	})
})

describe('HareAgents.runAgent Workers RPC', () => {
	it("gives an isolated run a read-only snapshot of the member's main-thread memory", async () => {
		const agentId = await seedAgent()
		const { ws } = await connect(agentId)
		await call<string>(ws, 'setMemory', ['Always answer in metric units'])
		ws.close()

		const main = await getAgentByName(env.HareChat, connectInstanceName(agentId, 'user-1'))
		expect(await main.readContextBlock('memory')).toBe('Always answer in metric units')
		expect(await main.readContextBlock('role')).toBeNull()

		const isolated = await getAgentByName(
			env.HareChat,
			await agentRunInstanceName({ agentId, userId: 'user-1', idempotencyKey: 'memory-run' }),
		)
		expect(await isolated.getMemory()).toBe('Always answer in metric units')
		expect(await isolated.readContextBlock('memory')).toBeNull()
		await expect(isolated.setMemory('Use imperial units')).rejects.toThrow()
		expect(await main.readContextBlock('memory')).toBe('Always answer in metric units')
	})

	it('runs an isolated turn end-to-end through HareChat.runAgentTurn and records api origin', async () => {
		const agentId = await seedAgent()

		const res = await exports.default.runAgent({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
			prompt: 'Summarize this',
			idempotencyKey: 'rpc-run-1',
		})

		expect(res.ok).toBe(true)
		if (!res.ok) return
		expect(res.result.status).toBe('completed')
		expect(res.result.text).toBe('Hello from Hare.')
		expect(res.result.costMicroUsd).toBeGreaterThan(0)
	})

	it('enforces cross-org isolation, agent suspension, and missing version', async () => {
		const orgA = await seedBillingOrg({ balance: 1_000_000 })
		const orgB = await seedBillingOrg({ balance: 1_000_000 })
		const agentB = await seedAgent(definition(), 'active', orgB)
		const suspended = await seedAgent(definition(), 'suspended', orgA)

		const crossOrg = await exports.default.runAgent({
			orgId: orgA,
			agentId: agentB,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(crossOrg).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})

		const missing = await exports.default.runAgent({
			orgId: orgA,
			agentId: 'agent-does-not-exist',
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(missing).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})

		const suspRes = await exports.default.runAgent({
			orgId: orgA,
			agentId: suspended,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(suspRes).toEqual({
			ok: false,
			status: 'FORBIDDEN',
			message: 'This agent is paused.',
		})
	})

	it('maps SpendRefusedError from HareChat.beforeTurn to 402, 429, and 403 statuses', async () => {
		await seedOrg()

		// 1. Out of balance -> PAYMENT_REQUIRED (402)
		const noBalanceOrg = await seedBillingOrg({ balance: 0 })
		const noBalanceAgent = await seedAgent(definition(), 'active', noBalanceOrg)
		const noBalRes = await exports.default.runAgent({
			orgId: noBalanceOrg,
			agentId: noBalanceAgent,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(noBalRes.ok).toBe(false)
		if (!noBalRes.ok) expect(noBalRes.status).toBe('PAYMENT_REQUIRED')

		// 2. Org daily cap hit -> TOO_MANY_REQUESTS (429)
		const orgCapOrg = await seedBillingOrg({ balance: 1_000_000, dailyCap: 100 })
		const orgCapAgent = await seedAgent(definition(), 'active', orgCapOrg)
		await env.DB.prepare(
			`insert into ledger_entries (id, ref, organization_id, agent_id, user_id, kind, meter, micro_usd, base_micro_usd, at)
			values (?, ?, ?, ?, ?, 'charge', 'tokens', ?, ?, ?)`,
		)
			.bind(
				`led-${crypto.randomUUID()}`,
				`ref-${crypto.randomUUID()}`,
				orgCapOrg,
				orgCapAgent,
				'user-1',
				-100,
				100,
				Date.now(),
			)
			.run()
		const orgCapRes = await exports.default.runAgent({
			orgId: orgCapOrg,
			agentId: orgCapAgent,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(orgCapRes.ok).toBe(false)
		if (!orgCapRes.ok) expect(orgCapRes.status).toBe('TOO_MANY_REQUESTS')

		// 3. Agent soft_events hard ceiling hit -> TOO_MANY_REQUESTS (429)
		const softOrg = await seedBillingOrg({ balance: 1_000_000 })
		const softDef = definition({
			limits: { dailyCapUsd: 0.0001, capMode: 'soft_events', eventHardCeilingUsd: 0.0002 },
		})
		const softAgent = await seedAgent(softDef, 'active', softOrg)
		await env.DB.prepare(
			`insert into ledger_entries (id, ref, organization_id, agent_id, user_id, kind, meter, micro_usd, base_micro_usd, at)
			values (?, ?, ?, ?, ?, 'charge', 'tokens', ?, ?, ?)`,
		)
			.bind(
				`led-${crypto.randomUUID()}`,
				`ref-${crypto.randomUUID()}`,
				softOrg,
				softAgent,
				'user-1',
				-200,
				200,
				Date.now(),
			)
			.run()
		const softRes = await exports.default.runAgent({
			orgId: softOrg,
			agentId: softAgent,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(softRes.ok).toBe(false)
		if (!softRes.ok) expect(softRes.status).toBe('TOO_MANY_REQUESTS')

		// 4. Org suspended -> FORBIDDEN (403)
		const suspOrg = await seedBillingOrg({ balance: 1_000_000 })
		const suspAgent = await seedAgent(definition(), 'active', suspOrg)
		await env.DB.prepare(`update org_billing set status = 'suspended' where organization_id = ?`)
			.bind(suspOrg)
			.run()
		const suspOrgRes = await exports.default.runAgent({
			orgId: suspOrg,
			agentId: suspAgent,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(suspOrgRes.ok).toBe(false)
		if (!suspOrgRes.ok) expect(suspOrgRes.status).toBe('FORBIDDEN')
	})

	it('maps AgentUnavailableError (unpriced model) to BAD_REQUEST', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const unpricedDef = definition({
			model: { id: '@cf/test/unpriced-model', fallbackId: '@cf/test/unpriced-model' },
		})
		const agentId = await seedAgent(unpricedDef, 'active', orgId)

		const res = await exports.default.runAgent({
			orgId,
			agentId,
			userId: 'user-1',
			prompt: 'hi',
		})
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.status).toBe('BAD_REQUEST')
			expect(res.message).toContain('no catalog price')
		}
	})

	it('says why when the organization key was revoked, instead of failing', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000 })
		const db = createDb(env.DB)
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'openai',
			plaintext: 'sk-test-run-revoked',
			kek: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
		})
		await revokeOrgProviderKey(db, { organizationId: orgId, provider: 'openai' })
		const agentId = await seedAgent(
			definition({ model: { id: 'openai/test-gpt', fallbackId: '@cf/test/fallback' } }),
			'active',
			orgId,
		)
		const res = await exports.default.runAgent({ orgId, agentId, userId: 'user-1', prompt: 'hi' })
		expect(res).toMatchObject({ ok: false, status: 'BAD_REQUEST' })
		if (!res.ok) expect(res.message).toMatch(/revoked/)
	})

	it('answers every overlapping run on one thread with its own refusal', async () => {
		const orgId = await seedBillingOrg({ balance: 0 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const run = (prompt: string) =>
			exports.default.runAgent({ orgId, agentId, userId: 'user-1', prompt, thread: 'main' })
		const results = await Promise.all([run('one'), run('two')])
		for (const res of results) expect(res).toMatchObject({ ok: false, status: 'PAYMENT_REQUIRED' })
	})
})

describe('runAgent idempotency', () => {
	it.each(['isolated', 'main'] as const)(
		'runs and charges a repeated key once (%s thread)',
		async (thread) => {
			const agentId = await seedAgent()
			const run = () =>
				exports.default.runAgent({
					orgId: 'org-1',
					agentId,
					userId: 'user-1',
					prompt: 'Summarize this',
					thread,
					idempotencyKey: 'retry-me',
				})
			const [first, joined] = await Promise.all([run(), run()])
			expect(first).toMatchObject({
				ok: true,
				result: { status: 'completed', text: 'Hello from Hare.' },
			})
			expect(joined).toEqual(first)
			expect(await run()).toEqual(first)
			expect(await chargesOf(agentId)).toHaveLength(1)
		},
	)

	it('runs different keys, and runs without a key, separately', async () => {
		const agentId = await seedAgent()
		const run = (idempotencyKey?: string) =>
			exports.default.runAgent({
				orgId: 'org-1',
				agentId,
				userId: 'user-1',
				prompt: 'hi',
				thread: 'main',
				...(idempotencyKey && { idempotencyKey }),
			})
		for (const key of ['a', 'b', undefined, undefined])
			expect(await run(key)).toMatchObject({ ok: true })
		expect(await chargesOf(agentId)).toHaveLength(4)
	})

	it('refuses a key reused with a different prompt', async () => {
		const agentId = await seedAgent()
		const run = (prompt: string) =>
			exports.default.runAgent({
				orgId: 'org-1',
				agentId,
				userId: 'user-1',
				prompt,
				idempotencyKey: 'same',
			})
		expect(await run('one')).toMatchObject({ ok: true })
		expect(await run('two')).toMatchObject({ ok: false, status: 'CONFLICT' })
		expect(await chargesOf(agentId)).toHaveLength(1)
	})

	it('frees the key when the run is refused, so it works once credits are added', async () => {
		const orgId = await seedBillingOrg({ balance: 0 })
		const agentId = await seedAgent(definition(), 'active', orgId)
		const run = () =>
			exports.default.runAgent({
				orgId,
				agentId,
				userId: 'user-1',
				prompt: 'hi',
				idempotencyKey: 'after-top-up',
			})
		expect(await run()).toMatchObject({ ok: false, status: 'PAYMENT_REQUIRED' })
		await env.DB.prepare(
			'update org_billing set balance_micro_usd = 1000000 where organization_id = ?',
		)
			.bind(orgId)
			.run()
		expect(await run()).toMatchObject({ ok: true, result: { status: 'completed' } })
	})
})
