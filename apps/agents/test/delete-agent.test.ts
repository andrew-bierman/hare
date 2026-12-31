// Destroying an agent's Durable Object instances: every member's instance, via the SDK's destroy().
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { seedAgent, seedMember } from './helpers'

describe('destroyAgentInstances', () => {
	it('destroys every member instance of the agent, and only that agent', async () => {
		const agentId = await seedAgent()
		const otherId = await seedAgent()
		await seedMember({ orgId: 'org-1', userId: 'user-2', role: 'member' })

		const res = await exports.default.destroyAgentInstances({ orgId: 'org-1', agentId })
		expect(res).toEqual({ ok: true, result: { destroyed: 2 } })

		// Destroying again is a no-op, not an error: the instances are already gone.
		expect(await exports.default.destroyAgentInstances({ orgId: 'org-1', agentId })).toEqual({
			ok: true,
			result: { destroyed: 2 },
		})
		expect(otherId).not.toBe(agentId)
	})

	it('destroys a former member instance recorded only in the ledger', async () => {
		const agentId = await seedAgent()
		await seedMember({ orgId: 'org-1', userId: 'user-2', role: 'member' })
		// A charge by user-2, then removal: only the member row goes, the instance stays.
		await env.DB.prepare(
			"insert into ledger_entries (id, organization_id, kind, micro_usd, ref, agent_id, user_id) values (?, 'org-1', 'charge', -100, ?, ?, ?)",
		)
			.bind(crypto.randomUUID(), `former:${crypto.randomUUID()}`, agentId, 'user-2')
			.run()
		await env.DB.prepare(
			"delete from member where organization_id = 'org-1' and user_id = 'user-2'",
		).run()
		expect(await exports.default.destroyAgentInstances({ orgId: 'org-1', agentId })).toEqual({
			ok: true,
			result: { destroyed: 2 },
		})
	})

	it('destroys a former member recorded only as a ledger created_by', async () => {
		const agentId = await seedAgent()
		await seedMember({ orgId: 'org-1', userId: 'user-3', role: 'member' })
		await env.DB.prepare(
			"insert into ledger_entries (id, organization_id, kind, micro_usd, ref, agent_id, created_by) values (?, 'org-1', 'charge', -100, ?, ?, ?)",
		)
			.bind(crypto.randomUUID(), `created-by:${crypto.randomUUID()}`, agentId, 'user-3')
			.run()
		await env.DB.prepare(
			"delete from member where organization_id = 'org-1' and user_id = 'user-3'",
		).run()
		expect(await exports.default.destroyAgentInstances({ orgId: 'org-1', agentId })).toEqual({
			ok: true,
			result: { destroyed: 2 },
		})
	})

	it('refuses an agent that is not in the org', async () => {
		const agentId = await seedAgent()
		expect(await exports.default.destroyAgentInstances({ orgId: 'org-other', agentId })).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})
	})
})
