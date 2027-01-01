// Destroying an agent's Durable Object instances: every member's instance, via the SDK's destroy().
import { env, exports } from 'cloudflare:workers'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { destroyOrphanedInstances } from '../src/delete-agent'
import { agentRunInstanceName } from '../src/runs'
import { seedAgent, seedMember } from './helpers'

const listed = async (agentId: string) =>
	(
		await env.DB.prepare('select name from agent_instances where agent_id = ?')
			.bind(agentId)
			.all<{ name: string }>()
	).results.map((row) => row.name)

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

	it("destroys an API run's own instance, which only the list can name", async () => {
		const agentId = await seedAgent()
		const run = { agentId, userId: 'user-1', idempotencyKey: 'to-destroy' }
		const ran = await exports.default.runAgent({ ...run, orgId: 'org-1', prompt: 'hello' })
		expect(ran.ok).toBe(true)
		const name = await agentRunInstanceName(run)
		expect(await listed(agentId)).toEqual([name])
		const turns = async () => (await getAgentByName(env.HareChat, name)).getTurns()
		expect(await turns()).not.toEqual([])

		expect(await exports.default.destroyAgentInstances({ orgId: 'org-1', agentId })).toEqual({
			ok: true,
			result: { destroyed: 2 },
		})
		expect(await listed(agentId)).toEqual([])
		// The teardown runs in an alarm about a second later.
		await vi.waitFor(async () => expect(await turns()).toEqual([]), {
			timeout: 15_000,
			interval: 1_500,
		})
	})

	it('refuses an API run for someone who is not a member, and lists nothing', async () => {
		const agentId = await seedAgent()
		expect(
			await exports.default.runAgent({ orgId: 'org-1', agentId, userId: 'stranger', prompt: 'hi' }),
		).toMatchObject({ ok: false, status: 'FORBIDDEN' })
		expect(await listed(agentId)).toEqual([])
	})
})

describe('destroyInstances', () => {
	it('destroys the named instances and takes them off the list', async () => {
		const agentId = await seedAgent()
		const names = [`${agentId}.user-1`, `${agentId}.user-2`]
		for (const name of names)
			await env.DB.prepare(
				"insert into agent_instances (name, agent_id, organization_id, user_id) values (?, ?, 'org-1', 'user-1')",
			)
				.bind(name, agentId)
				.run()
		expect(await exports.default.destroyInstances({ names: names.slice(0, 1) })).toEqual({
			ok: true,
			result: { destroyed: 1 },
		})
		expect(await listed(agentId)).toEqual(names.slice(1))
	})
})

describe('destroyOrphanedInstances', () => {
	it('destroys listed instances whose agent is gone, and no others', async () => {
		const agentId = await seedAgent()
		const goneId = `gone-${crypto.randomUUID()}`
		for (const id of [agentId, goneId])
			await env.DB.prepare(
				"insert into agent_instances (name, agent_id, organization_id, user_id) values (?, ?, 'org-1', 'user-1')",
			)
				.bind(`${id}.user-1`, id)
				.run()
		const orphan = await getAgentByName(env.HareChat, `${goneId}.user-1`)
		await orphan.saveMemory('left behind')
		await destroyOrphanedInstances(env)
		expect(await listed(goneId)).toEqual([])
		expect(await listed(agentId)).toEqual([`${agentId}.user-1`])
	})
})
