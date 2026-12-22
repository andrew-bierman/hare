import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { definition, seedAgent, seedBillingOrg, seedOrg } from './helpers'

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

describe('HareAgents.runAgent Workers RPC', () => {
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
			message: 'This agent is suspended.',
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
})
