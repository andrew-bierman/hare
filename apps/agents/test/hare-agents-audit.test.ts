import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { type Connection, getAgentByName } from 'agents'
import { beforeAll, describe, expect, it } from 'vitest'
import { definition, seedAgent, seedBillingOrg, seedOrg } from './helpers'
import type { HareChat as TestHareChat } from './worker'

beforeAll(async () => {
	await seedOrg()
})

describe('hare-agents audit regressions', () => {
	it('returns false from beforeCallStart when the connection closes mid-flight', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000_000_000 })
		await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
			.bind(orgId)
			.run()
		const agentId = await seedAgent(definition({ voice: { enabled: true } }), 'active', orgId)
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, 'user-1'),
		)

		await runInDurableObject(stub, async (instance) => {
			const conn = { id: 'conn-close-race' } as Connection
			const starting = instance.beforeCallStart(conn)
			// Simulate the WebSocket closing while beforeCallStart is awaiting D1 load/gate.
			await instance.onClose(conn, 1000, 'closed', true)
			expect(await starting).toBe(false)
		})
	})

	it('does not retain stale call setup when beforeCallStart is refused', async () => {
		const orgId = await seedBillingOrg({ balance: 0 })
		await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
			.bind(orgId)
			.run()
		const agentId = await seedAgent(definition({ voice: { enabled: true } }), 'active', orgId)
		const stub = await getAgentByName(
			env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
			connectInstanceName(agentId, 'user-1'),
		)

		await runInDurableObject(stub, async (instance) => {
			const conn = { id: 'conn-refused' } as Connection
			// Refused because org balance is 0.
			expect(await instance.beforeCallStart(conn)).toBe(false)
			// A subsequent call on the same connection after closing/retrying must still work cleanly.
			await instance.onClose(conn, 1000, 'closed', true)
			expect(await instance.beforeCallStart(conn)).toBe(false)
		})
	})
})
